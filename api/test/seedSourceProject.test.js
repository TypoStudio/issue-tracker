// A source install's first run (STANDALONE_SOURCE_RUN=1) adds the product's own project (IST) to the
// admin's org. What this file pins down —
//   - a new org gets IST, the four workflow statuses after its own, and one guide issue assigned to
//     the admin in 계획됨 (planned);
//   - a second run creates nothing: the project is matched by prefix (archived too), statuses by key;
//   - statuses already in the org are left as they are (a user's own label or colour stays);
//   - an English org gets the text in English.
const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const configSvc = require("../src/services/configService");
const { getRepos } = require("../src/repositories");
const seed = require("../src/services/seedFirstUserService");

const DEFAULTS = ["backlog", "planned", "in_progress", "review", "done", "blocked"].map((key, order) => ({ key, label: key, order }));

function fakeOrg(t, { projects = [], issues = {}, statuses = DEFAULTS } = {}) {
  const state = { projects: projects.map((p) => ({ ...p })), issues: { ...issues }, statuses: statuses.map((s) => ({ ...s })) };
  t.mock.method(getRepos().orgRepo, "getProjectsByOrgId", async () => state.projects.map((p) => ({ ...p })));
  t.mock.method(issueSvc, "createProject", async (p) => {
    const created = { id: `p-${p.prefix}`, ...p, orgIds: [p.orgId] };
    state.projects.push(created);
    return created;
  });
  t.mock.method(issueSvc, "createIssue", async (projectId, payload) => {
    (state.issues[projectId] ||= []).push(payload);
    return { id: `i-${payload.code}`, ...payload };
  });
  t.mock.method(issueSvc, "getIssuesByProject", async (projectId) => state.issues[projectId] || []);
  t.mock.method(configSvc, "getStatuses", async () => state.statuses.map((s) => ({ ...s })));
  t.mock.method(configSvc, "putStatus", async (orgId, s) => {
    state.statuses.push({ ...s, orgId });
    return s;
  });
  t.mock.method(console, "log", () => {});
  return state;
}

test("a new org gets IST, its workflow statuses and one guide issue for the admin", async (t) => {
  const state = fakeOrg(t);
  const r = await seed.seedSourceProject({ orgId: "org1", userId: "u1", displayName: "테스터" });
  assert.deepStrictEqual(r.created, ["IST"]);
  assert.deepStrictEqual(r.statusesAdded, ["agent_work", "share_wait", "shared", "applied"]);
  const added = state.statuses.slice(DEFAULTS.length);
  assert.deepStrictEqual(added.map((s) => s.order), [6, 7, 8, 9], "after the org's own");
  assert.ok(added.every((s) => s.orgId === "org1"));
  assert.strictEqual(added.find((s) => s.key === "applied").category, "done");
  assert.strictEqual(added.find((s) => s.key === "agent_work").label, "에이전트 작업");
  const ist = state.projects.find((p) => p.prefix === "IST");
  assert.strictEqual(ist.name, "이슈트래커");
  assert.strictEqual(ist.orgId, "org1");
  const guide = state.issues["p-IST"];
  assert.strictEqual(guide.length, 1);
  assert.strictEqual(guide[0].code, "IST-1");
  assert.strictEqual(guide[0].status, "planned");
  assert.deepStrictEqual(guide[0].assigneeIds, ["u1"], "personal triggers fire only on the owner's issues");
  assert.strictEqual(guide[0].title, "바꾸고 싶은 기능을 이슈로 적어 보세요");
});

test("a second run creates nothing, archived project included", async (t) => {
  const state = fakeOrg(t, {
    projects: [{ id: "x", prefix: "ist", name: "renamed", archived: true, orgIds: ["org1"] }],
    issues: { x: [{ code: "IST-4" }] },
    statuses: [...DEFAULTS, ...seed.SOURCE_PROJECT.statuses.map((s, i) => ({ key: s.key, label: "mine", order: 10 + i }))],
  });
  const r = await seed.seedSourceProject({ orgId: "org1", userId: "u1" });
  assert.deepStrictEqual(r.created, []);
  assert.deepStrictEqual(r.statusesAdded, []);
  assert.strictEqual(state.projects.length, 1);
  assert.strictEqual(issueSvc.createIssue.mock.callCount(), 0);
  assert.strictEqual(configSvc.putStatus.mock.callCount(), 0, "a status already there keeps the user's label");
});

test("an English org gets the text in English", async (t) => {
  const state = fakeOrg(t);
  await seed.seedSourceProject({ orgId: "org1", userId: "u1", lang: "en" });
  assert.strictEqual(state.projects.find((p) => p.prefix === "IST").name, "Issue Tracker");
  assert.strictEqual(state.issues["p-IST"][0].title, "Write down a feature you want changed");
  assert.strictEqual(state.statuses.find((s) => s.key === "share_wait").label, "Ready to share");
});

test("an org id is required", async () => {
  await assert.rejects(() => seed.seedSourceProject({ userId: "u1" }));
});
