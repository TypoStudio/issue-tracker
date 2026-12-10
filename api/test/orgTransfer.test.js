// IST-89-5 — moving a whole org. The real service over in-memory stores; each project inside the file
// goes through the project import, which projectTransfer.test.js covers. Here: the header, people,
// teams and settings, and the bookkeeping that lets a part's import name an archived member.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const svc = require("../src/services/issueManagerService");
const authSvc = require("../src/services/authService");
const fileSvc = require("../src/services/fileService");
const customFieldSvc = require("../src/services/customFieldService");
const auditSvc = require("../src/services/auditService");
const orgSvc = require("../src/services/orgService");
const privacy = require("../src/services/privacyAudit");
const { getRepos } = require("../src/repositories");
const org = require("../src/services/orgTransferService");
const { parseOrgHeader } = require("../src/services/itkFormat");
const ctrl = require("../src/controllers/projectTransferController");
const base = require("../src/services/issueTransferService").internals;

const ORG = "org_1";
const ME = "me@t.example";

function harness(over = {}) {
  const users = new Map();
  const put = (u) => users.set(u.UserID, JSON.parse(JSON.stringify(u)));
  put({ UserID: ME, name: "나", email: ME, memberships: [{ orgId: ORG, orgRole: "owner", userRole: "master", teamId: "t-dev" }] });
  put({ UserID: "kim@t.example", name: "김", email: "kim@t.example", memberships: [{ orgId: ORG, orgRole: "member", userRole: "leader" }] });
  put({ UserID: "old@t.example", name: "옛", email: "old@t.example", memberships: [{ orgId: ORG, orgRole: "member", userRole: "user", withdrawn: true }] });
  put({ UserID: "bot", name: "봇", actorType: "agent", memberships: [{ orgId: ORG }] });
  put({ UserID: "other@t.example", name: "남", email: "other@t.example", tokenVersion: 3, memberships: [{ orgId: "org_2", orgRole: "member", userRole: "user" }] });
  for (const u of over.users || []) put(u);

  const teams = new Map([["t-dev", { id: "t-dev", name: "개발", color: "#123456", orgId: ORG }], ["t-g", { id: "t-g", name: "옛 전역", orgId: "" }]]);
  const projects = new Map(Object.entries(over.projects || {
    p1: { id: "p1", name: "웹", prefix: "WEB", teamId: "t-dev", orgIds: [ORG] },
    p2: { id: "p2", name: "보관", prefix: "OLD", archived: true, orgIds: [ORG] },
  }));
  const config = {
    statuses: [{ key: "backlog", label: "백로그", category: "todo" }, { key: "in_progress", label: "진행", category: "in_progress" }],
    types: [{ key: "task", label: "작업" }],
    resolutions: [{ key: "fixed", label: "해결" }],
    fields: [{ key: "sev", label: "심각도", type: "select", options: ["a", "b"], appliesTo: "issue" }],
    taxonomies: [{ key: "category", label: "분류", levels: 2, items: [{ key: "a", label: "A", children: [{ key: "b", label: "B", slaResolveMin: 30.4 }] }] }],
  };
  const json = new Map();
  const audit = [];
  const jobs = [];
  const deleted = { teams: [], users: [] };
  const footprint = new Map(Object.entries(over.footprint || {}));

  const strip = (u) => (u ? JSON.parse(JSON.stringify(u)) : null);
  getRepos().userRepo = {
    listUsers: async () => [...users.values()].map(strip),
    getById: async (id) => strip(users.get(id)),
    update: async (id, patch) => Object.assign(users.get(id), JSON.parse(JSON.stringify(patch))),
  };
  getRepos().orgRepo = { createTeam: async (x) => { teams.set(x.id, { ...x }); return x; } };
  getRepos().itkImportRepo = { listCommittedByExport: async (_o, exportId) => jobs.filter((j) => j.exportId === exportId && j.status === "committed") };

  Object.assign(svc, {
    getTeams: async () => [...teams.values()],
    getTeam: async (id) => teams.get(id) || null,
    deleteTeam: async (id) => { teams.delete(id); deleted.teams.push(id); },
    getProjects: async () => [...projects.values()],
    getProject: async (id) => projects.get(id) || null,
    createProject: async (p) => { projects.set(p.id, { ...p, orgIds: [p.orgId] }); return p; },
    reserveProjectPrefix: async () => async () => {},
    getStatusOptions: async () => config.statuses,
    getTypeOptions: async () => config.types,
    getResolutionOptions: async () => config.resolutions,
    getTaxonomies: async () => config.taxonomies,
    putStatusOption: async (key, label, color, order, category, _o, pausesSla) => { config.statuses.push({ key, label, color, order, category, pausesSla }); },
    putTypeOption: async (key, label) => { config.types.push({ key, label }); },
    putResolutionOption: async (key, label) => { config.resolutions.push({ key, label }); },
    putTaxonomy: async (_o, x) => { config.taxonomies.push(x); },
    getUserFootprint: async ({ userId }) => ({ total: footprint.get(userId) || 0 }),
  });
  customFieldSvc.listCustomFields = async () => config.fields;
  customFieldSvc.putCustomField = async (_o, f) => { config.fields.push(f); };
  authSvc.getAllUsers = async (orgId) => [...users.values()].filter((u) => (u.memberships || []).some((m) => m.orgId === orgId)).map((u) => {
    const m = u.memberships.find((x) => x.orgId === orgId);
    return { userId: u.UserID, name: u.name, email: u.email, actorType: u.actorType || "human", withdrawn: m.withdrawn === true || u.withdrawn === true };
  });
  authSvc.findUserById = async (id) => strip(users.get(id));
  authSvc.findUserByEmail = async (email) => strip([...users.values()].find((u) => String(u.email || "").toLowerCase() === email.toLowerCase()));
  authSvc.createArchivedAccount = async ({ email, name, importedFrom }) => { const u = { UserID: email, email, name, withdrawn: true, importedFrom, memberships: [] }; put(u); return u; };
  authSvc.deleteUser = async (id) => { users.delete(id); deleted.users.push(id); };
  orgSvc.getOrgById = async () => ({ slug: "acme", name: "에이크미" });
  orgSvc.removeMembership = async (id, orgId) => { const u = users.get(id); u.memberships = u.memberships.filter((m) => m.orgId !== orgId); };
  Object.assign(fileSvc, {
    putPrivateJson: async (k, v) => { json.set(k, JSON.parse(JSON.stringify(v))); },
    getPrivateJson: async (k) => { if (!json.has(k)) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" }); return JSON.parse(JSON.stringify(json.get(k))); },
    deleteKeysOneByOne: async (keys) => keys.forEach((k) => json.delete(k)),
  });
  auditSvc.recordFromReq = async (_r, type, opts) => { audit.push({ type, ...opts }); };

  const req = {
    user: { sub: ME }, actor: { userId: ME, type: "human" }, activeOrgId: ORG, headers: {}, query: {},
    currentUser: { userId: ME, name: "나", email: ME, platformRole: "platform_user", memberships: [{ orgId: ORG, orgRole: over.orgRole || "owner", userRole: "master" }] },
  };
  return { users, teams, projects, config, json, audit, jobs, deleted, req, footprint };
}

const ref = (id) => base.stableRef("p", id);

function header(over = {}) {
  return {
    manifest: { format: "itk", formatVersion: 1, kind: "org", exportId: "ex-1", exportedBy: "u-me", source: { orgSlug: "src", orgName: "원본" }, parts: [{ key: "p1", kind: "project", size: 100 }, { key: "d2", kind: "docs", size: 50 }, { key: "org", kind: "docs", size: 10 }] },
    users: [
      { ref: "u-me", name: "내보낸", email: "exporter@src.example", userRole: "master" },
      { ref: "u-kim", name: "김", email: "KIM@t.example", userRole: "leader", teamRef: "t1" },
      { ref: "u-new", name: "홍길동", email: "hong@src.example", userRole: "master", teamRef: "t1" },
      { ref: "u-other", name: "남", email: "other@t.example" },
      { ref: "u-noemail", name: "이메일 없음", email: "" },
    ],
    teams: [{ ref: "t1", name: "개발" }, { ref: "t2", name: "디자인", color: "#ff0000" }],
    config: {
      statuses: [{ key: "backlog", label: "다른 이름" }, { key: "qa", label: "QA", category: "review" }],
      types: [{ key: "task", label: "T" }, { key: "spike", label: "Spike" }],
      resolutions: [],
      customFields: [{ key: "sev", label: "x", type: "string" }, { key: "area", label: "영역", type: "multiselect", options: ["fe", "be"] }],
      taxonomies: [{ key: "channel", label: "채널", items: [{ key: "phone", label: "전화" }] }],
    },
    projects: [
      { key: "k1", part: "p1", name: "웹", prefix: "WEB", teamRef: "t1" },
      { key: "k2", part: null, docsPart: "d2", name: "빈", prefix: "EMP", teamRef: "t2", template: "default", color: "#00ff00" },
    ],
    ...over,
  };
}

const MAPPING = { users: { "u-me": ME, "u-kim": "kim@t.example", "u-new": org.CREATE, "u-other": org.CREATE, "u-noemail": org.CREATE }, teams: { t1: "t-dev" } };

async function begin(h, extra = {}) {
  for (;;) {
    const res = await org.beginImport(h.req, { payload: header(), mapping: MAPPING, ...extra });
    if (res.done) return res;
  }
}

// ── Format ──

test("org header: a valid file parses, and the org document part is the one no project claims", () => {
  const parsed = parseOrgHeader(header());
  assert.equal(parsed.manifest.orgDocsPart, "org");
  assert.equal(parsed.projects[1].docsPart, "d2");
  assert.equal(parsed.users[1].teamRef, "t1");
});

test("org header: a part may not be claimed twice or left without its project", () => {
  const twice = header({ projects: [{ key: "k1", part: "p1", name: "a", prefix: "A" }, { key: "k2", part: "p1", name: "b", prefix: "B" }] });
  assert.throws(() => parseOrgHeader(twice), (e) => e.errorCode === "ITK_INVALID" && /part used twice/.test(e.detail));
  const orphan = header({ projects: [] });
  assert.throws(() => parseOrgHeader(orphan), (e) => /no project entry/.test(e.detail));
});

test("org header: one address is one account", () => {
  const h = header();
  h.users[2].email = "kim@T.example";
  assert.throws(() => parseOrgHeader(h), (e) => /users\[2\]\.email: duplicate/.test(e.detail));
});

// ── Export ──

test("export: members by the references a project file uses, no agents, no archived projects, the org's own teams", async () => {
  const h = harness();
  const out = await org.exportOrgHeader(h.req, { reason: "이전" });
  const users = out.head.users;
  assert.deepEqual(users.map((u) => u.ref).sort(), [ref(ME), ref("kim@t.example"), ref("old@t.example")].sort());
  assert.equal(users.find((u) => u.ref === ref("old@t.example")).withdrawn, true);
  assert.equal(users.find((u) => u.ref === ref(ME)).teamRef, base.stableRef("t", "t-dev"));
  assert.deepEqual(out.head.teams.map((x) => x.name), ["개발"]);
  assert.deepEqual(out.projects.map((p) => p.id), ["p1"]);
  assert.equal(out.head.manifest.exportedBy, ref(ME));
  // What leaves the server must pass the server's own check, taxonomy SLA targets rounded.
  const parsed = parseOrgHeader({ ...out.head, manifest: { ...out.head.manifest, parts: [{ key: "p1", kind: "project", size: 1 }] }, projects: [{ key: "k1", part: "p1", name: "웹", prefix: "WEB" }] });
  assert.equal(parsed.config.taxonomies[0].items[0].children[0].slaResolveMin, 30);
});

test("export: only the org's owner or an admin", async () => {
  const h = harness({ orgRole: "member" });
  await assert.rejects(org.exportOrgHeader(h.req, { reason: "x" }), (e) => e.errorCode === "ITK_FORBIDDEN_ORG" && e.statusCode === 403);
});

test("export route: needs a reason and records it as an org download", async () => {
  const h = harness();
  const recorded = [];
  privacy.recordAccessStrict = async (_r, type, opts) => { recorded.push({ type, ...opts }); };
  const res = { set() {}, json(v) { this.body = v; }, status() { return this; } };
  let error = null;
  await ctrl.exportOrg({ ...h.req, query: {} }, res, (e) => { error = e; });
  assert.equal(error?.errorCode, "PRIVACY_REASON_REQUIRED");
  await ctrl.exportOrg({ ...h.req, query: { reason: "서버 이전" } }, res, (e) => { throw e; });
  assert.equal(recorded[0].scope, "org_itk");
  assert.equal(recorded[0].reason, "서버 이전");
  assert.equal(recorded[0].rowCount, 3);
  assert.equal(res.body.data.auditReason, undefined);
});

// ── Import ──

test("begin: unknown people come in archived, an existing account only gains an archived membership", async () => {
  const h = harness();
  const res = await begin(h);
  const hong = h.users.get("hong@src.example");
  assert.equal(hong.withdrawn, true);
  assert.equal(hong.passwordHash, undefined);
  const hongM = hong.memberships.find((m) => m.orgId === ORG);
  assert.equal(hongM.withdrawn, true);
  // Never the file's role: a restored member gets what an admin gives them.
  assert.equal(hongM.userRole, "user");
  assert.equal(hongM.orgRole, "member");
  assert.equal(hongM.teamId, "t-dev");

  const other = h.users.get("other@t.example");
  assert.equal(other.withdrawn, undefined);
  assert.equal(other.tokenVersion, 3);
  assert.equal(other.memberships.find((m) => m.orgId === "org_2").withdrawn, undefined);
  assert.equal(other.memberships.find((m) => m.orgId === ORG).withdrawn, true);

  assert.equal(res.userMap["u-me"], ME);
  assert.equal(res.userMap["u-kim"], "kim@t.example");
  assert.equal(res.userMap["u-new"], "hong@src.example");
  // Nobody can be made without an address.
  assert.equal(res.userMap["u-noemail"], "");
  assert.equal(res.teamMap.t1, "t-dev");
  assert.equal(h.teams.get(res.teamMap.t2).name, "디자인");
  assert.equal(h.teams.get(res.teamMap.t2).orgId, ORG);
  assert.deepEqual(Object.keys(res.parts), ["k1", "k2", "org"]);
  assert.ok(h.audit.some((a) => a.type === "org.import_started" && a.strict === true));
});

test("begin: settings the target lacks are added, those it has are left alone", async () => {
  const h = harness();
  const res = await begin(h);
  assert.deepEqual(res.added, { statuses: 1, types: 1, resolutions: 0, customFields: 1, taxonomies: 1 });
  assert.equal(h.config.statuses.find((s) => s.key === "backlog").label, "백로그");
  assert.equal(h.config.fields.find((f) => f.key === "sev").type, "select");
  assert.deepEqual(h.config.fields.find((f) => f.key === "area").options, ["fe", "be"]);
});

test("begin: a person or team the target does not have cannot be named", async () => {
  const h = harness();
  await assert.rejects(org.beginImport(h.req, { payload: header(), mapping: { users: { "u-kim": "stranger@x.example" } } }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
  await assert.rejects(org.beginImport(h.req, { payload: header(), mapping: { teams: { t1: "t-g" } } }), (e) => e.errorCode === "ITK_MAPPING_INVALID");
});

test("begin: repeating after a crash makes nothing twice and still owns what it made", async () => {
  const h = harness();
  const first = await begin(h);
  // As if the process died after the job but before the index: the same file begins again.
  for (const k of [...h.json.keys()]) if (k.includes("/x/")) h.json.delete(k);
  const teamsBefore = h.teams.size;
  const again = await begin(h);
  assert.equal(h.teams.size, teamsBefore);
  assert.equal(again.teamMap.t2, first.teamMap.t2);
  const job = [...h.json.entries()].find(([k]) => k.endsWith("_job.json"))[1];
  assert.ok(job.createdMemberships.includes("hong@src.example"));
  assert.ok(job.createdMemberships.includes("other@t.example"));
  assert.ok(job.createdAccounts.includes("hong@src.example"));
  assert.ok(!job.createdAccounts.includes("other@t.example"));
});

test("begin: out of time answers done:false and the same call carries on", async () => {
  const h = harness();
  const stalled = await org.beginImport({ ...h.req, itkStartedAt: Date.now() - 60000 }, { payload: header(), mapping: MAPPING });
  assert.deepEqual(stalled, { done: false });
  assert.equal((await begin(h)).done, true);
});

test("begin: one running import per file and person, and a second import of a finished one is confirmed", async () => {
  const h = harness();
  const res = await begin(h);
  await assert.rejects(org.beginImport(h.req, { payload: header(), mapping: MAPPING }), (e) => e.errorCode === "ITK_ALREADY_RUNNING");
  const ctx = await org.importContext(h.req, { exportId: "ex-1" });
  assert.ok(ctx.resume.token);
  assert.equal(ctx.members.find((m) => m.userId === "hong@src.example").withdrawn, true);

  for (const key of ["k1", "k2", "org"]) await org.markPart(h.req, { token: res.token, key, skipped: true });
  await org.finishImport(h.req, { token: res.token });
  const after = await org.importContext(h.req, { exportId: "ex-1" });
  assert.equal(after.duplicates.length, 1);
  assert.equal(after.resume, null);
  await assert.rejects(org.beginImport(h.req, { payload: header(), mapping: MAPPING }), (e) => e.errorCode === "ITK_DUPLICATE");
  assert.equal((await org.beginImport(h.req, { payload: header(), mapping: MAPPING, confirmDuplicate: true })).done, true);
});

// ── Parts ──

test("a part's import may name the archived members the org import mapped, and no other import may", async () => {
  const h = harness();
  const res = await begin(h);
  const allowed = await org.partAllowance(h.req, res.token);
  assert.ok(allowed.members.includes("hong@src.example"));
  assert.deepEqual(await org.partAllowance(h.req, undefined), { id: null, members: [] });
  const members = await base.activeMembers(ORG, allowed.members);
  assert.ok(members.some((m) => m.userId === "hong@src.example"));
  // A former member the file did not map stays out of reach even with the token.
  assert.ok(!members.some((m) => m.userId === "old@t.example"));
  assert.ok(!(await base.activeMembers(ORG)).some((m) => m.userId === "hong@src.example"));
  await assert.rejects(org.partAllowance({ ...h.req, activeOrgId: "org_2" }, res.token), (e) => e.errorCode === "ITK_TOKEN_INVALID");
});

test("a part counts as in only once its own import is committed, by this person, after this import began", async () => {
  const h = harness();
  const res = await begin(h);
  assert.equal((await org.markPart(h.req, { token: res.token, key: "k1", exportId: "part-1" })).marked, false);
  h.jobs.push({ exportId: "part-1", status: "committed", kind: "project", userId: "kim@t.example", projectId: "x", updatedAt: new Date().toISOString() });
  h.jobs.push({ exportId: "part-1", status: "committed", kind: "project", userId: ME, projectId: "y", updatedAt: "2000-01-01T00:00:00.000Z" });
  assert.equal((await org.markPart(h.req, { token: res.token, key: "k1", exportId: "part-1" })).marked, false);
  h.jobs.push({ exportId: "part-1", status: "committed", kind: "project", userId: ME, projectId: "proj-new", updatedAt: new Date(Date.now() + 1000).toISOString() });
  const marked = await org.markPart(h.req, { token: res.token, key: "k1", exportId: "part-1" });
  assert.equal(marked.parts.k1.status, "done");
  assert.equal(marked.parts.k1.projectId, "proj-new");
});

test("a project without issues is made once under an id of the import's own", async () => {
  const h = harness();
  const res = await begin(h);
  await assert.rejects(org.createEmptyProject(h.req, { token: res.token, key: "k2", name: "빈", prefix: "WEB" }), (e) => e.errorCode === "ITK_PREFIX_TAKEN");
  const a = await org.createEmptyProject(h.req, { token: res.token, key: "k2", name: "빈", prefix: "emp" });
  const b = await org.createEmptyProject(h.req, { token: res.token, key: "k2", name: "다른", prefix: "EMP2" });
  assert.equal(a.projectId, b.projectId);
  const p = h.projects.get(a.projectId);
  assert.equal(p.prefix, "EMP");
  assert.equal(p.teamId, res.teamMap.t2);
  assert.equal(p.isPublicReadable, false);
  await assert.rejects(org.createEmptyProject(h.req, { token: res.token, key: "k1", name: "x", prefix: "X" }), (e) => e.errorCode === "ITK_INVALID");
  // Its documents have to be in as well before it counts.
  assert.equal((await org.markPart(h.req, { token: res.token, key: "k2", exportId: "docs-2" })).marked, false);
  h.jobs.push({ exportId: "docs-2", status: "committed", kind: "docs", userId: ME, projectId: a.projectId, updatedAt: new Date(Date.now() + 1000).toISOString() });
  assert.equal((await org.markPart(h.req, { token: res.token, key: "k2", exportId: "docs-2" })).marked, true);
});

test("finish waits for every part, records the import and drops the job", async () => {
  const h = harness();
  const res = await begin(h);
  await assert.rejects(org.finishImport(h.req, { token: res.token }), (e) => e.errorCode === "ITK_OUT_OF_ORDER");
  for (const key of ["k1", "k2", "org"]) await org.markPart(h.req, { token: res.token, key, skipped: true });
  await org.finishImport(h.req, { token: res.token });
  const done = h.audit.find((a) => a.type === "org.imported");
  assert.equal(done.strict, true);
  assert.equal(done.meta.partsSkipped, 3);
  assert.ok(![...h.json.keys()].some((k) => k.endsWith("_job.json")));
  await assert.rejects(org.markPart(h.req, { token: res.token, key: "k1", skipped: true }), (e) => e.errorCode === "ITK_TOKEN_INVALID");
});

test("stop removes only what begin made and nothing uses", async () => {
  const h = harness({ footprint: { "other@t.example": 2 } });
  const res = await begin(h);
  // A project now on one of the created teams keeps it.
  h.projects.set("p9", { id: "p9", teamId: res.teamMap.t2, orgIds: [ORG] });
  const out = await org.abortImport(h.req, { token: res.token });
  assert.deepEqual(out.kept, { teams: 1, people: 1 });
  assert.ok(h.teams.has(res.teamMap.t2));
  assert.ok(!h.users.has("hong@src.example"));
  assert.ok(h.users.get("other@t.example").memberships.some((m) => m.orgId === ORG));
  assert.ok(h.users.has("kim@t.example"));
  assert.ok(h.audit.some((a) => a.type === "org.import_aborted"));
  // Begin again is possible.
  assert.equal((await begin(h)).done, true);
});
