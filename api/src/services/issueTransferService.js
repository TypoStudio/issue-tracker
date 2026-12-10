// IST-89-1: export one issue to the `.itk` format and import it elsewhere.
//
// Export hands the browser the JSON documents plus short-lived download URLs; the browser fetches the
// files and builds the zip. Import is the reverse in three calls:
//
//   context  answers what the browser cannot know from the file alone: this project's options and
//            whether this export was imported before. Takes the project and the export id only
//   preview  sent when the person confirms: validates the payload, issues the import token
//   prepare  returns presigned PUT URLs for the bundled files
//   commit   validates again, verifies the uploads, then writes the issue tree
//
// Keeping the zip out of the API is what makes this fit Lambda (6 MB bodies, ~29 s), and the same
// code path serves a server and the Standalone app in either direction.
//
// The import token holds no secrets and no file list. It binds the three calls to one user, org,
// project and exact payload, and the storage keys are derived from it again at commit, so nothing a
// client sends can point the import at someone else's object. itkImportRepo makes it single-use.

const crypto = require("crypto");
const path = require("path");
const jwt = require("jsonwebtoken");
const svc = require("./issueManagerService");
const authSvc = require("./authService");
const fileSvc = require("./fileService");
const linkSvc = require("./issueLinkService");
const visSvc = require("./issueVisibility");
const customFieldSvc = require("./customFieldService");
const { t } = require("../i18n");
const { decodeEscapedHtml } = require("../utils/decodeEscapedHtml");
const { getUserScope } = require("../middleware/roleMiddleware");
const { getRepos } = require("../repositories");
const auditSvc = require("./auditService");
const { FORMAT, FORMAT_VERSION, LIMITS, PROJECT_LIMITS, PRIORITIES, PERSONAL_DATA_MODES, LINK_RELATIONS, parseItkPayload, cleanFileName, isStrictDate, isEmail, isOptionKey, isFieldKey, isContentType, stripControl } = require("./itkFormat");

const uuid = () => crypto.randomUUID();
const TOKEN_TYPE = "itk-import";
const TOKEN_TTL = "2h";
// Counted from request entry. What is left of Lambda's ~29 s is the rollback's: undoing a tree costs
// about as much as writing it.
const COMMIT_DEADLINE_MS = 15000;
// Outlives the token (2h), so nothing can still commit an import by the time it is swept.
const IMPORT_EXPIRY_MS = 3 * 60 * 60 * 1000;
// A row still committing or sweeping this long after its last change has no live request behind it:
// the token behind it expired hours ago.
const SWEEP_STALE_MS = 6 * 60 * 60 * 1000;
const SWEEP_LIMIT = 10;
// Only has to outlast the commit. After it, the issues themselves are what say "already imported".
const EXPORT_LOCK_MS = 15 * 60 * 1000;
// Time to upload the batch at a slow but usable speed, so a URL does not stay good long after commit.
const UPLOAD_URL_BASE_SEC = 120;
const UPLOAD_URL_BYTES_PER_SEC = 128 * 1024;
const UPLOAD_URL_MAX_SEC = 1800;
const importRepo = () => getRepos().itkImportRepo;
const STAT_CONCURRENCY = 16;

// Used only when an org has no configured options, so a stock file does not look entirely unknown.
const DEFAULT_STATUSES = ["triage", "backlog", "planned", "in_progress", "review", "done", "blocked"];
const DEFAULT_TYPES = ["bug", "feature", "task", "improvement", "research", "subtask", "question", "epic"];

