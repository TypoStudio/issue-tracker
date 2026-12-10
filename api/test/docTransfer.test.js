// IST-89-3 — moving documents. Runs the real service over an in-memory store.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const svc = require("../src/services/issueManagerService");
const authSvc = require("../src/services/authService");
const fileSvc = require("../src/services/fileService");
const auditSvc = require("../src/services/auditService");
const orgSvc = require("../src/services/orgService");
const notifications = require("../src/services/notificationService");
const { getRepos } = require("../src/repositories");
const transfer = require("../src/services/docTransferService");
const jobs = require("../src/services/projectTransferService");
const ctrl = require("../src/controllers/projectTransferController");
const base = require("../src/services/issueTransferService");
const { hashDocChunk, parseDocChunk, parseDocsHeader, DOCS_LIMITS } = require("../src/services/itkFormat");

const ORG = "org_1";
const ME = "me@t.example";
const dRef = (id) => base.internals.stableRef("d", id);

function harness(over = {}) {
  const rows = new Map(); const chunks = new Map(); const locks = new Map();
  const repo = {
    rows, chunks, locks,
    get: async (_o, id) => { const r = rows.get(id); return r ? { ...r } : null; },
    createJob: async (_o, r) => { if (rows.has(r.importId)) return false; rows.set(r.importId, { nextSeq: 1, attempt: 0, commentCount: 0, versionCount: 0, leaseUntil: null, abortState: null, updatedAt: r.now, ...r }); return true; },
    beginChunk: async (_o, id, seq, now, until) => { const r = rows.get(id); if (!r || r.status !== "running" || r.nextSeq !== seq || (r.leaseUntil && r.leaseUntil >= now)) return null; r.leaseUntil = until; r.attempt++; return r.attempt; },
    endChunk: async (_o, id, seq, now, advance, c = 0, v = 0) => { const r = rows.get(id); r.leaseUntil = null; r.updatedAt = now; if (advance) { r.nextSeq = seq + 1; r.attempt = 0; r.commentCount += c; r.versionCount += v; } return true; },
    transitionJob: async (_o, id, from, status, now, abortState, { leaseFree } = {}) => { const r = rows.get(id); if (!r || r.status !== from || (leaseFree && r.leaseUntil >= now)) return false; Object.assign(r, { status, updatedAt: now }, abortState !== undefined ? { abortState } : {}); return true; },
    findRunning: async (_o, x, u) => [...rows.values()].find((r) => r.status === "running" && r.exportId === x && r.userId === u) || null,
    listCommittedByExport: async (_o, x) => [...rows.values()].filter((r) => r.status === "committed" && r.exportId === x),
    listJobsByProject: async (_o, p) => [...rows.values()].filter((r) => r.projectId === p),
    listStaleJobs: async (_o, rb, ab) => [...rows.values()].filter((r) => (r.status === "running" && r.updatedAt < rb) || ((r.status === "aborting" || r.status === "starting") && r.updatedAt < ab)),
    listSweepable: async () => [],
    lockExport: async (_o, l) => { const k = `${l.projectId}|${l.exportId}`; const c = locks.get(k); if (c && c.lockedUntil >= l.now) return false; locks.set(k, l); return true; },
    isLocked: async (_o, l) => { const c = locks.get(`${l.projectId}|${l.exportId}`); return !!c && c.lockedUntil >= l.now; },
    unlockExport: async (_o, l) => { const k = `${l.projectId}|${l.exportId}`; if (locks.get(k)?.importId === l.importId) locks.delete(k); },
    putChunk: async () => {},
    putPreparedKeys: async (_o, id, seq, keys) => { chunks.set(`${id}#${seq}`, { preparedKeys: keys }); },
    getChunk: async (_o, id, seq) => chunks.get(`${id}#${seq}`) || null,
    deleteChunks: async (_o, id) => { for (const k of [...chunks.keys()]) if (k.startsWith(`${id}#`)) chunks.delete(k); },
    reserveBytes: async (_o, id, b, max) => { const r = rows.get(id); if ((r.bytes || 0) + b > max) return false; r.bytes = (r.bytes || 0) + b; return true; },
  };
  getRepos().itkImportRepo = repo;
  const docs = new Map(); const versions = []; const comments = []; const reactions = []; const links = new Map();
  const inSpace = (sid) => [...docs.values()].filter((d) => d.spaceId === sid);
  getRepos().documentRepo = {
    listPage: async (_o, sid, { limit, cursor }) => { const all = inSpace(sid); const at = Number(cursor || 0); return { items: all.slice(at, at + limit), nextCursor: at + limit < all.length ? String(at + limit) : null }; },
    listTree: async (_o, sid) => inSpace(sid).map((d) => ({ id: d.id, parentId: d.parentId || null, code: d.code || "", order: d.order ?? 0 })),
    getById: async (_o, _s, id) => docs.get(id) || null,
    create: async (_o, sid, d) => { assert.ok(!docs.has(d.id), "written twice"); docs.set(d.id, { ...d, spaceId: sid }); return d; },
    update: async (_o, _s, id, patch) => Object.assign(docs.get(id), patch),
    delete: async (_o, _s, id) => { docs.delete(id); for (const a of [versions, comments, reactions]) for (let i = a.length - 1; i >= 0; i--) if (a[i].docId === id) a.splice(i, 1); },
    replaceLinks: async (_o, _s, id, t) => { links.set(id, t); },
    listVersions: async (_o, _s, id) => versions.filter((v) => v.docId === id).sort((a, b) => b.ts.localeCompare(a.ts)).map(({ bodyHtml, ...m }) => m),
    getVersion: async (_o, _s, id, ts) => versions.find((v) => v.docId === id && v.ts === ts) || null,
    putVersion: async (_o, _s, id, v) => { const i = versions.findIndex((x) => x.docId === id && x.ts === v.ts); if (i >= 0) versions.splice(i, 1); versions.push({ ...v, docId: id }); },
    listComments: async (_o, _s, id) => comments.filter((c) => c.docId === id),
    addComment: async (_o, _s, id, c) => { assert.ok(!comments.some((x) => x.id === c.id), "comment written twice"); comments.push({ ...c, docId: id }); },
    listReactions: async (_o, _s, id) => reactions.filter((r) => r.docId === id),
    putReaction: async (_o, _s, id, r) => { reactions.push({ ...r, docId: id }); },
  };
  const projects = new Map(Object.entries(over.projects || {}));
  Object.assign(svc, {
    getProject: async (id) => projects.get(id) || null,
    getProjectOrgId: async () => ORG,
    getTeams: async () => [{ id: "t1", name: "팀" }],
    resolveOrgLang: async () => "ko",
    getProjects: async () => [...projects.values()],
  });
  authSvc.getAllUsers = async () => over.users || [
    { userId: ME, name: "나", email: ME, actorType: "human", userRole: "master", projectIds: [] },
    { userId: "kim@t.example", name: "김", email: "kim@t.example", actorType: "human", userRole: "member", projectIds: [] },
  ];
  const objects = new Map(); const json = new Map(); const audit = [];
  Object.assign(fileSvc, {
    generateImportUploadUrl: async (key, ct, _e, size) => `put|${key}|${ct}|${size}`,
    generateDownloadUrl: async (key) => `get:${key}`,
    statObject: async (key) => objects.get(key) || null,
    assertStoredImage: async () => {},
    putPrivateJson: async (k, v) => { json.set(k, JSON.parse(JSON.stringify(v))); },
    getPrivateJson: async (k) => json.get(k),
    deleteKeysOneByOne: async (keys) => keys.forEach((k) => { json.delete(k); objects.delete(k); }),
    deletePrefixOneByOne: async (prefix) => { for (const k of [...objects.keys(), ...json.keys()]) if (k.startsWith(prefix)) { objects.delete(k); json.delete(k); } return true; },
  });
  auditSvc.recordFromReq = async (_r, type, opts) => { if (over.auditFails) throw new Error("audit down"); audit.push({ type, ...opts }); };
  auditSvc.recordAudit = async (u, a) => { audit.push({ type: a.eventType, ...a }); };
  orgSvc.getOrgById = async () => ({ slug: "acme", name: "에이크미" });
  notifications.createNotification = async () => { throw new Error("notified"); };
  const req = {
    user: { sub: ME }, actor: { userId: ME, type: "human" }, activeOrgId: ORG, headers: {},
    currentUser: { userId: ME, name: "나", platformRole: over.role === "leader" ? "platform_user" : "platform_admin", projectIds: over.projectIds || [], memberships: [{ orgId: ORG, userRole: over.role || "master" }] },
  };
  return { repo, docs, versions, comments, reactions, links, objects, json, audit, projects, req };
}

