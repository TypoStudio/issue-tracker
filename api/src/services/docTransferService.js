// IST-89-3: move documents between spaces in `.itk` files.
//
// Export pages through a space one document at a time. Bodies, versions and comments are separate
// records, and the browser orders them and groups them into the file's chunks. Import runs on the
// same job row as a project (`itkImportRepo`, kind = docs) and through the same chunk route:
//
//   begin    validates the header, plans a new id and code for every document, stores the plan
//   chunk    writes one chunk: documents, then versions, then comments. Repeating one is safe,
//            because every record's id comes from the plan
//   finish   marks it committed
//   abort    deletes only what this job wrote; a space is never purged
//
// Bodies are stored as any other document body would be and go through the same sanitizing render.
// Nothing here sends a notification.

const crypto = require("crypto");
const path = require("path");
const jwt = require("jsonwebtoken");
const svc = require("./issueManagerService");
const docSvc = require("./documentService");
const fileSvc = require("./fileService");
const authSvc = require("./authService");
const auditSvc = require("./auditService");
const { getRepos } = require("../repositories");
const { effectiveRole, assertProjectAccess, assertProjectInActiveOrg } = require("../middleware/roleMiddleware");
const { FORMAT, FORMAT_VERSION, LIMITS, DOCS_LIMITS, PERSONAL_DATA_MODES, parseDocsHeader, parseDocChunk, hashDocChunk, stripControl, isUsableCode } = require("./itkFormat");

const base = () => require("./issueTransferService").internals;
const jobs = () => require("./projectTransferService");
const repo = () => getRepos().itkImportRepo;
const docRepo = () => getRepos().documentRepo;
const fail = (code, status, detail) => base().fail(code, status, detail);

const CURSOR_TYPE = "itk-docs-export";
const ORG_SPACE = docSvc.ORG_SPACE;
const PAGE_ROOM_BYTES = 800 * 1024;
const FILE_ENTRY_BYTES = 1500;
const EXPORT_PAGE_MS = 15000;
const SCAN_PAGE = 50;
// DynamoDB refuses an item over 400 KB, attribute names included.
const MAX_ITEM_BYTES = 390 * 1024;

