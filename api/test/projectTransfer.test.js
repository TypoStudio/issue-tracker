// IST-89-2 — moving a whole project. Runs the real service over an in-memory store with the same
// single-winner contract the two repositories implement (checked against the real backends in E2E).

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const svc = require("../src/services/issueManagerService");
const authSvc = require("../src/services/authService");
const fileSvc = require("../src/services/fileService");
const linkSvc = require("../src/services/issueLinkService");
const visSvc = require("../src/services/issueVisibility");
const customFieldSvc = require("../src/services/customFieldService");
const auditSvc = require("../src/services/auditService");
const orgSvc = require("../src/services/orgService");
const { getRepos } = require("../src/repositories");
const transfer = require("../src/services/projectTransferService");
const { hashChunk, hashLinkBatch } = require("../src/services/itkFormat");
const ctrl = require("../src/controllers/projectTransferController");
const base = require("../src/services/issueTransferService");
const { requiredScopesFor, DENY } = require("../src/config/scopePolicy");

const ORG = "org_1";
const ME = "me@t.example";

function fakeRepo() {
  const rows = new Map(); const chunks = new Map(); const locks = new Map();
  const to = (id, from, patch) => { const r = rows.get(id); if (!r || r.status !== from) return false; Object.assign(r, patch); return true; };
  return {
    rows, chunks, locks,
    get: async (_o, id) => rows.get(id) || null,
    createJob: async (_o, r) => { if (rows.has(r.importId)) return false; rows.set(r.importId, { kind: "project", status: r.status || "running", nextSeq: 1, attempt: 0, commentCount: 0, leaseUntil: null, abortState: null, issueIds: [], inlineKeys: [], updatedAt: r.now, ...r, status: r.status || "running" }); return true; },
    beginChunk: async (_o, id, seq, now, leaseUntil) => { const r = rows.get(id); if (!r || r.status !== "running" || r.nextSeq !== seq || (r.leaseUntil && r.leaseUntil >= now)) return null; r.leaseUntil = leaseUntil; r.attempt++; r.updatedAt = now; return r.attempt; },
    endChunk: async (_o, id, seq, now, advance, comments = 0) => { const r = rows.get(id); if (!r || r.nextSeq !== seq) return false; r.leaseUntil = null; r.updatedAt = now; if (advance) { r.nextSeq = seq + 1; r.attempt = 0; r.commentCount += comments; } return true; },
    putChunk: async (_o, id, seq, ids, issueRefs = {}) => { chunks.set(`${id}#${seq}`, { preparedKeys: [], ...chunks.get(`${id}#${seq}`), issueIds: ids, issueRefs }); },
    putPreparedKeys: async (_o, id, seq, keys) => { chunks.set(`${id}#${seq}`, { issueIds: [], ...chunks.get(`${id}#${seq}`), preparedKeys: keys }); },
    getChunk: async (_o, id, seq) => chunks.get(`${id}#${seq}`) || null,
    deleteChunks: async (_o, id) => { for (const k of [...chunks.keys()]) if (k.startsWith(`${id}#`)) chunks.delete(k); },
    reserveBytes: async (_o, id, bytes, max) => { const r = rows.get(id); if ((r.bytesReserved || 0) + bytes > max) return false; r.bytesReserved = (r.bytesReserved || 0) + bytes; return true; },
    transitionJob: async (_o, id, from, status, now, abortState, { leaseFree } = {}) => {
      if (leaseFree && rows.get(id)?.leaseUntil >= now) return false;
      return to(id, from, { status, updatedAt: now, ...(abortState !== undefined ? { abortState } : {}) });
    },
    listJobsByProject: async (_o, projectId) => [...rows.values()].filter((r) => r.projectId === projectId),
    findRunning: async (_o, exportId, userId) => [...rows.values()].find((r) => r.status === "running" && r.exportId === exportId && r.userId === userId) || null,
    listStaleJobs: async (_o, rb, ab) => [...rows.values()].filter((r) => (r.status === "running" && r.updatedAt < rb) || ((r.status === "aborting" || r.status === "starting") && r.updatedAt < ab)),
    listSweepable: async () => [],
    isLocked: async (_o, l) => { const c = locks.get(`${l.projectId}|${l.exportId}`); return !!c && c.lockedUntil >= l.now; },
    lockExport: async (_o, l) => { const k = `${l.projectId}|${l.exportId}`; const c = locks.get(k); if (c && c.lockedUntil >= l.now) return false; locks.set(k, l); return true; },
    unlockExport: async (_o, l) => { const k = `${l.projectId}|${l.exportId}`; if (locks.get(k)?.importId === l.importId) locks.delete(k); },
  };
}

// Companies and contacts, keyed by id, with the same create/list/delete contract as accountRepo.
function fakeAccounts() {
  const accounts = new Map();
  const contacts = new Map();
  const strip = (x) => (x ? JSON.parse(JSON.stringify(x)) : null);
  return {
    accounts, contacts,
    createAccount: async (_o, a) => { const id = a.id || `acc-${accounts.size + 1}`; if (accounts.has(id)) throw new Error("exists"); const row = { serviceTypes: [], memo: "", ...a, id }; accounts.set(id, row); return strip(row); },
    getAccount: async (_o, id) => strip(accounts.get(id)),
    listAccounts: async () => [...accounts.values()].map(strip),
    deleteAccount: async (_o, id) => { accounts.delete(id); for (const [k, c] of contacts) if (c.accountId === id) contacts.delete(k); },
    createContact: async (_o, accountId, c) => { const id = c.id || `con-${contacts.size + 1}`; if (contacts.has(id)) throw new Error("exists"); const row = { ...c, id, accountId }; contacts.set(id, row); return strip(row); },
    listContacts: async (_o, accountId) => [...contacts.values()].filter((c) => c.accountId === accountId).map(strip),
    deleteContact: async (_o, _a, id) => { contacts.delete(id); },
    listImported: async (_o, importId) => ({
      accounts: [...accounts.values()].filter((a) => a.importedFrom?.importId === importId).map(strip),
      contacts: [...contacts.values()].filter((c) => c.importedFrom?.importId === importId).map(strip),
    }),
  };
}

function harness(over = {}) {
  const projects = new Map(Object.entries(over.projects || {}));
  const issues = new Map();
  const releases = new Map();
  const links = [];
  const objects = new Map();
  const json = new Map();
  const audit = [];
  const repo = fakeRepo();
  getRepos().itkImportRepo = repo;
  const docs = [];
  const webhooks = [];
  getRepos().webhookRepo = { listByProject: async (_o, id) => webhooks.filter((w) => w.projectId === id) };
  getRepos().documentRepo = { listBySpace: async (_o, id) => docs.filter((d) => d.spaceId === id), listPage: async (_o, id) => ({ items: docs.filter((d) => d.spaceId === id), nextCursor: null }) };
  getRepos().issueRepo = {
    listByProject: async (_o, pid, { limit, cursor }) => {
      const all = [...issues.values()].filter((i) => i.projectId === pid);
      const at = Number(cursor || 0);
      return { items: all.slice(at, at + limit), nextCursor: at + limit < all.length ? String(at + limit) : null };
    },
  };
  const crmStore = fakeAccounts();
  getRepos().accountRepo = crmStore;
  getRepos().releaseRepo = { update: async (_o, _p, id, patch) => Object.assign(releases.get(id), patch), delete: async (_o, _p, id) => releases.delete(id) };
  const purged = [];
  let uid = 0;
  Object.assign(svc, {
    getProject: async (id) => projects.get(id) || null,
    getProjects: async () => [...projects.values()],
    getTeams: async () => [{ id: "t1", name: "팀" }],
    getProjectOrgId: async () => ORG,
    createProject: async (p) => { const id = p.id || `proj-${++uid}`; const row = { ...p, id }; projects.set(id, row); return row; },
    updateProject: async (id, patch) => Object.assign(projects.get(id), patch),
    deleteProjectMeta: async (id) => projects.delete(id),
    archiveProject: async (id, archived) => { projects.get(id).archived = archived !== false; },
    purgeProjectBatch: async (id) => { for (const [k, v] of issues) if (v.projectId === id) issues.delete(k); projects.delete(id); purged.push(id); return { done: true }; },
    getIssuesByProject: async (pid) => [...issues.values()].filter((i) => i.projectId === pid),
    getAllIssues: async () => [...issues.values()],
    getIssue: async (_p, id) => issues.get(id) || null,
    getOrgIssueCodeSet: async () => new Set([...issues.values()].map((i) => i.code)),
    confidentialProjectIdSet: async () => new Set(over.confidential ? [...projects.keys()] : []),
    getStatusOptions: async () => [{ key: "backlog", label: "B", category: "todo" }, { key: "done", label: "D", category: "done" }],
    getTypeOptions: async () => [{ key: "task", label: "T" }],
    getResolutionOptions: async () => [{ key: "fixed", label: "F" }],
    resolveOrgLang: async () => "ko",
    getTaxonomies: async () => over.taxonomies || [],
    deriveCategory: (k, o) => (o.find((x) => x.key === k) || {}).category || "todo",
    createIssue: async (projectId, data, by, actor, opts) => {
      if (over.onCreate) await over.onCreate(data);
      const id = `iss-${++uid}`;
      const item = { id, projectId, ...data };
      issues.set(id, item);
      assert.equal(opts.silent, true);
      return item;
    },
    deleteIssue: async (_p, id) => issues.delete(id),
    updateIssueRaw: async (_p, id, patch) => Object.assign(issues.get(id), patch),
    addInvolved: async () => {},
    getReleasesByProject: async (pid) => [...releases.values()].filter((r) => r.projectId === pid),
    createRelease: async (projectId, r, _a, opts) => { assert.equal(opts.silent, true); const id = `rel-${++uid}`; const row = { id, projectId, ...r, status: "planned" }; releases.set(id, row); return row; },
  });
  authSvc.getAllUsers = async () => [
    { userId: ME, name: "나", email: ME, actorType: "human" },
    { userId: "kim@t.example", name: "김", email: "kim@t.example", actorType: "human" },
  ];
  Object.assign(fileSvc, {
    generateImportUploadUrl: async (key, ct) => `put:${key}:${ct}`,
    generateDownloadUrl: async (key) => `get:${key}`,
    statObject: async (key) => objects.get(key) || null,
    assertStoredImage: async () => {},
    putPrivateJson: async (k, v) => { json.set(k, JSON.parse(JSON.stringify(v))); },
    getPrivateJson: async (k) => json.get(k),
    deleteKeysOneByOne: async (keys) => keys.forEach((k) => { json.delete(k); objects.delete(k); }),
    deletePrefixOneByOne: async (prefix) => { for (const k of [...objects.keys(), ...json.keys()]) if (k.startsWith(prefix)) { objects.delete(k); json.delete(k); } return true; },
  });
  Object.assign(linkSvc, {
    createLink: async (projectId, issueId, body) => { const l = { id: `l${links.length + 1}`, projectId, issueId, ...body, targetIssueId: body.targetIssueId || null }; links.push(l); return l; },
    deleteLink: async (_p, _i, id) => { links.splice(links.findIndex((l) => l.id === id), 1); },
    listLinks: async (_p, id) => links.filter((l) => l.issueId === id),
  });
  require("../src/services/mentionService").syncMentions = async () => ({});
  customFieldSvc.listCustomFields = async () => [];
  visSvc.buildViewer = async () => over.viewer || { isManager: true };
  auditSvc.recordFromReq = async (_r, type, opts) => { if (over.auditFails) throw new Error("audit down"); audit.push({ type, ...opts }); };
  auditSvc.recordAudit = async (userId, args) => { audit.push({ type: args.eventType, userId, ...args }); };
  orgSvc.getOrgById = async () => ({ slug: "acme", name: "에이크미" });
  const req = {
    user: { sub: ME }, actor: { userId: ME, type: "human" }, activeOrgId: ORG, headers: {},
    currentUser: { userId: ME, name: "나", platformRole: over.role === "leader" ? "platform_user" : "platform_admin", projectIds: over.projectIds || [], memberships: [{ orgId: ORG, userRole: over.role || "master" }] },
  };
  return { projects, issues, releases, links, objects, json, audit, repo, req, purged, docs, webhooks, crmStore };
}