function sourceFile(n = 1) {
  const docRecords = [
    { ref: "a", parentRef: null, code: "SRC-1", order: 0, visibility: "org", title: "상위 gone@s.example", summary: "요약 gone@s.example", bodyHtml: `<p>[[SRC-2]] [[NOPE-9]] <a href="/acme/docs/sp/${"11111111-aaaa"}">안</a> <a href="/acme/docs/SRC-2">코드</a> <a href="https://x.example/acme/docs/other/zzzzzzzzzz">바깥</a> <span data-doc-id="gone-doc-id">참조</span></p>`, bodyFormat: "html", tags: ["gone@s.example"], createdBy: "p2", updatedBy: "p2", attachments: [{ file: "f1" }], reactions: [{ person: "p1", value: "like" }, { person: "p2", value: "dislike" }] },
    { ref: "b", parentRef: "a", code: "SRC-2", order: 3, visibility: "team", title: "하위", bodyHtml: "본문", bodyFormat: "markdown", tags: [], createdBy: "p3", attachments: [], reactions: [] },
    { ref: "c", parentRef: null, code: "SRC-3", order: 1, visibility: "private", title: "비공개", bodyHtml: "", tags: [], createdBy: "p1", attachments: [], reactions: [] },
  ];
  const body = {
    docs: docRecords,
    versions: [{ doc: "a", ts: "2026-01-02T00:00:00.000Z", title: "옛 제목 gone@s.example", bodyHtml: "옛 본문 gone@s.example [[SRC-2]]", bodyFormat: "html", updatedBy: "p2" }],
    comments: [{ ref: "c1", doc: "a", author: "p2", body: "댓글 gone@s.example [[SRC-3]]", ts: "2026-01-03T00:00:00.000Z", attachments: [{ file: "f2" }] }],
    files: [
      { id: "f1", path: "files/f1/a.txt", name: "gone@s.example.txt", size: 5, contentType: "text/plain", role: "attachment" },
      { id: "f2", path: "files/f2/b.txt", name: "b.txt", size: 5, contentType: "text/plain", role: "attachment" },
    ],
  };
  body.docs[0].bodyHtml = body.docs[0].bodyHtml.replace("11111111-aaaa", "bid-source");
  const index = docRecords.map((d) => ({ ref: d.ref, parentRef: d.parentRef, code: d.code, seq: 1, visibility: d.visibility }));
  return {
    header: {
      manifest: { format: "itk", formatVersion: 1, kind: "docs", exportId: "e-1", exportedBy: "p1", chunks: n, source: { orgName: "원본" } },
      space: { kind: "org", name: "" }, people: [{ ref: "p1", name: "내보낸", email: "x@s.example" }, { ref: "p2", name: "홍길동", email: "gone@s.example" }, { ref: "p3", name: "이몽룡", email: "kim@t.example" }], index,
    },
    body,
  };
}

