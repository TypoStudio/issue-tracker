// AIW-2-4 / AIW-2-5 — the run state machine and its event log.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";

const fakeRepo = require("./helpers/fakeRunRepo");
const runSvc = require("../src/services/agentRunService");

const ORG = "org_1";
const ACTOR = { userId: "user_1", type: "human" };

function setup() {
  return fakeRepo.install();
}

test("a new run starts in requested", async () => {
  const { restore } = setup();
  try {
    const run = await runSvc.start({ orgId: ORG, actor: ACTOR, question: "내 업무" });
    assert.equal(run.status, runSvc.STATUS.REQUESTED);
    assert.equal(run.orgId, ORG);
    assert.equal(run.actorId, "user_1");
    assert.ok(run.runId.startsWith("run_"));
    assert.equal(run.finishedAt, null);
  } finally { restore(); }
});

test("a run without an organization is refused", async () => {
  const { restore } = setup();
  try {
    await assert.rejects(
      () => runSvc.start({ actor: ACTOR }),
      (e) => e.errorCode === "ORG_REQUIRED"
    );
  } finally { restore(); }
});

test("the happy path walks requested → planning → awaiting_approval → running → completed", async () => {
  const { restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    for (const to of [
      runSvc.STATUS.PLANNING,
      runSvc.STATUS.AWAITING_APPROVAL,
      runSvc.STATUS.RUNNING,
      runSvc.STATUS.VERIFYING,
      runSvc.STATUS.COMPLETED,
    ]) {
      const r = await runSvc.transition(ORG, runId, to);
      assert.equal(r.status, to);
    }
    const done = await runSvc.get(ORG, runId);
    assert.ok(done.finishedAt, "a terminal run must record when it finished");
  } finally { restore(); }
});

test("a run cannot skip its approval step", async () => {
  const { restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.transition(ORG, runId, runSvc.STATUS.PLANNING);
    await runSvc.transition(ORG, runId, runSvc.STATUS.AWAITING_APPROVAL);

    // This is the transition the whole design exists to prevent: awaiting_approval must not be
    // able to reach completed without passing through running, because a run that did so is
    // indistinguishable from one that never asked.
    await assert.rejects(
      () => runSvc.transition(ORG, runId, runSvc.STATUS.COMPLETED),
      (e) => {
        assert.equal(e.errorCode, "RUN_ILLEGAL_TRANSITION");
        assert.equal(e.statusCode, 409);
        return true;
      }
    );
  } finally { restore(); }
});

test("a terminal run cannot be moved again", async () => {
  const { restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.transition(ORG, runId, runSvc.STATUS.CANCELLED);
    await assert.rejects(
      () => runSvc.transition(ORG, runId, runSvc.STATUS.RUNNING),
      (e) => e.errorCode === "RUN_ILLEGAL_TRANSITION"
    );
  } finally { restore(); }
});

test("repeating a transition is a no-op, not an error", async () => {
  const { restore } = setup();
  try {
    // A retried request must not fail: the client cannot always tell whether its first call landed.
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.transition(ORG, runId, runSvc.STATUS.PLANNING);
    const again = await runSvc.transition(ORG, runId, runSvc.STATUS.PLANNING);
    assert.equal(again.status, runSvc.STATUS.PLANNING);
  } finally { restore(); }
});

test("cancellation is reachable from every live state", () => {
  for (const [from, allowed] of Object.entries(runSvc.TRANSITIONS)) {
    if (runSvc.TERMINAL.has(from)) continue;
    assert.ok(
      allowed.includes(runSvc.STATUS.CANCELLED) || from === runSvc.STATUS.VERIFYING,
      `${from} must be cancellable — the user can always stop`
    );
    assert.ok(allowed.includes(runSvc.STATUS.FAILED), `${from} must be able to fail`);
  }
});