function sourceFile(n = 3) {
  const issues = [];
  const index = [];
  for (let c = 1; c <= n; c++) {
    issues.push({
      ref: `i${c}`, parentRef: null, code: `SRC-${c}`, title: `이슈 ${c}`, description: c === 1 ? "[[SRC-2]] 와 [[NOPE-1]]" : "", status: "backlog", type: "task", priority: "high",
      reporter: "p2", assignees: ["p1"], watchers: [], attachments: c === 1 ? [{ file: "f1" }] : [], releaseRef: "r1",
      comments: [{ ref: "c1", author: "p2", content: "gone@s.example 확인", attachments: [] }], links: [],
    });
    index.push({ ref: `i${c}`, parentRef: null, code: `SRC-${c}`, seq: c });
  }
  issues.push({ ref: "s1", parentRef: "i1", code: "SRC-1-1", title: "하위", status: "backlog", assignees: [], watchers: [], attachments: [], comments: [], links: [] });
  index.push({ ref: "s1", parentRef: "i1", code: "SRC-1-1", seq: n });
  return {
    header: {
      manifest: { format: "itk", formatVersion: 1, kind: "project", exportId: "e-1", exportedBy: "p1", chunks: n, source: { orgName: "원본" } },
      project: { name: "원본", prefix: "SRC", color: "#112233", maxFileSizeMb: 3, confidential: true },
      releases: [{ ref: "r1", code: "v1.0", title: "첫", status: "completed" }],
      people: [{ ref: "p1", name: "내보낸", email: "x@s.example" }, { ref: "p2", name: "홍길동", email: "gone@s.example" }],
      index, values: { status: ["backlog"], type: ["task"], priority: ["high"], resolution: [] }, linkBatches: 1,
    },
    chunks: Array.from({ length: n }, (_, k) => ({
      files: k === 0 ? [{ id: "f1", path: "files/f1/a.txt", name: "a.txt", size: 5, contentType: "text/plain", role: "attachment" }] : [],
      issues: issues.filter((i) => index.find((e) => e.ref === i.ref).seq === k + 1),
    })),
    links: n >= 2
      ? [{ from: "i1", relation: "blocks", targetRef: "i2" }, { from: "i2", relation: "relates-to", targetCode: "OUT-1", note: "gone@s.example" }]
      : [{ from: "i1", relation: "relates-to", targetCode: "OUT-1", note: "gone@s.example" }],
  };
}

const MAPPING = { users: { p1: ME }, status: {}, type: {}, priority: {}, resolution: {}, customField: {}, defaultResolution: "fixed" };
const newTarget = { mode: "new", name: "새 프로젝트", prefix: "new", orgWide: true };

async function begin(h, file = sourceFile(), extra = {}) {
  file.header.chunkHashes = file.chunks.map((c) => hashChunk(c.issues, c.files));
  file.header.linkHashes = file.header.linkBatches ? [hashLinkBatch(file.links)] : [];
  return transfer.beginImport(h.req, { target: newTarget, payload: file.header, mapping: MAPPING, personalData: undefined, confirmWiden: true, ...extra });
}

async function uploadChunk(h, job, n, file) {
  const { uploads } = await transfer.prepareChunkFiles(h.req, { token: job.token, chunk: n, files: file.chunks[n - 1].files });
  for (const u of uploads) {
    const key = u.url.split(":")[1];
    h.objects.set(key, { size: 5 });
  }
}

async function runAll(h, job, file) {
  for (let seq = job.nextSeq; seq <= job.totalSeq; seq++) {
    const { releaseSteps, chunks } = job.phases;
    if (seq <= releaseSteps) { assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq })).done); continue; }
    if (seq <= releaseSteps + chunks) {
      const n = seq - releaseSteps;
      await uploadChunk(h, job, n, file);
      assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq, ...file.chunks[n - 1] })).done);
      continue;
    }
    assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq, links: file.links })).done);
  }
}

test("tokens cannot reach any project transfer route", () => {
  for (const p of ["context", "begin", "resume", "prepare", "chunk", "finish", "abort"]) assert.equal(requiredScopesFor("POST", `/api/manage/transfer/projects/${p}`), DENY);
  assert.equal(requiredScopesFor("GET", "/api/manage/transfer/projects/p/export"), DENY);
});

test("begin: creates a private project and plans codes that keep the source numbers", async () => {
  const h = harness();
  const job = await begin(h);
  const project = h.projects.get(job.projectId);
  assert.equal(project.prefix, "NEW");
  assert.equal(project.isPublicReadable, false, "never public just because the source was");
  assert.equal(project.confidential, true, "confidentiality is kept");
  const plan = [...h.json.values()][0].plan;
  assert.deepEqual([plan.i1, plan.i2, plan.s1], ["NEW-1", "NEW-2", "NEW-1-1"]);
  assert.deepEqual(job.phases, { releaseSteps: 1, chunks: 3, links: 1, docChunks: 0 });
});

test("begin: a prefix or name in use, or a bad prefix, is refused before anything is created", async () => {
  const h = harness({ projects: { a: { id: "a", name: "기존", prefix: "NEW" } } });
  await assert.rejects(begin(h), (e) => e.errorCode === "ITK_PREFIX_TAKEN");
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "new", name: "기존", prefix: "OTHER" } }), (e) => e.errorCode === "ITK_NAME_TAKEN");
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "new", name: "x", prefix: "1bad" } }), (e) => e.errorCode === "ITK_INVALID");
  assert.equal(h.projects.size, 1);
});

test("begin: only a master can create a project", async () => {
  const h = harness({ role: "leader", projectIds: [] });
  await assert.rejects(begin(h), (e) => e.errorCode === "ITK_FORBIDDEN_NEW_PROJECT");
});

test("begin: an existing project must be empty, of the file's kind, not archived, and reachable", async () => {
  const h = harness({ projects: { full: { id: "full", name: "F", prefix: "F" }, crm: { id: "crm", name: "C", prefix: "C", template: "crm" }, old: { id: "old", name: "O", prefix: "O", archived: true } } });
  h.issues.set("x", { id: "x", projectId: "full", code: "F-1" });
  const go = (projectId) => begin(h, sourceFile(), { target: { mode: "existing", projectId } });
  await assert.rejects(go("full"), (e) => e.errorCode === "ITK_PROJECT_NOT_EMPTY");
  await assert.rejects(go("crm"), (e) => e.errorCode === "ITK_TEMPLATE_MISMATCH");
  await assert.rejects(go("old"), (e) => e.errorCode === "ITK_PROJECT_ARCHIVED");
  const leader = harness({ role: "leader", projectIds: [], projects: { e: { id: "e", name: "E", prefix: "E" } } });
  await assert.rejects(begin(leader, sourceFile(), { target: { mode: "existing", projectId: "e" } }), (e) => e.statusCode === 403);
});

test("begin: a mapping that names a stranger or a value this org lacks is refused", async () => {
  const h = harness();
  await assert.rejects(begin(h, sourceFile(), { mapping: { ...MAPPING, users: { p2: "stranger@x" } } }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
  const f = sourceFile();
  f.header.values.status = ["weird"];
  await assert.rejects(begin(h, f), (e) => e.errorCode === "ITK_MAPPING_INVALID");
  assert.equal(h.projects.size, 0);
});

test("a full run imports releases, issues, sub-issues, comments and links, then finishes", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await runAll(h, job, file);
  const { projectId } = await transfer.finishImport(h.req, { token: job.token });
  const issues = [...h.issues.values()].filter((i) => i.projectId === projectId);
  assert.equal(issues.length, 4);
  const root = issues.find((i) => i.code === "NEW-1");
  assert.equal(issues.find((i) => i.code === "NEW-1-1").parentId, root.id);
  assert.match(root.description, /\[\[NEW-2\]\]/);
  assert.doesNotMatch(root.description, /\[\[NOPE-1\]\]/);
  const release = [...h.releases.values()][0];
  assert.equal(release.status, "completed");
  assert.equal(root.releaseId, release.id);
  assert.equal(h.links.length, 2);
  assert.equal(h.links[0].targetIssueId, issues.find((i) => i.code === "NEW-2").id);
  assert.equal(h.links[1].targetIssueId, null);
  // Job file gone, audited, lock released.
  assert.equal(h.json.size, 0, "the people in the job file are deleted at finish");
  assert.equal(h.audit.find((a) => a.type === "project.imported").meta.personalData, "name_only");
  assert.equal([...h.repo.locks.keys()].filter((k) => !k.startsWith("__prefix__")).length, 0);
  assert.equal(root.importedFrom.importRef, "i1");
});

test("personal data: the default keeps names only, everywhere", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await runAll(h, job, file);
  const all = JSON.stringify({ i: [...h.issues.values()], l: h.links });
  assert.ok(!all.includes("gone@s.example"));
  const root = [...h.issues.values()].find((i) => i.code === "NEW-1");
  assert.deepEqual(root.importedFrom.reporter, { name: "홍길동" });
  assert.equal(root.comments[0].userName, "홍길동 (가져옴)");
});