const MAPPING = { users: { p1: ME, p3: "kim@t.example" } };
const VIS = { team: { mode: "private" } };
function begin(h, file = sourceFile(), extra = {}) {
  file.header.chunkHashes = [hashDocChunk(file.body)];
  return transfer.beginDocsImport(h.req, { spaceId: "org", payload: file.header, mapping: MAPPING, visibility: VIS, ...extra });
}
async function upload(h, job, file, chunk = 1) {
  const owner = (f) => {
    const d = file.body.docs.find((x) => x.attachments.some((a) => a.file === f.id));
    if (d) return { doc: d.ref };
    const c = file.body.comments.find((x) => x.attachments.some((a) => a.file === f.id));
    return { doc: c?.doc, comment: c?.ref };
  };
  const { uploads } = await jobs.prepareChunkFiles(h.req, { token: job.token, chunk, files: file.body.files.map((f) => ({ ...f, ...owner(f) })) });
  for (const u of uploads) h.objects.set(u.url.split("|")[1], { size: 5 });
  return uploads;
}
const run = async (h, job, file) => { await upload(h, job, file); return jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }); };

test("a full import keeps the tree, reissues codes and rewrites what points inside the file", async () => {
  const h = harness();
  const file = sourceFile();
  file.body.docs[0].bodyHtml = file.body.docs[0].bodyHtml.replace("bid-source", "source-doc-id");
  file.body.docs[0].ref = dRef("source-doc-id");
  for (const r of [...file.header.index, ...file.body.docs]) { if (r.ref === "a") r.ref = dRef("source-doc-id"); if (r.parentRef === "a") r.parentRef = dRef("source-doc-id"); }
  file.body.versions[0].doc = dRef("source-doc-id");
  file.body.comments[0].doc = dRef("source-doc-id");
  const job = await begin(h, file);
  assert.equal((await run(h, job, file)).done, true);
  await jobs.finishImport(h.req, { token: job.token });

  const all = [...h.docs.values()];
  const root = all.find((d) => d.code === "ORG-1");
  const kid = all.find((d) => d.code === "ORG-2");
  assert.equal(all.length, 3);
  assert.equal(kid.parentId, root.id);
  assert.match(root.bodyHtml, /\[\[ORG-2\]\]/);
  assert.ok(!root.bodyHtml.includes("[[NOPE-9]]"), "a code outside the file is text");
  assert.match(root.bodyHtml, /NOPE-9/);
  assert.ok(root.bodyHtml.includes(`href="/acme/docs/org/${root.id}"`), "a link by id points at the new doc");
  assert.ok(root.bodyHtml.includes(`href="/acme/docs/org/${kid.id}"`), "a share link by code too");
  assert.ok(!root.bodyHtml.includes("x.example"), "a doc link outside the file is text");
  assert.ok(root.bodyHtml.includes("바깥"));
  assert.ok(!root.bodyHtml.includes("data-doc-id"));
  assert.deepEqual(h.links.get(root.id).sort(), [root.id, kid.id].sort(), "the backlink index is built from the new ids");
  assert.equal(h.versions.length, 1);
  assert.equal(h.comments.length, 1);
  assert.equal(h.audit.filter((a) => a.type === "doc.import_started").length, 1);
  assert.equal(h.audit.filter((a) => a.type === "doc.imported").length, 1);
});

test("attachments land in their document's own folder, so normal ownership applies", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  const root = [...h.docs.values()].find((d) => d.code === "ORG-1");
  assert.ok(fileSvc.isDocFileKey(root.attachments[0].s3Key, ORG, root.id));
  assert.ok(!root.attachments[0].s3Key.includes("gone"), "a key carries no name");
  const c = h.comments[0];
  assert.ok(fileSvc.isDocFileKey(c.attachments[0].s3Key, ORG, root.id, c.id));
});

for (const [mode, check] of [
  ["name_only", (t) => { assert.ok(!t.includes("gone@s.example"), t); assert.ok(t.includes("홍길동")); }],
  ["anonymize", (t) => { assert.ok(!t.includes("gone@s.example"), t); assert.ok(!t.includes("홍길동"), t); }],
  ["name_email", (t) => assert.ok(t.includes("gone@s.example"), t)],
]) {
  test(`personal data ${mode}: every text field`, async () => {
    const h = harness();
    const file = sourceFile();
    const job = await begin(h, file, { personalData: mode });
    await run(h, job, file);
    const root = [...h.docs.values()].find((d) => d.code === "ORG-1");
    for (const t of [root.title, root.summary, root.tags[0], root.attachments[0].fileName, h.versions[0].title, h.versions[0].bodyHtml, h.comments[0].body]) check(t);
  });
}

test("an unmapped author stays a name; a mapped one becomes the author only where allowed to create", async () => {
  const projects = { p: { id: "p", name: "P", prefix: "PP", confidential: false, teamId: "t1" } };
  const h = harness({ projects, projectIds: ["p"] });
  const file = sourceFile();
  file.header.space = { kind: "project", name: "다른", confidential: false };
  const job = await begin(h, file, { spaceId: "p" });
  await run(h, job, file);
  const all = [...h.docs.values()];
  assert.equal(all.find((d) => d.code === "PP-2").createdBy, ME, "kim has no access to this project");
  assert.match(all.find((d) => d.code === "PP-2").createdByName, /이몽룡/);
  assert.equal(all.find((d) => d.code === "PP-1").createdBy, ME, "unmapped goes to the importer");
  assert.equal(all.find((d) => d.code === "PP-3").createdBy, ME);
});

test("in the org space a mapped member keeps authorship", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  assert.equal([...h.docs.values()].find((d) => d.code === "ORG-2").createdBy, "kim@t.example");
});

test("what a mapped person wrote is marked as imported, and an unmapped one is a name", async () => {
  const h = harness();
  const file = sourceFile();
  file.body.versions.push({ doc: "a", ts: "2026-01-05T00:00:00.000Z", title: "t", bodyHtml: "b", updatedBy: "p1" });
  file.body.comments.push({ ref: "c9", doc: "a", author: "p1", body: "승인", ts: "2020-01-01T00:00:00.000Z", attachments: [] });
  const job = await begin(h, file);
  await run(h, job, file);
  const mine = h.comments.find((c) => c.body === "승인");
  assert.equal(mine.authorId, ME);
  assert.equal(mine.importedMarker, true);
  assert.equal(h.comments.find((c) => c.authorId === null).importedMarker, undefined);
  assert.equal(h.versions.find((v) => v.updatedBy === ME).importedMarker, true);
});