const MENTION_RE = /\[\[([A-Z][A-Z0-9]*-\d+(?:-\d+)?)\]\]/g;
// Editor images are stored by URL inside the HTML. Only our own key shape is followed, and that
// prefix is public-read, so a crafted description cannot reach anything private through it.
const EDITOR_IMAGE_RE = /https?:\/\/[^\s"'<>)]+?\/upload\/editor-images\/([0-9a-f-]{32,36})\/([^\s"'<>)?#]+)/gi;

function fail(errorCode, statusCode, detail) {
  return Object.assign(new Error(errorCode), { statusCode, errorCode, detail });
}

function actorId(req) {
  return req.user?.sub || req.currentUser?.userId || req.currentUser?.UserID || "";
}

function actorName(req) {
  return req.currentUser?.name || req.user?.name || "";
}

function tokenKey() {
  // Derived, so an import token can never verify as a session JWT, nor the other way round.
  return crypto.createHmac("sha256", process.env.JWT_SECRET).update("itk-import-token-v1").digest();
}

function signToken(claims) {
  return jwt.sign({ typ: TOKEN_TYPE, ...claims }, tokenKey(), { expiresIn: TOKEN_TTL, algorithm: "HS256" });
}

function verifyToken(token, req, projectId) {
  let claims;
  try {
    claims = jwt.verify(String(token || ""), tokenKey(), { algorithms: ["HS256"] });
  } catch {
    throw fail("ITK_TOKEN_INVALID", 400);
  }
  if (claims.typ !== TOKEN_TYPE || claims.orgId !== req.activeOrgId || claims.userId !== actorId(req) || claims.projectId !== projectId) {
    throw fail("ITK_TOKEN_INVALID", 400);
  }
  return claims;
}

function isCrm(project) {
  return project?.template === "crm";
}

async function loadTargetProject(req, projectId) {
  const project = await svc.getProject(projectId);
  if (!project) throw fail("ITK_PROJECT_NOT_FOUND", 404);
  if (project.archived === true) throw fail("ITK_PROJECT_ARCHIVED", 400);
  // CRM tickets need a customer account and contact data, which arrive with the CRM stage.
  if (isCrm(project)) throw fail("ITK_CRM_UNSUPPORTED", 400);
  return project;
}

// Same comment-visibility rule as reading an issue: a token running as an agent or a job.
function isAgentActor(req) {
  return req.actor?.type === "agent" || req.actor?.type === "agent_job";
}

// The stored type of an inline image, or null if it may not be one. Decided the way any editor
// image's is, since these land on the same public-read path.
function inlineTypeOf(name, declared) {
  try { return fileSvc.imageUploadContentType(name, declared); } catch { return null; }
}

function zipEntryName(name) {
  return String(name || "file").replace(/[^\w.-]+/g, "_").replace(/^\.+/, "_").slice(-100) || "file";
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────

// The part of an export that turns stored issues into file records. A project export serialises in
// pages over separate requests, so its references are derived from the record instead of counted.
const stableRef = (kind, value) => `${kind}_${crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 24)}`;

async function createExportContext(req, { projectId, include, viewer, confidential, stableRefs = false }) {
  const orgId = req.activeOrgId;
  const warnings = [];
  const trimmed = (where) => warnings.push({ kind: "trimmed", name: where });
  const clip = (v, max, where) => {
    const s = stripControl(v);
    if (s.length <= max) return s;
    trimmed(where);
    return s.slice(0, max);
  };
  const optionKey = (v, where) => {
    if (v === undefined || v === null || v === "") return "";
    if (isOptionKey(v)) return v;
    trimmed(where);
    return "";
  };

  const members = new Map((await authSvc.getAllUsers(orgId)).map((u) => [u.userId, u]));
  const people = [];
  const personRefs = new Map();
  let peopleFull = false;
  const addPerson = (id, fallbackName, fallbackEmail) => {
    const dedupeKey = id || `name:${fallbackName || ""}|${fallbackEmail || ""}`;
    if (personRefs.has(dedupeKey)) return personRefs.get(dedupeKey);
    if (!id && !fallbackName && !fallbackEmail) return null;
    if (people.length >= (stableRefs ? PROJECT_LIMITS.PEOPLE : LIMITS.PEOPLE)) {
      if (!peopleFull) trimmed("people");
      peopleFull = true;
      return null;
    }
    const ref = stableRefs ? stableRef("p", dedupeKey) : `p${people.length + 1}`;
    const user = id ? members.get(id) : null;
    people.push({
      ref,
      name: stripControl(user?.name || fallbackName).slice(0, LIMITS.SHORT_TEXT),
      email: [user?.email, fallbackEmail, id].find(isEmail) || "",
    });
    personRefs.set(dedupeKey, ref);
    return ref;
  };
  const exportedBy = addPerson(actorId(req), actorName(req));
  const personRefsOf = (ids) => [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id).map((id) => addPerson(id)).filter(Boolean))].slice(0, LIMITS.PEOPLE);

  const files = [];
  const fileUrls = {};
  let fileFloor = 0;
  const importRows = new Map();
  const importOf = (id) => {
    if (!importRows.has(id)) importRows.set(id, importRepo().get(orgId, id).catch(() => null));
    return importRows.get(id);
  };
  const fileName = (v) => {
    const name = stripControl(v).replace(/[/\\]/g, "_").trim().slice(0, LIMITS.SHORT_TEXT);
    return !name || name === "." || name === ".." ? "file" : name;
  };
  // Stored types often carry parameters ("text/plain; charset=utf-8"); the format holds the bare type.
  const bareType = (v) => {
    const type = String(v || "").split(";")[0].trim();
    return type.length <= LIMITS.SHORT_TEXT && isContentType(type) ? type : "application/octet-stream";
  };
  const attachmentsOf = async (list, issue) => {
    const out = [];
    for (const att of Array.isArray(list) ? list : []) {
      const name = fileName(att?.fileName);
      if (!(await fileSvc.isIssueFile(att?.s3Key, { projectId, issueId: issue.id, lookup: importOf }))) {
        warnings.push({ kind: "attachment_skipped", name });
        continue;
      }
      if (out.length >= LIMITS.FILES_PER_OWNER || files.length - fileFloor >= LIMITS.FILES) {
        warnings.push({ kind: "attachment_skipped", name });
        continue;
      }
      const id = stableRefs ? stableRef("f", att.s3Key) : `f${files.length + 1}`;
      files.push({
        id, path: `files/${id}/${zipEntryName(name)}`, name,
        size: Number.isSafeInteger(Math.trunc(Number(att.fileSize))) ? Math.max(0, Math.trunc(Number(att.fileSize))) : 0,
        contentType: bareType(att.contentType), role: "attachment",
      });
      fileUrls[id] = await fileSvc.generateDownloadUrl(att.s3Key, name);
      out.push({ file: id });
    }
    return out;
  };

  // Titles of linked issues outside the file are only exported if this person could open them.
  const scope = getUserScope(req);
  const reachable = scope.unrestricted ? null : new Set(req.currentUser?.projectIds || []);
  const canSeeLinkTarget = async (l) => {
    if (!l.targetProjectId || !l.targetIssueId) return false;
    if (reachable && !reachable.has(l.targetProjectId)) return false;
    if (viewer.isManager) return true;
    const target = await svc.getIssue(l.targetProjectId, l.targetIssueId).catch(() => null);
    return !!target && visSvc.canView(target, viewer, confidential);
  };

  // Records imported earlier keep the original person, or re-exporting would stack the suffix.
  const reporterOf = (i) => i.reporterId ? addPerson(i.reporterId) : addPerson(null, i.importedFrom?.reporter?.name, i.importedFrom?.reporter?.email);
  const inlineByUrl = new Map();
  const collectInline = async (html) => {
    if (!include.attachments || !html) return;
    for (const m of String(html).matchAll(EDITOR_IMAGE_RE)) {
      const url = m[0];
      if (inlineByUrl.has(url)) continue;
      let name;
      try { name = decodeURIComponent(m[2]); } catch { continue; }
      const contentType = inlineTypeOf(name);
      if (!contentType || name.includes("/") || name.includes("..") || url.length > LIMITS.URL || files.length - fileFloor >= LIMITS.FILES) continue;
      const id = stableRefs ? stableRef("f", url) : `f${files.length + 1}`;
      inlineByUrl.set(url, id);
      files.push({ id, path: `files/${id}/${zipEntryName(name)}`, name: fileName(name), size: 0, contentType, role: "inline", originalUrl: url });
      fileUrls[id] = await fileSvc.generateDownloadUrl(`upload/editor-images/${m[1]}/${name}`, name);
    }
  };

  const cleanFields = (values, where) => {
    const out = {};
    if (!values || typeof values !== "object" || Array.isArray(values)) return out;
    for (const [k, v] of Object.entries(values).slice(0, LIMITS.CUSTOM_FIELDS)) {
      if (!isFieldKey(k)) { trimmed(`${where}: ${stripControl(k).slice(0, 40)}`); continue; }
      if (typeof v === "string") out[k] = clip(v, LIMITS.NOTE, `${where}: ${k}`);
      else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
      else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v.slice(0, LIMITS.TAGS).map((x) => clip(x, LIMITS.SHORT_TEXT, `${where}: ${k}`));
      else if (v !== null && v !== undefined) trimmed(`${where}: ${k}`);
    }
    return out;
  };

  // A single-issue file has one budget. A project's limits apply to the whole file, and the browser
  // groups issues into chunks, so nothing is cut here to make a page fit.
  let commentBudget = stableRefs ? Infinity : LIMITS.COMMENTS_TOTAL;
  let linkBudget = stableRefs ? Infinity : LIMITS.LINKS_TOTAL;

  const serialize = async (i, refOfIssue, rootId) => {
    if (stableRefs) fileFloor = files.length;
    const label = String(i.code || i.id);
    const comments = [];
    if (include.comments) {
      let visible = (Array.isArray(i.comments) ? i.comments : []).filter((c) => c && (!isAgentActor(req) || c.agentVisible !== false));
      const room = Math.min(LIMITS.COMMENTS_PER_ISSUE, commentBudget);
      if (visible.length > room) {
        trimmed(`${label}: comments`);
        visible = room > 0 ? visible.slice(-room) : [];
      }
      commentBudget -= visible.length;
      // By position, because stored ids are not guaranteed present or unique.
      const commentRefs = new Map();
      const byId = new Map();
      visible.forEach((c, n) => {
        if (c.id && !byId.has(c.id)) { byId.set(c.id, c); commentRefs.set(c.id, `c${n + 1}`); }
      });
      for (const [n, c] of visible.entries()) {
        await collectInline(c.content);
        const atts = include.attachments ? await attachmentsOf(c.attachments, i) : [];
        // Threads are one level deep: a reply to a reply hangs off nothing rather than breaking the file.
        const parent = byId.get(c.parentCommentId);
        comments.push({
          ref: `c${n + 1}`,
          parentRef: parent && !parent.parentCommentId ? commentRefs.get(parent.id) : null,
          author: c.userId ? addPerson(c.userId, c.userName) : addPerson(null, c.importedAuthor?.name || c.userName, c.importedAuthor?.email),
          content: clip(c.content, LIMITS.COMMENT, `${label}: comment`), createdAt: c.createdAt || null,
          agentVisible: c.agentVisible !== false,
          mentions: personRefsOf(c.mentions),
          attachments: atts,
        });
      }
    }
    await collectInline(i.description);
    const attachments = include.attachments ? await attachmentsOf(i.attachments, i) : [];

    const links = [];
    for (const l of await linkSvc.listLinks(projectId, i.id)) {
      if (!LINK_RELATIONS.has(l.relation) || links.length >= LIMITS.LINKS_PER_ISSUE || linkBudget <= 0) {
        trimmed(`${label}: links`);
        continue;
      }
      linkBudget--;
      const url = String(l.externalRef?.url || "");
      links.push({
        relation: l.relation,
        targetRef: refOfIssue.get(l.targetIssueId) || null,
        targetCode: clip(l.targetCode, LIMITS.SHORT_TEXT, `${label}: link`),
        targetTitle: l.targetTitle && await canSeeLinkTarget(l) ? clip(l.targetTitle, LIMITS.TITLE, `${label}: link`) : "",
        url: url.length <= LIMITS.URL ? url : "",
        note: clip(l.externalRef?.note, LIMITS.NOTE, `${label}: link`),
      });
    }

    const assigneeIds = Array.isArray(i.assigneeIds) && i.assigneeIds.length ? i.assigneeIds : (i.assigneeId ? [i.assigneeId] : []);
    const tags = (Array.isArray(i.tags) ? i.tags : []).filter((t) => typeof t === "string");
    if (tags.length > LIMITS.TAGS) trimmed(`${label}: tags`);
    const title = clip(i.title, LIMITS.TITLE, `${label}: title`);
    const out = {
      ref: refOfIssue.get(i.id),
      parentRef: i.id === rootId || !refOfIssue.has(i.parentId) ? null : refOfIssue.get(i.parentId),
      sourceId: stripControl(i.id).slice(0, LIMITS.SHORT_TEXT), code: clip(i.code, LIMITS.SHORT_TEXT, `${label}: code`),
      title: title.trim() ? title : label.slice(0, LIMITS.TITLE),
      description: clip(i.description, LIMITS.DESCRIPTION, `${label}: description`),
      type: optionKey(i.type, `${label}: type`), status: optionKey(i.status, `${label}: status`),
      priority: optionKey(i.priority, `${label}: priority`), resolution: optionKey(i.resolution, `${label}: resolution`),
      tags: tags.slice(0, LIMITS.TAGS).map((t) => clip(t, LIMITS.SHORT_TEXT, `${label}: tags`)),
      startDate: isStrictDate(i.startDate) ? i.startDate : "", endDate: isStrictDate(i.endDate) ? i.endDate : "",
      workMinutes: Number.isFinite(i.workMinutes) ? i.workMinutes : null,
      customFields: cleanFields(i.customFields, `${label}: custom field`),
      reporter: reporterOf(i),
      assignees: personRefsOf(assigneeIds),
      watchers: personRefsOf(i.watcherIds),
      createdAt: i.createdAt || null,
      attachments, comments, links,
    };

    // An issue is limited as a whole too: the oldest comments go first, then the end of the body, then
    // links, then custom fields. Each step only takes what is still over.
    const bytesOf = (v) => Buffer.byteLength(JSON.stringify(v), "utf8");
    let size = bytesOf(out);
    if (size > LIMITS.ISSUE_BYTES) {
      trimmed(`${label}: size`);
      while (size > LIMITS.ISSUE_BYTES && out.comments.length) size -= bytesOf(out.comments.shift()) + 1;
      if (size > LIMITS.ISSUE_BYTES) {
        const cut = Math.min(out.description.length, size - LIMITS.ISSUE_BYTES);
        out.description = out.description.slice(0, out.description.length - cut);
        size = bytesOf(out);
      }
      if (size > LIMITS.ISSUE_BYTES && out.links.length) {
        trimmed(`${label}: links`);
        while (size > LIMITS.ISSUE_BYTES && out.links.length) size -= bytesOf(out.links.pop()) + 1;
      }
      if (size > LIMITS.ISSUE_BYTES) {
        trimmed(`${label}: custom fields`);
        for (const k of Object.keys(out.customFields).reverse()) {
          if (size <= LIMITS.ISSUE_BYTES) break;
          size -= bytesOf({ [k]: out.customFields[k] }) - 2;
          delete out.customFields[k];
        }
      }
      const kept = new Set(out.comments.map((c) => c.ref));
      for (const c of out.comments) if (c.parentRef && !kept.has(c.parentRef)) c.parentRef = null;
    }
    return out;
  };

  return { warnings, trimmed, clip, people, files, fileUrls, exportedBy, serialize, addPerson, collectInline, fileName, bareType, startRecord: () => { fileFloor = files.length; }, bytesOf: (v) => Buffer.byteLength(JSON.stringify(v), "utf8") };
}

