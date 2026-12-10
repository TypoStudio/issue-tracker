// IST-89-2: export a whole project to `.itk` and import it as a new project or into an empty one.
//
// A project does not fit one request either way. Export is paged, reading the store one issue at a
// time; the browser orders what it receives and groups it into the file's chunks. Import is a small
// state machine on one itkImportRepo row:
//
//   begin    validates the header (project, releases, people, an index of every issue), creates the
//            target, plans every issue code and stores the plan privately in the bucket
//   chunk    seq 1..N in order: releases, then issues, then links. Each call stops itself at 15 s and
//            answers `done: false`; the same seq is sent again and carries on where it stopped
//   finish   marks it committed. Only then are imported files downloadable
//   abort    undoes everything, in as many calls as that takes
//
// Interruption: every step is safe to repeat. Issues are recognised by importedFrom.importRef, so a
// repeated chunk skips what it already created. A browser that closes can resume with the same file
// (`resume`); a job left idle for a day is rolled back by the background sweep.

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const path = require("path");
const svc = require("./issueManagerService");
const fileSvc = require("./fileService");
const linkSvc = require("./issueLinkService");
const visSvc = require("./issueVisibility");
const auditSvc = require("./auditService");
const { t } = require("../i18n");
const { getRepos } = require("../repositories");
const { effectiveRole, assertProjectAccess, assertProjectInActiveOrg } = require("../middleware/roleMiddleware");
const { FORMAT, FORMAT_VERSION, PROJECT_LIMITS, PERSONAL_DATA_MODES, parseProjectHeader, hashChunk, hashLinkBatch, parseIssueChunk, parseLinkBatch, stripControl, isUsableCode, crmRefsOf } = require("./itkFormat");

const base = () => require("./issueTransferService").internals;
const docs = () => require("./docTransferService");
const crm = () => require("./crmTransferService");
const org = () => require("./orgTransferService");
const repo = () => getRepos().itkImportRepo;
const issueRepo = () => getRepos().issueRepo;
const fail = (code, status, detail) => base().fail(code, status, detail);

const TOKEN_TYPE = "itk-project-import";
const CURSOR_TYPE = "itk-project-export";
const CHUNK_BUDGET_MS = 15000;
const ABORT_BUDGET_MS = 15000;
const SWEEP_BUDGET_MS = 8000;
const CHUNK_LEASE_MS = 60000;
const JOB_LOCK_MS = 24 * 60 * 60 * 1000;
// Held for the whole job. Longer than a job can run, and released at finish or abort.
const TARGET_LOCK_MS = 7 * 24 * 60 * 60 * 1000;
const RUNNING_STALE_MS = 24 * 60 * 60 * 1000;
const ABORTING_STALE_MS = 10 * 60 * 1000;
const RELEASE_BATCH = 100;
// What one job may ask to store: twice the largest archive a browser opens, which leaves room to retry.
const JOB_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const SCAN_PAGE = 50;
// Under Lambda's response limit even after one more full-size issue and its file URLs.
const PAGE_ROOM_BYTES = 800 * 1024;
const FILE_ENTRY_BYTES = 1500;
const EXPORT_PAGE_MS = 15000;
const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,19}$/;
const PROJECT_LOCK = "__project__";
const TARGET_LOCK = "__target__";

const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const importPrefix = (projectId, importId) => `upload/projects/${projectId}/imports/${importId}/`;
const jobKey = (projectId, importId) => `${importPrefix(projectId, importId)}_job.json`;
const inlineStem = (importId) => importId.replace(/-/g, "").slice(0, 18);

function chunkFileKey(file, projectId, importId, chunk) {
  const name = `file${path.extname(fileSvc.safeName(file.name)).slice(0, 16)}`;
  if (file.role === "inline") {
    const id = crypto.createHash("sha256").update(`${importId}:${file.id}`).digest("hex").slice(0, 18);
    return `upload/editor-images/${inlineStem(importId)}${id}/${name}`;
  }
  return `${importPrefix(projectId, importId)}c${chunk}/${file.id}/${name}`;
}

function signImportToken(claims) {
  return jwt.sign({ typ: TOKEN_TYPE, ...claims }, base().tokenKey(), { expiresIn: "24h", algorithm: "HS256" });
}

function readImportToken(token, req) {
  let claims;
  try {
    claims = jwt.verify(String(token || ""), base().tokenKey(), { algorithms: ["HS256"] });
  } catch {
    throw fail("ITK_TOKEN_INVALID", 400);
  }
  if (claims.typ !== TOKEN_TYPE || claims.orgId !== req.activeOrgId || claims.userId !== base().actorId(req)) throw fail("ITK_TOKEN_INVALID", 400);
  return claims;
}