test("a person who could not create in the space is not recorded as having edited there", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", teamId: "t1" } }, projectIds: ["p"] });
  const file = sourceFile();
  file.header.space = { kind: "project", name: "x" };
  file.body.docs[1].updatedBy = "p3";
  file.body.versions[0].updatedBy = "p3";
  const job = await begin(h, file, { spaceId: "p" });
  await run(h, job, file);
  const kid = [...h.docs.values()].find((d) => d.code === "PP-2");
  assert.equal(kid.updatedBy, ME);
  assert.match(kid.updatedByName, /이몽룡/);
  assert.equal(h.versions[0].updatedBy, null);
  assert.equal(h.versions[0].importedMarker, undefined);
});

for (const [name, project, user] of [
  ["a shared project with no team", { teamId: "" }, {}],
  ["their team's project", { teamId: "t1" }, { teamId: "t1" }],
  ["an org-wide grant", { teamId: "t2" }, { allProjects: true }],
  ["an explicit grant", { teamId: "t2" }, { projectIds: ["p"] }],
]) {
  test(`a mapped author keeps their document in ${name}`, async () => {
    const users = [
      { userId: ME, name: "나", email: ME, actorType: "human", userRole: "master", projectIds: [] },
      { userId: "kim@t.example", name: "김", email: "kim@t.example", actorType: "human", userRole: "member", projectIds: [], ...user },
    ];
    const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", ...project } }, projectIds: ["p"], users });
    const file = sourceFile();
    file.header.space = { kind: "project", name: "x" };
    const job = await begin(h, file, { spaceId: "p", confirmWiden: true });
    await run(h, job, file);
    assert.equal([...h.docs.values()].find((d) => d.code === "PP-2").createdBy, "kim@t.example");
  });
}

test("inline images in comments point at the imported copy", async () => {
  const h = harness();
  const file = sourceFile();
  const url = "https://old.example/upload/editor-images/0123456789abcdef0123456789abcdef/p.png";
  file.body.comments[0].body = `![i](${url})`;
  file.body.files.push({ id: "f3", path: "files/f3/p.png", name: "p.png", size: 5, contentType: "image/png", role: "inline", originalUrl: url });
  const job = await begin(h, file);
  await upload(h, job, file);
  await jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body });
  assert.ok(!h.comments[0].body.includes("old.example"), h.comments[0].body);
});

test("reactions come across only for people mapped to a member", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  assert.deepEqual(h.reactions.map((r) => r.userId), [ME]);
  const root = [...h.docs.values()].find((d) => d.code === "ORG-1");
  assert.deepEqual([root.likeCount, root.dislikeCount], [1, 0]);
});

test("visibility: team needs a choice, never widens, and a team must exist here", async () => {
  const h = harness();
  await assert.rejects(begin(h, sourceFile(), { visibility: {} }), (e) => e.errorCode === "ITK_VISIBILITY_REQUIRED");
  await assert.rejects(begin(h, sourceFile(), { visibility: { team: { mode: "org" } } }), (e) => e.errorCode === "ITK_VISIBILITY_INVALID");
  await assert.rejects(begin(h, sourceFile(), { visibility: { team: { mode: "team", teamIds: ["elsewhere"] } } }), (e) => e.errorCode === "ITK_VISIBILITY_INVALID");
  await assert.rejects(begin(h, sourceFile(), { visibility: { team: { mode: "team", teamIds: [] } } }), (e) => e.errorCode === "ITK_VISIBILITY_INVALID");
  assert.equal(h.repo.rows.size, 0, "refused before anything is written");
});

test("visibility: private stays private, team becomes the chosen team, org can be narrowed", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file, { visibility: { team: { mode: "team", teamIds: ["t1"] }, org: { mode: "private" }, private: { mode: "org" } } });
  await run(h, job, file);
  const all = [...h.docs.values()];
  assert.equal(all.find((d) => d.code === "ORG-3").visibility, "private", "a choice for private is not even read");
  assert.equal(all.find((d) => d.code === "ORG-1").visibility, "private");
  const team = all.find((d) => d.code === "ORG-2");
  assert.equal(team.visibility, "team");
  assert.deepEqual(team.teamIds, ["t1"]);
});

test("target: public refused, project-to-org and confidential need confirmation", async () => {
  const h = harness({ projects: { pub: { id: "pub", name: "P", prefix: "PUB", isPublicReadable: true }, c: { id: "c", name: "C", prefix: "CC", confidential: true, teamId: "t1" }, n: { id: "n", name: "N", prefix: "NN", teamId: "t1" }, open: { id: "open", name: "O", prefix: "OO" } }, projectIds: ["pub", "c", "n", "open"] });
  await assert.rejects(begin(h, sourceFile(), { spaceId: "pub" }), (e) => e.errorCode === "ITK_TARGET_PUBLIC");
  const fromProject = sourceFile();
  fromProject.header.space = { kind: "project", name: "x" };
  await assert.rejects(begin(h, fromProject, { spaceId: "org" }), (e) => e.errorCode === "ITK_WOULD_WIDEN_ACCESS");
  assert.ok(await begin(h, fromProject, { spaceId: "org", confirmWiden: true }));
  await assert.rejects(begin(h, (() => { const f = sourceFile(); f.header.manifest.exportId = "e-5"; f.header.space = { kind: "project", name: "x" }; return f; })(), { spaceId: "open" }), (e) => e.errorCode === "ITK_WOULD_WIDEN_ACCESS", "a project with no team is open to everyone");
  const confidential = sourceFile();
  confidential.header.manifest.exportId = "e-2";
  confidential.header.space = { kind: "project", name: "x", confidential: true };
  await assert.rejects(begin(h, confidential, { spaceId: "n" }), (e) => e.errorCode === "ITK_WOULD_WIDEN_ACCESS");
  assert.ok(await begin(h, confidential, { spaceId: "c" }));
});

