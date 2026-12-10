// The run record keeps what changed, not what was said.
//
// `minimal` (the default) drops the question text, the answer summary, and the arguments of
// read-only calls. Writes keep their arguments — those are the change the user approved, and an
// approval nobody can check afterwards is not an audit trail.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.AI_PROVIDER = "mock";

const SVC = path.join(__dirname, "..", "src", "services", "agentRunService.js");
const REPOS = path.join(__dirname, "..", "src", "repositories", "index.js");

/** Loads the service with a given content mode and an in-memory repository. */
function load(mode) {
  delete require.cache[require.resolve(SVC)];
  delete require.cache[require.resolve(REPOS)];
  if (mode) process.env.AGENT_RUN_CONTENT = mode;
  else delete process.env.AGENT_RUN_CONTENT;

  const runs = new Map();
  const events = [];
  require.cache[require.resolve(REPOS)] = {
    id: require.resolve(REPOS),
    loaded: true,
    exports: {
      getRepos: () => ({
        runRepo: {
          createRun: async (r) => { runs.set(r.runId, { ...r }); return runs.get(r.runId); },
          getRun: async (_o, id) => runs.get(id) || null,
          updateRun: async (_o, id, patch) => { Object.assign(runs.get(id), patch); return runs.get(id); },
          appendEvent: async (_o, id, ev) => { events.push(ev); return ev; },
          listEvents: async () => events,
        },
      }),
    },
  };
  return { svc: require(SVC), runs, events };
}

test("minimal mode keeps no question text, only its length", async () => {
  const { svc } = load("minimal");
  const run = await svc.start({ orgId: "org_1", actor: { userId: "u1" }, question: "내 미완료 이슈" });
  assert.equal(run.question, null);
  assert.equal(run.questionLength, 8);
});

test("minimal mode drops a read call's arguments and says so", async () => {
  const { svc, events } = load("minimal");
  const run = await svc.start({ orgId: "org_1", actor: { userId: "u1" } });
  await svc.recordToolCall("org_1", run.runId, { name: "search_issues", input: { keyword: "결제 오류" } });
  const ev = events.find((e) => e.type === "tool_call");
  assert.equal(ev.input, null);
  assert.equal(ev.inputOmitted, true);
});

test("a write keeps its arguments even in minimal mode", async () => {
  const { svc, events } = load("minimal");
  const run = await svc.start({ orgId: "org_1", actor: { userId: "u1" } });
  await svc.recordToolCall("org_1", run.runId, {
    name: "update_issue_fields",
    input: { issueCode: "FON-1", status: "done" },
    dryRun: true,
  });
  const ev = events.filter((e) => e.type === "tool_call").pop();
  assert.deepEqual(ev.input, { issueCode: "FON-1", status: "done" });
  assert.equal(ev.inputOmitted, false);
});

test("an outcome summary is never dropped — only the caller storing an answer filters", async () => {
  // recordResult also carries "this apply half-failed", which has to survive every mode.
  const { svc, events } = load("minimal");
  const run = await svc.start({ orgId: "org_1", actor: { userId: "u1" } });
  await svc.recordResult("org_1", run.runId, { summary: "2건 중 1건 실패", changes: [{ issueCode: "FON-1" }] });
  const ev = events.filter((e) => e.type === "result").pop();
  assert.equal(ev.summary, "2건 중 1건 실패");
  assert.deepEqual(ev.changes, [{ issueCode: "FON-1" }]);
});

test("full mode still records everything", async () => {
  const { svc, events } = load("full");
  const run = await svc.start({ orgId: "org_1", actor: { userId: "u1" }, question: "내 미완료 이슈" });
  assert.equal(run.question, "내 미완료 이슈");
  await svc.recordToolCall("org_1", run.runId, { name: "search_issues", input: { keyword: "결제" } });
  const ev = events.filter((e) => e.type === "tool_call").pop();
  assert.deepEqual(ev.input, { keyword: "결제" });
});
