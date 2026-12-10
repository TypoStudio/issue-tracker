// Standalone's first start seeds the admin's own org with the guide (GUIDE) and an empty project
// holding one sample issue (MY). What this file pins down —
//   - a new org gets both projects, the sample issue in MY, and text in the org's language;
//   - a second run creates nothing: projects are matched by prefix, archived ones included;
//   - a run interrupted after MY was made adds only the missing sample issue;
//   - seedFirstUserWorkspace passes skipGuide to the system org, so the guide is not made twice.
const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const guideDocs = require("../src/services/seedGuideDocs");
const orgService = require("../src/services/orgService");
const systemOrgService = require("../src/services/systemOrgService");
const { getRepos } = require("../src/repositories");
const seed = require("../src/services/seedFirstUserService");

// An in-memory org: its projects and their issues, behind the calls the seed makes.
function fakeOrg(t, { projects = [], issues = {} } = {}) {
  const state = { projects: projects.map((p) => ({ ...p })), issues: { ...issues } };
  t.mock.method(getRepos().orgRepo, "getProjectsByOrgId", async () => state.projects.map((p) => ({ ...p })));
  t.mock.method(issueSvc, "createProject", async (p) => {
    const created = { id: `p-${p.prefix}`, ...p, orgIds: [p.orgId] };
    state.projects.push(created);
    return created;
  });
  t.mock.method(issueSvc, "createRelease", async (projectId, r) => ({ id: `rel-${r.code}`, ...r }));
  t.mock.method(issueSvc, "getResolutionOptions", async () => [{ key: "done" }]);
  t.mock.method(issueSvc, "createIssue", async (projectId, payload) => {
    (state.issues[projectId] ||= []).push(payload);
    return { id: `i-${payload.code}`, ...payload };
  });
  t.mock.method(issueSvc, "getIssuesByProject", async (projectId) => state.issues[projectId] || []);
  t.mock.method(guideDocs, "seedGuideDocs", async () => 0);
  t.mock.method(console, "log", () => {});
  return state;
}

test("a new org gets the guide and an empty project with one sample issue", async (t) => {
  const state = fakeOrg(t);
  const r = await seed.seedStarterProjects({ orgId: "org1", userId: "u1", displayName: "테스터" });
  assert.deepStrictEqual(r.created, ["GUIDE", "MY"]);
  assert.deepStrictEqual(state.projects.map((p) => p.prefix), ["GUIDE", "MY"]);
  assert.ok(state.projects.every((p) => p.orgId === "org1"));
  assert.strictEqual(state.issues["p-GUIDE"].length, 23);
  const mine = state.issues["p-MY"];
  assert.strictEqual(mine.length, 1);
  assert.strictEqual(mine[0].code, "MY-1");
  assert.strictEqual(mine[0].status, "backlog");
  assert.deepStrictEqual(mine[0].assigneeIds, ["u1"]);
  assert.strictEqual(state.projects[1].name, "내 프로젝트");
  assert.strictEqual(mine[0].title, seed.STARTER_PROJECT.ko.issue.title);
});

test("an English org gets the empty project's text in English", async (t) => {
  const state = fakeOrg(t);
  await seed.seedStarterProjects({ orgId: "org1", userId: "u1", lang: "en" });
  assert.strictEqual(state.projects.find((p) => p.prefix === "MY").name, "My Project");
  assert.strictEqual(state.issues["p-MY"][0].title, "Open your first issue");
});

test("a second run creates nothing, archived projects included", async (t) => {
  const state = fakeOrg(t, {
    projects: [
      { id: "g", prefix: "GUIDE", orgIds: ["org1"], archived: true },
      { id: "m", prefix: "my", name: "renamed", orgIds: ["org1"] },
    ],
    issues: { m: [{ code: "MY-1" }] },
  });
  const r = await seed.seedStarterProjects({ orgId: "org1", userId: "u1" });
  assert.deepStrictEqual(r.created, []);
  assert.strictEqual(state.projects.length, 2);
  assert.strictEqual(issueSvc.createIssue.mock.callCount(), 0);
});

test("a run interrupted after the project was made adds only its sample issue", async (t) => {
  const state = fakeOrg(t, { projects: [{ id: "g", prefix: "GUIDE", orgIds: ["org1"] }, { id: "m", prefix: "MY", orgIds: ["org1"] }] });
  const r = await seed.seedStarterProjects({ orgId: "org1", userId: "u1" });
  assert.deepStrictEqual(r.created, []);
  assert.strictEqual(state.issues.m.length, 1);
  assert.strictEqual(issueSvc.createProject.mock.callCount(), 0);
});

test("a guide that could not be made is an error, so the caller retries", async (t) => {
  fakeOrg(t);
  t.mock.method(issueSvc, "createProject", async () => { throw new Error("db down"); });
  t.mock.method(console, "warn", () => {});
  await assert.rejects(seed.seedStarterProjects({ orgId: "org1", userId: "u1" }), /guide project was not created/);
});

test("seedFirstUserWorkspace leaves the guide out of the system org when asked", async (t) => {
  t.mock.method(orgService, "createOrg", async () => ({ id: "org1" }));
  const ensure = t.mock.method(systemOrgService, "ensureSystemOrg", async () => ({ created: [] }));
  t.mock.method(console, "log", () => {});
  await seed.seedFirstUserWorkspace({ userId: "u1", name: "U", orgName: "내 컴퓨터", orgSlug: "local", skipGuide: true });
  await seed.seedFirstUserWorkspace({ userId: "u1", name: "U", orgName: "내 컴퓨터", orgSlug: "local" });
  assert.deepStrictEqual(ensure.mock.calls.map((c) => c.arguments[0].skipGuide), [true, false]);
});