test("space access and CRM are refused", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", teamId: "t1" }, crm: { id: "crm", name: "C", prefix: "CR", template: "crm" } }, role: "leader", projectIds: ["crm"] });
  await assert.rejects(begin(h, sourceFile(), { spaceId: "p" }), (e) => e.statusCode === 403);
  await assert.rejects(begin(h, sourceFile(), { spaceId: "crm" }), (e) => e.errorCode === "ITK_CRM_UNSUPPORTED");
});

test("a target holds one job at a time, and an import makes it unable to go public", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", teamId: "t1" } }, projectIds: ["p"] });
  const a = sourceFile(); a.header.space = { kind: "project", name: "x" };
  const job = await begin(h, a, { spaceId: "p" });
  await assert.rejects(jobs.assertNotImporting(ORG, "p"), (e) => e.errorCode === "ITK_IMPORT_RUNNING");
  const b = sourceFile(); b.header.manifest.exportId = "e-9"; b.header.space = { kind: "project", name: "x" };
  await assert.rejects(begin(h, b, { spaceId: "p" }), (e) => e.errorCode === "ITK_ALREADY_RUNNING");
  await jobs.abortImport(h.req, { token: job.token });
  assert.ok(await begin(h, b, { spaceId: "p" }));
});

test("a target that goes public mid-job stops it", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", teamId: "t1" } }, projectIds: ["p"] });
  const file = sourceFile(); file.header.space = { kind: "project", name: "x" };
  const job = await begin(h, file, { spaceId: "p" });
  await upload(h, job, file);
  h.projects.get("p").isPublicReadable = true;
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }), (e) => e.errorCode === "ITK_TARGET_PUBLIC");
  assert.equal(h.docs.size, 0);
});

test("single use: a repeated export is refused without confirmation", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  await jobs.finishImport(h.req, { token: job.token });
  await assert.rejects(begin(h, sourceFile()), (e) => e.errorCode === "ITK_DUPLICATE");
  assert.ok(await begin(h, sourceFile(), { confirmDuplicate: true }));
});

test("a chunk that is not the one the header named is refused", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await upload(h, job, file);
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body, docs: file.body.docs.map((d) => ({ ...d, title: "바뀜" })) }), (e) => e.errorCode === "ITK_CHUNK_MISMATCH");
  assert.equal(h.docs.size, 0);
});

test("files: only the chunk about to run, signed for size, wrong size refused, unused removed", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await assert.rejects(jobs.prepareChunkFiles(h.req, { token: job.token, chunk: 2, files: [] }), (e) => e.errorCode === "ITK_INVALID");
  const uploads = await upload(h, job, file);
  assert.ok(uploads.every((u) => u.url.endsWith("|5")));
  const [firstKey] = h.objects.keys();
  h.objects.get(firstKey).size = 99;
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }), (e) => e.errorCode === "ITK_FILE_MISSING");
  h.objects.get(firstKey).size = 5;

});

test("an upload for a file no record uses is removed when the chunk completes", async () => {
  const h = harness();
  const file = sourceFile();
  file.body.files.push({ id: "f9", path: "files/f9/c.txt", name: "c.txt", size: 5, contentType: "text/plain", role: "attachment" });
  const job = await begin(h, file);
  const { uploads } = await jobs.prepareChunkFiles(h.req, { token: job.token, chunk: 1, files: file.body.files.map((f) => ({ ...f, doc: "a", comment: f.id === "f2" ? "c1" : undefined })) });
  for (const u of uploads) h.objects.set(u.url.split("|")[1], { size: 5 });
  await jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }).catch(() => {});
  assert.ok(![...h.objects.keys()].some((k) => k.includes("/f9/")));
});

test("a file's owner must be a document in the plan", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  for (const doc of ["__proto__", "constructor", "nope", undefined]) {
    await assert.rejects(jobs.prepareChunkFiles(h.req, { token: job.token, chunk: 1, files: [{ id: "f1", name: "a.txt", size: 5, contentType: "text/plain", role: "attachment", doc }] }), (e) => e.errorCode === "ITK_INVALID");
  }
});

test("public responses keep import details and attachments out", () => {
  const src = require("fs").readFileSync(require.resolve("../src/controllers/publicController"), "utf8");
  const fields = /PUBLIC_DOC_FIELDS = \[([^\]]*)\]/.exec(src)[1];
  for (const name of ["importedFrom", "attachments", "createdBy\"", "teamIds"]) assert.ok(!fields.includes(name), name);
});

test("running out of budget carries on without writing anything twice", async () => {
  const h = harness();
  const realNow = Date.now;
  const file = sourceFile();
  const job = await begin(h, file);
  await upload(h, job, file);
  const create = getRepos().documentRepo.create;
  let n = 0;
  getRepos().documentRepo.create = async (...a) => { if (++n === 1) Date.now = () => realNow() + 60000; return create(...a); };
  const first = await jobs.commitChunk({ ...h.req, itkStartedAt: realNow() }, { token: job.token, seq: 1, ...file.body });
  Date.now = realNow;
  getRepos().documentRepo.create = create;
  assert.deepEqual(first, { done: false, nextSeq: 1 });
  assert.equal(h.docs.size, 1);
  assert.ok((await jobs.commitChunk({ ...h.req, itkStartedAt: realNow() }, { token: job.token, seq: 1, ...file.body })).done);
  assert.equal(h.docs.size, 3);
  assert.equal(h.comments.length, 1);
});

test("a repeat after a comment was written skips it", async () => {
  const h = harness();
  const file = sourceFile();
  file.body.comments.push({ ref: "c2", doc: "a", author: "p1", body: "둘째", ts: "2026-01-04T00:00:00.000Z", attachments: [] });
  const job = await begin(h, file);
  await upload(h, job, file);
  const add = getRepos().documentRepo.addComment;
  let n = 0;
  getRepos().documentRepo.addComment = async (...a) => { if (++n === 2) throw new Error("crash"); return add(...a); };
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }));
  getRepos().documentRepo.addComment = add;
  assert.ok((await jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body })).done);
  assert.equal(h.comments.length, 2);
});