test("events are recorded in order with stable sequence numbers", async () => {
  const { fake, restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.transition(ORG, runId, runSvc.STATUS.PLANNING);
    await runSvc.recordToolCall(ORG, runId, { name: "search_issues", input: { status: "triage" } });
    await runSvc.recordApproval(ORG, runId, { approverId: "user_1", decision: "approved" });
    await runSvc.recordResult(ORG, runId, { summary: "3건 변경", changes: [{ issueId: "i1" }] });

    const events = await fake.listEvents(ORG, runId);
    const seqs = events.map(e => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "sequence must be monotonic");
    assert.equal(new Set(seqs).size, seqs.length, "sequence numbers must be unique");

    const types = events.map(e => e.type);
    assert.ok(types.includes(runSvc.EVENT.STATUS));
    assert.ok(types.includes(runSvc.EVENT.TOOL_CALL));
    assert.ok(types.includes(runSvc.EVENT.APPROVAL));
    assert.ok(types.includes(runSvc.EVENT.RESULT));
  } finally { restore(); }
});

test("a status event records where the run came from", async () => {
  const { fake, restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.transition(ORG, runId, runSvc.STATUS.PLANNING, { reason: "질의 해석" });

    const events = await fake.listEvents(ORG, runId);
    const status = events.find(e => e.type === runSvc.EVENT.STATUS);
    assert.equal(status.from, runSvc.STATUS.REQUESTED);
    assert.equal(status.to, runSvc.STATUS.PLANNING);
    assert.equal(status.reason, "질의 해석");
  } finally { restore(); }
});

test("both approval sources land on the same run", async () => {
  const { fake, restore } = setup();
  try {
    // Decision D3: the server's suggestion flow and the desktop's ACP prompt keep their own UX,
    // and the run is where their histories become one.
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.recordApproval(ORG, runId, {
      approverId: "user_1", decision: "approved", source: "server", target: "suggestion_1",
    });
    await runSvc.recordApproval(ORG, runId, {
      approverId: "user_1", decision: "denied", source: "acp", target: "write_file",
    });

    const approvals = (await fake.listEvents(ORG, runId)).filter(
      e => e.type === runSvc.EVENT.APPROVAL
    );
    assert.equal(approvals.length, 2);
    assert.deepEqual(approvals.map(a => a.source).sort(), ["acp", "server"]);
  } finally { restore(); }
});

test("token usage accumulates onto the run", async () => {
  const { restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.addUsage(ORG, runId, { inputTokens: 100, outputTokens: 20 });
    await runSvc.addUsage(ORG, runId, { inputTokens: 50, outputTokens: 10, cacheReadTokens: 400 });

    const run = await runSvc.get(ORG, runId);
    assert.equal(run.tokenUsage.inputTokens, 150);
    assert.equal(run.tokenUsage.outputTokens, 30);
    assert.equal(run.tokenUsage.cacheReadTokens, 400);
  } finally { restore(); }
});

test("a run from another organization is not visible", async () => {
  const { restore } = setup();
  try {
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR });
    await assert.rejects(() => runSvc.get("org_2", runId), (e) => e.statusCode === 404);
  } finally { restore(); }
});

test("listing is scoped to one organization", async () => {
  const { restore } = setup();
  try {
    await runSvc.start({ orgId: ORG, actor: ACTOR });
    await runSvc.start({ orgId: "org_2", actor: ACTOR });
    const mine = await runSvc.list(ORG);
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0].orgId, ORG);
  } finally { restore(); }
});

test('the server bounds a loop it does not run', async () => {
  const { restore } = setup()
  try {
    // The desktop path runs the model in a local CLI, so the loop lives in the client. A
    // client-side ceiling is a suggestion when the client is the thing that might be looping;
    // this count is the server's own.
    const { runId } = await runSvc.start({ orgId: ORG, actor: ACTOR })
    const limit = runSvc.MAX_TOOL_CALLS_PER_RUN

    for (let i = 0; i < limit; i++) {
      await runSvc.recordToolCall(ORG, runId, { name: 'search_issues', input: {} })
    }
    await assert.rejects(
      () => runSvc.recordToolCall(ORG, runId, { name: 'search_issues', input: {} }),
      (e) => {
        assert.equal(e.errorCode, 'RUN_TOOL_LIMIT')
        assert.equal(e.statusCode, 429)
        return true
      }
    )

    const run = await runSvc.get(ORG, runId)
    assert.equal(run.status, 'failed', 'a run that overruns its ceiling must not stay open')
  } finally { restore() }
})