// An existing issue can always be exported. Anything the format cannot carry (old records, odd values
// from other clients) is cut down to fit and reported in `warnings`, never a refusal.
async function buildIssueExport(req, projectId, issueId, include) {
  const orgId = req.activeOrgId;
  const project = await svc.getProject(projectId);
  if (!project) throw fail("ITK_PROJECT_NOT_FOUND", 404);
  if (isCrm(project)) throw fail("ITK_CRM_UNSUPPORTED", 400);
  const root = await svc.getIssue(projectId, issueId);
  if (!root) throw fail("ITK_ISSUE_NOT_FOUND", 404);

  // The same visibility rule as reading the issue: a confidential issue is exported by those who
  // could open it, and sub-issues are filtered one by one.
  const viewer = await visSvc.buildViewer(req);
  const confidential = viewer.isManager ? null : await svc.confidentialProjectIdSet(orgId);
  const canSee = (i) => viewer.isManager || visSvc.canView(i, viewer, confidential);
  if (!canSee(root)) throw fail("ITK_ISSUE_NOT_FOUND", 404);

  const ctx = await createExportContext(req, { projectId, include, viewer, confidential });
  const { trimmed, people, files, fileUrls, exportedBy } = ctx;

  let issues = [root];
  if (include.subIssues && !root.parentId) {
    const all = await svc.getIssuesByProject(projectId);
    issues.push(...all.filter((i) => i.parentId === root.id && canSee(i)));
  }
  if (issues.length > LIMITS.ISSUES) {
    trimmed(`${root.code}: sub-issues`);
    issues = issues.slice(0, LIMITS.ISSUES);
  }

  const refOfIssue = new Map(issues.map((i, n) => [i.id, `i${n + 1}`]));
  const outIssues = [];
  for (const i of issues) outIssues.push(await ctx.serialize(i, refOfIssue, root.id));

  const org = await require("./orgService").getOrgById(orgId).catch(() => null);
  const manifest = {
    format: FORMAT, formatVersion: FORMAT_VERSION, kind: "issue",
    exportId: uuid(), exportedAt: new Date().toISOString(), exportedBy,
    root: refOfIssue.get(root.id),
    source: { orgSlug: stripControl(org?.slug).slice(0, LIMITS.SHORT_TEXT), orgName: stripControl(org?.name).slice(0, LIMITS.SHORT_TEXT) },
    options: include,
    sections: { issues: "data/issues.json", people: "data/people.json" },
    files,
  };
  // A file whose comment or sub-issue was cut has no reason to be in the archive, or to have a URL.
  const pruneFiles = () => {
    const referenced = new Set();
    let text = "";
    for (const i of outIssues) {
      text += i.description;
      i.attachments.forEach((a) => referenced.add(a.file));
      for (const c of i.comments) {
        text += c.content;
        c.attachments.forEach((a) => referenced.add(a.file));
      }
    }
    manifest.files = manifest.files.filter((f) => (f.role === "inline" ? text.includes(f.originalUrl) : referenced.has(f.id)));
    const kept = new Set(manifest.files.map((f) => f.id));
    for (const id of Object.keys(fileUrls)) if (!kept.has(id)) delete fileUrls[id];
  };
  pruneFiles();
  // Too much data in total: sub-issues go from the end, and links to them become plain codes.
  while (outIssues.length > 1 && Buffer.byteLength(JSON.stringify({ manifest, issues: outIssues, people }), "utf8") > LIMITS.PAYLOAD_BYTES) {
    const dropped = outIssues.pop();
    trimmed(`${dropped.code}: omitted`);
    for (const i of outIssues) for (const l of i.links) if (l.targetRef === dropped.ref) l.targetRef = null;
    pruneFiles();
  }
  const body = { manifest, issues: outIssues, people };
  // Held to the importer's own rules, so the file handed out can always be imported.
  parseItkPayload(body);
  return { ...body, fileUrls, warnings: ctx.warnings };
}