test("a planned code someone took meanwhile moves on", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  h.docs.set("mine", { id: "mine", spaceId: "org", code: "ORG-1", parentId: null });
  await run(h, job, file);
  const codes = [...h.docs.values()].map((d) => d.code);
  assert.equal(new Set(codes).size, 4);
});

test("a moved code stays clear of what later chunks still have to use", async () => {
  const h = harness();
  const two = sourceFile();
  const first = { docs: [{ ...two.body.docs[0], attachments: [], reactions: [] }, two.body.docs[1]], versions: [], comments: [], files: [] };
  const second = { docs: [two.body.docs[2]], versions: [], comments: [], files: [] };
  two.header.index = two.header.index.map((e, i) => ({ ...e, seq: i === 2 ? 2 : 1 }));
  two.header.manifest.chunks = 2;
  two.header.chunkHashes = [hashDocChunk(first), hashDocChunk(second)];
  const job = await transfer.beginDocsImport(h.req, { spaceId: "org", payload: two.header, mapping: MAPPING, visibility: VIS });
  h.docs.set("mine", { id: "mine", spaceId: "org", code: "ORG-1", parentId: null });
  await jobs.commitChunk(h.req, { token: job.token, seq: 1, ...first });
  await jobs.commitChunk(h.req, { token: job.token, seq: 2, ...second });
  const codes = [...h.docs.values()].map((d) => d.code);
  assert.equal(new Set(codes).size, 4, codes.join());
});

test("codes follow the highest existing number, and roots land after existing ones", async () => {
  const h = harness();
  h.docs.set("x", { id: "x", spaceId: "org", code: "ORG-41", order: 9, parentId: null });
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  const root = [...h.docs.values()].find((d) => d.code === "ORG-42");
  assert.equal(root.order, 10);
  assert.equal([...h.docs.values()].find((d) => d.code === "ORG-43").order, 3, "children keep their own order");
});

test("totals are counted on the server across chunks", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await upload(h, job, file);
  [...h.repo.rows.values()][0].commentCount = DOCS_LIMITS.COMMENTS_TOTAL;
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }), (e) => e.errorCode === "ITK_TOO_LARGE");
  [...h.repo.rows.values()][0].commentCount = 0;
  [...h.repo.rows.values()][0].versionCount = DOCS_LIMITS.VERSIONS_TOTAL;
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }), (e) => e.errorCode === "ITK_TOO_LARGE");
});

test("a body that outgrows a stored item once rewritten is named, not retried for ever", async () => {
  const h = harness();
  const file = sourceFile();
  const link = '<a href="/acme/docs/SRC-2">x</a>';
  file.body.docs[1].bodyHtml = link.repeat(Math.floor(340 * 1024 / link.length));
  file.body.docs[1].title = "너무 긴 문서";
  const job = await begin(h, file);
  await upload(h, job, file);
  await assert.rejects(jobs.commitChunk(h.req, { token: job.token, seq: 1, ...file.body }), (e) => e.errorCode === "ITK_DOC_TOO_LARGE" && e.detail === "너무 긴 문서" && e.statusCode === 413);
});

test("moving a document of a running import is refused, and allowed once it is finished", async () => {
  const docSvc = require("../src/services/documentService");
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", teamId: "t1" } }, projectIds: ["p"] });
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  getRepos().documentRepo.listBySpace = async (_o, sid) => [...h.docs.values()].filter((d) => d.spaceId === sid);
  let moved = 0;
  getRepos().documentRepo.moveDocs = async () => { moved++; };
  const root = [...h.docs.values()].find((d) => d.code === "ORG-1");
  const viewer = { userId: ME, isManager: true };
  await assert.rejects(docSvc.moveDoc(ORG, "org", root.id, viewer, "p"), (e) => e.statusCode === 409);
  assert.equal(moved, 0);
  await jobs.finishImport(h.req, { token: job.token });
  await docSvc.moveDoc(ORG, "org", root.id, viewer, "p").catch(() => {});
  assert.equal(moved, 1);
});

test("attachments stay closed until the import is finished", async () => {
  const docSvc = require("../src/services/documentService");
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  const root = [...h.docs.values()].find((d) => d.code === "ORG-1");
  const viewer = { userId: ME, isManager: true };
  fileSvc.publicAttachmentUrl = () => "public-url";
  await assert.rejects(docSvc.getDocAttachmentUrl(ORG, "org", root.id, viewer, root.attachments[0].id), (e) => e.statusCode === 404);
  const c = h.comments[0];
  await assert.rejects(docSvc.getCommentAttachmentUrl(ORG, "org", root.id, c.id, c.attachments[0].id, viewer), (e) => e.statusCode === 404);
  await jobs.finishImport(h.req, { token: job.token });
  assert.equal(await docSvc.getDocAttachmentUrl(ORG, "org", root.id, viewer, root.attachments[0].id), "public-url");
  assert.equal(await docSvc.getCommentAttachmentUrl(ORG, "org", root.id, c.id, c.attachments[0].id, viewer), "public-url");
});

test("export leaves out the files of an import still running", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  const running = await transfer.exportDocsPage(h.req, { spaceId: "org", include: { attachments: true, comments: true, versions: false, reactions: false }, cursor: null, reason: "r" });
  assert.deepEqual(running.files, []);
  void job;
});

test("abort removes only this job's documents, and a page added under one moves up", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await run(h, job, file);
  h.docs.set("before", { id: "before", spaceId: "org", code: "ORG-90", parentId: null });
  const parent = [...h.docs.values()].find((d) => d.code === "ORG-1");
  h.docs.set("kid", { id: "kid", spaceId: "org", code: "ORG-91", parentId: parent.id });
  assert.equal((await jobs.abortImport(h.req, { token: job.token })).done, true);
  assert.deepEqual([...h.docs.keys()].sort(), ["before", "kid"]);
  assert.equal(h.docs.get("kid").parentId, null);
  assert.equal(h.objects.size, 0);
  assert.equal(h.json.size, 0, "the plan is gone");
  assert.equal(h.versions.length + h.comments.length + h.reactions.length, 0);
  assert.equal(h.repo.chunks.size, 0);
  assert.equal(h.repo.locks.size, 0);
  assert.equal(h.audit.filter((a) => a.type === "doc.import_aborted").length, 1);
});

