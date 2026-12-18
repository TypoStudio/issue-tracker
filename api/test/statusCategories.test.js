// Status options need a category (todo / doing / done) for done-counting, resolution and the
// board. What this file pins down —
//   - a new org's default statuses are seeded with their categories;
//   - fillMissingStatusCategories fills only options that have none, by key (the defaults, triage
//     and the source install's workflow) or else by label, and keeps the rest of the option;
//   - a category that is set, even to something else, is never changed, and a second run writes
//     nothing; an option nothing says anything about stays blank.
const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const configSvc = require("../src/services/configService");
const orgSvc = require("../src/services/orgService");

function fakeStatuses(t, statuses) {
  const state = { statuses: statuses.map((s) => ({ ...s })), writes: [] };
  t.mock.method(configSvc, "getStatuses", async () => state.statuses.map((s) => ({ ...s })));
  t.mock.method(configSvc, "putStatus", async (orgId, s) => {
    state.writes.push({ orgId, ...s });
    const i = state.statuses.findIndex((x) => x.key === s.key);
    if (i >= 0) state.statuses[i] = { ...s };
    else state.statuses.push({ ...s });
    return s;
  });
  return state;
}

test("a new org's default statuses are seeded with their categories", async (t) => {
  const state = fakeStatuses(t, []);
  t.mock.method(orgSvc, "getOrgById", async () => ({ emailLang: "ko" }));
  await issueSvc.seedDefaultConfig("org1", "ko", "status");
  const byKey = Object.fromEntries(state.statuses.map((s) => [s.key, s.category]));
  assert.deepStrictEqual(byKey, {
    backlog: "todo", planned: "todo", in_progress: "doing", review: "doing", done: "done", blocked: "doing",
  });
});

test("missing categories are filled by key, else by label; set ones are kept", async (t) => {
  const state = fakeStatuses(t, [
    { key: "backlog", label: "백로그", color: "#8490a5", order: 0 },
    { key: "in_progress", label: "진행 중", color: "#336dfc", order: 2, category: "" },
    { key: "done", label: "Finished", color: "#22a352", order: 4 },
    { key: "review", label: "리뷰 중", order: 3, category: "todo" },
    { key: "agent_work", label: "에이전트 작업", color: "#8e44ad", order: 6 },
    { key: "applied", label: "반영됨", color: "#2b8a3e", order: 9 },
    { key: "triage", label: "트리아지", order: 10 },
    { key: "qa", label: "QA요청", order: 11, pausesSla: true },
    { key: "mystery", label: "무엇", order: 12 },
  ]);
  const filled = await issueSvc.fillMissingStatusCategories("org1");
  assert.deepStrictEqual(filled, ["backlog", "in_progress", "done", "agent_work", "applied", "triage", "qa"]);
  const byKey = Object.fromEntries(state.statuses.map((s) => [s.key, s]));
  assert.strictEqual(byKey.backlog.category, "todo");
  assert.strictEqual(byKey.in_progress.category, "doing", "an empty category counts as none");
  assert.strictEqual(byKey.done.category, "done", "by key, whatever the user renamed it to");
  assert.strictEqual(byKey.review.category, "todo", "a set category is never changed");
  assert.strictEqual(byKey.agent_work.category, "doing");
  assert.strictEqual(byKey.applied.category, "done");
  assert.strictEqual(byKey.triage.category, "todo");
  assert.strictEqual(byKey.qa.category, "doing", "by label");
  assert.strictEqual(byKey.mystery.category, undefined, "nothing says which: left blank");
  assert.deepStrictEqual(
    { label: byKey.backlog.label, color: byKey.backlog.color, order: byKey.backlog.order },
    { label: "백로그", color: "#8490a5", order: 0 },
    "the rest of the option stays",
  );
  assert.strictEqual(byKey.qa.pausesSla, true);
  assert.ok(state.writes.every((w) => w.orgId === "org1"));
});

test("a second run writes nothing", async (t) => {
  const state = fakeStatuses(t, [
    { key: "backlog", label: "백로그", order: 0 },
    { key: "shared", label: "공유됨", order: 8 },
  ]);
  await issueSvc.fillMissingStatusCategories("org1");
  const first = state.writes.length;
  assert.strictEqual(first, 2);
  assert.deepStrictEqual(await issueSvc.fillMissingStatusCategories("org1"), []);
  assert.strictEqual(state.writes.length, first);
});