// ── Import: shared ──────────────────────────────────────────────────────────────────────────────

async function loadOptions(orgId) {
  const [statusOpts, typeOpts, resolutionOpts, fieldDefs] = await Promise.all([
    svc.getStatusOptions(orgId), svc.getTypeOptions(orgId), svc.getResolutionOptions(orgId).catch(() => []),
    customFieldSvc.listCustomFields(orgId).catch(() => []),
  ]);
  const pick = (opts, fallback) => (opts && opts.length ? opts.map((o) => ({ key: o.key, label: o.label || o.key })) : fallback.map((key) => ({ key, label: key })));
  return {
    status: pick(statusOpts, DEFAULT_STATUSES),
    type: pick(typeOpts, DEFAULT_TYPES),
    priority: PRIORITIES.map((key) => ({ key, label: key })),
    resolution: (resolutionOpts || []).map((o) => ({ key: o.key, label: o.label || o.key })),
    customField: fieldDefs.filter((d) => (d.appliesTo || "issue") === "issue").map((d) => ({ key: d.key, label: d.label || d.key })),
    statusOpts: statusOpts || [],
    fieldDefs: fieldDefs.filter((d) => (d.appliesTo || "issue") === "issue"),
  };
}

function invalidFieldKeys(defs, values) {
  return customFieldSvc.checkValues(defs, values).filter((e) => e.code !== "REQUIRED").map((e) => e.key);
}

// `alsoArchived` is the org import's own list: an org file brings its former members in archived, and
// their work stays theirs. No other import can name an archived member.
async function activeMembers(orgId, alsoArchived = []) {
  const users = await authSvc.getAllUsers(orgId);
  const archivedOk = new Set(Array.isArray(alsoArchived) ? alsoArchived : []);
  return users
    .filter((u) => (!u.withdrawn || archivedOk.has(u.userId)) && !u.disabled && u.actorType === "human")
    .map((u) => ({ userId: u.userId, name: u.name || u.userId, email: (u.email || "").toLowerCase() }));
}

// What the preview suggests: the exporter as the person importing, everyone else by e-mail. Only a
// suggestion, since a file can claim any address: commit applies what the importer confirmed. No
// account is ever created here; an unmatched person simply stays a name on the record.
function suggestMatch(person, manifest, members, meId) {
  if (person.ref === manifest.exportedBy && meId) return { userId: meId, by: "exporter" };
  const email = (person.email || "").toLowerCase();
  const hit = email ? members.find((m) => m.email === email) : null;
  return hit ? { userId: hit.userId, by: "email" } : { userId: "", by: null };
}

function unknownKeys(values, known) {
  const set = new Set(known.map((o) => o.key));
  const counts = new Map();
  for (const v of values) if (v && !set.has(v)) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts].map(([key, count]) => ({ key, count }));
}

// Files over the target project's limit are the one thing an import drops, and it says so in the
// preview: refusing outright would make a file from a larger-limit project impossible to bring in.
function partitionFiles(files, project) {
  const maxBytes = fileSvc.resolveMaxFileSize(project);
  const accepted = [];
  const skipped = [];
  for (const f of files) {
    if (f.size > maxBytes) skipped.push({ fileId: f.id, name: f.name, size: f.size, maxBytes });
    else accepted.push(f);
  }
  return { accepted, skipped };
}

function fileIsAllowedInline(f) {
  return !!inlineTypeOf(f.name, f.contentType);
}

// Keyed on the export id, which the browser can send on its own before any content leaves it.
async function findDuplicates(req, orgId, exportId) {
  const issues = await svc.getAllIssues(orgId);
  const hits = issues.filter((i) => i.importedFrom?.exportId === exportId && !i.parentId);
  if (!hits.length) return [];
  const scope = getUserScope(req);
  const allowed = scope.unrestricted ? null : new Set(req.currentUser?.projectIds || []);
  const viewer = await visSvc.buildViewer(req);
  const confidential = viewer.isManager ? null : await svc.confidentialProjectIdSet(orgId);
  const projects = new Map((await svc.getProjects(orgId)).map((p) => [p.id, p.name]));
  // An issue the importer could not open is reported as existing, and that is all.
  return hits.map((i) => ((!allowed || allowed.has(i.projectId)) && (viewer.isManager || visSvc.canView(i, viewer, confidential))
    ? { code: i.code, projectName: projects.get(i.projectId) || "", importedAt: i.importedFrom.importedAt || null, visible: true }
    : { visible: false }));
}

// ── Import: preview ─────────────────────────────────────────────────────────────────────────────

async function previewImport(req, { projectId, payload: raw }) {
  const payload = parseItkPayload(raw);
  const project = await loadTargetProject(req, projectId);
  const orgId = req.activeOrgId;
  sweepInBackground(orgId);
  const [options, members] = await Promise.all([loadOptions(orgId), activeMembers(orgId)]);
  const meId = actorId(req);

  const { issues, people, manifest } = payload;
  const roles = new Map(people.map((p) => [p.ref, new Set()]));
  const mark = (ref, role) => { if (ref) roles.get(ref).add(role); };
  for (const i of issues) {
    mark(i.reporter, "reporter");
    i.assignees.forEach((a) => mark(a, "assignee"));
    i.watchers.forEach((a) => mark(a, "watcher"));
    for (const c of i.comments) {
      mark(c.author, "commenter");
      c.mentions.forEach((m) => mark(m, "mention"));
    }
  }
  const peopleOut = people.filter((p) => roles.get(p.ref).size).map((p) => {
    const m = suggestMatch(p, manifest, members, meId);
    return { ref: p.ref, name: p.name, email: p.email, matchedUserId: m.userId, matchedBy: m.by, roles: [...roles.get(p.ref)] };
  });

  const { accepted, skipped } = partitionFiles(manifest.files, project);
  const invalidInline = accepted.filter((f) => f.role === "inline" && !fileIsAllowedInline(f));
  if (invalidInline.length) throw fail("ITK_INVALID", 400, `inline image type not allowed: ${invalidInline[0].name}`);

  const fieldKeys = new Set(options.customField.map((o) => o.key));
  const unknownFields = new Map();
  const badFields = new Map();
  for (const i of issues) {
    for (const k of Object.keys(i.customFields)) if (!fieldKeys.has(k)) unknownFields.set(k, (unknownFields.get(k) || 0) + 1);
    for (const k of invalidFieldKeys(options.fieldDefs, i.customFields)) badFields.set(k, (badFields.get(k) || 0) + 1);
  }

  const root = issues.find((i) => i.ref === manifest.root);
  return {
    token: signToken({ importId: uuid(), orgId, projectId, userId: meId, fingerprint: payload.fingerprint }),
    source: {
      orgName: manifest.source.orgName, orgSlug: manifest.source.orgSlug, exportedAt: manifest.exportedAt,
      rootCode: root.code, rootTitle: root.title,
    },
    summary: {
      issues: issues.length,
      subIssues: issues.length - 1,
      comments: issues.reduce((n, i) => n + i.comments.length, 0),
      links: issues.reduce((n, i) => n + i.links.length, 0),
      files: accepted.length,
    },
    people: peopleOut,
    unknown: {
      status: unknownKeys(issues.map((i) => i.status), options.status),
      type: unknownKeys(issues.map((i) => i.type), options.type),
      priority: unknownKeys(issues.map((i) => i.priority), options.priority),
      resolution: unknownKeys(issues.map((i) => i.resolution), options.resolution),
      customField: [...unknownFields].map(([key, count]) => ({ key, count })),
    },
    options: {
      status: options.status, type: options.type, priority: options.priority, resolution: options.resolution,
      customField: options.customField, members: members.map(({ userId, name, email }) => ({ userId, name, email })),
    },
    skippedFiles: skipped,
    invalidCustomFields: [...badFields].map(([key, count]) => ({ key, count })),
    duplicates: await findDuplicates(req, orgId, manifest.exportId),
  };
}