test("abort clears files uploaded for a chunk that never ran", async () => {
  const h = harness();
  const file = sourceFile();
  const job = await begin(h, file);
  await upload(h, job, file);
  assert.equal(h.objects.size, 2);
  await jobs.abortImport(h.req, { token: job.token });
  assert.equal(h.objects.size, 0);
});

test("a process dying inside begin is cleared by the sweep", async () => {
  const h = harness();
  const put = fileSvc.putPrivateJson;
  fileSvc.putPrivateJson = () => new Promise(() => {});
  begin(h, sourceFile()).catch(() => {});
  for (let n = 0; n < 50 && !h.repo.locks.has("__target__|org"); n++) await new Promise((ok) => setImmediate(ok));
  fileSvc.putPrivateJson = put;
  const row = [...h.repo.rows.values()][0];
  assert.equal(row.status, "starting");
  row.updatedAt = "2000-01-01T00:00:00.000Z";
  await jobs.sweepJobs(ORG);
  assert.equal(row.status, "aborted");
  assert.equal(h.repo.locks.size, 0);
});

test("a body built to make the link scan repeat itself costs no more than an ordinary one", () => {
  const opts = { resolve: () => null, orgSlug: "a", spaceId: "s" };
  const time = (fn) => { const t = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t) / 1e6; };
  const size = 380000;
  // Measured here rather than against a fixed limit, so a loaded machine slows both sides alike.
  const ordinary = '<p>문단 <a href="https://x.example/page">링크</a></p>'.repeat(Math.ceil(size / 50));
  const baseline = Math.max(1, Math.min(...Array.from({ length: 5 }, () => time(() => transfer.rewriteDocLinks(ordinary, opts)))));
  for (const [name, body] of [
    ["openings with no end", "<a ".repeat(size / 3)],
    ["brackets", "[".repeat(size)],
    ["link openings", '<a href="/docs/x/y">'.repeat(Math.ceil(size / 20))],
    ["closers with nothing before them", "](".repeat(size / 2)],
    ["one far-off end", `${"<a ".repeat(size / 3)}>`],
  ]) {
    const took = Math.min(...Array.from({ length: 3 }, () => time(() => transfer.rewriteDocLinks(body, opts))));
    assert.ok(took < baseline * 40, `${name}: ${took.toFixed(1)} ms against ${baseline.toFixed(1)} ms`);
  }
});

test("rewriteDocLinks stops between stages when out of budget", () => {
  let calls = 0;
  transfer.rewriteDocLinks("<p>x</p>", { resolve: () => null, orgSlug: "a", spaceId: "s", check: () => { calls++; } });
  assert.equal(calls, 2);
});

test("rewriteDocLinks: anchors with attributes, code links and text", () => {
  const opts = { resolve: (x) => (x === "known" ? { id: "new-id" } : null), orgSlug: "a", spaceId: "s" };
  assert.equal(transfer.rewriteDocLinks('<a class="x" href="/a/docs/s/known">글</a>', opts), '<a class="x" href="/a/docs/s/new-id">글</a>');
  assert.equal(transfer.rewriteDocLinks('앞 <A HREF="/a/docs/s/other">밖</A> 뒤', opts), "앞 밖 뒤");
  assert.equal(transfer.rewriteDocLinks('<a href="https://x.example/">그대로</a>', opts), '<a href="https://x.example/">그대로</a>');
  assert.equal(transfer.rewriteDocLinks('<b data-doc-id="known">a</b><b data-doc-id="other">b</b>', opts), '<b data-doc-id="new-id">a</b><b>b</b>');
});

test("rewriteDocLinks handles markdown too", () => {
  const opts = { resolve: (x) => (x === "known" ? { id: "new-id" } : null), orgSlug: "a", spaceId: "s" };
  assert.equal(transfer.rewriteDocLinks("[글](/a/docs/s/known) [밖](/a/docs/s/other)", opts), "[글](/a/docs/s/new-id) 밖");
});

test("the format: a parent must come first, depth is bounded, order must be a number", () => {
  const head = (index) => ({ manifest: { format: "itk", formatVersion: 1, kind: "docs", exportId: "e", chunks: 1, source: {} }, space: { kind: "org" }, people: [], index, chunkHashes: ["a".repeat(64)] });
  assert.throws(() => parseDocsHeader(head([{ ref: "b", parentRef: "a", seq: 1, visibility: "org" }, { ref: "a", seq: 1, visibility: "org" }])), /ITK_INVALID/);
  const deep = Array.from({ length: 70 }, (_, i) => ({ ref: `d${i}`, parentRef: i ? `d${i - 1}` : null, seq: 1, visibility: "org" }));
  assert.throws(() => parseDocsHeader(head(deep)), /ITK_TOO_LARGE/);
  const index = new Map([["a", { ref: "a", parentRef: null, seq: 1, visibility: "org" }]]);
  assert.throws(() => parseDocChunk({ docs: [{ ref: "a", visibility: "org", title: "t", order: 1e300 }] }, { seq: 1, personRefs: new Set(), docIndex: index }), /ITK_INVALID/);
});

// ── Export ──