async function assertTargetAccess(req, projectId) {
  if (projectId === "org") return;
  assertProjectAccess(req, projectId);
  await assertProjectInActiveOrg(req, projectId);
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────

async function exportProjectPage(req, projectId, { include, cursor, reason }) {
  const orgId = req.activeOrgId;
  const project = await svc.getProject(projectId);
  if (!project) throw fail("ITK_PROJECT_NOT_FOUND", 404);
  const isCrm = base().isCrm(project);

  let state = null;
  if (cursor) {
    try {
      state = jwt.verify(String(cursor), base().tokenKey(), { algorithms: ["HS256"] });
    } catch {
      throw fail("ITK_TOKEN_INVALID", 400);
    }
    if (state.typ !== CURSOR_TYPE || state.orgId !== orgId || state.projectId !== projectId || state.userId !== base().actorId(req)) throw fail("ITK_TOKEN_INVALID", 400);
  }
  const options = state ? state.include : include;
  const exportId = state ? state.exportId : uuid();
  const started = Date.now();

  const viewer = await visSvc.buildViewer(req);
  const confidential = viewer.isManager ? null : await svc.confidentialProjectIdSet(orgId);
  const canSee = (i) => viewer.isManager || visSvc.canView(i, viewer, confidential);

  const { stableRef, createExportContext } = base();
  const refOfIssue = { get: (id) => (id ? stableRef("i", id) : undefined), has: (id) => !!id };
  const releases = (await svc.getReleasesByProject(projectId)).filter((r) => /^[A-Za-z0-9._-]{1,64}$/.test(String(r.code || "")));
  const releaseIds = new Set(releases.map((r) => r.id));
  const ctx = await createExportContext(req, { projectId, include: options, viewer, confidential, stableRefs: true });
  // A ticket's company comes with it; contacts only when the exporter asked for them.
  const companies = isCrm ? crm().createAccountCollector(orgId, { contacts: options.contacts === true }) : null;

  // One issue at a time from the store: a page can stop after any issue, and only what the page holds
  // is ever in memory. The browser puts parents before children once it has every page.
  const page = [];
  const companiesSent = new Set();
  let bytes = 0;
  let count = state ? state.count : 0;
  let after = state ? state.after : null;
  for (;;) {
    if (page.length >= PROJECT_LIMITS.CHUNK_ISSUES || bytes + ctx.files.length * FILE_ENTRY_BYTES >= PROJECT_LIMITS.CHUNK_BYTES - PAGE_ROOM_BYTES || Date.now() - started > EXPORT_PAGE_MS) break;
    const { items, nextCursor } = await issueRepo().listByProject(orgId, projectId, { limit: 1, cursor: after });
    for (const issue of items.filter(canSee)) {
      let company = null;
      if (companies) {
        const known = companiesSent.has(issue.accountId);
        company = await companies.add(issue.accountId);
        // A ticket cannot be created without its company, so one whose company is gone stays out.
        if (!company) { ctx.warnings.push({ kind: "ticket_skipped", name: String(issue.code || issue.id) }); continue; }
        if (!known) { companiesSent.add(issue.accountId); bytes += ctx.bytesOf(company); }
      }
      if (++count > PROJECT_LIMITS.ISSUES) throw fail("ITK_TOO_LARGE", 413, `more than ${PROJECT_LIMITS.ISSUES} issues`);
      const out = await ctx.serialize(issue, refOfIssue, null);
      if (!isUsableCode(out.code)) { ctx.trimmed(`${out.code}: code`); out.code = ""; }
      // A release is a reference within the file, not an id.
      if (releaseIds.has(issue.releaseId)) out.releaseRef = stableRef("r", issue.releaseId);
      if (company) {
        out.accountRef = company.ref;
        if (options.contacts === true && company.contactIds.has(issue.contactId)) out.contactRef = stableRef("k", issue.contactId);
        const { crm: fields, sla } = crm().ticketExport(issue, { contacts: !!out.contactRef });
        out.crm = fields;
        if (sla) out.sla = sla;
      }
      page.push(out);
      bytes += ctx.bytesOf(out);
    }
    after = nextCursor;
    if (!after) break;
  }
  if (!after && !count) throw fail("ITK_PROJECT_EMPTY", 400);

  const kept = new Set();
  let text = "";
  for (const i of page) {
    text += i.description;
    i.attachments.forEach((a) => kept.add(a.file));
    for (const c of i.comments) { text += c.content; c.attachments.forEach((a) => kept.add(a.file)); }
  }
  const files = ctx.files.filter((f) => (f.role === "inline" ? text.includes(f.originalUrl) : kept.has(f.id)));
  const fileUrls = Object.fromEntries(files.map((f) => [f.id, ctx.fileUrls[f.id]]));

  const result = {
    exportId, issues: page, people: ctx.people, files, fileUrls, warnings: ctx.warnings, count,
    ...(companies ? { accounts: companies.list(), crm: true } : {}),
    // For the audit record of a finished export; the controller takes it out of the response.
    auditReason: state ? state.reason : reason,
    nextCursor: after ? jwt.sign({ typ: CURSOR_TYPE, orgId, projectId, userId: base().actorId(req), exportId, after, count, include: options, reason: state ? state.reason : reason }, base().tokenKey(), { expiresIn: "2h", algorithm: "HS256" }) : null,
  };
  if (!state) {
    const org = await require("./orgService").getOrgById(orgId).catch(() => null);
    result.first = {
      format: FORMAT, formatVersion: FORMAT_VERSION, kind: "project", exportedAt: nowIso(), exportedBy: ctx.exportedBy,
      source: { orgSlug: stripControl(org?.slug).slice(0, 200), orgName: stripControl(org?.name).slice(0, 200) },
      options,
      project: {
        name: stripControl(project.name).slice(0, 200), prefix: stripControl(project.prefix).slice(0, 200),
        color: project.color || "", maxFileSizeMb: project.maxFileSizeMb || 0, confidential: project.confidential === true, autoTriage: project.autoTriage === true,
        template: isCrm ? "crm" : "default",
      },
      releases: releases.map((r) => ({
        ref: stableRef("r", r.id), code: String(r.code || "").slice(0, 64),
        title: stripControl(r.title).slice(0, 500), scheduledDate: r.scheduledDate || "", status: r.status || "planned",
      })),
    };
  }
  return result;
}

// ── Import: context ─────────────────────────────────────────────────────────────────────────────

function normalizeTarget(raw) {
  if (raw?.mode === "new") return { mode: "new", name: String(raw.name || "").trim(), prefix: String(raw.prefix || "").trim().toUpperCase(), teamId: typeof raw.teamId === "string" ? raw.teamId : "", orgWide: raw.orgWide === true };
  if (raw?.mode === "existing" && typeof raw.projectId === "string" && raw.projectId) return { mode: "existing", projectId: raw.projectId };
  throw fail("ITK_INVALID", 400, "target");
}

// Why a target cannot be used, as data: the preview shows it while the person is still choosing.
async function inspectTarget(req, target, sourceMaxMb, sourceTemplate = "default") {
  const orgId = req.activeOrgId;
  if (target.mode === "new") {
    if (effectiveRole(req) !== "master") throw fail("ITK_FORBIDDEN_NEW_PROJECT", 403);
    const projects = await svc.getProjects(orgId);
    const prefixValid = PREFIX_RE.test(target.prefix);
    const teams = target.teamId ? await svc.getTeams(orgId) : [];
    return {
      mode: "new", name: target.name, prefix: target.prefix, projectId: null, prefixValid,
      teamId: target.teamId, teamValid: !target.teamId || teams.some((x) => x.id === target.teamId),
      // A project with no team is open to everyone in the org, so that has to be someone's decision.
      accessChosen: !!target.teamId !== target.orgWide,
      nameValid: target.name.length >= 1 && target.name.length <= 100,
      prefixTaken: projects.some((p) => String(p.prefix).toUpperCase() === target.prefix),
      nameTaken: projects.some((p) => p.name === target.name),
      empty: true,
      maxFileBytes: fileSvc.resolveMaxFileSize({ maxFileSizeMb: sourceMaxMb || 0 }),
    };
  }
  await assertTargetAccess(req, target.projectId);
  const project = await svc.getProject(target.projectId);
  if (!project) throw fail("ITK_PROJECT_NOT_FOUND", 404);
  if (project.archived === true) throw fail("ITK_PROJECT_ARCHIVED", 400);
  // Tickets need a CRM project and a CRM project takes only tickets.
  if (base().isCrm(project) !== (sourceTemplate === "crm")) throw fail("ITK_TEMPLATE_MISMATCH", 409);
  const { found } = await findForeignIssue(orgId, target.projectId, null);
  return {
    mode: "existing", projectId: project.id, name: project.name, prefix: project.prefix, empty: !found, maxFileBytes: fileSvc.resolveMaxFileSize(project),
    isPublic: project.isPublicReadable === true, confidential: project.confidential === true,
  };
}

function assertTargetUsable(target, source, confirmWiden) {
  if (target.mode === "new") {
    if (!target.prefixValid || !target.nameValid || !target.teamValid) throw fail("ITK_INVALID", 400, "target");
    if (target.prefixTaken) throw fail("ITK_PREFIX_TAKEN", 409, target.prefix);
    if (target.nameTaken) throw fail("ITK_NAME_TAKEN", 409, target.name);
    if (!target.accessChosen) throw fail("ITK_ACCESS_CHOICE_REQUIRED", 400);
    return;
  }
  if (!target.empty) throw fail("ITK_PROJECT_NOT_EMPTY", 409);
  if (target.isPublic) throw fail("ITK_TARGET_PUBLIC", 409);
  if (source.confidential && !target.confidential && confirmWiden !== true) throw fail("ITK_WOULD_WIDEN_ACCESS", 409);
}

function collapseDuplicates(hits) {
  const seen = new Set();
  return hits.filter((h) => {
    const key = h.visible ? h.projectName : "hidden";
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Takes the target and the export id. Nothing of the file's content.
async function importContext(req, { target: rawTarget, exportId, sourceMaxMb, sourceTemplate }) {
  const orgId = req.activeOrgId;
  base().sweepInBackground(orgId);
  const template = sourceTemplate === "crm" ? "crm" : "default";
  const target = await inspectTarget(req, normalizeTarget(rawTarget), Number(sourceMaxMb) || 0, template);
  const options = await base().loadOptions(orgId);
  const id = typeof exportId === "string" && exportId.length <= 200 ? exportId : "";
  const running = id ? await repo().findRunning(orgId, id, base().actorId(req)) : null;
  return {
    target,
    options: {
      status: options.status, type: options.type, priority: options.priority, resolution: options.resolution,
      customField: options.fieldDefs.map((d) => ({ key: d.key, label: d.label || d.key, type: d.type || "string", required: !!d.required, options: d.options || [] })),
    },
    duplicates: id ? collapseDuplicates(await base().findDuplicates(req, orgId, id)) : [],
    resume: running ? { nextSeq: running.nextSeq, totalSeq: running.totalSeq, projectId: running.projectId } : null,
    ...(template === "crm" ? { accounts: await crm().accountChoices(orgId) } : {}),
  };
}

// ── Import: begin ───────────────────────────────────────────────────────────────────────────────

// New numbers keep the source's where free, so a project's issue numbers survive the move. Each
// base's counter only moves forward, so the whole plan is linear however the file repeats a number.
function planCodes(index, prefix, taken) {
  const plan = {};
  const numberOf = (code) => { const m = /-(\d{1,9})$/.exec(code || ""); return m ? Number(m[1]) : null; };
  const nextFrom = new Map();
  const nextFree = (base, from) => {
    let n = Math.max(from, nextFrom.get(base) || 1);
    while (taken.has(`${base}-${n}`)) n++;
    nextFrom.set(base, n + 1);
    return `${base}-${n}`;
  };
  const claim = (ref, code) => { taken.add(code); plan[ref] = code; };

  const later = [];
  let max = 0;
  for (const e of index.filter((x) => !x.parentRef)) {
    const n = numberOf(e.code);
    if (n && !taken.has(`${prefix}-${n}`)) { claim(e.ref, `${prefix}-${n}`); max = Math.max(max, n); } else later.push(e);
  }
  for (const e of later) claim(e.ref, nextFree(prefix, max + 1));
  for (const e of index.filter((x) => x.parentRef)) {
    const parent = plan[e.parentRef];
    const n = numberOf(e.code) || 1;
    claim(e.ref, taken.has(`${parent}-${n}`) ? nextFree(parent, n + 1) : `${parent}-${n}`);
  }
  return plan;
}

async function beginImport(req, { target: rawTarget, payload: raw, mapping, confirmDuplicate, personalData, confirmWiden, docVisibility, orgImport: rawOrgImport }) {
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const header = parseProjectHeader(raw);
  const mode = personalData === undefined || personalData === null ? PERSONAL_DATA_MODES[0] : personalData;
  if (!PERSONAL_DATA_MODES.includes(mode)) throw fail("ITK_MAPPING_INVALID", 400, "personalData");
  const target = await inspectTarget(req, normalizeTarget(rawTarget), header.project.maxFileSizeMb, header.project.template);
  assertTargetUsable(target, header.project, confirmWiden);

  const { exportId } = header.manifest;
  if (await repo().findRunning(orgId, exportId, meId)) throw fail("ITK_ALREADY_RUNNING", 409);
  const duplicates = await base().findDuplicates(req, orgId, exportId);
  if (duplicates.length && confirmDuplicate !== true) throw fail("ITK_DUPLICATE", 409);

  const orgImport = await org().partAllowance(req, rawOrgImport);
  const [options, members] = await Promise.all([base().loadOptions(orgId), base().activeMembers(orgId, orgImport.members)]);
  const map = base().validateMapping(mapping, { people: header.people, manifest: header.manifest }, members, options, meId);
  for (const kind of ["status", "type", "priority", "resolution"]) {
    const values = Array.isArray(raw.values?.[kind]) ? raw.values[kind].slice(0, 500) : [];
    for (const v of values) if (typeof v === "string") map.resolveKey(kind, options[kind], v);
  }

  // Release titles are text from the file like any other: the same personal-data mode applies.
  const { scrub } = base().createIssueBuilder({
    people: header.people, map, mode, orgLang: await svc.resolveOrgLang(orgId), meId, importerName: base().actorName(req), files: [], inlineFiles: [], keys: new Map(), stats: new Map(), options, importId: "",
    exportId, sourceOrg: header.manifest.source.orgName, fingerprint: header.fingerprint,
  });
  const releases = header.releases.map((r) => ({ ...r, title: scrub(r.title) }));
  const resolvedVisibility = header.docs ? await docs().resolveVisibility(orgId, docVisibility, header.docs.index) : null;
  const crmPlan = header.crm ? await crm().planCrm(orgId, header.crm, mapping?.accounts) : null;

  // Decided before anything is written, so a file that cannot be planned leaves nothing behind.
  const plan = planCodes(header.index, target.prefix, await svc.getOrgIssueCodeSet(orgId));
  const codeMap = {};
  for (const e of header.index) if (e.code) codeMap[e.code] = plan[e.ref];

  const importId = uuid();
  const nowMs = Date.now();
  const lock = { projectId: PROJECT_LOCK, exportId, importId, now: new Date(nowMs).toISOString(), lockedUntil: new Date(nowMs + JOB_LOCK_MS).toISOString() };
  const lockedExport = confirmDuplicate !== true;
  const unlockExport = () => (lockedExport ? repo().unlockExport(orgId, lock).catch(() => {}) : undefined);
  const releaseSteps = Math.ceil(releases.length / RELEASE_BATCH);
  const chunks = header.manifest.chunks;
  const links = header.linkBatches;
  const docChunks = header.docs ? header.docs.chunkHashes.length : 0;
  const crmSteps = crmPlan ? crmPlan.steps : 0;
  const totalSeq = crmSteps + releaseSteps + chunks + links + docChunks;
  const projectId = target.projectId || uuid();

  // The record comes before any lock or project: if this process dies at any point below, the sweep
  // finds the row and undoes whatever got done.
  if (!(await repo().createJob(orgId, { importId, projectId, userId: meId, exportId, totalSeq, createdProject: target.mode === "new", now: nowIso(), status: "starting" }))) throw fail("ITK_ALREADY_USED", 409);

  let created = false;
  let releasePrefix = async () => {};
  let targetLock = null;
  const lockTarget = async (id) => {
    const claim = { projectId: TARGET_LOCK, exportId: id, importId, now: lock.now, lockedUntil: new Date(nowMs + TARGET_LOCK_MS).toISOString() };
    if (!(await repo().lockExport(orgId, claim))) throw fail("ITK_ALREADY_RUNNING", 409);
    targetLock = claim;
  };
  try {
    if (lockedExport && !(await repo().lockExport(orgId, lock))) throw fail("ITK_DUPLICATE", 409);
    // Everything checked before the first write is checked again now that nobody else can claim it.
    if (target.mode === "new") {
      releasePrefix = await svc.reserveProjectPrefix(orgId, target.prefix, () => fail("ITK_PREFIX_TAKEN", 409, target.prefix), importId);
      assertTargetUsable(await inspectTarget(req, normalizeTarget(rawTarget), header.project.maxFileSizeMb, header.project.template), header.project, confirmWiden);
      const { project: src } = header;
      await svc.createProject({
        id: projectId, name: target.name, prefix: target.prefix, color: src.color || "#336dfc", teamId: target.teamId, webhookUrl: "",
        maxFileSizeMb: Math.min(src.maxFileSizeMb || 3, fileSvc.SYSTEM_MAX_UPLOAD_MB),
        // Never public just because the source was. Confidentiality is kept: losing it would widen access.
        isPublicReadable: false, confidential: src.confidential, template: src.template, orgId,
        createdBy: meId, createdByName: base().actorName(req),
      });
      created = true;
      await lockTarget(projectId);
      if (src.autoTriage) await svc.updateProject(projectId, { autoTriage: true }, orgId);
    } else {
      await lockTarget(projectId);
      assertTargetUsable(await inspectTarget(req, normalizeTarget(rawTarget), header.project.maxFileSizeMb, header.project.template), header.project, confirmWiden);
    }

    const docFields = header.docs ? await (async () => {
      const planned = await docs().planDocs(orgId, projectId, header.docs.index);
      return { docChunks, docIndex: header.docs.index, docHashes: header.docs.chunkHashes, docPlan: planned.plan, docCodeMap: planned.codeMap, rootOrderBase: planned.rootOrderBase, docVisibility: resolvedVisibility, issueCodeMap: codeMap, importedAt: nowIso() };
    })() : {};
    await fileSvc.putPrivateJson(jobKey(projectId, importId), {
      ...docFields,
      // The contacts are in here in full, like the people: the file goes at finish or abort.
      ...(crmPlan ? { crm: header.crm, crmPlan: crmPlan.plan, crmRecords: crmPlan.records, crmSteps, crmSummary: crmPlan.summary } : {}),
      exportId, sourceOrg: header.manifest.source.orgName, fingerprint: header.fingerprint,
      people: header.people, mapping: mapping && typeof mapping === "object" ? mapping : {}, personalData: mode,
      ...(orgImport.members.length ? { archivedMembers: orgImport.members, orgImportId: orgImport.id } : {}),
      index: header.index, plan, codeMap, chunkHashes: header.chunkHashes, linkHashes: header.linkHashes, releases, releaseSteps, chunks, links, lockedExport,
    });
    await auditSvc.recordFromReq(req, "project.import_started", {
      strict: true,
      meta: { projectId, name: target.name, prefix: target.prefix, exportId, fingerprint: header.fingerprint, sourceOrg: header.manifest.source.orgName, issues: header.index.length, personalData: mode, createdProject: created, ...(crmPlan ? { crm: crmPlan.summary } : {}) },
    });
    if (!(await repo().transitionJob(orgId, importId, "starting", "running", nowIso()))) throw fail("ITK_ALREADY_USED", 409);
    return { token: signImportToken({ orgId, userId: meId, importId, projectId }), projectId, nextSeq: 1, totalSeq, phases: { ...(crmSteps ? { crmSteps } : {}), releaseSteps, chunks, links, docChunks }, prefix: target.prefix };
  } catch (e) {
    await unlockExport();
    if (targetLock) await repo().unlockExport(orgId, targetLock).catch(() => {});
    if (created) {
      await fileSvc.deletePrefixOneByOne(importPrefix(projectId, importId)).catch(() => {});
      await svc.deleteProjectMeta(projectId).catch((err) => console.error("itk begin cleanup failed:", err?.message || err));
    }
    await releasePrefix();
    await repo().transitionJob(orgId, importId, "starting", "aborted", nowIso()).catch((err) => console.error("itk begin cleanup failed:", err?.message || err));
    throw e;
  }
}

async function loadJob(req, token) {
  const claims = readImportToken(token, req);
  const row = await repo().get(req.activeOrgId, claims.importId);
  if (!row || (row.kind !== "project" && row.kind !== "docs") || row.userId !== claims.userId) throw fail("ITK_TOKEN_INVALID", 400);
  await assertTargetAccess(req, row.projectId);
  return { claims, row };
}

async function resumeImport(req, { exportId }) {
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const row = await repo().findRunning(orgId, String(exportId || ""), meId);
  if (!row) throw fail("ITK_NOT_RESUMABLE", 404);
  await assertTargetAccess(req, row.projectId);
  const job = await fileSvc.getPrivateJson(jobKey(row.projectId, row.importId));
  return {
    token: signImportToken({ orgId, userId: meId, importId: row.importId, projectId: row.projectId }),
    projectId: row.projectId, nextSeq: row.nextSeq, totalSeq: row.totalSeq, phases: { ...(job.crmSteps ? { crmSteps: job.crmSteps } : {}), releaseSteps: job.releaseSteps, chunks: job.chunks, links: job.links, docChunks: job.docChunks || 0 },
  };
}

// ── Import: files ───────────────────────────────────────────────────────────────────────────────

async function prepareChunkFiles(req, { token, chunk, files }) {
  const { claims, row } = await loadJob(req, token);
  if (row.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  const job = await fileSvc.getPrivateJson(jobKey(row.projectId, row.importId));
  const chunkNo = Number(chunk);
  const phase = phaseOf(job, row.nextSeq);
  const inDocs = phase.kind === "docs";
  if (!Number.isInteger(chunkNo) || chunkNo < 1 || chunkNo > (inDocs ? job.docChunks : job.chunks)) throw fail("ITK_INVALID", 400, "chunk");
  // Only the chunk about to run: an upload for any other would sit there unreferenced.
  if (phase.n !== chunkNo || (phase.kind !== "issues" && !inDocs)) throw Object.assign(fail("ITK_OUT_OF_ORDER", 409), { data: { nextSeq: row.nextSeq } });
  if (!Array.isArray(files) || files.length > PROJECT_LIMITS.CHUNK_FILES) throw fail("ITK_INVALID", 400, "files: invalid list");
  let accepted;
  if (inDocs) {
    accepted = await docs().prepareDocFiles(req, row, job, chunkNo, files);
  } else {
    const project = await svc.getProject(row.projectId);
    const maxBytes = fileSvc.resolveMaxFileSize(project);
    const { cleanFileName } = require("./itkFormat");
    accepted = [];
    for (const raw of files) {
      const id = typeof raw?.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : null;
      if (!id || !Number.isSafeInteger(raw.size) || raw.size < 0) throw fail("ITK_INVALID", 400, "files: invalid entry");
      const name = cleanFileName(raw.name, "files.name");
      if (raw.size > maxBytes) continue;
      const inline = raw.role === "inline";
      const contentType = inline ? fileSvc.imageUploadContentType(name, raw.contentType) : fileSvc.uploadContentType(name, raw.contentType);
      const s3Key = chunkFileKey({ id, name, role: inline ? "inline" : "attachment" }, row.projectId, claims.importId, chunkNo);
      accepted.push({ id, s3Key, contentType, size: raw.size });
    }
  }
  // Already-uploaded files are skipped, which is what makes a resumed import cheap.
  const stats = await base().statAll(accepted.map((a) => a.s3Key));
  const missing = accepted.filter((a) => !stats.get(a.s3Key));
  const totalBytes = missing.reduce((n, a) => n + a.size, 0);
  const orgId = req.activeOrgId;
  if (totalBytes && !(await repo().reserveBytes(orgId, claims.importId, totalBytes, JOB_MAX_BYTES))) throw fail("ITK_TOO_LARGE", 413, `more than ${JOB_MAX_BYTES} bytes of files`);
  // Whatever is handed out here but not used by the chunk is removed when the chunk completes.
  // A project's document chunks are numbered after its issue chunks: one row per chunk of either kind.
  const chunkRow = inDocs ? job.chunks + chunkNo : chunkNo;
  const prior = await repo().getChunk(orgId, claims.importId, chunkRow);
  await repo().putPreparedKeys(orgId, claims.importId, chunkRow, [...new Set([...(prior?.preparedKeys || []), ...accepted.map((a) => a.s3Key)])]);
  const expiresIn = Math.min(1800, 120 + Math.ceil(totalBytes / (128 * 1024)));
  const uploads = [];
  for (const a of missing) uploads.push({ fileId: a.id, url: await fileSvc.generateImportUploadUrl(a.s3Key, a.contentType, expiresIn, a.size), contentType: a.contentType });
  return { uploads };
}

// ── Import: chunks ──────────────────────────────────────────────────────────────────────────────

class OutOfTime extends Error {}

function phaseOf(job, at) {
  // Companies first: every ticket names one.
  const crmSteps = job.crmSteps || 0;
  if (at <= crmSteps) return { kind: "crm", n: at };
  const seq = at - crmSteps;
  if (seq <= job.releaseSteps) return { kind: "releases", n: seq };
  if (seq <= job.releaseSteps + job.chunks) return { kind: "issues", n: seq - job.releaseSteps };
  if (seq <= job.releaseSteps + job.chunks + job.links) return { kind: "links", n: seq - job.releaseSteps - job.chunks };
  return { kind: "docs", n: seq - job.releaseSteps - job.chunks - job.links };
}

async function importedByRef(projectId, importId) {
  const all = await svc.getIssuesByProject(projectId);
  return new Map(all.filter((i) => i.importedFrom?.importId === importId).map((i) => [i.importedFrom.importRef, i]));
}

async function runReleases(req, row, job, n, assertInTime) {
  const batch = job.releases.slice((n - 1) * RELEASE_BATCH, n * RELEASE_BATCH);
  const orgId = req.activeOrgId;
  const existing = new Set((await svc.getReleasesByProject(row.projectId)).map((r) => r.code));
  for (const r of batch) {
    assertInTime();
    if (existing.has(r.code)) continue;
    const release = await svc.createRelease(row.projectId, { code: r.code, title: r.title, scheduledDate: r.scheduledDate, isPublic: false }, req.actor, { silent: true });
    await getRepos().releaseRepo.update(orgId, row.projectId, release.id, { status: r.status, importId: row.importId });
  }
}

async function runIssues(req, row, job, n, body, { attempt, crashed }, assertInTime) {
  const orgId = req.activeOrgId;
  const meId = base().actorId(req);
  const importId = row.importId;
  if (hashChunk(body.issues, body.files) !== job.chunkHashes[n - 1]) throw fail("ITK_CHUNK_MISMATCH", 400);
  const indexMap = new Map(job.index.map((e) => [e.ref, e]));
  const parsed = parseIssueChunk(body, {
    seq: n, personRefs: new Set(job.people.map((p) => p.ref)), issueIndex: indexMap, releaseRefs: new Set(job.releases.map((r) => r.ref)),
    crmRefs: job.crm ? crmRefsOf(job.crm) : null,
  });
  const commentCount = parsed.issues.reduce((sum, i) => sum + i.comments.length, 0);
  if (row.commentCount + commentCount > PROJECT_LIMITS.COMMENTS_TOTAL) throw fail("ITK_TOO_LARGE", 413, `more than ${PROJECT_LIMITS.COMMENTS_TOTAL} comments`);
  const project = await svc.getProject(row.projectId);
  if (project.isPublicReadable === true) throw fail("ITK_TARGET_PUBLIC", 409);
  if (n === 1 && !row.createdProject && (await findForeignIssue(orgId, row.projectId, importId)).found) throw fail("ITK_PROJECT_NOT_EMPTY", 409);
  const [options, members, orgLang, releases] = await Promise.all([
    base().loadOptions(orgId), base().activeMembers(orgId, job.archivedMembers), svc.resolveOrgLang(orgId), svc.getReleasesByProject(row.projectId),
  ]);
  const map = base().validateMapping(job.mapping, { people: job.people, manifest: { exportedBy: null } }, members, options, meId);
  for (const i of parsed.issues) {
    map.resolveKey("status", options.status, i.status);
    map.resolveKey("type", options.type, i.type);
    map.resolveKey("priority", options.priority, i.priority);
    map.resolveKey("resolution", options.resolution, i.resolution);
  }

  const partition = base().partitionFiles(parsed.files, project);
  let files = partition.accepted;
  for (const f of files) if (f.role === "inline" && !base().fileIsAllowedInline(f)) throw fail("ITK_INVALID", 400, `inline image type not allowed: ${f.name}`);
  const keys = new Map(files.map((f) => [f.id, chunkFileKey(f, row.projectId, importId, n)]));
  const stats = await base().statAll([...keys.values()]);
  const maxBytes = fileSvc.resolveMaxFileSize(project);
  const missing = files.find((f) => !stats.get(keys.get(f.id)));
  if (missing) throw fail("ITK_FILE_MISSING", 400, missing.name);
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

  const { buildIssue, uniqueIds, scrub } = base().createIssueBuilder({
    people: job.people, map, mode: job.personalData, orgLang, meId, importerName: base().actorName(req), files,
    inlineFiles: files.filter((f) => f.role === "inline"), keys, stats, options, importId,
    exportId: job.exportId, sourceOrg: job.sourceOrg, fingerprint: job.fingerprint,
  });

  const ticket = job.crmPlan ? crm().createTicketBuilder(await svc.getTaxonomies(orgId).catch(() => []), { scrub, mode: job.personalData }) : null;
  const codeMap = new Map(Object.entries({ ...job.docCodeMap, ...job.codeMap }));
  const releaseIdByRef = new Map(job.releases.map((r) => [r.ref, releases.find((x) => x.code === r.code)?.id]));
  const prior = await repo().getChunk(orgId, importId, n);
  const ids = new Set(prior?.issueIds || []);
  const refs = { ...(prior?.issueRefs || {}) };
  // A run that stopped itself wrote down what it made. Only one that crashed has to look through the
  // project, since it may have died before writing.
  let known = new Map();
  if (attempt > 1) known = crashed ? await importedByRef(row.projectId, importId) : new Map(Object.entries(refs));
  const createdHere = new Map();
  const earlierChunks = new Map();
  const parentOf = async (ref) => {
    if (createdHere.has(ref)) return createdHere.get(ref);
    if (known.has(ref)) return known.get(ref).id;
    const seq = indexMap.get(ref)?.seq;
    if (!seq || seq === n) return undefined;
    if (!earlierChunks.has(seq)) earlierChunks.set(seq, await repo().getChunk(orgId, importId, seq));
    return earlierChunks.get(seq)?.issueRefs?.[ref]?.id;
  };

  const done = [];
  let outOfTime = null;
  try {
    for (const i of parsed.issues) {
      assertInTime();
      const already = known.get(i.ref);
      if (already) { createdHere.set(i.ref, already.id); ids.add(already.id); refs[i.ref] = { id: already.id, code: already.code }; continue; }
      const data = buildIssue(i, job.plan[i.ref], codeMap);
      if (i.parentRef) {
        const parentId = await parentOf(i.parentRef);
        if (!parentId) throw fail("ITK_INVALID", 400, `issues[${i.ref}].parentRef: parent was not imported`);
        data.parentId = parentId;
      }
      const releaseId = i.releaseRef ? releaseIdByRef.get(i.releaseRef) : null;
      if (releaseId) data.releaseId = releaseId;
      if (ticket) {
        const { fields, dropped } = ticket(i, job);
        Object.assign(data, fields);
        if (dropped) data.importedFrom.droppedCrm = dropped;
      }
      const item = await svc.createIssue(row.projectId, data, base().actorName(req), req.actor, { silent: true, skipMentionSync: true });
      const past = ticket ? crm().slaPatch(i) : null;
      if (past) await svc.updateIssueRaw(row.projectId, item.id, past);
      createdHere.set(i.ref, item.id);
      ids.add(item.id);
      refs[i.ref] = { id: item.id, code: item.code };
      done.push({ item, issue: i });
    }
  } catch (e) {
    if (!(e instanceof OutOfTime)) throw e;
    outOfTime = e;
  } finally {
    await repo().putChunk(orgId, importId, n, [...ids], refs);
  }

  const mentions = require("./mentionService");
  await Promise.all(done.flatMap(({ item }) => [
    { scope: "desc", text: item.description },
    ...(item.comments || []).map((x) => ({ scope: `comment#${x.id}`, text: x.content })),
  ].filter((m) => m.text).map((m) => mentions.syncMentions({ sourceProjectId: row.projectId, sourceIssueId: item.id, sourceCode: item.code, scope: m.scope, text: String(m.text) })
    .catch((e) => console.error("itk mention sync failed:", e?.message || e)))));
  for (const { item, issue } of done) {
    const commenters = [...new Set(issue.comments.map((c) => map.users.get(c.author)).filter(Boolean))];
    if (commenters.length) svc.addInvolved(row.projectId, item.id, commenters, uniqueIds(issue.assignees)).catch(() => {});
  }
  if (outOfTime) throw outOfTime;

  const referenced = new Set(parsed.issues.flatMap((i) => [...i.attachments, ...i.comments.flatMap((c) => c.attachments)]));
  const allText = parsed.issues.map((i) => [i.description, ...i.comments.map((c) => c.content)].join("\n")).join("\n");
  const usedKeys = new Set(files.filter((f) => (f.role === "inline" ? allText.includes(f.originalUrl) : referenced.has(f.id))).map((f) => keys.get(f.id)));
  return { created: done.length, comments: commentCount, unusedKeys: (prior?.preparedKeys || []).filter((k) => !usedKeys.has(k)) };
}

async function runLinks(req, row, job, n, rawLinks, attempt, assertInTime) {
  if (hashLinkBatch(rawLinks) !== job.linkHashes[n - 1]) throw fail("ITK_CHUNK_MISMATCH", 400);
  const orgId = req.activeOrgId;
  const indexMap = new Map(job.index.map((e) => [e.ref, e]));
  const links = parseLinkBatch(rawLinks, indexMap);
  const [options, members, orgLang] = await Promise.all([base().loadOptions(orgId), base().activeMembers(orgId, job.archivedMembers), svc.resolveOrgLang(orgId)]);
  const map = base().validateMapping(job.mapping, { people: job.people, manifest: { exportedBy: null } }, members, options, base().actorId(req));
  const { scrub } = base().createIssueBuilder({
    people: job.people, map, mode: job.personalData, orgLang, meId: base().actorId(req), importerName: "", files: [], inlineFiles: [], keys: new Map(), stats: new Map(), options, importId: row.importId,
    exportId: job.exportId, sourceOrg: job.sourceOrg, fingerprint: job.fingerprint,
  });
  const seqs = new Set(links.flatMap((l) => [l.from, l.targetRef]).filter(Boolean).map((r) => indexMap.get(r).seq));
  const chunkRows = await Promise.all([...seqs].map((seq) => repo().getChunk(orgId, row.importId, seq)));
  const byRef = new Map(chunkRows.flatMap((c) => Object.entries(c?.issueRefs || {})));
  const meId = base().actorId(req);
  for (const l of links) {
    assertInTime();
    const source = byRef.get(l.from);
    if (!source) continue;
    const target = l.targetRef ? byRef.get(l.targetRef) : null;
    const existing = attempt > 1 ? await linkSvc.listLinks(row.projectId, source.id) : [];
    if (target) {
      if (existing.some((x) => x.targetIssueId === target.id)) continue;
      await linkSvc.createLink(row.projectId, source.id, { relation: l.relation, targetProjectId: row.projectId, targetIssueId: target.id, targetCode: target.code, sourceCode: source.code }, meId);
    } else {
      const scrubbedUrl = scrub(l.url);
      const url = /^https?:\/\//i.test(scrubbedUrl) ? scrubbedUrl : "";
      const note = scrub([l.targetCode, l.targetTitle, l.note].filter(Boolean).join(" · ")).slice(0, 1000);
      if (!url && !note) continue;
      if (existing.some((x) => x.externalRef?.note === (note || url))) continue;
      await linkSvc.createLink(row.projectId, source.id, { relation: l.relation, externalRef: { ...(url ? { url } : {}), note: note || url } }, meId);
    }
  }
}

async function commitChunk(req, { token, seq: rawSeq, issues, files, links, docs: docRecords, versions, comments }) {
  const deadline = (req.itkStartedAt || Date.now()) + CHUNK_BUDGET_MS;
  const { row } = await loadJob(req, token);
  if (row.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  const seq = Number(rawSeq);
  if (!Number.isInteger(seq) || seq < 1 || seq > row.totalSeq) throw fail("ITK_INVALID", 400, "seq");
  if (seq < row.nextSeq) return { done: true, nextSeq: row.nextSeq, repeated: true };
  if (seq > row.nextSeq) throw Object.assign(fail("ITK_OUT_OF_ORDER", 409), { data: { nextSeq: row.nextSeq } });

  const orgId = req.activeOrgId;
  const job = await fileSvc.getPrivateJson(jobKey(row.projectId, row.importId));
  const now = Date.now();
  // A lease left on the row means the last run never reached its end.
  const crashed = !!row.leaseUntil;
  const attempt = await repo().beginChunk(orgId, row.importId, seq, new Date(now).toISOString(), new Date(now + CHUNK_LEASE_MS).toISOString());
  if (attempt === null) throw fail("ITK_CHUNK_BUSY", 409);

  const assertInTime = () => { if (Date.now() > deadline) throw new OutOfTime(); };
  const phase = phaseOf(job, seq);
  try {
    let result = { created: 0, comments: 0, versions: 0, unusedKeys: [] };
    if (phase.kind === "crm") await crm().runCrmStep(req, row, job, phase.n, assertInTime);
    else if (phase.kind === "releases") await runReleases(req, row, job, phase.n, assertInTime);
    else if (phase.kind === "issues") result = await runIssues(req, row, job, phase.n, { issues, files }, { attempt, crashed }, assertInTime);
    else if (phase.kind === "links") await runLinks(req, row, job, phase.n, links, attempt, assertInTime);
    else result = await docs().runDocChunk(req, row, job, phase.n, { docs: docRecords, versions, comments, files }, { attempt }, assertInTime);
    await repo().endChunk(orgId, row.importId, seq, nowIso(), true, result.comments, result.versions || 0);
    // Only now: a chunk that has to run again still needs everything it was given.
    await fileSvc.deleteKeysOneByOne(result.unusedKeys).catch((e) => console.error("itk unused upload delete failed:", e?.message || e));
    return { done: true, nextSeq: seq + 1, created: result.created };
  } catch (e) {
    await repo().endChunk(orgId, row.importId, seq, nowIso(), false).catch((err) => console.error("itk endChunk failed:", err?.message || err));
    if (e instanceof OutOfTime) return { done: false, nextSeq: seq };
    if (e?.statusCode && e.statusCode < 500) throw e;
    console.error("itk chunk failed:", e?.stack || e);
    throw fail("ITK_CHUNK_FAILED", 422);
  }
}

async function finishImport(req, { token }) {
  const { claims, row } = await loadJob(req, token);
  if (row.status === "committed") return { projectId: row.projectId, done: true };
  if (row.status !== "running") throw fail("ITK_ALREADY_USED", 409);
  if (row.nextSeq <= row.totalSeq) throw Object.assign(fail("ITK_OUT_OF_ORDER", 409), { data: { nextSeq: row.nextSeq } });
  const orgId = req.activeOrgId;
  const job = await fileSvc.getPrivateJson(jobKey(row.projectId, row.importId));
  const docsOnly = row.kind === "docs";
  const project = docsOnly ? null : await svc.getProject(row.projectId);
  // The record comes first: a failure here leaves the job running and the call repeatable.
  await auditSvc.recordFromReq(req, docsOnly ? "doc.imported" : "project.imported", {
    strict: true,
    meta: docsOnly
      ? { spaceId: row.projectId, exportId: job.exportId, fingerprint: job.fingerprint, sourceOrg: job.sourceOrg, docs: job.docIndex.length, personalData: job.personalData }
      : { projectId: row.projectId, name: project?.name || null, prefix: project?.prefix || null, exportId: job.exportId, fingerprint: job.fingerprint, sourceOrg: job.sourceOrg, issues: job.index.length, docs: job.docIndex?.length || 0, personalData: job.personalData, createdProject: row.createdProject, ...(job.crmSummary ? { crm: job.crmSummary } : {}) },
  });
  if (!(await repo().transitionJob(orgId, claims.importId, "running", "committed", nowIso()))) {
    // Another call finished it, or an abort took it first.
    const current = await repo().get(orgId, claims.importId);
    if (current?.status === "committed") return { projectId: row.projectId, done: true };
    throw fail("ITK_ALREADY_USED", 409);
  }
  // The job file holds the people in the file. Nothing needs it now.
  await fileSvc.deleteKeysOneByOne([jobKey(row.projectId, row.importId)]).catch((e) => console.error("itk job delete failed:", e?.message || e));
  if (job.lockedExport) await repo().unlockExport(orgId, { projectId: PROJECT_LOCK, exportId: job.exportId, importId: row.importId }).catch(() => {});
  await repo().unlockExport(orgId, { projectId: TARGET_LOCK, exportId: row.projectId, importId: row.importId }).catch(() => {});
  return { projectId: row.projectId, done: true, code: docsOnly ? job.docPlan[job.docIndex[0].ref].code : job.plan[job.index[0].ref] };
}

// ── Import: abort ───────────────────────────────────────────────────────────────────────────────

// Looks for an issue this job did not make, a page at a time so a large project is never held in
// memory.
async function findForeignIssue(orgId, projectId, importId) {
  let cursor = null;
  for (;;) {
    const { items, nextCursor } = await issueRepo().listByProject(orgId, projectId, { limit: SCAN_PAGE, cursor });
    if (items.some((i) => i.importedFrom?.importId !== importId)) return { found: true };
    if (!nextCursor) return { found: false };
    cursor = nextCursor;
  }
}

// Removes what this job made and nothing else. Anyone's sub-issue under an imported issue stays, as a
// top-level one.
async function removeOwnRecords(orgId, row, actor, inTime) {
  const { importId, projectId } = row;
  let cursor = null;
  do {
    const { items, nextCursor } = await issueRepo().listByProject(orgId, projectId, { limit: SCAN_PAGE, cursor });
    for (const i of items) {
      if (!inTime()) return false;
      if (i.importedFrom?.importId === importId) {
        for (const l of await linkSvc.listLinks(projectId, i.id).catch(() => [])) await linkSvc.deleteLink(projectId, i.id, l.id).catch(() => {});
        await svc.deleteIssue(projectId, i.id, actor, { silent: true });
      } else if (i.parentId) {
        const parent = await svc.getIssue(projectId, i.parentId);
        if (!parent || parent.importedFrom?.importId === importId) await svc.updateIssueRaw(projectId, i.id, { parentId: null });
      }
    }
    cursor = nextCursor;
  } while (cursor);
  for (const r of await svc.getReleasesByProject(projectId)) {
    if (!inTime()) return false;
    if (r.importId === importId) await getRepos().releaseRepo.delete(orgId, projectId, r.id);
  }
  return true;
}

// Anything in the project that this job did not put there, once the job's own records are gone.
async function holdsOtherWork(orgId, row) {
  const { importId, projectId } = row;
  const project = await svc.getProject(projectId);
  if (!project) return false;
  if (project.updatedBy || project.webhookUrl) return true;
  const [jobs, docs, releases, webhooks, issue] = await Promise.all([
    repo().listJobsByProject(orgId, projectId), getRepos().documentRepo.listBySpace(orgId, projectId), svc.getReleasesByProject(projectId),
    getRepos().webhookRepo.listByProject(orgId, projectId), findForeignIssue(orgId, projectId, importId),
  ]);
  return issue.found || docs.length > 0 || releases.length > 0 || webhooks.length > 0 || jobs.some((j) => j.importId !== importId && j.status !== "aborted");
}

// A project this job created goes too, but only while nobody else has used it.
async function removeProjectIfUnused(orgId, row, inTime) {
  const { importId, projectId } = row;
  const project = await svc.getProject(projectId);
  if (!project) return { done: true, keptProject: false };
  let cursor = row.abortState?.cursor || null;
  let archivedHere = row.abortState?.archivedHere === true;
  const keep = async () => {
    if (archivedHere) await svc.archiveProject(projectId, false);
    return { done: true, keptProject: true };
  };
  if (await holdsOtherWork(orgId, row)) return keep();
  if (project.archived !== true) { await svc.archiveProject(projectId, true); archivedHere = true; }
  for (;;) {
    // Archiving takes a project off the screens, but a master can still add to it: look again every time.
    if (await holdsOtherWork(orgId, row)) return keep();
    if (!inTime()) { await repo().transitionJob(orgId, importId, "aborting", "aborting", nowIso(), { ...row.abortState, cursor, archivedHere }); return { done: false }; }
    const res = await svc.purgeProjectBatch(projectId, cursor);
    if (res.done) break;
    cursor = res.cursor;
  }
  await svc.releaseProjectPrefix(orgId, project.prefix, importId);
  return { done: true, keptProject: false };
}

async function abortStep(orgId, row, deadline, actor) {
  const inTime = () => Date.now() < deadline;
  const { importId, projectId } = row;
  if (!(await fileSvc.deletePrefixOneByOne(importPrefix(projectId, importId), { until: deadline }))) return { done: false };
  if (!(await fileSvc.deletePrefixOneByOne(`upload/editor-images/${inlineStem(importId)}`, { until: deadline }))) return { done: false };
  if (row.kind !== "docs" && !(await removeOwnRecords(orgId, row, actor, inTime))) return { done: false };
  if (row.kind !== "docs" && !(await crm().removeOwnCrm(orgId, row, inTime))) return { done: false };
  if (!(await docs().removeOwnDocs(orgId, row, inTime))) return { done: false };
  const stoppedAt = await docs().removePreparedFiles(orgId, row, row.totalSeq, row.abortState?.preparedFrom || 1, inTime);
  if (stoppedAt) { await repo().transitionJob(orgId, importId, "aborting", "aborting", nowIso(), { ...row.abortState, preparedFrom: stoppedAt }); return { done: false }; }
  const result = row.createdProject ? await removeProjectIfUnused(orgId, row, inTime) : { done: true, keptProject: false };
  if (!result.done) return result;
  await repo().deleteChunks(orgId, importId);
  await repo().transitionJob(orgId, importId, "aborting", "aborted", nowIso());
  return result;
}

async function abortImport(req, { token }) {
  const deadline = (req.itkStartedAt || Date.now()) + ABORT_BUDGET_MS;
  const { claims, row } = await loadJob(req, token);
  const orgId = req.activeOrgId;
  if (row.status === "aborted") return { done: true };
  if (row.status === "committed") throw fail("ITK_ALREADY_USED", 409);
  if (row.status === "running" && !(await repo().transitionJob(orgId, claims.importId, "running", "aborting", nowIso(), undefined, { leaseFree: true }))) {
    const latest = await repo().get(orgId, claims.importId);
    if (latest?.status === "running") throw fail("ITK_CHUNK_BUSY", 409);
    if (latest?.status === "committed") throw fail("ITK_ALREADY_USED", 409);
  }
  const current = await repo().get(orgId, claims.importId);
  const result = await abortStep(orgId, current, deadline, req.actor);
  if (result.done) {
    await releaseJobLock(orgId, row);
    await auditSvc.recordFromReq(req, row.kind === "docs" ? "doc.import_aborted" : "project.import_aborted", { meta: { projectId: row.projectId, exportId: row.exportId, keptProject: result.keptProject } });
  }
  return result;
}

function releaseJobLock(orgId, row) {
  return Promise.all([
    repo().unlockExport(orgId, { projectId: PROJECT_LOCK, exportId: row.exportId, importId: row.importId }).catch(() => {}),
    repo().unlockExport(orgId, { projectId: TARGET_LOCK, exportId: row.projectId, importId: row.importId }).catch(() => {}),
  ]);
}

async function assertNotImporting(orgId, projectId) {
  if (await repo().isLocked(orgId, { projectId: TARGET_LOCK, exportId: projectId, now: nowIso() })) throw fail("ITK_IMPORT_RUNNING", 409);
}

// A job nobody came back to. Called from the import sweep; never makes a request wait.
async function sweepJobs(orgId) {
  const now = Date.now();
  const stale = await repo().listStaleJobs(orgId, new Date(now - RUNNING_STALE_MS).toISOString(), new Date(now - ABORTING_STALE_MS).toISOString(), 3);
  for (const row of stale) {
    if (row.status !== "aborting" && !(await repo().transitionJob(orgId, row.importId, row.status, "aborting", nowIso(), undefined, { leaseFree: true }))) continue;
    const current = await repo().get(orgId, row.importId);
    const result = await abortStep(orgId, current, Date.now() + SWEEP_BUDGET_MS, { type: "system" });
    if (result.done) {
      await releaseJobLock(orgId, row);
      await auditSvc.recordAudit(row.userId, { eventType: row.kind === "docs" ? "doc.import_aborted" : "project.import_aborted", orgId, meta: { projectId: row.projectId, exportId: row.exportId, keptProject: result.keptProject, reason: "idle" } });
    }
  }
}

module.exports = { exportProjectPage, importContext, beginImport, resumeImport, prepareChunkFiles, commitChunk, finishImport, abortImport, sweepJobs, assertNotImporting, planCodes, chunkFileKey, jobKey, signImportToken };