// What the import dialog needs from the server after reading a file locally. No issue content.
async function importContext(req, { projectId, exportId }) {
  const project = await loadTargetProject(req, projectId);
  const orgId = req.activeOrgId;
  sweepInBackground(orgId);
  const options = await loadOptions(orgId);
  const id = typeof exportId === "string" && exportId.length <= LIMITS.SHORT_TEXT ? exportId : "";
  return {
    project: { id: project.id, name: project.name, maxFileBytes: fileSvc.resolveMaxFileSize(project) },
    options: {
      status: options.status, type: options.type, priority: options.priority, resolution: options.resolution,
      customField: options.fieldDefs.map((d) => ({ key: d.key, label: d.label || d.key, type: d.type || "string", required: !!d.required, options: d.options || [] })),
    },
    duplicates: id ? await findDuplicates(req, orgId, id) : [],
  };
}

// ── Import: prepare ─────────────────────────────────────────────────────────────────────────────

function attachmentPrefix(projectId, importId) {
  return `upload/projects/${projectId}/imports/${importId}/`;
}

// The key carries the extension and nothing else of the name, which can hold personal data and
// which the personal-data choice, made after upload, could no longer remove from a key.
function storageKeyFor(file, projectId, importId) {
  const ext = path.extname(fileSvc.safeName(file.name)).slice(0, 16);
  const name = `file${ext}`;
  if (file.role === "inline") {
    // Hashed so the same file in one import always lands on the same key, derivable at commit.
    const id = crypto.createHash("sha256").update(`${importId}:${file.id}`).digest("hex").slice(0, 36);
    return `upload/editor-images/${id}/${name}`;
  }
  return `${attachmentPrefix(projectId, importId)}${file.id}/${name}`;
}

async function prepareUploads(req, { projectId, token, files }) {
  const claims = verifyToken(token, req, projectId);
  const project = await loadTargetProject(req, projectId);
  const orgId = req.activeOrgId;
  sweepInBackground(orgId);
  if (!Array.isArray(files) || files.length > LIMITS.FILES) throw fail("ITK_INVALID", 400, "files: invalid list");
  const maxBytes = fileSvc.resolveMaxFileSize(project);
  const accepted = [];
  for (const raw of files) {
    const id = typeof raw?.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : null;
    if (!id || !Number.isSafeInteger(raw.size) || raw.size < 0) throw fail("ITK_INVALID", 400, "files: invalid entry");
    const name = cleanFileName(raw.name, "files.name");
    if (raw.size > maxBytes) throw fail("ITK_FILE_TOO_LARGE", 413, name);
    const inline = raw.role === "inline";
    const file = { id, name, role: inline ? "inline" : "attachment" };
    // The server picks the type and the signature binds it, as for every other upload.
    const contentType = inline ? fileSvc.imageUploadContentType(name, raw.contentType) : fileSvc.uploadContentType(name, raw.contentType);
    accepted.push({ file, s3Key: storageKeyFor(file, projectId, claims.importId), contentType, inline });
  }

  const now = new Date();
  const open = await importRepo().upsertPrepared(orgId, {
    importId: claims.importId, projectId, userId: actorId(req),
    inlineKeys: accepted.filter((a) => a.inline).map((a) => a.s3Key),
    expiresAt: new Date(now.getTime() + IMPORT_EXPIRY_MS).toISOString(), now: now.toISOString(),
  });
  if (!open) throw fail("ITK_ALREADY_USED", 409);

  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  const expiresIn = Math.min(UPLOAD_URL_MAX_SEC, UPLOAD_URL_BASE_SEC + Math.ceil(totalBytes / UPLOAD_URL_BYTES_PER_SEC));
  const uploads = [];
  for (const a of accepted) {
    const url = await fileSvc.generateImportUploadUrl(a.s3Key, a.contentType, expiresIn);
    uploads.push({ fileId: a.file.id, url, contentType: a.contentType });
  }
  return { uploads };
}

// ── Import: cleanup of uploads nobody committed ─────────────────────────────────────────────────

// There is no scheduler on every deployment (Lambda, Docker, Standalone), so each import clears up
// after the abandoned ones in its own org, without being made to wait for it. A row moves to
// `sweeping` first, so a sweep and a commit can never both act on one import, and to `expired` only
// once its files are gone; a sweep that failed is picked up again when that row goes stale.
const sweepsRunning = new Set();

function sweepInBackground(orgId) {
  sweepExpired(orgId).catch((e) => console.error("itk sweep failed:", e?.message || e));
}

async function sweepExpired(orgId) {
  if (sweepsRunning.has(orgId)) return;
  sweepsRunning.add(orgId);
  try {
    const now = new Date();
    const nowIso = now.toISOString();
    const staleBefore = new Date(now.getTime() - SWEEP_STALE_MS).toISOString();
    for (const row of await importRepo().listSweepable(orgId, nowIso, staleBefore, SWEEP_LIMIT)) {
      if (!(await importRepo().beginSweep(orgId, row.importId, row.status, row.updatedAt, nowIso))) continue;
      // A commit that died partway may have left issues that use these files, or may have finished
      // and only failed to say so. Issues are never deleted on a guess, so those files stay.
      if (row.status !== "prepared") {
        const issues = await svc.getAllIssues(orgId);
        const found = issues.filter((i) => i.importedFrom?.importId === row.importId).map((i) => i.id);
        if (found.length) {
          await importRepo().endSweep(orgId, row.importId, "committed", nowIso, found);
          continue;
        }
      }
      if (await cleanupFiles(row.projectId, row.importId, row.inlineKeys)) {
        await importRepo().endSweep(orgId, row.importId, "expired", nowIso);
      }
    }
    await require("./projectTransferService").sweepJobs(orgId);
  } finally {
    sweepsRunning.delete(orgId);
  }
}

// ── Import: commit ──────────────────────────────────────────────────────────────────────────────

const own = (o, k) => !!o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

function validateMapping(mapping, payload, members, options, meId) {
  const m = mapping && typeof mapping === "object" ? mapping : {};
  const memberById = new Map(members.map((u) => [u.userId, u]));
  const users = new Map();
  // Only what the importer confirmed. A person the client did not send stays unmatched, whatever
  // the file claims about them.
  for (const p of payload.people) {
    const chosen = own(m.users, p.ref) && typeof m.users[p.ref] === "string" ? m.users[p.ref] : "";
    if (chosen && chosen !== meId && !memberById.has(chosen)) throw fail("ITK_MAPPING_INVALID", 400, `users.${p.ref}`);
    users.set(p.ref, chosen);
  }

  const resolveKey = (kind, known, value) => {
    if (!value) return "";
    if (known.some((o) => o.key === value)) return value;
    const target = own(m[kind], value) ? m[kind][value] : undefined;
    if (typeof target !== "string" || !known.some((o) => o.key === target)) {
      throw fail("ITK_MAPPING_INVALID", 400, `${kind}.${value}`);
    }
    return target;
  };

  const customFieldTarget = (key) => {
    if (options.customField.some((o) => o.key === key)) return key;
    const target = own(m.customField, key) ? m.customField[key] : "";
    return typeof target === "string" && options.customField.some((o) => o.key === target) ? target : "";
  };

  const defaultResolution = options.resolution.some((o) => o.key === m.defaultResolution) ? m.defaultResolution : "";
  return { users, memberById, resolveKey, customFieldTarget, defaultResolution };
}