test("personal data: anonymised labels are consistent across chunks", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file, { personalData: "anonymize" });
  await runAll(h, job, file);
  const all = [...h.issues.values()];
  const stored = JSON.stringify(all);
  for (const leak of ["홍길동", "gone@s.example"]) assert.ok(!stored.includes(leak), leak);
  for (const i of all.filter((x) => x.comments?.length)) assert.equal(i.comments[0].userName, "사용자 1 (가져옴)");
});

test("personal data: an unknown mode is refused", async () => {
  await assert.rejects(begin(harness(), sourceFile(), { personalData: "keep" }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
});

test("steps run in order: an early one repeats harmlessly, a later one is refused", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_OUT_OF_ORDER" && e.data.nextSeq === 1);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  assert.deepEqual(await transfer.commitChunk(h.req, { token: job.token, seq: 1 }), { done: true, nextSeq: 2, repeated: true });
});

test("a chunk another request holds is refused, not run twice", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  const results = await Promise.allSettled([transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] })]);
  const failures = results.filter((r) => r.status === "rejected");
  assert.equal(failures.length, 1);
  assert.ok(["ITK_CHUNK_BUSY"].includes(failures[0].reason.errorCode) );
  assert.equal(h.issues.size, 1);
});

test("running out of budget stops the chunk, and the same step carries on without duplicates", async () => {
  const realNow = Date.now;
  let created = 0;
  const h = harness({ onCreate: () => { created++; if (created === 1) Date.now = () => realNow() + 60000; } });
  const file = sourceFile(1);
  file.links = [];
  const job = await begin(h, file);
  const seq = job.phases.releaseSteps + 1;
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  const r = await transfer.commitChunk({ ...h.req, itkStartedAt: realNow() }, { token: job.token, seq, ...file.chunks[0] });
  Date.now = realNow;
  assert.deepEqual(r, { done: false, nextSeq: seq });
  assert.equal(h.issues.size, 1);
  const again = await transfer.commitChunk({ ...h.req, itkStartedAt: realNow() }, { token: job.token, seq, ...file.chunks[0] });
  assert.ok(again.done);
  assert.equal(h.issues.size, 2, "the first issue is not created twice");
  assert.equal([...h.repo.chunks.values()].flatMap((c) => c.issueIds).length, 2);
});

test("a crash midway: after the lease, a repeat skips what exists and creates the rest", async () => {
  let boom = true;
  const h = harness({ onCreate: (d) => { if (boom && d.code === "NEW-1-1") throw new Error("crash"); } });
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_CHUNK_FAILED");
  boom = false;
  assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] })).done);
  assert.equal(h.issues.size, 2);
});

test("a sub-issue whose parent is in an earlier chunk still attaches", async () => {
  const h = harness();
  const file = sourceFile(2);
  const job = await begin(h, file);
  await runAll(h, job, file);
  const child = [...h.issues.values()].find((i) => i.code === "NEW-1-1");
  assert.equal(child.parentId, [...h.issues.values()].find((i) => i.code === "NEW-1").id);
});

test("a missing upload stops the chunk before anything is written", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_FILE_MISSING");
  assert.equal(h.issues.size, 0);
});

test("prepare only hands out URLs for files not uploaded yet, so a resume is cheap", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  const { uploads } = await transfer.prepareChunkFiles(h.req, { token: job.token, chunk: 1, files: file.chunks[0].files });
  assert.equal(uploads.length, 0);
});

test("the token is bound to the user and org, and finish needs every step", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await assert.rejects(transfer.commitChunk({ ...h.req, user: { sub: "other@x" } }, { token: job.token, seq: 1 }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
  await assert.rejects(transfer.commitChunk({ ...h.req, activeOrgId: "org_2" }, { token: job.token, seq: 1 }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
  await assert.rejects(transfer.finishImport(h.req, { token: job.token }), (e) => e.errorCode === "ITK_OUT_OF_ORDER");
});

test("finish: no audit record, no finish, and it can be repeated", async () => {
  const flags = {};
  const h = harness(flags);
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  flags.auditFails = true;
  await assert.rejects(transfer.finishImport(h.req, { token: job.token }));
  assert.equal([...h.repo.rows.values()][0].status, "running");
  auditSvc.recordFromReq = async () => {};
  assert.ok((await transfer.finishImport(h.req, { token: job.token })).done);
  assert.ok((await transfer.finishImport(h.req, { token: job.token })).done, "repeating is harmless");
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 1 }), (e) => e.errorCode === "ITK_ALREADY_USED");
});

test("resume: picks up the server's position, and only for the same person", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  const again = await transfer.resumeImport(h.req, { exportId: "e-1" });
  assert.equal(again.nextSeq, 2);
  await assert.rejects(transfer.resumeImport({ ...h.req, user: { sub: "x@y" }, currentUser: { ...h.req.currentUser, userId: "x@y" } }, { exportId: "e-1" }), (e) => e.errorCode === "ITK_NOT_RESUMABLE");
  await assert.rejects(begin(h, file, { target: { mode: "new", name: "다른", prefix: "OTHR", orgWide: true } }), (e) => e.errorCode === "ITK_ALREADY_RUNNING");
});

test("a repeated export is refused without confirmation, and allowed with it", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  await transfer.finishImport(h.req, { token: job.token });
  const target = { mode: "new", name: "두번째", prefix: "AGAIN", orgWide: true };
  await assert.rejects(begin(h, file, { target }), (e) => e.errorCode === "ITK_DUPLICATE");
  const ctx = await transfer.importContext(h.req, { target, exportId: "e-1", sourceMaxMb: 3 });
  assert.equal(ctx.duplicates.length, 1, "collapsed to the project");
  assert.ok(await begin(h, file, { target, confirmDuplicate: true }));
});

test("abort of a new project removes it all and frees the export", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await runAll(h, job, file);
  assert.deepEqual(await transfer.abortImport(h.req, { token: job.token }), { done: true, keptProject: false });
  assert.deepEqual(h.purged, [job.projectId]);
  assert.equal(h.issues.size, 0);
  assert.equal(h.objects.size, 0);
  assert.equal(h.json.size, 0);
  assert.equal([...h.repo.locks.keys()].filter((k) => !k.startsWith("__prefix__")).length, 0);
  assert.equal([...h.repo.rows.values()][0].status, "aborted");
  assert.deepEqual(await transfer.abortImport(h.req, { token: job.token }), { done: true }, "repeating is harmless");
});

test("abort into an existing project removes only what this import made", async () => {
  const h = harness({ projects: { e: { id: "e", name: "E", prefix: "EXIST" } } });
  const file = sourceFile(1);
  const job = await begin(h, file, { target: { mode: "existing", projectId: "e" } });
  await runAll(h, job, file);
  h.issues.set("later", { id: "later", projectId: "e", code: "EXIST-99" });
  assert.ok((await transfer.abortImport(h.req, { token: job.token })).done);
  assert.deepEqual([...h.issues.keys()], ["later"]);
  assert.ok(h.projects.has("e"), "the project was not ours to delete");
  assert.equal(h.releases.size, 0);
  assert.equal(h.links.length, 0);
});

for (const [name, addForeign] of [
  ["a member's own issue", (h, id) => h.issues.set("mine", { id: "mine", projectId: id, code: "NEW-900" })],
  ["another import's issue", (h, id) => h.issues.set("mine", { id: "mine", projectId: id, code: "NEW-900", importedFrom: { importId: "other" } })],
  ["a document", (h, id) => h.docs.push({ id: "d", spaceId: id })],
  ["a release someone made", (h, id) => h.releases.set("rx", { id: "rx", projectId: id, code: "vX" })],
  ["another job's record", (h, id) => h.repo.rows.set("other", { importId: "other", projectId: id, status: "committed", kind: "project" })],
  ["a webhook someone added", (h, id) => h.webhooks.push({ id: "w", projectId: id })],
  ["a webhook URL someone set", (h, id) => { h.projects.get(id).webhookUrl = "https://x.example/hook"; }],
  ["a manual edit to the project", (h, id) => { h.projects.get(id).updatedBy = "kim@t.example"; }],
]) {
  test(`abort of a new project keeps it when it holds ${name}, and removes only this job's records`, async () => {
    const h = harness();
    const file = sourceFile(1);
    const job = await begin(h, file);
    await runAll(h, job, file);
    addForeign(h, job.projectId);
    const result = await transfer.abortImport(h.req, { token: job.token });
    assert.deepEqual(result, { done: true, keptProject: true });
    assert.deepEqual(h.purged, []);
    assert.notEqual(h.projects.get(job.projectId).archived, true, "left usable");
    assert.equal([...h.issues.values()].filter((i) => i.importedFrom?.importId === [...h.repo.rows.keys()][0]).length, 0);
    assert.equal([...h.releases.values()].filter((r) => r.importId).length, 0);
    assert.equal(h.objects.size, 0);
  });
}

test("the idle sweep keeps a project someone else has used", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  h.issues.set("mine", { id: "mine", projectId: job.projectId, code: "NEW-900" });
  [...h.repo.rows.values()][0].updatedAt = "2000-01-01T00:00:00.000Z";
  await transfer.sweepJobs(ORG);
  assert.deepEqual([...h.issues.keys()], ["mine"]);
  assert.ok(h.projects.has(job.projectId));
});

test("abort that removed the project frees its prefix at once", async () => {
  const h = harness();
  const job = await begin(h);
  await assert.rejects(begin(h, (() => { const b = sourceFile(); b.header.manifest.exportId = "e-2"; return b; })(), {}), (e) => e.errorCode === "ITK_PREFIX_TAKEN");
  await transfer.abortImport(h.req, { token: job.token });
  const b = sourceFile(); b.header.manifest.exportId = "e-3";
  assert.ok(await begin(h, b));
});

