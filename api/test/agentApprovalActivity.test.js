// AIW-4-6 — an approved change is attributable to the run that produced it.
//
// The activity log has carried `actorRunId` since it was written, and both repositories can query
// by it. The write side was the missing half: nothing set it, so an agent change that a person
// approved looked in the issue's history exactly like that person editing the field by hand.
//
// Tested at the controller because that is where the actor is assembled. Going through the service
// would test a value this code path never produces.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.AI_PROVIDER = "mock";

const RUN_SVC = path.join(__dirname, "..", "src", "services", "agentRunService.js");
const INTENT_RUNNER = path.join(__dirname, "..", "src", "services", "intentRunner.js");
const CONTROLLER = path.join(__dirname, "..", "src", "controllers", "agentController.js");

/** Swap both collaborators for the duration of one call; the controller requires them lazily. */
function withStubs({ onDispatch }, fn) {
  const saved = new Map();
  for (const p of [RUN_SVC, INTENT_RUNNER, CONTROLLER]) {
    saved.set(p, require.cache[p]);
    delete require.cache[p];
  }

  require.cache[RUN_SVC] = {
    id: RUN_SVC,
    filename: RUN_SVC,
    loaded: true,
    exports: {
      // Runs the caller's apply once, which is what carries the actor into dispatch.
      approve: async (_orgId, runId, { apply }) => {
        await apply({ tool: "update_issue_fields", input: { issueCode: "DEV-1" } });
        return { runId, applied: [] };
      },
    },
  };
  require.cache[INTENT_RUNNER] = {
    id: INTENT_RUNNER,
    filename: INTENT_RUNNER,
    loaded: true,
    exports: { dispatch: async (tool, input, ctx) => onDispatch(tool, input, ctx) },
  };

  try {
    return fn(require(CONTROLLER));
  } finally {
    for (const [p, mod] of saved) {
      if (mod) require.cache[p] = mod;
      else delete require.cache[p];
    }
  }
}

function fakeRes() {
  return { body: null, json(v) { this.body = v; return this; } };
}

test("applying an approved proposal carries the run id on the actor", async () => {
  let seen = null;
  await withStubs({ onDispatch: (_t, _i, ctx) => { seen = ctx.req.actor; return { ok: true }; } }, async (ctrl) => {
    const req = {
      activeOrgId: "org_1",
      params: { runId: "run_abc" },
      user: { sub: "user_1" },
      actor: { userId: "user_1", name: "유승훈", type: "human", tokenId: null },
    };
    await ctrl.approveRun(req, fakeRes(), (e) => { throw e; });
  });

  assert.ok(seen, "dispatch was never called");
  assert.equal(seen.runId, "run_abc", "activity written during application would have no run to trace");
});

test("the approver stays the actor — the agent only proposed", async () => {
  let seen = null;
  await withStubs({ onDispatch: (_t, _i, ctx) => { seen = ctx.req.actor; return { ok: true }; } }, async (ctrl) => {
    const req = {
      activeOrgId: "org_1",
      params: { runId: "run_abc" },
      user: { sub: "user_1" },
      actor: { userId: "user_1", name: "유승훈", type: "human", tokenId: null },
    };
    await ctrl.approveRun(req, fakeRes(), (e) => { throw e; });
  });

  // Recording the actor as an agent would move accountability to the thing that only suggested
  // the change. A person pressed approve; the history should say so.
  assert.equal(seen.type, "human");
  assert.equal(seen.userId, "user_1");
});

test("application is never a dry run — approval is the point where it becomes real", async () => {
  let seenDryRun = "unset";
  await withStubs({ onDispatch: (_t, _i, ctx) => { seenDryRun = ctx.dryRun; return { ok: true }; } }, async (ctrl) => {
    await ctrl.approveRun(
      { activeOrgId: "org_1", params: { runId: "r" }, user: { sub: "u" }, actor: {} },
      fakeRes(),
      (e) => { throw e; }
    );
  });
  assert.equal(seenDryRun, false);
});