// Issue references inside the text would point at unrelated issues on this server, so those in the
// file are renumbered and the rest are left as plain words.
function rewriteMentions(text, codeMap) {
  return String(text || "").replace(MENTION_RE, (_m, code) => (codeMap.has(code) ? `[[${codeMap.get(code)}]]` : code));
}

function rewriteImages(text, inlineByUrl) {
  let out = String(text || "");
  for (const [url, viewUrl] of inlineByUrl) out = out.split(url).join(viewUrl);
  return out;
}

async function statAll(keys) {
  const out = new Map();
  for (let i = 0; i < keys.length; i += STAT_CONCURRENCY) {
    const batch = keys.slice(i, i + STAT_CONCURRENCY);
    const stats = await Promise.all(batch.map((k) => fileSvc.statObject(k)));
    batch.forEach((k, n) => out.set(k, stats[n]));
  }
  return out;
}

// Returns whether the uploaded files are really gone, so a failed import can say so if not.
async function cleanupFiles(projectId, importId, inlineKeys) {
  try {
    await fileSvc.deletePrefixOneByOne(attachmentPrefix(projectId, importId));
    await fileSvc.deleteKeysOneByOne([...new Set(inlineKeys)]);
    return true;
  } catch (e) {
    console.error("itk file cleanup failed:", e?.message || e);
    return false;
  }
}

// Removes a person's address from free text, and under anonymisation their @name too. Bare names in
// prose are left alone: telling a person's name from the same word used normally is guesswork.
function textScrubber(unmapped, mode, labelOf) {
  if (mode === "name_email") return (s) => s;
  const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rules = [];
  for (const p of unmapped) {
    const label = labelOf(p);
    if (p.email) rules.push([new RegExp(esc(p.email), "gi"), () => (mode === "anonymize" ? label : (p.name || label))]);
  }
  if (mode === "anonymize") {
    // Longest first, so "김철수" is not eaten by a person called "김철".
    for (const p of [...unmapped].filter((x) => x.name).sort((a, b) => b.name.length - a.name.length)) {
      rules.push([new RegExp(`(^|[\\s>(])@${esc(p.name)}(?=$|[\\s<.,;:!?)])`, "g"), (_m, lead) => `${lead}@${labelOf(p)}`]);
    }
  }
  return (s) => rules.reduce((out, [re, to]) => out.replace(re, to), s);
}

// Turns a parsed issue into the record to store, applying the people mapping and personal-data mode.
function createIssueBuilder({ people, map, mode, orgLang, meId, importerName, files, inlineFiles, keys, stats, options, importId, exportId, sourceOrg, fingerprint }) {
  const fileById = new Map(files.map((f) => [f.id, f]));
  const inlineByUrl = new Map(inlineFiles.map((f) => [f.originalUrl, fileSvc.editorImagePublicUrl(keys.get(f.id))]));
  const peopleByRef = new Map(people.map((p) => [p.ref, p]));
  const memberName = (userId) => (userId === meId ? importerName : map.memberById.get(userId)?.name) || userId;
  const importedSuffix = t("transfer.imported_suffix", orgLang);
  const importedAt = new Date().toISOString();
  const unmapped = people.filter((p) => !map.users.get(p.ref));
  const anonymousLabels = new Map(unmapped.map((p, n) => [p.ref, t("transfer.anonymous_user", orgLang, { n: n + 1 })]));
  const labelOf = (p) => anonymousLabels.get(p.ref);
  const scrub = textScrubber(unmapped, mode, labelOf);
  // A person mapped to a member is that member from here on, so their address is not kept twice.
  const originalOf = (ref, mappedUserId) => {
    const p = peopleByRef.get(ref);
    if (!p) return null;
    if (mappedUserId) return { name: p.name || "" };
    if (mode === "anonymize") return { name: labelOf(p) };
    if (mode === "name_email") return { name: p.name || p.email || "", email: p.email || "" };
    return { name: p.name || labelOf(p) };
  };
  const uniqueIds = (list) => [...new Set(list.map((r) => map.users.get(r)).filter(Boolean))];

  const attachmentRecords = (fileIds) => fileIds.flatMap((id) => {
    const f = fileById.get(id);
    return f ? [{
      id: uuid(), fileName: scrub(f.name), fileSize: stats.get(keys.get(id)).size, contentType: fileSvc.uploadContentType(f.name, f.contentType),
      s3Key: keys.get(id), uploadedBy: importerName, uploadedAt: importedAt,
    }] : [];
  });

  const statusCategory = (key) => svc.deriveCategory(key, options.statusOpts);
  const buildComment = (c, idByRef, codeMap) => {
    const userId = c.author ? map.users.get(c.author) : "";
    const original = originalOf(c.author, userId);
    return {
      id: idByRef.get(c.ref),
      userId: userId || null,
      userName: userId ? memberName(userId) : `${original?.name || importerName} (${importedSuffix})`,
      content: scrub(decodeEscapedHtml(rewriteImages(rewriteMentions(c.content, codeMap), inlineByUrl))),
      attachments: attachmentRecords(c.attachments),
      parentCommentId: c.parentRef ? idByRef.get(c.parentRef) : null,
      mentions: uniqueIds(c.mentions),
      reactions: {},
      agentVisible: c.agentVisible,
      createdAt: c.createdAt || importedAt,
      importedAuthor: original,
      // The name alone cannot say this came from a file once it is a member's name.
      ...(userId ? { importedMarker: true } : {}),
    };
  };

  const buildIssue = (i, code, codeMap) => {
    const idByRef = new Map(i.comments.map((c) => [c.ref, uuid()]));
    const status = map.resolveKey("status", options.status, i.status) || "backlog";
    let resolution = map.resolveKey("resolution", options.resolution, i.resolution);
    if (!resolution && statusCategory(status) === "done") resolution = map.defaultResolution || options.resolution[0]?.key || "";

    const customFields = {};
    const droppedCustomFields = {};
    for (const [k, v] of Object.entries(i.customFields)) {
      const target = map.customFieldTarget(k);
      if (target) customFields[target] = v; else droppedCustomFields[k] = v;
    }
    for (const k of invalidFieldKeys(options.fieldDefs, customFields)) {
      droppedCustomFields[k] = customFields[k];
      delete customFields[k];
    }
    const scrubValue = (v) => (typeof v === "string" ? scrub(v) : Array.isArray(v) ? v.map(scrubValue) : v);
    for (const k of Object.keys(customFields)) customFields[k] = scrubValue(customFields[k]);
    for (const k of Object.keys(droppedCustomFields)) droppedCustomFields[k] = scrubValue(droppedCustomFields[k]);

    const assigneeIds = uniqueIds(i.assignees);
    const ownText = [i.description, ...i.comments.map((c) => c.content)].join("\n");
    const editorImageKeys = inlineFiles.filter((f) => ownText.includes(f.originalUrl)).map((f) => keys.get(f.id));
    const reporterId = i.reporter ? (map.users.get(i.reporter) || "") : "";
    const data = {
      code, title: scrub(i.title),
      description: scrub(rewriteImages(rewriteMentions(i.description, codeMap), inlineByUrl)),
      type: map.resolveKey("type", options.type, i.type) || "task",
      status,
      priority: map.resolveKey("priority", options.priority, i.priority) || "medium",
      tags: i.tags.map(scrub),
      startDate: i.startDate, endDate: i.endDate,
      assigneeIds, assigneeId: assigneeIds[0] || "",
      watcherIds: uniqueIds(i.watchers),
      reporterId,
      attachments: attachmentRecords(i.attachments),
      comments: i.comments.map((c) => buildComment(c, idByRef, codeMap)),
      editorImageKeys,
      importedFrom: {
        fingerprint, exportId, importId, importRef: i.ref,
        sourceCode: i.code, sourceIssueId: i.sourceId, sourceOrg,
        originalCreatedAt: i.createdAt, importedAt, importedBy: meId,
        reporter: originalOf(i.reporter, reporterId),
        // Field values are free text from another system, so under anonymisation none of them are kept.
        ...(mode === "anonymize" ? {} : { droppedCustomFields }),
      },
    };
    if (resolution) data.resolution = resolution;
    if (i.workMinutes !== null) data.workMinutes = i.workMinutes;
    if (Object.keys(customFields).length) data.customFields = customFields;
    return data;
  };

  return { originalOf, importedSuffix, memberName, buildIssue, scrub, uniqueIds };
}