test("abort: an issue that appears after the first look still keeps the project, and it is un-archived", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  const archive = svc.archiveProject;
  svc.archiveProject = async (id, flag) => { await archive(id, flag); if (flag) h.issues.set("late", { id: "late", projectId: id, code: "NEW-901" }); };
  const result = await transfer.abortImport(h.req, { token: job.token });
  assert.equal(result.keptProject, true);
  assert.equal(h.projects.get(job.projectId).archived, false);
  assert.ok(h.issues.has("late"));
});

test("abort: the project is looked at again before every purge batch", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  let calls = 0;
  svc.purgeProjectBatch = async (id) => { calls++; if (calls === 2) h.issues.set("late", { id: "late", projectId: id, code: "NEW-902" }); return { done: false, cursor: { step: calls } }; };
  const result = await transfer.abortImport(h.req, { token: job.token });
  assert.equal(result.keptProject, true);
  assert.equal(calls, 2);
  assert.equal(h.projects.get(job.projectId).archived, false);
  assert.ok(h.issues.has("late"));
});

test("abort: chunk records go with the import", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  assert.ok(h.repo.chunks.size > 0);
  await transfer.abortImport(h.req, { token: job.token });
  assert.equal(h.repo.chunks.size, 0);
});

test("a link batch that is not the one the header named is refused", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  for (let seq = 1; seq < job.totalSeq; seq++) {
    if (seq === 1) await transfer.commitChunk(h.req, { token: job.token, seq });
    else { await uploadChunk(h, job, 1, file); await transfer.commitChunk(h.req, { token: job.token, seq, ...file.chunks[0] }); }
  }
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: job.totalSeq, links: [{ from: "i1", relation: "relates-to", targetCode: "ELSE-1", note: "다른 파일" }] }), (e) => e.errorCode === "ITK_CHUNK_MISMATCH");
  assert.equal(h.links.length, 0);
});

// A promise that never settles is the process stopping at that line: no catch block runs.
for (const [name, target, setup] of [
  ["a new project", { mode: "new", name: "새 프로젝트", prefix: "new", orgWide: true }, {}],
  ["an existing project", { mode: "existing", projectId: "e" }, { projects: { e: { id: "e", name: "E", prefix: "EXIST", confidential: true } } }],
]) {
  test(`a process dying inside begin on ${name}: the sweep finds it and clears everything`, async () => {
    const h = harness(setup);
    const put = fileSvc.putPrivateJson;
    fileSvc.putPrivateJson = () => new Promise(() => {});
    begin(h, sourceFile(1), { target }).catch(() => {});
    for (let n = 0; n < 50 && !h.repo.locks.has(`__target__|${target.projectId || [...h.repo.rows.values()][0]?.projectId}`); n++) await new Promise((ok) => setImmediate(ok));
    fileSvc.putPrivateJson = put;
    const row = [...h.repo.rows.values()][0];
    assert.equal(row.status, "starting");
    assert.ok(h.repo.locks.size >= 1);
    assert.equal(await h.repo.findRunning(ORG, "e-1", ME), null, "nothing to resume");
    await transfer.sweepJobs(ORG);
    assert.equal(row.status, "starting", "not while begin may still be running");
    row.updatedAt = "2000-01-01T00:00:00.000Z";
    await transfer.sweepJobs(ORG);
    assert.equal(row.status, "aborted");
    assert.deepEqual([...h.repo.locks.keys()].filter((k) => !k.startsWith("__prefix__")), []);
    assert.equal(h.projects.has(row.projectId), target.mode === "existing", "an orphan project is gone, someone's own project stays");
  });
}

test("a begin that fails cleanly leaves no lock and no job to resume", async () => {
  const h = harness({ projects: { e: { id: "e", name: "E", prefix: "EXIST", confidential: true } } });
  const put = fileSvc.putPrivateJson;
  fileSvc.putPrivateJson = async () => { throw new Error("store down"); };
  await assert.rejects(begin(h, sourceFile(1), { target: { mode: "existing", projectId: "e" } }));
  fileSvc.putPrivateJson = put;
  assert.equal([...h.repo.rows.values()][0].status, "aborted");
  assert.equal(h.repo.locks.size, 0);
  assert.ok(await begin(h, sourceFile(1), { target: { mode: "existing", projectId: "e" } }));
});

const projectCtrl = () => require("../src/controllers/projectController");
const callCtrl = (fn, req) => new Promise((resolve) => { fn(req, { status() { return this; }, json: (v) => resolve(v) }, (e) => resolve(e)); });

test("project form: saving twice with the same prefix never contends for it", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "ABC" } } });
  const update = (body) => callCtrl(projectCtrl().updateProject, { ...h.req, params: { id: "p" }, body });
  assert.equal((await update({ name: "P1", prefix: "ABC" })).success, true);
  assert.equal((await update({ name: "P2", prefix: "abc" })).success, true);
  assert.equal(h.repo.locks.size, 0);
});

test("project form: editing right after creating is not refused", async () => {
  const h = harness();
  const created = await callCtrl(projectCtrl().createProject, { ...h.req, body: { name: "폼", prefix: "fresh" } });
  assert.equal(created.success, true);
  assert.equal((await callCtrl(projectCtrl().updateProject, { ...h.req, params: { id: created.data.id }, body: { name: "폼2", prefix: "FRESH" } })).success, true);
});

test("project form: a real change is held by this project, and given back on failure", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "ABC" }, q: { id: "q", name: "Q", prefix: "OTHER" } } });
  const update = (id, body) => callCtrl(projectCtrl().updateProject, { ...h.req, params: { id }, body });
  assert.equal((await update("p", { prefix: "NEXT" })).success, true);
  assert.equal(h.repo.locks.get("__prefix__|NEXT").importId, "p");
  assert.equal((await update("q", { prefix: "NEXT" })).statusCode, 409, "someone else's claim still counts");
  h.projects.get("p").prefix = "ABC";
  assert.equal((await update("p", { prefix: "NEXT" })).success, true, "the holder can ask again");
  const refused = await update("q", { name: "P", prefix: "THIRD" });
  assert.equal(refused.statusCode, 409);
  assert.equal(h.repo.locks.has("__prefix__|THIRD"), false, "a failed save gives it back");
});

test("project form: going public during an import says why in the reader's language", async () => {
  const h = harness({ projects: { c: { id: "c", name: "C", prefix: "CONF", confidential: true } } });
  await begin(h, sourceFile(1), { target: { mode: "existing", projectId: "c" } });
  const refused = await callCtrl(projectCtrl().updateProject, { ...h.req, params: { id: "c" }, body: { isPublicReadable: true } });
  assert.equal(refused.errorCode, "ITK_IMPORT_RUNNING");
  assert.match(refused.message, /공개/);
});

test("abort: a sub-issue someone hung under an imported issue stays, as a top-level one", async () => {
  const h = harness({ projects: { e: { id: "e", name: "E", prefix: "EXIST" } } });
  const file = sourceFile(1);
  const job = await begin(h, file, { target: { mode: "existing", projectId: "e" } });
  await runAll(h, job, file);
  const parent = [...h.issues.values()].find((i) => i.code === "EXIST-1");
  h.issues.set("kid", { id: "kid", projectId: "e", code: "EXIST-1-9", parentId: parent.id });
  h.issues.set("kid2", { id: "kid2", projectId: "e", code: "EXIST-50-1", parentId: "unrelated-is-gone-too" });
  await transfer.abortImport(h.req, { token: job.token });
  assert.equal(h.issues.get("kid").parentId, null);
  assert.deepEqual([...h.issues.keys()].sort(), ["kid", "kid2"]);
});

test("a long undo stops in time and carries on from where it was", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  const purge = svc.purgeProjectBatch;
  let calls = 0;
  svc.purgeProjectBatch = async (id, cursor) => { calls++; if (calls === 1) { assert.equal(cursor, null); const r = { done: false, cursor: { step: "x" } }; await new Promise((ok) => setTimeout(ok, 5)); return r; } assert.deepEqual(cursor, { step: "x" }); return purge(id); };
  h.req.itkStartedAt = Date.now() - 14999;
  assert.equal((await transfer.abortImport(h.req, { token: job.token })).done, false);
  h.req.itkStartedAt = Date.now();
  assert.equal((await transfer.abortImport(h.req, { token: job.token })).done, true);
  assert.deepEqual(h.purged, [job.projectId]);
});

test("finish that lost to another call or to an abort says so", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  const real = h.repo.transitionJob;
  h.repo.transitionJob = async () => false;
  [...h.repo.rows.values()][0].status = "running";
  const row = [...h.repo.rows.values()][0];
  const get = h.repo.get;
  h.repo.get = async (o, id) => (get.calledOnce ? { ...row, status: "aborting" } : (get.calledOnce = true, row));
  await assert.rejects(transfer.finishImport(h.req, { token: job.token }), (e) => e.errorCode === "ITK_ALREADY_USED");
  h.repo.transitionJob = real;
  h.repo.get = get;
  assert.ok(h.json.size > 0, "the job file stays for a repeat");
});

test("abort waits for a chunk in flight, and a finished import cannot be undone", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  const row = [...h.repo.rows.values()][0];
  row.leaseUntil = new Date(Date.now() + 30000).toISOString();
  await assert.rejects(transfer.abortImport(h.req, { token: job.token }), (e) => e.errorCode === "ITK_CHUNK_BUSY");
  row.leaseUntil = null;
  await runAll(h, job, file);
  await transfer.finishImport(h.req, { token: job.token });
  await assert.rejects(transfer.abortImport(h.req, { token: job.token }), (e) => e.errorCode === "ITK_ALREADY_USED");
});

test("sweep rolls back a job left idle for a day, and leaves a recent one", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await transfer.sweepJobs(ORG);
  assert.equal([...h.repo.rows.values()][0].status, "running");
  [...h.repo.rows.values()][0].updatedAt = "2000-01-01T00:00:00.000Z";
  await transfer.sweepJobs(ORG);
  assert.equal([...h.repo.rows.values()][0].status, "aborted");
  assert.ok(!h.projects.has(job.projectId));
});

test("imported files are downloadable only after finish, and only for the issue that owns them", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await runAll(h, job, file);
  const root = [...h.issues.values()].find((i) => i.code === "NEW-1");
  const key = root.attachments[0].s3Key;
  assert.match(key, /imports\/[^/]+\/c1\/f1\/file\.txt$/);
  const check = (issueId) => fileSvc.isIssueFile(key, { projectId: job.projectId, issueId });
  assert.equal(await check(root.id), false, "not until finished");
  await transfer.finishImport(h.req, { token: job.token });
  assert.equal(await check(root.id), true);
  assert.equal(await check("someone-else"), false);
});