function exportHarness(extra = {}) {
  const h = harness(extra);
  for (let n = 1; n <= 60; n++) h.docs.set(`d${n}`, { id: `d${n}`, spaceId: "org", code: `ORG-${n}`, title: `제목 ${n}`, bodyHtml: "<p>b</p>", visibility: n === 7 ? "private" : "org", createdBy: n === 7 ? "other@t.example" : ME, createdByName: "나", parentId: n === 2 ? "d1" : null, order: n, tags: ["x"], attachments: n === 1 ? [{ fileName: "a.txt", fileSize: 3, contentType: "text/plain", s3Key: `upload/docs/${ORG}/org/d1/k/a.txt` }, { fileName: "evil.txt", s3Key: "upload/docs/other/org/d1/k/evil.txt" }] : [] });
  h.versions.push({ docId: "d1", ts: "2026-01-01T00:00:00.000Z", title: "옛", bodyHtml: "옛본문", updatedBy: ME }, { docId: "d1", ts: "2026-01-02T00:00:00.000Z", title: "옛2", bodyHtml: "옛본문2", updatedBy: ME });
  h.comments.push({ id: "c1", docId: "d1", authorId: ME, authorName: "나", body: "댓글", ts: "2026-01-03T00:00:00.000Z", attachments: [] });
  h.reactions.push({ docId: "d1", userId: ME, value: "like" });
  return h;
}
const ALL = { attachments: true, comments: true, versions: true, reactions: true };
async function pages(h, args = {}) {
  const out = [];
  let cursor = null;
  do {
    const p = await transfer.exportDocsPage(h.req, { spaceId: "org", include: ALL, cursor, ...args });
    out.push(p);
    cursor = p.nextCursor;
  } while (cursor);
  return out;
}

test("export: every document once with its versions, comments and reactions, by reference", async () => {
  const h = exportHarness();
  const list = await pages(h);
  const docs = list.flatMap((p) => p.docs);
  assert.equal(docs.length, 60);
  assert.equal(new Set(docs.map((d) => d.ref)).size, 60);
  assert.equal(docs.find((d) => d.code === "ORG-2").parentRef, dRef("d1"));
  assert.equal(list.flatMap((p) => p.versions).length, 2);
  assert.deepEqual(list.flatMap((p) => p.versions).map((v) => v.ts), ["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"], "oldest first");
  assert.equal(list.flatMap((p) => p.comments).length, 1);
  assert.equal(docs.find((d) => d.code === "ORG-1").reactions.length, 1);
});

test("export: only files in the document's own folder, and options leave things out", async () => {
  const h = exportHarness();
  const docs = (await pages(h)).flatMap((p) => p.docs);
  const first = docs.find((d) => d.code === "ORG-1");
  assert.equal(first.attachments.length, 1);
  const bare = await pages(h, { include: { attachments: false, comments: false, versions: false, reactions: false } });
  assert.equal(bare.flatMap((p) => p.versions).length + bare.flatMap((p) => p.comments).length + bare.flatMap((p) => p.files).length, 0);
  assert.equal(bare.flatMap((p) => p.docs).find((d) => d.code === "ORG-1").reactions.length, 0);
});

test("export: a chosen page brings only its subtree", async () => {
  const h = exportHarness();
  const docs = (await pages(h, { rootDocId: "d1" })).flatMap((p) => p.docs);
  assert.deepEqual(docs.map((d) => d.code).sort(), ["ORG-1", "ORG-2"]);
});

test("export: a private document the exporter cannot open stays out", async () => {
  const h = exportHarness({ role: "leader", projectIds: [] });
  const docs = (await pages(h)).flatMap((p) => p.docs);
  assert.equal(docs.length, 59);
  assert.ok(!docs.some((d) => d.code === "ORG-7"));
});

test("export: never loads a space whole, and a long history spans pages without loss", async () => {
  const h = exportHarness();
  for (let n = 0; n < 40; n++) h.versions.push({ docId: "d3", ts: `2026-02-${String((n % 27) + 1).padStart(2, "0")}T00:${String(n).padStart(2, "0")}:00.000Z`, title: "v", bodyHtml: "x".repeat(300 * 1024), updatedBy: ME });
  const list = await pages(h);
  for (const p of list) assert.ok(Buffer.byteLength(JSON.stringify(p), "utf8") < 6 * 1024 * 1024);
  assert.ok(list.length > 1);
  assert.equal(list.flatMap((p) => p.versions).length, 42);
  assert.equal(list.flatMap((p) => p.docs).length, 60);
});

test("export: an edited cursor, or one for another space, is refused", async () => {
  const h = exportHarness();
  const [first] = await pages(h);
  await assert.rejects(transfer.exportDocsPage(h.req, { spaceId: "org", include: ALL, cursor: "nope" }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
  if (first.nextCursor) await assert.rejects(transfer.exportDocsPage(h.req, { spaceId: "p", include: ALL, cursor: first.nextCursor }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
});

test("export: an empty space is explained, a project needs access", async () => {
  const h = harness({ projects: { p: { id: "p", name: "P", prefix: "PP", teamId: "t1" } }, role: "leader", projectIds: [] });
  await assert.rejects(pages(h), (e) => e.errorCode === "ITK_DOCS_EMPTY");
  await assert.rejects(pages(h, { spaceId: "p" }), (e) => e.statusCode === 403);
});

const res = () => ({ body: null, status() { return this; }, set() { return this; }, json(v) { this.body = v; return this; } });

test("export route: reason required, recorded before data, row count at the end", async () => {
  const h = exportHarness();
  const call = async (query) => { const out = res(); let error = null; await ctrl.exportDocsPage({ ...h.req, query }, out, (e) => { error = e; }); return { out, error }; };
  assert.equal((await call({ spaceId: "org" })).error.errorCode, "PRIVACY_REASON_REQUIRED");
  let cur = await call({ spaceId: "org", reason: "이관", attachments: "1" });
  assert.equal(h.audit[0].meta.scope, "docs_itk");
  assert.equal(h.audit[0].strict, true);
  while (cur.out.body.data.nextCursor) cur = await call({ spaceId: "org", cursor: cur.out.body.data.nextCursor });
  const last = h.audit[h.audit.length - 1];
  assert.equal(last.meta.rowCount, 60);
  assert.equal(last.meta.reason, "이관");
  assert.equal(cur.out.body.data.auditReason, undefined);
});

test("the documents routes are closed to API tokens", () => {
  const { requiredScopesFor, DENY } = require("../src/config/scopePolicy");
  for (const [method, path] of [["GET", "/api/manage/transfer/docs/export"], ["POST", "/api/manage/transfer/docs/begin"], ["POST", "/api/manage/transfer/docs/context"]]) {
    assert.deepEqual(requiredScopesFor(method, path), DENY);
  }
});