async function commitImport(req, { projectId, token, payload: raw, mapping, confirmDuplicate, personalData }) {
  const deadline = (req.itkStartedAt || Date.now()) + COMMIT_DEADLINE_MS;
  const claims = verifyToken(token, req, projectId);
  const payload = parseItkPayload(raw);
  if (payload.fingerprint !== claims.fingerprint) throw fail("ITK_TOKEN_INVALID", 400);
  const project = await loadTargetProject(req, projectId);
  const orgId = req.activeOrgId;
  const meId = actorId(req);
  const importerName = actorName(req);
  const importId = claims.importId;
  // Applied here whatever the client did to the text before sending it.
  const mode = personalData === undefined || personalData === null ? PERSONAL_DATA_MODES[0] : personalData;
  if (!PERSONAL_DATA_MODES.includes(mode)) throw fail("ITK_MAPPING_INVALID", 400, "personalData");

  // Read-only and early: a replay should hear that, not that its files are gone.
  const existingImport = await importRepo().get(orgId, importId);
  if (existingImport && existingImport.status !== "prepared") throw fail("ITK_ALREADY_USED", 409);

  const [options, members, duplicates, orgLang] = await Promise.all([
    loadOptions(orgId), activeMembers(orgId), findDuplicates(req, orgId, payload.manifest.exportId), svc.resolveOrgLang(orgId),
  ]);
  if (duplicates.length && confirmDuplicate !== true) throw fail("ITK_DUPLICATE", 409);

  const map = validateMapping(mapping, payload, members, options, meId);
  const { manifest, issues, people } = payload;
  for (const i of issues) {
    map.resolveKey("status", options.status, i.status);
    map.resolveKey("type", options.type, i.type);
    map.resolveKey("priority", options.priority, i.priority);
    map.resolveKey("resolution", options.resolution, i.resolution);
  }

  const partition = partitionFiles(manifest.files, project);
  const skipped = partition.skipped;
  let files = partition.accepted;
  for (const f of files) if (f.role === "inline" && !fileIsAllowedInline(f)) throw fail("ITK_INVALID", 400, `inline image type not allowed: ${f.name}`);
  const keys = new Map(files.map((f) => [f.id, storageKeyFor(f, projectId, importId)]));
  const stats = await statAll([...keys.values()]);
  const maxBytes = fileSvc.resolveMaxFileSize(project);
  // Nothing is deleted on these two refusals. This request has not won the import yet, and the
  // objects may be another commit's; abandoned ones are the sweep's.
  const missing = files.find((f) => !stats.get(keys.get(f.id)));
  if (missing) throw fail("ITK_FILE_MISSING", 400, missing.name);
  const oversize = files.find((f) => stats.get(keys.get(f.id)).size > maxBytes);
  if (oversize) throw fail("ITK_FILE_TOO_LARGE", 413, oversize.name);

  // First sight of the bytes: a name that promises an image has to deliver one, or it would be served
  // inline as one. Such a file is left out and reported, not a reason to refuse the rest.
  const notImages = new Set();
  const imageNamed = files.filter((f) => f.role === "inline" || fileSvc.isInlineImageName(f.name));
  for (let i = 0; i < imageNamed.length; i += STAT_CONCURRENCY) {
    await Promise.all(imageNamed.slice(i, i + STAT_CONCURRENCY).map(async (f) => {
      try {
        await fileSvc.assertStoredImage(keys.get(f.id));
      } catch (e) {
        if (e?.errorCode !== "IMAGE_CONTENT_MISMATCH") throw e;
        notImages.add(f.id);
        skipped.push({ fileId: f.id, name: f.name, size: f.size, reason: "not_an_image" });
      }
    }));
  }
  if (notImages.size) files = files.filter((f) => !notImages.has(f.id));
  const inlineFiles = files.filter((f) => f.role === "inline");
  const inlineKeys = inlineFiles.map((f) => keys.get(f.id));

  // Out of budget already: stop while the token is still unused.
  const assertInTime = () => { if (Date.now() > deadline) throw fail("ITK_TIMED_OUT", 422); };
  assertInTime();

  // The one line that decides who owns this import. Everything before it is read-only, everything
  // after it, cleanup included, runs only for the request that won.
  const won = await importRepo().claimForCommit(orgId, { importId, projectId, userId: meId, now: new Date().toISOString() });
  if (!won) throw fail("ITK_ALREADY_USED", 409);

  // The duplicate check above reads issues, so two imports of one export with different tokens could
  // both pass it. Only the winner of the claim gets here, so nothing can drop a lock it does not hold.
  // Held for the length of the commit: afterwards the issues themselves mark the export as imported.
  const exportLock = { projectId, exportId: manifest.exportId, importId };
  const lockedExport = confirmDuplicate !== true;
  const unlock = () => (lockedExport ? importRepo().unlockExport(orgId, exportLock).catch((e) => console.error("itk unlock failed:", e?.message || e)) : undefined);
  if (lockedExport) {
    const nowMs = Date.now();
    const free = await importRepo().lockExport(orgId, { ...exportLock, now: new Date(nowMs).toISOString(), lockedUntil: new Date(nowMs + EXPORT_LOCK_MS).toISOString() });
    // Read again under the lock: another import may have finished just before it was taken.
    const taken = !free || (await findDuplicates(req, orgId, manifest.exportId)).length > 0;
    if (taken) {
      if (free) await unlock();
      await importRepo().release(orgId, importId, new Date().toISOString());
      throw fail("ITK_DUPLICATE", 409);
    }
  }

  const { buildIssue, scrub, uniqueIds } = createIssueBuilder({
    people, map, mode, orgLang, meId, importerName, files, inlineFiles, keys, stats, options, importId,
    exportId: manifest.exportId, sourceOrg: manifest.source.orgName, fingerprint: payload.fingerprint,
  });

  const root = issues.find((i) => i.ref === manifest.root);
  const children = issues.filter((i) => i.ref !== root.ref);
  const commentCount = issues.reduce((n, i) => n + i.comments.length, 0);
  const created = [];
  const createdLinks = [];

  try {
    // Every code is decided before anything is written, so references between the issues in the
    // file can be rewritten to their new codes.
    const [existing, orgCodes] = await Promise.all([svc.getIssuesByProject(projectId), svc.getOrgIssueCodeSet(orgId)]);
    const prefix = project.prefix || "OPS";
    const topNums = existing.filter((i) => !i.parentId && i.code?.startsWith(`${prefix}-`)).map((i) => parseInt(i.code.slice(prefix.length + 1), 10) || 0);
    const rootCode = svc.nextUniqueCode(orgCodes, prefix, (topNums.length ? Math.max(...topNums) : 0) + 1);
    orgCodes.add(rootCode);
    const codeOf = new Map([[root.ref, rootCode]]);
    const numberChildren = (base) => children.forEach((c, n) => {
      const code = svc.nextUniqueCode(orgCodes, base, n + 1);
      orgCodes.add(code);
      codeOf.set(c.ref, code);
    });
    numberChildren(rootCode);
    const codeMap = new Map(issues.filter((i) => i.code).map((i) => [i.code, codeOf.get(i.ref)]));
    // Built in full before the first write.
    const prepared = new Map(issues.map((i) => [i.ref, buildIssue(i, codeOf.get(i.ref), codeMap)]));
    // The codes written into the text above. Whatever happens to the numbers below, these are what
    // has to be replaced, however many steps a code moved in between.
    const writtenCode = new Map(codeOf);

    // A concurrent create can take a planned number, and the repo then moves us to the next free one.
    const createOne = async (issue, parentId) => {
      assertInTime();
      const data = { ...prepared.get(issue.ref), code: codeOf.get(issue.ref), ...(parentId ? { parentId } : {}) };
      const item = await svc.createIssue(projectId, data, importerName, req.actor, { silent: true, skipMentionSync: true });
      created.push({ ref: issue.ref, id: item.id, code: item.code, title: item.title, description: item.description, comments: item.comments });
      codeOf.set(issue.ref, item.code);
      return item;
    };

    const rootItem = await createOne(root, null);
    if (rootItem.code !== rootCode) numberChildren(rootItem.code);
    for (const c of children) await createOne(c, rootItem.id);

    const moved = new Map(issues.filter((i) => writtenCode.get(i.ref) !== codeOf.get(i.ref)).map((i) => [writtenCode.get(i.ref), codeOf.get(i.ref)]));
    if (moved.size) {
      const correct = (s) => String(s || "").replace(MENTION_RE, (m, code) => (moved.has(code) ? `[[${moved.get(code)}]]` : m));
      for (const c of created) {
        assertInTime();
        c.description = correct(c.description);
        c.comments = (c.comments || []).map((x) => ({ ...x, content: correct(x.content) }));
        await svc.updateIssueRaw(projectId, c.id, { description: c.description, comments: c.comments });
      }
    }

    const newId = new Map(created.map((c) => [c.ref, c]));
    const seen = new Set();
    for (const issue of issues) {
      const source = newId.get(issue.ref);
      for (const l of issue.links) {
        assertInTime();
        if (l.targetRef && newId.has(l.targetRef)) {
          // Both ends of a link are in the file, and creating one side also writes its inverse.
          const pair = [issue.ref, l.targetRef].sort().join("|");
          if (seen.has(pair)) continue;
          seen.add(pair);
          const target = newId.get(l.targetRef);
          const link = await linkSvc.createLink(projectId, source.id, { relation: l.relation, targetProjectId: projectId, targetIssueId: target.id, targetCode: target.code, sourceCode: source.code }, meId);
          createdLinks.push({ issueId: source.id, linkId: link.id });
        } else {
          const scrubbedUrl = scrub(l.url);
          const url = /^https?:\/\//i.test(scrubbedUrl) ? scrubbedUrl : "";
          const note = scrub([l.targetCode, l.targetTitle, l.note].filter(Boolean).join(" · ")).slice(0, 1000);
          if (!url && !note) continue;
          const link = await linkSvc.createLink(projectId, source.id, { relation: l.relation, externalRef: { ...(url ? { url } : {}), note: note || url } }, meId);
          createdLinks.push({ issueId: source.id, linkId: link.id });
        }
      }
    }

    for (const issue of issues) {
      const ids = [...new Set(issue.comments.map((c) => map.users.get(c.author)).filter(Boolean))];
      if (ids.length) {
        svc.addInvolved(projectId, newId.get(issue.ref).id, ids, uniqueIds(issue.assignees))
          .catch((e) => console.error("addInvolved(import) failed:", e?.message || e));
      }
    }

    // No record, no import: this undoes the import through the path below if it cannot be written.
    await auditSvc.recordFromReq(req, "issue.imported", {
      strict: true,
      meta: {
        projectId, issueCode: created[0].code, issueId: created[0].id, exportId: manifest.exportId,
        fingerprint: payload.fingerprint, sourceOrg: manifest.source.orgName,
        issues: created.length, comments: commentCount, files: files.length, personalData: mode,
      },
    });
  } catch (cause) {
    // Nothing was written and time ran out: the token is still good for another try.
    if (cause?.errorCode === "ITK_TIMED_OUT" && !created.length) {
      await importRepo().release(orgId, importId, new Date().toISOString()).catch((e) => console.error("itk release failed:", e?.message || e));
      await unlock();
      throw cause;
    }
    const leftover = [];
    for (const l of createdLinks) {
      await linkSvc.deleteLink(projectId, l.issueId, l.linkId).catch((e) => console.error("itk rollback(link) failed:", e?.message || e));
    }
    for (const c of [...created].reverse()) {
      try {
        await svc.deleteIssue(projectId, c.id, req.actor, { silent: true });
      } catch (e) {
        console.error("itk rollback(issue) failed:", e?.message || e);
        leftover.push(c.code);
      }
    }
    const filesRemoved = await cleanupFiles(projectId, importId, inlineKeys);
    await importRepo().finish(orgId, importId, "failed", new Date().toISOString()).catch((e) => console.error("itk finish failed:", e?.message || e));
    await unlock();
    console.error("itk import failed:", cause?.stack || cause);
    const code = leftover.length ? "ITK_IMPORT_PARTIAL" : (filesRemoved ? "ITK_IMPORT_FAILED" : "ITK_IMPORT_FAILED_FILES");
    throw Object.assign(fail(code, 422, leftover.join(", ")), { data: { leftover, removed: created.length - leftover.length, filesRemoved } });
  }

  await importRepo().finish(orgId, importId, "committed", new Date().toISOString(), created.map((c) => c.id)).catch((e) => console.error("itk finish failed:", e?.message || e));
  await unlock();

  // Once, with the final codes. A secondary index, so a failure here does not undo anything.
  const mentions = require("./mentionService");
  await Promise.all(created.flatMap((c) => [
    { scope: "desc", text: c.description },
    ...(c.comments || []).map((x) => ({ scope: `comment#${x.id}`, text: x.content })),
  ].filter((m) => m.text).map((m) => mentions.syncMentions({ sourceProjectId: projectId, sourceIssueId: c.id, sourceCode: c.code, scope: m.scope, text: String(m.text) })
    .catch((e) => console.error("itk mention sync failed:", e?.message || e)))));

  return {
    root: { id: created[0].id, code: created[0].code, title: created[0].title, projectId },
    created: created.map((c) => ({ id: c.id, code: c.code })),
    counts: { issues: created.length, comments: commentCount, files: files.length, links: createdLinks.length },
    skippedFiles: skipped,
  };
}

module.exports = {
  internals: {
    fail, actorId, actorName, signToken, tokenKey, isCrm, stableRef, createExportContext, createIssueBuilder, loadOptions, activeMembers, validateMapping,
    zipEntryName, rewriteImages, findDuplicates, partitionFiles, fileIsAllowedInline, statAll, rewriteMentions, MENTION_RE, inlineTypeOf, importRepo, sweepInBackground, LIMITS,
  },
  sweepExpired, buildIssueExport, importContext, previewImport, prepareUploads, commitImport, rewriteMentions, storageKeyFor, attachmentPrefix };