// ── Export ──

function exportHarness(extra = {}) {
  const h = harness({ projects: { p: { id: "p", name: "원본", prefix: "SRC", color: "#123456", maxFileSizeMb: 5, confidential: false, autoTriage: true, webhookUrl: "https://secret" } }, ...extra });
  h.releases.set("r", { id: "r", projectId: "p", code: "v1", title: "첫", scheduledDate: "2026-01-01", status: "planned" });
  for (let n = 1; n <= 200; n++) {
    h.issues.set(`a${n}`, {
      id: `a${n}`, projectId: "p", code: `SRC-${n}`, title: `t${n}`, createdAt: `2026-01-${String((n % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      reporterId: n === 7 ? "other@t.example" : ME, releaseId: "r", tags: ["x"], attachments: n === 1 ? [{ fileName: "a.txt", fileSize: 3, contentType: "text/plain", s3Key: `upload/projects/p/issues/a1/u/a.txt` }] : [], comments: [],
    });
  }
  h.issues.set("sub", { id: "sub", projectId: "p", parentId: "a1", code: "SRC-1-1", title: "s", reporterId: ME, attachments: [], comments: [], createdAt: "2026-01-01T00:00:00.000Z" });
  return h;
}

const ALL = { attachments: true, comments: true, subIssues: true };

async function allPages(h, include = ALL) {
  const pages = [];
  let cursor = null;
  do {
    const page = await transfer.exportProjectPage(h.req, "p", { include, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor);
  return pages;
}

test("export: pages cover every issue once, sized for a chunk, with stable references", async () => {
  const h = exportHarness();
  const pages = await allPages(h);
  assert.ok(pages.length >= 2);
  for (const p of pages) assert.ok(p.issues.length <= 150);
  const refs = pages.flatMap((p) => p.issues.map((i) => i.ref));
  assert.equal(refs.length, 201);
  assert.equal(new Set(refs).size, 201);
  assert.ok(pages[0].first, "the first page carries the project");
  assert.equal(pages[1].first, undefined);
  const person = pages[0].people.find((x) => x.email === ME).ref;
  assert.equal(pages[1].people.find((x) => x.email === ME).ref, person, "the same person is the same reference on every page");
  assert.equal(new Set(pages.map((p) => p.exportId)).size, 1);
});

test("export: never loads the whole project, and a page holds only what fits", async () => {
  const h = exportHarness();
  svc.getIssuesByProject = async () => { throw new Error("whole project loaded"); };
  const lists = [];
  const list = getRepos().issueRepo.listByProject;
  getRepos().issueRepo.listByProject = async (o, p, opts) => { lists.push(opts.limit); return list(o, p, opts); };
  const pages = await allPages(h);
  assert.ok(lists.every((n) => n === 1));
  assert.equal(new Set(pages.flatMap((p) => p.issues.map((i) => i.ref))).size, 201);
});

test("export: a page stops at the response limit, and what follows comes in the next page", async () => {
  const h = exportHarness();
  for (let n = 1; n <= 200; n++) h.issues.get(`a${n}`).description = "x".repeat(200 * 1024);
  const pages = await allPages(h);
  for (const p of pages) assert.ok(Buffer.byteLength(JSON.stringify(p), "utf8") < 6 * 1024 * 1024);
  assert.ok(pages.length > 1);
  assert.equal(pages.flatMap((p) => p.issues).length, 201);
});

test("export: comments and links past one chunk's budget are kept, for the browser to group", async () => {
  const h = exportHarness();
  const comments = Array.from({ length: 400 }, (_, n) => ({ id: `c${n}`, userId: ME, content: "c" }));
  for (let n = 1; n <= 10; n++) h.issues.get(`a${n}`).comments = comments;
  h.links.push(...Array.from({ length: 700 }, (_, n) => ({ id: `l${n}`, issueId: `a${(n % 10) + 1}`, relation: "relates-to", externalRef: { url: "https://x.example/" + n, note: "n" } })));
  const pages = await allPages(h);
  const all = pages.flatMap((p) => p.issues);
  assert.equal(all.reduce((n, i) => n + i.comments.length, 0), 4000);
  assert.equal(all.reduce((n, i) => n + i.links.length, 0), 700);
  assert.deepEqual(pages.flatMap((p) => p.warnings), []);
});

test("export: the issue cap is enforced across pages", async () => {
  const h = exportHarness();
  const { PROJECT_LIMITS } = require("../src/services/itkFormat");
  const saved = PROJECT_LIMITS.ISSUES;
  PROJECT_LIMITS.ISSUES = 151;
  try { await assert.rejects(allPages(h), (e) => e.errorCode === "ITK_TOO_LARGE"); } finally { PROJECT_LIMITS.ISSUES = saved; }
});

test("export: project settings come across, but never webhooks or team", async () => {
  const h = exportHarness();
  const [first] = await allPages(h);
  assert.deepEqual(first.first.project, { name: "원본", prefix: "SRC", color: "#123456", maxFileSizeMb: 5, confidential: false, autoTriage: true, template: "default" });
  assert.equal(first.first.releases[0].code, "v1");
  assert.ok(!JSON.stringify(first).includes("https://secret"));
  assert.ok(first.issues[0].releaseRef);
});

test("export: a sub-issue points at its parent's stable ref, and a page is what the importer accepts", async () => {
  const h = exportHarness();
  const pages = await allPages(h);
  const all = pages.flatMap((p) => p.issues);
  const root = all.find((i) => i.code === "SRC-1");
  assert.equal(all.find((i) => i.code === "SRC-1-1").parentRef, root.ref);
  const { parseProjectHeader, parseIssueChunk } = require("../src/services/itkFormat");
  const index = pages.flatMap((p, n) => p.issues.map((i) => ({ ref: i.ref, parentRef: i.parentRef, code: i.code, seq: n + 1 })));
  const f = pages[0].first;
  const people = [...new Map(pages.flatMap((p) => p.people).map((x) => [x.ref, x])).values()];
  const header = parseProjectHeader({ chunkHashes: pages.map(() => "a".repeat(64)), manifest: { format: f.format, formatVersion: f.formatVersion, kind: f.kind, exportId: pages[0].exportId, exportedBy: f.exportedBy, chunks: pages.length, source: f.source }, project: f.project, releases: f.releases, people, index });
  pages.forEach((p, n) => parseIssueChunk({ issues: p.issues, files: p.files }, { seq: n + 1, personRefs: new Set(header.people.map((x) => x.ref)), issueIndex: new Map(header.index.map((e) => [e.ref, e])), releaseRefs: new Set(header.releases.map((r) => r.ref)) }));
});

test("export: an edited cursor, or one from someone else, is refused", async () => {
  const h = exportHarness();
  const first = await transfer.exportProjectPage(h.req, "p", { include: ALL, cursor: null });
  await assert.rejects(transfer.exportProjectPage(h.req, "p", { include: ALL, cursor: `${first.nextCursor}x` }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
  await assert.rejects(transfer.exportProjectPage({ ...h.req, user: { sub: "o@x" } }, "p", { include: ALL, cursor: first.nextCursor }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
});

test("export: confidential issues the exporter cannot open stay out", async () => {
  const h = exportHarness({ confidential: true, viewer: { isManager: false, reporterIds: new Set([ME]), userId: ME } });
  const refs = (await allPages(h)).flatMap((p) => p.issues.map((i) => i.code));
  assert.ok(!refs.includes("SRC-7"));
  assert.equal(refs.length, 200);
});

test("export: an empty project is explained", async () => {
  const empty = harness({ projects: { p: { id: "p", name: "E", prefix: "E" } } });
  await assert.rejects(transfer.exportProjectPage(empty.req, "p", { include: ALL }), (e) => e.errorCode === "ITK_PROJECT_EMPTY");
});

function res() {
  const r = { body: null, headers: {} };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  r.status = () => r;
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("export route: the reason is required on the first page and recorded before any data", async () => {
  const h = exportHarness();
  const call = async (query) => { const out = res(); let error = null; await ctrl.exportPage({ ...h.req, params: { projectId: "p" }, query }, out, (e) => { error = e; }); return { out, error }; };
  const none = await call({ attachments: "1" });
  assert.equal(none.error.errorCode, "PRIVACY_REASON_REQUIRED");
  const first = await call({ attachments: "1", comments: "1", reason: "이관" });
  assert.equal(h.audit[0].meta.scope, "project_itk");
  assert.equal(h.audit[0].strict, true);
  const next = await call({ cursor: first.out.body.data.nextCursor });
  assert.equal(next.error, null);
  assert.equal(h.audit[0].meta.rowCount, null, "not known yet");
  assert.equal(h.audit.length, 2, "the last page records how many rows left");
  assert.equal(h.audit[1].meta.rowCount, 201);
  assert.equal(h.audit[1].meta.reason, "이관");
  assert.equal(next.out.body.data.auditReason, undefined, "not sent back");
});

test("export route: no record, no data", async () => {
  const h = exportHarness({ auditFails: true });
  const out = res();
  let error = null;
  await ctrl.exportPage({ ...h.req, params: { projectId: "p" }, query: { reason: "이관" } }, out, (e) => { error = e; });
  assert.ok(error);
  assert.equal(out.body, null);
});

test("begin: a new project needs a team or an explicit org-wide choice", async () => {
  const h = harness();
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "new", name: "n", prefix: "AB" } }), (e) => e.errorCode === "ITK_ACCESS_CHOICE_REQUIRED");
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "new", name: "n", prefix: "AB", teamId: "t1", orgWide: true } }), (e) => e.errorCode === "ITK_ACCESS_CHOICE_REQUIRED");
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "new", name: "n", prefix: "AB", teamId: "elsewhere" } }), (e) => e.errorCode === "ITK_INVALID");
  assert.equal(h.projects.size, 0);
  const job = await begin(h, sourceFile(), { target: { mode: "new", name: "n", prefix: "AB", teamId: "t1" } });
  assert.equal(h.projects.get(job.projectId).teamId, "t1");
});

test("begin: confidentiality carries to a new project, and a non-confidential target needs a confirmation", async () => {
  const h = harness({ projects: { e: { id: "e", name: "E", prefix: "EXIST" }, c: { id: "c", name: "C", prefix: "CONF", confidential: true } } });
  const job = await begin(h);
  assert.equal(h.projects.get(job.projectId).confidential, true);
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "existing", projectId: "e" }, confirmWiden: false }), (e) => e.errorCode === "ITK_WOULD_WIDEN_ACCESS");
  assert.equal(h.repo.locks.has("__target__|e"), false, "nothing held after a refusal");
});

test("begin: a confidential target needs no confirmation, a public one is refused", async () => {
  const h = harness({ projects: { c: { id: "c", name: "C", prefix: "CONF", confidential: true }, p: { id: "p", name: "P", prefix: "PUB", isPublicReadable: true, confidential: true } } });
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "existing", projectId: "p" } }), (e) => e.errorCode === "ITK_TARGET_PUBLIC");
  assert.ok(await begin(h, sourceFile(), { target: { mode: "existing", projectId: "c" }, confirmWiden: false }));
});

test("a target that turns public mid-job stops the import", async () => {
  const h = harness({ projects: { c: { id: "c", name: "C", prefix: "CONF", confidential: true } } });
  const file = sourceFile(2);
  const job = await begin(h, file, { target: { mode: "existing", projectId: "c" } });
  await assert.rejects(transfer.assertNotImporting(ORG, "c"), (e) => e.errorCode === "ITK_IMPORT_RUNNING");
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  h.projects.get("c").isPublicReadable = true;
  await uploadChunk(h, job, 1, file);
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_TARGET_PUBLIC");
  assert.equal(h.issues.size, 0);
});

test("the prefix is checked again once reserved, and a lost race creates nothing", async () => {
  const h = harness();
  const lock = h.repo.lockExport;
  h.repo.lockExport = async (o, l) => {
    const won = await lock(o, l);
    if (l.projectId === "__prefix__") h.projects.set("rival", { id: "rival", name: "딴", prefix: "NEW" });
    return won;
  };
  await assert.rejects(begin(h), (e) => e.errorCode === "ITK_PREFIX_TAKEN");
  assert.equal(h.projects.size, 1);
  assert.equal(h.repo.locks.size, 0, "everything given back");
});

test("two imports racing for one prefix: one project", async () => {
  const h = harness();
  const a = sourceFile(); const b = sourceFile();
  b.header.manifest.exportId = "e-2";
  const results = await Promise.allSettled([begin(h, a), begin(h, b, { target: { ...newTarget, name: "다른 이름" } })]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.errorCode, "ITK_PREFIX_TAKEN");
  assert.equal(h.projects.size, 1);
});

test("project form and import share one prefix reservation", async () => {
  const h = harness();
  const projectCtrl = require("../src/controllers/projectController");
  const call = (body) => new Promise((resolve) => {
    projectCtrl.createProject({ ...h.req, body }, { status() { return this; }, json: (v) => resolve(v) }, (e) => resolve(e));
  });
  const job = await begin(h);
  const refused = await call({ name: "폼", prefix: "new" });
  assert.equal(refused.statusCode, 409);
  assert.equal(h.projects.size, 1);
  assert.ok(job.projectId);
  const failed = await call({ name: "폼", prefix: "other" });
  assert.equal(failed.success, true);
});

test("a target holds one job at a time, until finish or abort", async () => {
  const h = harness({ projects: { c: { id: "c", name: "C", prefix: "CONF", confidential: true } } });
  const a = sourceFile(1); const b = sourceFile(1);
  b.header.manifest.exportId = "e-2";
  const target = { mode: "existing", projectId: "c" };
  const job = await begin(h, a, { target });
  await assert.rejects(begin(h, b, { target }), (e) => e.errorCode === "ITK_ALREADY_RUNNING");
  await transfer.abortImport(h.req, { token: job.token });
  const next = await begin(h, b, { target });
  await runAll(h, next, b);
  await transfer.finishImport(h.req, { token: next.token });
  assert.equal(h.repo.locks.has("__target__|c"), false);
});

test("a new project's job holds it too, so nobody can import into it meanwhile", async () => {
  const h = harness();
  const job = await begin(h);
  const b = sourceFile(); b.header.manifest.exportId = "e-2";
  await assert.rejects(begin(h, b, { target: { mode: "existing", projectId: job.projectId } }), (e) => e.errorCode === "ITK_ALREADY_RUNNING");
});

test("the empty rule is checked again on the first chunk", async () => {
  const h = harness({ projects: { c: { id: "c", name: "C", prefix: "CONF", confidential: true } } });
  const file = sourceFile(1);
  const job = await begin(h, file, { target: { mode: "existing", projectId: "c" } });
  h.issues.set("late", { id: "late", projectId: "c", code: "CONF-1" });
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_PROJECT_NOT_EMPTY");
  assert.equal(h.issues.size, 1);
});

test("personal data: release titles follow the same mode as issues", async () => {
  for (const [mode, expected] of [["name_only", "홍길동 담당 배포"], ["anonymize", /^알 수 없는|익명|사용자/], ["name_email", "gone@s.example 담당 배포"]]) {
    const h = harness();
    const file = sourceFile();
    file.header.releases[0].title = "gone@s.example 담당 배포";
    const job = await begin(h, file, { personalData: mode });
    await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
    const title = [...h.releases.values()][0].title;
    if (typeof expected === "string") assert.equal(title, expected);
    else { assert.ok(!title.includes("gone@s.example"), title); assert.ok(!title.includes("홍길동"), title); }
  }
});

test("audit: start, undo and the idle sweep each leave a record, and no record means no job", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  assert.equal(h.audit.filter((a) => a.type === "project.import_started").length, 1);
  await transfer.abortImport(h.req, { token: job.token });
  const aborted = h.audit.find((a) => a.type === "project.import_aborted");
  assert.equal(aborted.meta.projectId, job.projectId);

  const swept = harness();
  await begin(swept, file);
  [...swept.repo.rows.values()][0].updatedAt = "2000-01-01T00:00:00.000Z";
  await transfer.sweepJobs(ORG);
  assert.equal(swept.audit.find((a) => a.type === "project.import_aborted").meta.reason, "idle");

  const down = harness({ auditFails: true });
  await assert.rejects(begin(down, file));
  assert.equal([...down.repo.rows.values()][0].status, "aborted");
  assert.equal(down.projects.size, 0, "the project made for it is gone again");
  assert.equal(down.repo.locks.size, 0, "nothing stays locked");
});

test("a chunk that is not the one the header named is refused before anything is written", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  const altered = { ...file.chunks[0], issues: file.chunks[0].issues.map((i) => ({ ...i, title: "바뀜" })) };
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...altered }), (e) => e.errorCode === "ITK_CHUNK_MISMATCH");
  assert.equal(h.issues.size, 0);
});

test("prepare: only the chunk about to run, within the file, and signed for its size", async () => {
  const h = harness();
  const file = sourceFile(2);
  const job = await begin(h, file);
  const prep = (chunk) => transfer.prepareChunkFiles(h.req, { token: job.token, chunk, files: file.chunks[0].files });
  await assert.rejects(prep(3), (e) => e.errorCode === "ITK_INVALID");
  await assert.rejects(prep(1), (e) => e.errorCode === "ITK_OUT_OF_ORDER", "releases come first");
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await assert.rejects(prep(2), (e) => e.errorCode === "ITK_OUT_OF_ORDER");
  const signed = [];
  fileSvc.generateImportUploadUrl = async (key, _ct, _exp, size) => { signed.push(size); return `put:${key}:x`; };
  await prep(1);
  assert.deepEqual(signed, [5]);
});

test("prepare: a job can only ask to store so much", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  [...h.repo.rows.values()][0].bytesReserved = 2 * 1024 * 1024 * 1024 - 4;
  await assert.rejects(transfer.prepareChunkFiles(h.req, { token: job.token, chunk: 1, files: file.chunks[0].files }), (e) => e.errorCode === "ITK_TOO_LARGE");
});

test("an upload of another size is refused", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  [...h.objects.values()][0].size = 9999;
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_FILE_MISSING");
  assert.equal(h.issues.size, 0);
});

test("uploads the chunk did not end up using are removed when it completes, and only then", async () => {
  const h = harness();
  const file = sourceFile(1);
  const extra = { id: "f9", path: "files/f9/b.txt", name: "b.txt", size: 5, contentType: "text/plain", role: "attachment" };
  file.chunks[0].files.push(extra);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  assert.equal(h.objects.size, 2);
  const del = fileSvc.deleteKeysOneByOne;
  let deletedWhen = null;
  fileSvc.deleteKeysOneByOne = async (keys) => { deletedWhen = [...h.repo.rows.values()][0].nextSeq; return del(keys); };
  await transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] });
  assert.equal(h.objects.size, 1);
  assert.equal(deletedWhen, 3, "after the step advanced");
});

test("comments are counted across chunks on the server", async () => {
  const h = harness();
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  [...h.repo.rows.values()][0].commentCount = 200000;
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_TOO_LARGE");
});

test("import: normal chunks and links never read the whole project", async () => {
  const h = harness();
  const file = sourceFile(3);
  const job = await begin(h, file);
  const whole = svc.getIssuesByProject;
  svc.getIssuesByProject = async () => { throw new Error("whole project loaded"); };
  await runAll(h, job, file);
  svc.getIssuesByProject = whole;
  assert.equal(h.links.length, 2);
  assert.ok([...h.issues.values()].find((i) => i.code === "NEW-1-1").parentId, "the parent in an earlier chunk was found");
});

test("import: a run that stopped itself carries on from its record, without reading the project", async () => {
  const realNow = Date.now;
  let created = 0;
  const h = harness({ onCreate: () => { created++; if (created === 1) Date.now = () => realNow() + 60000; } });
  const file = sourceFile(1);
  const job = await begin(h, file);
  await transfer.commitChunk(h.req, { token: job.token, seq: 1 });
  await uploadChunk(h, job, 1, file);
  const seq = job.phases.releaseSteps + 1;
  await transfer.commitChunk({ ...h.req, itkStartedAt: realNow() }, { token: job.token, seq, ...file.chunks[0] });
  Date.now = realNow;
  const whole = svc.getIssuesByProject;
  svc.getIssuesByProject = async () => { throw new Error("whole project loaded"); };
  assert.ok((await transfer.commitChunk({ ...h.req, itkStartedAt: realNow() }, { token: job.token, seq, ...file.chunks[0] })).done);
  svc.getIssuesByProject = whole;
  assert.equal(h.issues.size, 2);
});

test("a project file can carry its documents: planned after the issues, undone with the project", async () => {
  const docTransfer = require("../src/services/docTransferService");
  const { hashDocChunk } = require("../src/services/itkFormat");
  const h = harness();
  const file = sourceFile(1);
  const docBody = { docs: [{ ref: "d1", parentRef: null, order: 0, visibility: "team", title: "문서 [[SRC-1]]", bodyHtml: "본문 [[SRC-1]]", tags: [], attachments: [], reactions: [] }], versions: [], comments: [], files: [] };
  file.header.manifest.docChunks = 1;
  file.header.docs = { index: [{ ref: "d1", parentRef: null, code: "SRC-9", seq: 1, visibility: "team" }], chunkHashes: [hashDocChunk(docBody)] };
  const written = [];
  getRepos().documentRepo = {
    ...getRepos().documentRepo,
    listTree: async () => [],
    listPage: async (_o, id) => ({ items: written.filter((d) => d.spaceId === id), nextCursor: null }),
    create: async (_o, sid, d) => { written.push({ ...d, spaceId: sid }); return d; },
    replaceLinks: async () => {},
    delete: async (_o, _s, id) => { written.splice(written.findIndex((d) => d.id === id), 1); },
  };
  await assert.rejects(begin(h, file, { docVisibility: {} }), (e) => e.errorCode === "ITK_VISIBILITY_REQUIRED");
  const job = await begin(h, file, { docVisibility: { team: { mode: "private" } } });
  assert.deepEqual(job.phases, { releaseSteps: 1, chunks: 1, links: 1, docChunks: 1 });
  const orig = job.totalSeq;
  job.totalSeq = orig - 1;
  await runAll(h, job, file);
  job.totalSeq = orig;
  assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq: orig, ...docBody })).done);
  assert.equal(written.length, 1);
  assert.equal(written[0].visibility, "private");
  assert.equal(written[0].bodyHtml, "본문 [[NEW-1]]", "an issue code in a document points at the imported issue");
  assert.equal(written[0].code, "NEW-1", "documents number on their own");
  await transfer.abortImport(h.req, { token: job.token });
  assert.equal(written.length, 0);
  void docTransfer;
});

test("planCodes: numbers already taken move on, and codes without a number get new ones", () => {
  const plan = transfer.planCodes(
    [{ ref: "a", parentRef: null, code: "S-5" }, { ref: "b", parentRef: null, code: "weird" }, { ref: "c", parentRef: "a", code: "S-5-2" }, { ref: "d", parentRef: null, code: "S-7" }],
    "N", new Set(["N-7"]),
  );
  assert.equal(plan.a, "N-5");
  assert.equal(plan.c, "N-5-2");
  assert.notEqual(plan.d, "N-7");
  assert.notEqual(plan.b, plan.d);
  assert.equal(new Set(Object.values(plan)).size, 4);
});

test("planCodes: a file repeating one number stays linear", () => {
  const index = [{ ref: "root", parentRef: null, code: "S-1" }];
  for (let n = 0; n < 19999; n++) index.push({ ref: `c${n}`, parentRef: "root", code: "S-1-1" });
  const started = Date.now();
  const plan = transfer.planCodes(index, "N", new Set());
  assert.equal(new Set(Object.values(plan)).size, 20000);
  assert.ok(Date.now() - started < 2000);
});

test("planCodes: taken numbers are skipped from every starting point", () => {
  const plan = transfer.planCodes(
    [{ ref: "r", parentRef: null, code: "S-1" }, { ref: "a", parentRef: "r", code: "S-1-5" }, { ref: "b", parentRef: "r", code: "S-1-5" }, { ref: "c", parentRef: "r", code: "S-1-1" }],
    "N", new Set(["N-1-6", "N-1-1"]),
  );
  assert.deepEqual([plan.a, plan.b, plan.c], ["N-1-5", "N-1-7", "N-1-8"]);
});

test("begin: a number too large to count from is refused before anything is written", async () => {
  const h = harness();
  const file = sourceFile();
  file.header.index[0].code = `SRC-${"9".repeat(25)}`;
  await assert.rejects(begin(h, file), (e) => e.errorCode === "ITK_INVALID");
  assert.equal(h.projects.size, 0);
  assert.equal(h.repo.rows.size, 0);
});

test("the sweep reaches abandoned project jobs from the normal import path", async () => {
  const h = harness();
  const file = sourceFile(1);
  await begin(h, file);
  [...h.repo.rows.values()][0].updatedAt = "2000-01-01T00:00:00.000Z";
  await base.sweepExpired(ORG);
  assert.equal([...h.repo.rows.values()][0].status, "aborted");
});

// ── IST-89-4: CRM projects — companies, contacts and tickets ──

const TAXONOMIES = [
  { key: "channel", items: [{ key: "phone" }, { key: "email" }] },
  { key: "reception_type", items: [{ key: "inquiry" }] },
  { key: "service_type", items: [{ key: "web" }] },
  { key: "category", items: [{ key: "tech", children: [{ key: "install", children: [] }] }] },
];

function crmFile() {
  const ticket = (n, extra = {}) => ({
    ref: `t${n}`, parentRef: null, code: `CS-${n}`, title: `문의 ${n}`, status: "backlog", assignees: [], watchers: [], attachments: [], comments: [], links: [],
    accountRef: "a1", contactRef: "k1", crm: { receivedAt: "2026-10-01T01:00:00.000Z", channel: "phone", receptionType: "inquiry", category: { major: "tech", mid: "install" }, handlerName: "상담원", contactPhone: "010-1111-2222" },
    sla: { firstRespondedAt: "2026-10-01T02:00:00.000Z", holdMinutes: 5, reopenCount: 1, resolvedAt: "2026-10-02T00:00:00.000Z" },
    ...extra,
  });
  const issues = [ticket(1), ticket(2, { accountRef: "a2", contactRef: null, crm: { channel: "fax", category: { major: "nope" } }, sla: null })];
  return {
    header: {
      manifest: { format: "itk", formatVersion: 1, kind: "project", exportId: "crm-1", exportedBy: "p1", chunks: 1, source: { orgName: "원본" } },
      project: { name: "고객지원", prefix: "CS", template: "crm" },
      crm: {
        accounts: [
          { ref: "a1", name: "에이컴퍼니", memo: "m", serviceTypes: ["web", "gone"], contacts: [{ ref: "k1", name: "김담당", phones: ["010-1111-2222"], email: "kim@a.example" }, { ref: "k2", name: "이담당", phones: ["02-333-4444"], email: "" }] },
          { ref: "a2", name: "비컴퍼니", contacts: [] },
        ],
      },
      releases: [],
      people: [{ ref: "p1", name: "내보낸", email: "x@s.example" }],
      index: issues.map((i) => ({ ref: i.ref, parentRef: null, code: i.code, seq: 1 })), linkBatches: 0,
    },
    chunks: [{ files: [], issues }],
    links: [],
  };
}

const crmTarget = { mode: "new", name: "새 고객지원", prefix: "NCS", orgWide: true };
const beginCrm = (h, file = crmFile(), extra = {}) => begin(h, file, { target: crmTarget, ...extra });

async function runCrm(h, job, file) {
  const crmSteps = job.phases.crmSteps || 0;
  for (let seq = job.nextSeq; seq <= job.totalSeq; seq++) {
    if (seq <= crmSteps + job.phases.releaseSteps) { assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq })).done); continue; }
    assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq, ...file.chunks[seq - crmSteps - job.phases.releaseSteps - 1] })).done);
  }
}

test("crm: a full run creates a CRM project, its companies and contacts, then tickets that name them", async () => {
  const h = harness({ taxonomies: TAXONOMIES });
  const file = crmFile();
  const job = await beginCrm(h, file);
  assert.equal(job.phases.crmSteps, 1);
  assert.equal(h.projects.get(job.projectId).template, "crm");
  await runCrm(h, job, file);
  await transfer.finishImport(h.req, { token: job.token });

  const accounts = [...h.crmStore.accounts.values()];
  assert.deepEqual(accounts.map((a) => a.name).sort(), ["비컴퍼니", "에이컴퍼니"]);
  const a1 = accounts.find((a) => a.name === "에이컴퍼니");
  assert.deepEqual(a1.serviceTypes, ["web"], "a service type this org lacks is dropped");
  const contacts = [...h.crmStore.contacts.values()];
  assert.equal(contacts.length, 2);
  assert.equal(contacts.find((c) => c.name === "김담당").phone, "010-1111-2222");

  const tickets = [...h.issues.values()].filter((i) => i.projectId === job.projectId);
  const t1 = tickets.find((i) => i.title === "문의 1");
  assert.equal(t1.accountId, a1.id);
  assert.equal(t1.contactId, contacts.find((c) => c.name === "김담당").id);
  assert.deepEqual(t1.crm.category, { major: "tech", mid: "install" });
  assert.equal(t1.crm.contactPhone, "010-1111-2222");
  assert.deepEqual(t1.sla, { firstRespondedAt: "2026-10-01T02:00:00.000Z", holdSince: null, holdMinutes: 5, reopenCount: 1 }, "the ticket's past, not a fresh start");
  assert.equal(t1.resolvedAt, "2026-10-02T00:00:00.000Z");
  const t2 = tickets.find((i) => i.title === "문의 2");
  assert.equal(t2.crm.channel, undefined, "a channel this org lacks is not stored");
  assert.deepEqual(t2.importedFrom.droppedCrm, { channel: "fax", category: { major: "nope" } });
  assert.deepEqual(h.audit.find((a) => a.type === "project.imported").meta.crm, { accounts: 2, joined: 0, contacts: 2, matchedContacts: 0 });
  assert.ok(!JSON.stringify([...h.json.values()]).includes("kim@a.example"), "the job file with the contacts is gone");
});

test("crm: a company of the same name is joined, and its contacts are matched by e-mail or phone", async () => {
  const h = harness({ taxonomies: TAXONOMIES });
  await h.crmStore.createAccount(ORG, { id: "old", name: "에이컴퍼니" });
  await h.crmStore.createContact(ORG, "old", { id: "oldk", name: "김 과장", phones: ["+82 10 1111 2222"], email: "" });
  const file = crmFile();
  const job = await beginCrm(h, file);
  await runCrm(h, job, file);
  assert.equal(h.crmStore.accounts.size, 2, "only 비컴퍼니 is new");
  const t1 = [...h.issues.values()].find((i) => i.title === "문의 1");
  assert.equal(t1.accountId, "old");
  assert.equal(t1.contactId, "oldk", "the same number written differently is the same person");
  const added = [...h.crmStore.contacts.values()].filter((c) => c.accountId === "old");
  assert.deepEqual(added.map((c) => c.name).sort(), ["김 과장", "이담당"]);
  assert.equal(h.crmStore.accounts.get("old").importedFrom, undefined, "an existing company is not marked as imported");
});

test("crm: the importer's choice of company is applied, and a bad one refused before anything is made", async () => {
  const h = harness({ taxonomies: TAXONOMIES });
  await h.crmStore.createAccount(ORG, { id: "other", name: "다른회사" });
  await h.crmStore.createAccount(ORG, { id: "same", name: "에이컴퍼니" });
  await assert.rejects(beginCrm(h, crmFile(), { mapping: { ...MAPPING, accounts: { a1: "" } } }), (e) => e.errorCode === "ITK_ACCOUNT_NAME_TAKEN");
  await assert.rejects(beginCrm(h, crmFile(), { mapping: { ...MAPPING, accounts: { a1: "stranger" } } }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
  assert.equal(h.projects.size, 0);
  const file = crmFile();
  const job = await beginCrm(h, file, { mapping: { ...MAPPING, accounts: { a1: "other" } } });
  await runCrm(h, job, file);
  assert.equal([...h.issues.values()].find((i) => i.title === "문의 1").accountId, "other");
});

test("crm: a file and a target of different kinds are refused both ways", async () => {
  const h = harness({ projects: { plain: { id: "plain", name: "P", prefix: "P" }, desk: { id: "desk", name: "D", prefix: "D", template: "crm" } } });
  await assert.rejects(beginCrm(h, crmFile(), { target: { mode: "existing", projectId: "plain" } }), (e) => e.errorCode === "ITK_TEMPLATE_MISMATCH");
  await assert.rejects(begin(h, sourceFile(), { target: { mode: "existing", projectId: "desk" } }), (e) => e.errorCode === "ITK_TEMPLATE_MISMATCH");
});

test("crm: a ticket without its company, or with another company's contact, is refused", async () => {
  for (const patch of [{ accountRef: null }, { accountRef: "zz" }, { contactRef: "k1", accountRef: "a2" }]) {
    const h = harness({ taxonomies: TAXONOMIES });
    const file = crmFile();
    Object.assign(file.chunks[0].issues[1], patch);
    const job = await beginCrm(h, file);
    assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq: 1 })).done);
    await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 2, ...file.chunks[0] }), (e) => e.errorCode === "ITK_INVALID");
    assert.equal(h.issues.size, 0);
  }
});

test("crm: repeating the companies step makes nothing twice, and a name taken meanwhile stops it", async () => {
  const h = harness({ taxonomies: TAXONOMIES });
  const file = crmFile();
  const job = await beginCrm(h, file);
  await h.crmStore.createAccount(ORG, { id: "late", name: "비컴퍼니" });
  await assert.rejects(transfer.commitChunk(h.req, { token: job.token, seq: 1 }), (e) => e.errorCode === "ITK_ACCOUNT_NAME_TAKEN");
  h.crmStore.accounts.delete("late");
  assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq: 1 })).done);
  const counts = [h.crmStore.accounts.size, h.crmStore.contacts.size];
  h.repo.rows.get([...h.repo.rows.keys()][0]).nextSeq = 1;
  assert.ok((await transfer.commitChunk(h.req, { token: job.token, seq: 1 })).done);
  assert.deepEqual([h.crmStore.accounts.size, h.crmStore.contacts.size], counts);
});

test("crm: undo removes the companies and contacts it made, and keeps what someone else made or used", async () => {
  const h = harness({ taxonomies: TAXONOMIES });
  await h.crmStore.createAccount(ORG, { id: "old", name: "에이컴퍼니" });
  const file = crmFile();
  const job = await beginCrm(h, file, { target: { mode: "existing", projectId: "desk" } }).catch(() => null);
  assert.equal(job, null, "unknown project");
  h.projects.set("desk", { id: "desk", name: "D", prefix: "D", template: "crm" });
  const run = await beginCrm(h, file, { target: { mode: "existing", projectId: "desk" } });
  await runCrm(h, run, file);
  const b = [...h.crmStore.accounts.values()].find((a) => a.name === "비컴퍼니");
  // Someone files a ticket of their own against the new company before the undo.
  h.issues.set("theirs", { id: "theirs", projectId: "elsewhere", code: "X-1", accountId: b.id });
  await transfer.abortImport(h.req, { token: run.token });
  assert.ok(h.crmStore.accounts.has("old"), "a joined company stays");
  assert.ok(h.crmStore.accounts.has(b.id), "a company someone else used stays");
  assert.deepEqual([...h.crmStore.contacts.values()].map((c) => c.name), [], "contacts nobody else used go");
  assert.equal([...h.issues.values()].filter((i) => i.projectId === "desk").length, 0);
});

function crmExportHarness() {
  const h = harness({ projects: { p: { id: "p", name: "고객지원", prefix: "CS", template: "crm" } } });
  h.crmStore.accounts.set("acc", { id: "acc", name: "에이컴퍼니", memo: "", serviceTypes: ["web"] });
  h.crmStore.contacts.set("kim", { id: "kim", accountId: "acc", name: "김담당", phone: "010-1", phones: ["010-1"], email: "kim@a.example" });
  h.issues.set("t1", { id: "t1", projectId: "p", code: "CS-1", title: "문의", reporterId: ME, accountId: "acc", contactId: "kim", crm: { channel: "phone", contactPhone: "010-1" }, sla: { firstRespondedAt: "2026-10-01T00:00:00.000Z", holdMinutes: 0, reopenCount: 0 }, attachments: [], comments: [] });
  h.issues.set("t2", { id: "t2", projectId: "p", code: "CS-2", title: "고아", reporterId: ME, accountId: "deleted", attachments: [], comments: [] });
  return h;
}

test("crm export: a ticket carries its company and fields, and one whose company is gone stays out", async () => {
  const h = crmExportHarness();
  const [page] = await allPages(h, { ...ALL, contacts: true });
  assert.equal(page.first.project.template, "crm");
  assert.equal(page.crm, true);
  assert.deepEqual(page.issues.map((i) => i.code), ["CS-1"]);
  assert.deepEqual(page.warnings.filter((w) => w.kind === "ticket_skipped").map((w) => w.name), ["CS-2"]);
  const [ticket] = page.issues;
  assert.equal(ticket.accountRef, page.accounts[0].ref);
  assert.equal(ticket.contactRef, page.accounts[0].contacts[0].ref);
  assert.equal(ticket.crm.contactPhone, "010-1");
  assert.equal(ticket.sla.firstRespondedAt, "2026-10-01T00:00:00.000Z");
  assert.equal(page.accounts[0].contacts[0].email, "kim@a.example");
  assert.equal(page.accounts[0].contactIds, undefined);
});

test("crm export: without contacts, no contact details go anywhere in the file", async () => {
  const h = crmExportHarness();
  const [page] = await allPages(h, { ...ALL, contacts: false });
  assert.deepEqual(page.accounts[0].contacts, []);
  assert.equal(page.issues[0].contactRef, undefined);
  assert.ok(!JSON.stringify(page).includes("010-1"));
  assert.ok(!JSON.stringify(page).includes("kim@a.example"));
});

test("crm export route: recorded as a CRM download, with the reason", async () => {
  const h = crmExportHarness();
  const out = res();
  let error = null;
  await ctrl.exportPage({ ...h.req, params: { projectId: "p" }, query: { attachments: "1", comments: "1", contacts: "1", reason: "이관" } }, out, (e) => { error = e; });
  assert.equal(error, null);
  assert.equal(h.audit[0].type, "privacy.exported");
  assert.equal(h.audit[0].meta.scope, "crm_itk");
  assert.equal(h.audit[0].meta.filters.include.contacts, true);
});

// ── IST-89-5: a project inside an org file ──

const jwt = require("jsonwebtoken");
function orgImportToken(h, userMap, status = "running") {
  h.json.set(`upload/org-imports/${ORG}/oi-1/_job.json`, { orgImportId: "oi-1", userId: ME, status, userMap });
  return jwt.sign({ typ: "itk-org-import", orgId: ORG, userId: ME, orgImportId: "oi-1" }, base.internals.tokenKey(), { algorithm: "HS256" });
}

test("org part: an archived member can be named only through the org import that mapped them", async () => {
  const h = harness();
  const users = await authSvc.getAllUsers(ORG);
  authSvc.getAllUsers = async () => [...users, { userId: "gone@s.example", name: "홍길동", email: "gone@s.example", actorType: "human", withdrawn: true }];
  const mapping = { ...MAPPING, users: { p1: ME, p2: "gone@s.example" } };
  await assert.rejects(begin(h, sourceFile(), { mapping }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
  // A token whose import did not map them does not help either.
  const unrelated = orgImportToken(h, { x: "kim@t.example" });
  await assert.rejects(begin(h, sourceFile(), { mapping, orgImport: unrelated }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
  await assert.rejects(begin(h, sourceFile(), { mapping, orgImport: "forged" }), (e) => e.errorCode === "ITK_TOKEN_INVALID");

  const token = orgImportToken(h, { a: ME, b: "gone@s.example" });
  const file = sourceFile();
  const job = await begin(h, file, { mapping, orgImport: token });
  await runAll(h, job, file);
  const imported = [...h.issues.values()].filter((i) => i.projectId === job.projectId && !i.parentId);
  assert.ok(imported.length);
  for (const i of imported) {
    assert.equal(i.reporterId, "gone@s.example");
    assert.equal(i.comments[0].userId, "gone@s.example");
  }
});

test("tokens cannot reach the org transfer routes", () => {
  for (const p of ["context", "begin", "part", "project", "finish", "abort"]) assert.equal(requiredScopesFor("POST", `/api/manage/transfer/org/${p}`), DENY);
  assert.equal(requiredScopesFor("GET", "/api/manage/transfer/org/export"), DENY);
});