const nowIso = () => new Date().toISOString();
const inlineStem = (importId) => importId.replace(/-/g, "").slice(0, 18);
const stableId = (importId, kind, value) => {
  const h = crypto.createHash("sha256").update(`${importId}:${kind}:${value}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

async function assertSpaceAccess(req, spaceId) {
  if (spaceId === ORG_SPACE) return;
  assertProjectAccess(req, spaceId);
  await assertProjectInActiveOrg(req, spaceId);
}

async function spaceOf(req, spaceId) {
  const id = String(spaceId || "");
  if (!id) throw fail("ITK_INVALID", 400, "spaceId");
  await assertSpaceAccess(req, id);
  if (id === ORG_SPACE) return { id, kind: "org", name: "", confidential: false, isPublic: false, project: null };
  const project = await svc.getProject(id);
  if (!project) throw fail("ITK_PROJECT_NOT_FOUND", 404);
  if (project.archived === true) throw fail("ITK_PROJECT_ARCHIVED", 400);
  if (base().isCrm(project)) throw fail("ITK_CRM_UNSUPPORTED", 400);
  return { id, kind: "project", name: project.name, confidential: project.confidential === true, isPublic: project.isPublicReadable === true, project };
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────

async function exportDocsPage(req, { spaceId, rootDocId, include, cursor, reason }) {
  const orgId = req.activeOrgId;
  const started = Date.now();
  let state = null;
  if (cursor) {
    try {
      state = jwt.verify(String(cursor), base().tokenKey(), { algorithms: ["HS256"] });
    } catch {
      throw fail("ITK_TOKEN_INVALID", 400);
    }
    if (state.typ !== CURSOR_TYPE || state.orgId !== orgId || state.spaceId !== spaceId || state.userId !== base().actorId(req)) throw fail("ITK_TOKEN_INVALID", 400);
  }
  const space = await spaceOf(req, spaceId);
  const options = state ? state.include : include;
  const exportId = state ? state.exportId : crypto.randomUUID();
  const root = state ? state.root : (typeof rootDocId === "string" && rootDocId ? rootDocId : null);
  const viewer = docSvc.buildDocViewer(req);

  // The ids under a chosen page. Read without bodies, once per page of the export.
  let inTree = null;
  if (root) {
    const tree = await docRepo().listTree(orgId, spaceId);
    inTree = new Set([root]);
    for (let grew = true; grew;) {
      grew = false;
      for (const d of tree) if (d.parentId && inTree.has(d.parentId) && !inTree.has(d.id)) { inTree.add(d.id); grew = true; }
    }
  }

  const { stableRef, createExportContext, zipEntryName } = base();
  const ctx = await createExportContext(req, { projectId: spaceId, include: options, viewer, confidential: null, stableRefs: true });
  const docRef = (id) => stableRef("d", id);

  const fileRefs = async (list, docId, commentId, label) => {
    const out = [];
    if (!options.attachments) return out;
    for (const att of Array.isArray(list) ? list : []) {
      const name = ctx.fileName(att?.fileName);
      if (!fileSvc.isDocFileKey(att?.s3Key, orgId, docId, commentId) || out.length >= LIMITS.FILES_PER_OWNER) {
        ctx.warnings.push({ kind: "attachment_skipped", name: `${label}: ${name}` });
        continue;
      }
      const id = stableRef("f", att.s3Key);
      ctx.files.push({
        id, path: `files/${id}/${zipEntryName(name)}`, name,
        size: Number.isSafeInteger(Math.trunc(Number(att.fileSize))) ? Math.max(0, Math.trunc(Number(att.fileSize))) : 0,
        contentType: ctx.bareType(att.contentType), role: "attachment",
      });
      ctx.fileUrls[id] = await fileSvc.generateDownloadUrl(att.s3Key, name);
      out.push({ file: id });
    }
    return out;
  };

  const page = { docs: [], versions: [], comments: [] };
  let bytes = 0;
  const push = (kind, record) => { page[kind].push(record); bytes += ctx.bytesOf(record); };
  const full = () => bytes + ctx.files.length * FILE_ENTRY_BYTES >= DOCS_LIMITS.CHUNK_BYTES - PAGE_ROOM_BYTES || page.docs.length + page.versions.length + page.comments.length >= DOCS_LIMITS.CHUNK_RECORDS || Date.now() - started > EXPORT_PAGE_MS;

  // Files of an import still running are not anyone's to take yet.
  const importReady = new Map();
  const filesReady = async (doc) => {
    if (!importReady.has(doc.id)) importReady.set(doc.id, await docSvc.importFinished(orgId, doc));
    return importReady.get(doc.id);
  };

  const addDoc = async (doc) => {
    ctx.startRecord();
    const label = String(doc.code || doc.id);
    await ctx.collectInline(doc.bodyHtml);
    let bodyHtml = stripControl(doc.bodyHtml);
    if (Buffer.byteLength(bodyHtml, "utf8") > DOCS_LIMITS.RECORD_BYTES - 40 * 1024) {
      ctx.trimmed(`${label}: body`);
      bodyHtml = Buffer.from(bodyHtml, "utf8").subarray(0, DOCS_LIMITS.RECORD_BYTES - 40 * 1024).toString("utf8");
    }
    const reactions = options.reactions ? (await docRepo().listReactions(orgId, spaceId, doc.id)).slice(0, DOCS_LIMITS.REACTIONS_PER_DOC).flatMap((r) => {
      const person = ctx.addPerson(r.userId);
      return person ? [{ person, value: r.value }] : [];
    }) : [];
    const tags = (Array.isArray(doc.tags) ? doc.tags : []).filter((v) => typeof v === "string").slice(0, LIMITS.TAGS).map((v) => ctx.clip(v, LIMITS.SHORT_TEXT, `${label}: tags`));
    const code = isUsableCode(doc.code) ? stripControl(doc.code).slice(0, LIMITS.SHORT_TEXT) : "";
    if (code !== String(doc.code || "")) ctx.trimmed(`${label}: code`);
    const order = Number.isFinite(doc.order) && Math.abs(doc.order) <= DOCS_LIMITS.ORDER ? doc.order : 0;
    push("docs", {
      ref: docRef(doc.id), parentRef: doc.parentId ? docRef(doc.parentId) : null, code, order, visibility: doc.visibility || "org",
      title: ctx.clip(doc.title, LIMITS.TITLE, `${label}: title`).trim() ? ctx.clip(doc.title, LIMITS.TITLE, `${label}: title`) : label.slice(0, LIMITS.TITLE),
      summary: ctx.clip(doc.summary, DOCS_LIMITS.SUMMARY, `${label}: summary`), bodyHtml, bodyFormat: doc.bodyFormat === "markdown" ? "markdown" : "html", tags,
      createdBy: ctx.addPerson(doc.createdBy, doc.createdByName), updatedBy: ctx.addPerson(doc.updatedBy, doc.updatedByName),
      createdAt: doc.createdAt || null, updatedAt: doc.updatedAt || null,
      attachments: await filesReady(doc) ? await fileRefs(doc.attachments, doc.id, undefined, label) : [], reactions,
    });
  };

  let count = state ? state.count : 0;
  let after = state ? state.after : null;
  let exhausted = state ? state.exhausted === true : false;
  let current = state ? state.current : null;
  let versionsDone = state ? state.v : 0;
  let commentsDone = state ? state.c : 0;
  let versionList = null;
  let commentList = null;
  // A later page picks up inside a document it did not read.
  let currentImport = current ? (await docRepo().getById(orgId, spaceId, current))?.importedFrom || null : null;

  while (!full()) {
    if (!current) {
      if (exhausted) break;
      const { items, nextCursor } = await docRepo().listPage(orgId, spaceId, { limit: 1, cursor: after });
      const doc = items[0];
      after = nextCursor;
      if (!after) exhausted = true;
      if (doc && (!inTree || inTree.has(doc.id)) && docSvc.canView(doc, viewer)) {
        if (++count > DOCS_LIMITS.DOCS) throw fail("ITK_TOO_LARGE", 413, `more than ${DOCS_LIMITS.DOCS} documents`);
        await addDoc(doc);
        current = doc.id;
        currentImport = doc.importedFrom || null;
        versionsDone = 0;
        commentsDone = 0;
        versionList = null;
        commentList = null;
      }
      continue;
    }
    if (!versionList) {
      versionList = options.versions ? (await docRepo().listVersions(orgId, spaceId, current)).reverse() : [];
      if (versionList.length > DOCS_LIMITS.VERSIONS_PER_DOC) {
        ctx.trimmed(`${current}: versions`);
        versionList = versionList.slice(-DOCS_LIMITS.VERSIONS_PER_DOC);
      }
    }
    if (versionsDone < versionList.length) {
      const meta = versionList[versionsDone++];
      const v = await docRepo().getVersion(orgId, spaceId, current, meta.ts);
      if (v) {
        ctx.startRecord();
        await ctx.collectInline(v.bodyHtml);
        push("versions", { doc: docRef(current), ts: v.ts, title: ctx.clip(v.title, LIMITS.TITLE, `${current}: version`), bodyHtml: ctx.clip(v.bodyHtml, DOCS_LIMITS.RECORD_BYTES - 40 * 1024, `${current}: version`), bodyFormat: v.bodyFormat === "markdown" ? "markdown" : "html", updatedBy: ctx.addPerson(v.updatedBy, v.updatedByName) });
      }
      continue;
    }
    if (!commentList) {
      commentList = options.comments ? await docRepo().listComments(orgId, spaceId, current) : [];
      if (commentList.length > DOCS_LIMITS.COMMENTS_PER_DOC) {
        ctx.trimmed(`${current}: comments`);
        commentList = commentList.slice(-DOCS_LIMITS.COMMENTS_PER_DOC);
      }
    }
    if (commentsDone < commentList.length) {
      const c = commentList[commentsDone++];
      ctx.startRecord();
      await ctx.collectInline(c.body);
      push("comments", { ref: stableRef("c", c.id), doc: docRef(current), author: ctx.addPerson(c.authorId, c.authorName), body: ctx.clip(c.body, DOCS_LIMITS.COMMENT, `${current}: comment`), ts: c.ts || null, attachments: await filesReady({ id: current, importedFrom: currentImport }) ? await fileRefs(c.attachments, current, c.id, `${current}: comment`) : [] });
      continue;
    }
    current = null;
  }
  const finished = exhausted && !current;
  if (finished && !count) throw fail("ITK_DOCS_EMPTY", 400);

  const result = {
    exportId, ...page, people: ctx.people, files: ctx.files, fileUrls: ctx.fileUrls, warnings: ctx.warnings, count,
    // For the audit record of a finished export; the controller takes it out of the response.
    auditReason: state ? state.reason : reason,
    nextCursor: finished ? null : jwt.sign({ typ: CURSOR_TYPE, orgId, spaceId, userId: base().actorId(req), exportId, root, include: options, reason: state ? state.reason : reason, after, exhausted, current, v: versionsDone, c: commentsDone, count }, base().tokenKey(), { expiresIn: "2h", algorithm: "HS256" }),
  };
  if (!state) {
    const org = await require("./orgService").getOrgById(orgId).catch(() => null);
    result.first = {
      format: FORMAT, formatVersion: FORMAT_VERSION, kind: "docs", exportedAt: nowIso(), exportedBy: ctx.exportedBy,
      source: { orgSlug: stripControl(org?.slug).slice(0, 200), orgName: stripControl(org?.name).slice(0, 200) },
      options, space: { kind: space.kind, name: stripControl(space.name).slice(0, 200), confidential: space.confidential },
    };
  }
  return result;
}

// ── Import: planning ────────────────────────────────────────────────────────────────────────────

// Every id and code is decided here, so links between documents in the file can be rewritten in any
// order and a repeated chunk writes the same records.
async function planDocs(orgId, spaceId, index) {
  const tree = await docRepo().listTree(orgId, spaceId);
  const prefix = await codePrefix(spaceId);
  const re = new RegExp(`^${prefix}-(\\d{1,9})$`, "i");
  let max = 0;
  for (const d of tree) { const m = re.exec(d.code); if (m) max = Math.max(max, Number(m[1])); }
  const plan = {};
  const codeMap = {};
  for (const e of index) {
    const code = `${prefix}-${++max}`;
    plan[e.ref] = { id: crypto.randomUUID(), code };
    if (e.code) codeMap[e.code] = code;
  }
  const rootOrderBase = tree.filter((d) => !d.parentId).reduce((m, d) => Math.max(m, d.order), -1) + 1;
  return { plan, codeMap, rootOrderBase };
}

async function codePrefix(spaceId) {
  if (spaceId === ORG_SPACE) return "ORG";
  const project = await svc.getProject(spaceId);
  return String(project?.prefix || "").trim().toUpperCase() || "DOC";
}

// What each source visibility becomes. A team list does not exist on the other side, and nothing may
// end up visible to more people than it was.
async function resolveVisibility(orgId, raw, index) {
  const present = new Set(index.map((e) => e.visibility));
  const teams = new Map((await svc.getTeams(orgId)).map((x) => [x.id, x]));
  const pick = (source, allowed) => {
    const choice = raw && typeof raw === "object" ? raw[source] : null;
    if (!choice || typeof choice !== "object") return null;
    if (!allowed.includes(choice.mode)) throw fail("ITK_VISIBILITY_INVALID", 400, source);
    if (choice.mode !== "team") return { mode: choice.mode, teamIds: [] };
    const teamIds = Array.isArray(choice.teamIds) ? [...new Set(choice.teamIds.filter((t) => typeof t === "string"))] : [];
    if (!teamIds.length || teamIds.some((t) => !teams.has(t))) throw fail("ITK_VISIBILITY_INVALID", 400, source);
    return { mode: "team", teamIds };
  };
  const org = pick("org", ["org", "team", "private"]) || { mode: "org", teamIds: [] };
  const team = pick("team", ["team", "private"]);
  if (present.has("team") && !team) throw fail("ITK_VISIBILITY_REQUIRED", 400);
  return { org, team: team || { mode: "private", teamIds: [] }, private: { mode: "private", teamIds: [] } };
}

// ── Import: context and begin ───────────────────────────────────────────────────────────────────

async function duplicatesOf(req, orgId, exportId) {
  const rows = await repo().listCommittedByExport(orgId, exportId);
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    let label = null;
    if (r.projectId === ORG_SPACE) label = "org";
    else {
      try {
        assertProjectAccess(req, r.projectId);
        label = (await svc.getProject(r.projectId))?.name || null;
      } catch { label = null; }
    }
    const key = label || "hidden";
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label ? { visible: true, projectName: label } : { visible: false });
  }
  return out;
}

async function docsContext(req, { spaceId, exportId, sourceSpaceKind, sourceConfidential }) {
  const orgId = req.activeOrgId;
  base().sweepInBackground(orgId);
  const space = await spaceOf(req, spaceId);
  const id = typeof exportId === "string" && exportId.length <= 200 ? exportId : "";
  const running = id ? await repo().findRunning(orgId, id, base().actorId(req)) : null;
  return {
    target: { spaceId: space.id, kind: space.kind, name: space.name, isPublic: space.isPublic, confidential: space.confidential, maxFileBytes: fileSvc.resolveMaxFileSize(space.project), widens: needsWidenConfirm(space, { kind: sourceSpaceKind, confidential: sourceConfidential === true }) },
    duplicates: id ? await duplicatesOf(req, orgId, id) : [],
    resume: running ? { nextSeq: running.nextSeq, totalSeq: running.totalSeq, projectId: running.projectId } : null,
  };
}

// A project's documents are visible to its members. Moving them to the org space or to a project
// with no team (open to everyone in the org), or out of a confidential project, reaches more people.
function needsWidenConfirm(space, source) {
  const openToAll = space.kind === "org" || !space.project?.teamId;
  return (source.kind === "project" && openToAll) || (source.confidential === true && space.confidential !== true);
}

async function beginDocsImport(req, { spaceId, payload: raw, mapping, confirmDuplicate, personalData, visibility, confirmWiden, orgImport: rawOrgImport }) {
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const header = parseDocsHeader(raw);
  const mode = personalData === undefined || personalData === null ? PERSONAL_DATA_MODES[0] : personalData;
  if (!PERSONAL_DATA_MODES.includes(mode)) throw fail("ITK_MAPPING_INVALID", 400, "personalData");
  const space = await spaceOf(req, spaceId);
  if (space.isPublic) throw fail("ITK_TARGET_PUBLIC", 409);
  if (needsWidenConfirm(space, header.space) && confirmWiden !== true) throw fail("ITK_WOULD_WIDEN_ACCESS", 409);

  const { exportId } = header.manifest;
  if (await repo().findRunning(orgId, exportId, meId)) throw fail("ITK_ALREADY_RUNNING", 409);
  if ((await duplicatesOf(req, orgId, exportId)).length && confirmDuplicate !== true) throw fail("ITK_DUPLICATE", 409);

  const orgImport = await require("./orgTransferService").partAllowance(req, rawOrgImport);
  const members = await base().activeMembers(orgId, orgImport.members);
  base().validateMapping(mapping, { people: header.people, manifest: header.manifest }, members, { status: [], type: [], priority: [], resolution: [], fieldDefs: [] }, meId);
  const resolved = await resolveVisibility(orgId, visibility, header.index);
  const { plan, codeMap, rootOrderBase } = await planDocs(orgId, space.id, header.index);

  const importId = crypto.randomUUID();
  const nowMs = Date.now();
  const lockedUntil = new Date(nowMs + 24 * 3600 * 1000).toISOString();
  const lock = { projectId: "__project__", exportId, importId, now: new Date(nowMs).toISOString(), lockedUntil };
  const targetLock = { projectId: "__target__", exportId: space.id, importId, now: lock.now, lockedUntil: new Date(nowMs + 7 * 864e5).toISOString() };
  const lockedExport = confirmDuplicate !== true;
  const totalSeq = header.manifest.chunks;
  // As with a project: the row first, so a process dying below leaves something the sweep can find.
  if (!(await repo().createJob(orgId, { importId, projectId: space.id, userId: meId, exportId, totalSeq, createdProject: false, now: nowIso(), status: "starting", kind: "docs" }))) throw fail("ITK_ALREADY_USED", 409);
  let lockedTarget = false;
  try {
    if (lockedExport && !(await repo().lockExport(orgId, lock))) throw fail("ITK_DUPLICATE", 409);
    if (!(await repo().lockExport(orgId, targetLock))) throw fail("ITK_ALREADY_RUNNING", 409);
    lockedTarget = true;
    const again = await spaceOf(req, space.id);
    if (again.isPublic) throw fail("ITK_TARGET_PUBLIC", 409);
    await fileSvc.putPrivateJson(jobs().jobKey(space.id, importId), {
      kind: "docs", exportId, sourceOrg: header.manifest.source.orgName, fingerprint: header.fingerprint, people: header.people,
      mapping: mapping && typeof mapping === "object" ? mapping : {}, personalData: mode, lockedExport,
      ...(orgImport.members.length ? { archivedMembers: orgImport.members, orgImportId: orgImport.id } : {}),
      releaseSteps: 0, chunks: 0, links: 0, docChunks: totalSeq, docIndex: header.index, docHashes: header.chunkHashes, docPlan: plan, docCodeMap: codeMap, rootOrderBase, docVisibility: resolved, importedAt: nowIso(),
    });
    await auditSvc.recordFromReq(req, "doc.import_started", {
      strict: true,
      meta: { spaceId: space.id, exportId, fingerprint: header.fingerprint, sourceOrg: header.manifest.source.orgName, docs: header.index.length, personalData: mode },
    });
    if (!(await repo().transitionJob(orgId, importId, "starting", "running", nowIso()))) throw fail("ITK_ALREADY_USED", 409);
    return { token: jobs().signImportToken({ orgId, userId: meId, importId, projectId: space.id }), projectId: space.id, nextSeq: 1, totalSeq, phases: { releaseSteps: 0, chunks: 0, links: 0, docChunks: totalSeq } };
  } catch (e) {
    if (lockedExport) await repo().unlockExport(orgId, lock).catch(() => {});
    if (lockedTarget) await repo().unlockExport(orgId, targetLock).catch(() => {});
    await fileSvc.deleteKeysOneByOne([jobs().jobKey(space.id, importId)]).catch(() => {});
    await repo().transitionJob(orgId, importId, "starting", "aborted", nowIso()).catch((err) => console.error("itk begin cleanup failed:", err?.message || err));
    throw e;
  }
}

// ── Import: files ───────────────────────────────────────────────────────────────────────────────

// A file's key comes from the plan, so it sits in its document's normal folder and normal ownership
// rules apply. Nothing the client sends can point it elsewhere.
function docFileKey(orgId, spaceId, importId, job, file) {
  const name = `file${path.extname(fileSvc.safeName(file.name)).slice(0, 16)}`;
  if (file.role === "inline") return jobs().chunkFileKey(file, spaceId, importId, 0);
  const planned = typeof file.doc === "string" && Object.hasOwn(job.docPlan, file.doc) ? job.docPlan[file.doc] : null;
  if (!planned) throw fail("ITK_INVALID", 400, "files: unknown document");
  const dir = fileSvc.docFilePrefix(orgId, spaceId, planned.id);
  return file.comment ? `${dir}comments/${stableId(importId, "c", file.comment)}/${file.id}/${name}` : `${dir}${file.id}/${name}`;
}

async function maxFileBytesOf(spaceId) {
  return fileSvc.resolveMaxFileSize(spaceId === ORG_SPACE ? null : await svc.getProject(spaceId));
}

// Called from the shared prepare step once it has confirmed this chunk's turn.
async function prepareDocFiles(req, row, job, n, files) {
  const orgId = req.activeOrgId;
  const maxBytes = await maxFileBytesOf(row.projectId);
  const { cleanFileName } = require("./itkFormat");
  const accepted = [];
  for (const raw of files) {
    const id = typeof raw?.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : null;
    if (!id || !Number.isSafeInteger(raw.size) || raw.size < 0) throw fail("ITK_INVALID", 400, "files: invalid entry");
    const name = cleanFileName(raw.name, "files.name");
    if (raw.size > maxBytes) continue;
    const inline = raw.role === "inline";
    const contentType = inline ? fileSvc.imageUploadContentType(name, raw.contentType) : fileSvc.uploadContentType(name, raw.contentType);
    const s3Key = docFileKey(orgId, row.projectId, row.importId, job, { id, name, role: inline ? "inline" : "attachment", doc: raw.doc, comment: raw.comment });
    accepted.push({ id, s3Key, contentType, size: raw.size });
  }
  return accepted;
}

// ── Import: one chunk ───────────────────────────────────────────────────────────────────────────

const MAX_TAG = 2000;
const MAX_LINK_TEXT = 4000;
const MAX_URL = 4096;

// Doc links in a body. Inside the file they point at the new document; anything else becomes its
// text. A scan rather than regular expressions, because a crafted body could otherwise make one
// search run on from every opening it contains.
function rewriteDocLinks(html, { resolve, orgSlug, spaceId, check = () => {} }) {
  const target = (url) => {
    const m = /\/docs\/(?:[^/"'#?\s)]+\/)?([A-Za-z0-9][A-Za-z0-9-]*)(?:[#?][^"'\s)]*)?$/.exec(url);
    return m ? resolve(m[1]) : null;
  };
  const href = (planned) => `/${orgSlug}/docs/${spaceId}/${planned.id}`;

  const text = String(html || "");
  const opening = /<a\b/gi;
  const closing = /<\/a\s*>/gi;
  let out = "";
  let last = 0;
  let gt = -1;
  let close = null;
  for (let m = opening.exec(text); m; m = opening.exec(text)) {
    if (gt < m.index) gt = text.indexOf(">", m.index);
    if (gt < 0) break;
    if (gt - m.index > MAX_TAG) continue;
    const tag = text.slice(m.index, gt + 1);
    const attr = /\bhref=(["'])([^"']*)\1/i.exec(tag);
    if (!attr || attr[2].length > MAX_URL || !attr[2].includes("/docs/")) continue;
    if (!close || close.index < gt) { closing.lastIndex = gt; close = closing.exec(text); }
    if (!close) break;
    if (close.index - gt > MAX_LINK_TEXT) continue;
    const planned = target(attr[2]);
    const inner = text.slice(gt + 1, close.index);
    out += text.slice(last, m.index) + (planned ? `${tag.replace(attr[2], href(planned))}${inner}${close[0]}` : inner);
    last = close.index + close[0].length;
    opening.lastIndex = last;
  }
  const anchors = out + text.slice(last);
  check();

  let md = "";
  let done = 0;
  let paren = -1;
  for (let at = anchors.indexOf("](", 0); at >= 0; at = anchors.indexOf("](", at + 2)) {
    if (paren < at) paren = anchors.indexOf(")", at);
    if (paren < 0) break;
    if (at < done || paren - at > MAX_URL) continue;
    const url = anchors.slice(at + 2, paren);
    if (!url.includes("/docs/") || /\s/.test(url)) continue;
    const from = Math.max(done, at - 500);
    const open = anchors.slice(from, at).lastIndexOf("[");
    if (open < 0) continue;
    const start = from + open;
    const planned = target(url);
    const inner = anchors.slice(start + 1, at);
    md += anchors.slice(done, start) + (planned ? `[${inner}](${href(planned)})` : inner);
    done = paren + 1;
  }
  check();
  return (md + anchors.slice(done)).replace(/\sdata-doc-id="([A-Za-z0-9-]{1,200})"/g, (_m, id) => {
    const planned = resolve(id);
    return planned ? ` data-doc-id="${planned.id}"` : "";
  });
}

// The access rule of the requests themselves (roleMiddleware and orgContext.expandTeamAccess), for a
// person who is not the one making this request.
// `archived`: the members an org import brought in archived, who wrote these documents at the source.
function authorPolicy(users, space, archived = []) {
  const archivedOk = new Set(Array.isArray(archived) ? archived : []);
  const byId = new Map(users.filter((u) => !u.withdrawn || archivedOk.has(u.userId)).map((u) => [u.userId, u]));
  return (userId) => {
    const u = userId ? byId.get(userId) : null;
    if (!u) return false;
    if (space.kind === "org") return true;
    if (u.userRole === "master" || u.platformRole === "platform_admin" || u.allProjects === true) return true;
    if (Array.isArray(u.projectIds) && u.projectIds.includes(space.id)) return true;
    return !space.project.teamId || (!!u.teamId && u.teamId === space.project.teamId);
  };
}

async function runDocChunk(req, row, job, n, body, { attempt }, assertInTime) {
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const importId = row.importId;
  const spaceId = row.projectId;
  if (hashDocChunk(body) !== job.docHashes[n - 1]) throw fail("ITK_CHUNK_MISMATCH", 400);
  const docIndex = new Map(job.docIndex.map((e) => [e.ref, e]));
  const parsed = parseDocChunk(body, { seq: n, personRefs: new Set(job.people.map((p) => p.ref)), docIndex });
  if (row.commentCount + parsed.comments.length > DOCS_LIMITS.COMMENTS_TOTAL) throw fail("ITK_TOO_LARGE", 413, `more than ${DOCS_LIMITS.COMMENTS_TOTAL} comments`);
  if (row.versionCount + parsed.versions.length > DOCS_LIMITS.VERSIONS_TOTAL) throw fail("ITK_TOO_LARGE", 413, `more than ${DOCS_LIMITS.VERSIONS_TOTAL} versions`);
  const space = await spaceOf(req, spaceId);
  if (space.isPublic) throw fail("ITK_TARGET_PUBLIC", 409);

  const members = await base().activeMembers(orgId, job.archivedMembers);
  const map = base().validateMapping(job.mapping, { people: job.people, manifest: { exportedBy: null } }, members, { status: [], type: [], priority: [], resolution: [], fieldDefs: [] }, meId);
  const importerName = base().actorName(req);
  const orgLang = await svc.resolveOrgLang(orgId);

  // Which document or comment each file was attached to, as this chunk says.
  const owners = new Map();
  for (const d of parsed.docs) for (const f of d.attachments) owners.set(f, { doc: d.ref });
  for (const c of parsed.comments) for (const f of c.attachments) owners.set(f, { doc: c.doc, comment: c.ref });
  const partition = base().partitionFiles(parsed.files, space.project);
  let files = partition.accepted.filter((f) => f.role === "inline" || owners.has(f.id));
  for (const f of files) if (f.role === "inline" && !base().fileIsAllowedInline(f)) throw fail("ITK_INVALID", 400, `inline image type not allowed: ${f.name}`);
  const keys = new Map(files.map((f) => [f.id, docFileKey(orgId, spaceId, importId, job, { ...f, ...owners.get(f.id) })]));
  const stats = await base().statAll([...keys.values()]);
  const missing = files.find((f) => !stats.get(keys.get(f.id)));
  if (missing) throw fail("ITK_FILE_MISSING", 400, missing.name);
  const maxBytes = await maxFileBytesOf(spaceId);
  const oversize = files.find((f) => stats.get(keys.get(f.id)).size > maxBytes);
  if (oversize) throw fail("ITK_FILE_TOO_LARGE", 413, oversize.name);
  const wrongSize = files.find((f) => stats.get(keys.get(f.id)).size !== f.size);
  if (wrongSize) throw fail("ITK_FILE_MISSING", 400, wrongSize.name);
  const notImages = new Set();
  for (const f of files.filter((x) => x.role === "inline" || fileSvc.isInlineImageName(x.name))) {
    try {
      await fileSvc.assertStoredImage(keys.get(f.id));
    } catch (e) {
      if (e?.errorCode !== "IMAGE_CONTENT_MISMATCH") throw e;
      notImages.add(f.id);
    }
  }
  if (notImages.size) files = files.filter((f) => !notImages.has(f.id));

  const fileById = new Map(files.map((f) => [f.id, f]));
  const builder = base().createIssueBuilder({
    people: job.people, map, mode: job.personalData, orgLang, meId, importerName, files: [], inlineFiles: files.filter((f) => f.role === "inline"), keys, stats: new Map(), options: { status: [], type: [], priority: [], resolution: [], fieldDefs: [], statusOpts: [] },
    importId, exportId: job.exportId, sourceOrg: job.sourceOrg, fingerprint: job.fingerprint,
  });
  const { scrub, originalOf, importedSuffix, memberName } = builder;
  const inlineByUrl = new Map(files.filter((f) => f.role === "inline").map((f) => [f.originalUrl, fileSvc.editorImagePublicUrl(keys.get(f.id))]));

  const org = await require("./orgService").getOrgById(orgId).catch(() => null);
  const canAuthor = authorPolicy(await authSvc.getAllUsers(orgId), space, job.archivedMembers);
  const plan = job.docPlan;
  const byNewCode = new Map(Object.values(plan).map((p) => [p.code, p]));
  const resolve = (idOrCode) => plan[base().stableRef("d", idOrCode)] || byNewCode.get(job.docCodeMap[idOrCode]) || null;
  const codeMap = new Map([...Object.entries(job.docCodeMap), ...Object.entries(job.issueCodeMap || {})]);
  const rewriteBody = (html) => {
    const links = base().rewriteImages(base().rewriteMentions(html, codeMap), inlineByUrl);
    assertInTime();
    return scrub(rewriteDocLinks(links, { resolve, orgSlug: org?.slug || "", spaceId, check: assertInTime }));
  };
  // Rewriting can lengthen a body past what one stored item may hold. Named here, or the store's own
  // refusal comes back on every retry with nothing to say which document it was.
  const assertFits = (record, title) => {
    if (Buffer.byteLength(JSON.stringify(record), "utf8") > MAX_ITEM_BYTES) throw fail("ITK_DOC_TOO_LARGE", 413, String(title).slice(0, 100));
  };
  const importedAt = job.importedAt;

  const attachmentRecords = (fileIds, ownerId) => fileIds.flatMap((id) => {
    const f = fileById.get(id);
    return f ? [{ id: stableId(importId, ownerId, id), fileName: scrub(f.name), fileSize: stats.get(keys.get(id)).size, contentType: fileSvc.uploadContentType(f.name, f.contentType), s3Key: keys.get(id), uploadedBy: importerName, uploadedAt: importedAt }] : [];
  });
  const person = (r) => {
    const mapped = r ? map.users.get(r) : "";
    const original = r ? originalOf(r, mapped) : null;
    return { userId: mapped || "", name: mapped ? memberName(mapped) : (original?.name ? `${original.name} (${importedSuffix})` : importerName), original };
  };
  // Someone who could not create in this space does not become the author of anything in it.
  const authorOf = (r) => {
    const p = person(r);
    if (!p.userId || p.userId === meId || canAuthor(p.userId)) return p;
    return { userId: "", name: `${p.original?.name || importerName} (${importedSuffix})`, original: p.original };
  };

  // A planned code can be taken by a document someone created meanwhile. Moving on must also avoid
  // the codes this job still has to use in later chunks.
  const tree = await docRepo().listTree(orgId, spaceId);
  const inUse = new Set(tree.map((d) => String(d.code).toUpperCase()));
  const existingIds = new Set(tree.map((d) => d.id));
  const reserved = new Set(Object.values(plan).map((p) => p.code.toUpperCase()));
  let spare = Math.max(0, ...Object.values(plan).map((p) => Number(/-(\d+)$/.exec(p.code)[1])));
  const codeFor = (planned) => {
    let code = planned.code;
    if (inUse.has(code.toUpperCase())) {
      const prefix = code.slice(0, code.lastIndexOf("-"));
      do { code = `${prefix}-${++spare}`; } while (inUse.has(code.toUpperCase()) || reserved.has(code.toUpperCase()));
    }
    inUse.add(code.toUpperCase());
    return code;
  };

  for (const d of parsed.docs) {
    assertInTime();
    const planned = plan[d.ref];
    if (existingIds.has(planned.id)) continue;
    const author = authorOf(d.createdBy);
    const updater = d.updatedBy ? authorOf(d.updatedBy) : author;
    const vis = job.docVisibility[d.visibility];
    const bodyHtml = rewriteBody(d.bodyHtml);
    const reactions = d.reactions.filter((r) => map.users.get(r.person));
    const links = docSvc.extractDocLinks(bodyHtml);
    const parentId = d.parentRef ? plan[d.parentRef].id : null;
    const record = {
      id: planned.id, code: codeFor(planned), spaceId, orgId, title: scrub(d.title), summary: scrub(d.summary), bodyHtml, bodyFormat: d.bodyFormat,
      parentId, order: d.parentRef ? d.order : job.rootOrderBase + d.order,
      visibility: vis.mode, teamIds: vis.teamIds, teamId: null, tags: docSvc.normTags(d.tags.map((x) => scrub(x))), links,
      attachments: attachmentRecords(d.attachments, planned.id), likeCount: reactions.filter((r) => r.value === "like").length, dislikeCount: reactions.filter((r) => r.value === "dislike").length,
      createdBy: author.userId || meId, createdByName: author.name, createdAt: d.createdAt || importedAt,
      updatedBy: updater.userId || meId, updatedByName: updater.name, updatedAt: d.updatedAt || importedAt,
      importedFrom: { importId, exportId: job.exportId, sourceOrg: job.sourceOrg, importRef: d.ref, sourceCode: scrub(d.code), author: author.original, importedAt },
    };
    assertFits(record, d.title);
    await docRepo().create(orgId, spaceId, record);
    await docRepo().replaceLinks(orgId, spaceId, planned.id, links);
    for (const r of reactions) await docRepo().putReaction(orgId, spaceId, planned.id, { userId: map.users.get(r.person), value: r.value, ts: importedAt });
  }

  const seenVersions = new Map();
  for (const v of parsed.versions) {
    assertInTime();
    const docId = plan[v.doc].id;
    // A repeat skips what it wrote, so a chunk of slow bodies still gets further each time.
    if (attempt > 1) {
      if (!seenVersions.has(docId)) seenVersions.set(docId, new Set((await docRepo().listVersions(orgId, spaceId, docId)).map((x) => x.ts)));
      if (seenVersions.get(docId).has(v.ts)) continue;
    }
    const updater = authorOf(v.updatedBy);
    const version = { ts: v.ts, title: scrub(v.title), bodyHtml: rewriteBody(v.bodyHtml), bodyFormat: v.bodyFormat, updatedBy: updater.userId || null, updatedByName: updater.name, ...(updater.userId ? { importedMarker: true } : {}) };
    assertFits(version, v.title);
    await docRepo().putVersion(orgId, spaceId, docId, version);
  }

  const seenComments = new Map();
  for (const c of parsed.comments) {
    assertInTime();
    const docId = plan[c.doc].id;
    const commentId = stableId(importId, "c", c.ref);
    // Only a repeated chunk can find its own comments already there.
    if (attempt > 1) {
      if (!seenComments.has(docId)) seenComments.set(docId, new Set((await docRepo().listComments(orgId, spaceId, docId)).map((x) => x.id)));
      if (seenComments.get(docId).has(commentId)) continue;
    }
    const author = person(c.author);
    await docRepo().addComment(orgId, spaceId, docId, {
      id: commentId, ts: c.ts || importedAt, authorId: author.userId || null, authorName: author.name,
      body: scrub(base().rewriteImages(base().rewriteMentions(c.body, codeMap), inlineByUrl)).slice(0, DOCS_LIMITS.COMMENT),
      attachments: attachmentRecords(c.attachments, commentId),
      // The name alone cannot say this came from a file once it is a member's name.
      ...(author.userId ? { importedMarker: true } : {}),
    });
  }

  const allText = [...parsed.docs.map((d) => d.bodyHtml), ...parsed.versions.map((v) => v.bodyHtml), ...parsed.comments.map((c) => c.body)].join("\n");
  const usedKeys = new Set(files.filter((f) => (f.role === "inline" ? allText.includes(f.originalUrl) : owners.has(f.id))).map((f) => keys.get(f.id)));
  const prior = await repo().getChunk(orgId, importId, job.chunks + n);
  return { created: parsed.docs.length, comments: parsed.comments.length, versions: parsed.versions.length, unusedKeys: (prior?.preparedKeys || []).filter((k) => !usedKeys.has(k)) };
}

// ── Import: undo ────────────────────────────────────────────────────────────────────────────────

// Deletes this job's documents and nothing else. A page someone added under one of them moves up.
async function removeOwnDocs(orgId, row, inTime) {
  const { importId, projectId: spaceId } = row;
  let cursor = null;
  do {
    const { items, nextCursor } = await docRepo().listPage(orgId, spaceId, { limit: SCAN_PAGE, cursor });
    for (const d of items) {
      if (!inTime()) return false;
      if (d.importedFrom?.importId === importId) {
        // Files first: once the document is gone, nothing would lead back to them.
        if (!(await fileSvc.deletePrefixOneByOne(fileSvc.docFilePrefix(orgId, spaceId, d.id), { until: Date.now() + 5000 }))) return false;
        await docRepo().delete(orgId, spaceId, d.id);
      } else if (d.parentId) {
        const parent = await docRepo().getById(orgId, spaceId, d.parentId);
        if (!parent || parent.importedFrom?.importId === importId) await docRepo().update(orgId, spaceId, d.id, { parentId: null });
      }
    }
    cursor = nextCursor;
  } while (cursor);
  return true;
}

// Uploads handed out for chunks that never ran: their documents do not exist to be listed.
async function removePreparedFiles(orgId, row, chunkCount, firstChunk, inTime) {
  for (let n = firstChunk; n <= chunkCount; n++) {
    if (!inTime()) return n;
    const chunk = await repo().getChunk(orgId, row.importId, n);
    if (chunk?.preparedKeys?.length) await fileSvc.deleteKeysOneByOne(chunk.preparedKeys);
  }
  return null;
}

module.exports = { exportDocsPage, docsContext, beginDocsImport, prepareDocFiles, runDocChunk, removeOwnDocs, removePreparedFiles, rewriteDocLinks, planDocs, resolveVisibility, inlineStem };
