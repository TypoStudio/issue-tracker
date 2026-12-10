// X-Agent-Run-Id / X-Agent-Parent-Run-Id headers → req.actor.runId / parentRunId
//
// Runs after authMiddleware. Pass-through if req.actor is absent (pre-auth routes).
// Allows agents to group and track a unit of work (multiple calls) and revert it.

function agentContextMiddleware(req, res, next) {
  if (!req.actor) return next();
  const runId = req.header("X-Agent-Run-Id");
  const parentRunId = req.header("X-Agent-Parent-Run-Id");
  if (runId) req.actor.runId = String(runId).slice(0, 128);
  if (parentRunId) req.actor.parentRunId = String(parentRunId).slice(0, 128);
  return next();
}

module.exports = agentContextMiddleware;
