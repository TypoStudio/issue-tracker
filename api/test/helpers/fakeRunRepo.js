// In-memory runRepo, so the state machine can be tested without a database.
//
// Mirrors the domain contract both real implementations expose — not their storage — which is the
// point: a test that passes here should pass against either backend.

function create() {
  const runs = new Map(); // `${orgId}/${runId}` → run
  const events = new Map(); // `${orgId}/${runId}` → event[]

  const key = (orgId, runId) => `${orgId}/${runId}`;

  return {
    async createRun(run) {
      runs.set(key(run.orgId, run.runId), { ...run });
      events.set(key(run.orgId, run.runId), []);
      return { ...run };
    },
    async getRun(orgId, runId) {
      const r = runs.get(key(orgId, runId));
      return r ? { ...r } : null;
    },
    async updateRun(orgId, runId, patch) {
      const k = key(orgId, runId);
      const prev = runs.get(k);
      if (!prev) return null;
      const next = { ...prev, ...patch };
      runs.set(k, next);
      return { ...next };
    },
    async listRuns(orgId, { limit = 20, actorId } = {}) {
      const items = [...runs.values()]
        .filter(r => r.orgId === orgId)
        .filter(r => (actorId ? r.actorId === actorId : true))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit);
      return { items, nextCursor: null };
    },
    async appendEvent(orgId, runId, event) {
      const list = events.get(key(orgId, runId)) || [];
      list.push({ ...event });
      events.set(key(orgId, runId), list);
      return { ...event };
    },
    async listEvents(orgId, runId) {
      return [...(events.get(key(orgId, runId)) || [])].sort((a, b) => a.seq - b.seq);
    },
    async deleteRun(orgId, runId) {
      const existed = runs.delete(key(orgId, runId));
      events.delete(key(orgId, runId));
      return { deleted: existed ? 1 : 0 };
    },
    // test inspection
    _runs: runs,
    _events: events,
  };
}

// agentRunService reaches the repo through getRepos(), so the module registry is patched rather
// than the service being given an injection seam it would not otherwise need.
function install() {
  const repos = require("../../src/repositories");
  const fake = create();
  const original = repos.getRepos;
  repos.getRepos = () => ({ runRepo: fake });
  return {
    fake,
    restore() {
      repos.getRepos = original;
    },
  };
}

module.exports = { create, install };
