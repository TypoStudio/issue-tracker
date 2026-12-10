// In-memory agentJobRepo, so the queue's rules can be tested without a database.
//
// It mirrors the domain contract — including the three atomic operations — rather than either
// backend's storage. That is the point: the conditions here are the same conditions dynamo writes
// as ConditionExpressions and postgres writes as SELECT … FOR UPDATE, so a test that passes against
// this fake is testing the rule, not one implementation of it.
function create() {
  const jobs = new Map();      // jobId → job
  const cooldowns = new Map(); // `${orgId}/${owner}/${triggerId}/${subjectId}` → { expiresAt }

  const coolKey = (o, u, t, s) => `${o}/${u}/${t}/${s || "-"}`;
  const scoped = (o, u) => [...jobs.values()].filter(j => j.orgId === o && j.ownerUserId === u);

  return {
    async listJobs(orgId, ownerUserId, { limit = 100 } = {}) {
      return scoped(orgId, ownerUserId)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit)
        .map(j => ({ ...j }));
    },
    async getJob(orgId, ownerUserId, jobId) {
      const j = jobs.get(jobId);
      return j && j.orgId === orgId && j.ownerUserId === ownerUserId ? { ...j } : null;
    },
    async createJobWithCooldown(orgId, ownerUserId, { job, cooldown, nowSec }) {
      if (jobs.has(job.id)) return { created: false, reason: "duplicate" };
      if (cooldown) {
        const k = coolKey(orgId, ownerUserId, cooldown.triggerId, cooldown.subjectId);
        const live = cooldowns.get(k);
        // Expiry is compared, not existence: an expired row that no cleanup removed yet must not
        // keep the trigger silent.
        if (!cooldown.force && live && live.expiresAt > nowSec) return { created: false, reason: "cooldown" };
        cooldowns.set(k, { expiresAt: cooldown.expiresAt, jobId: job.id });
      }
      jobs.set(job.id, { ...job, orgId, ownerUserId });
      return { created: true, job: { ...job, orgId, ownerUserId } };
    },
    async putJob(orgId, ownerUserId, job) {
      jobs.set(job.id, { ...job, orgId, ownerUserId });
      return { ...job, orgId, ownerUserId };
    },
    async claimJob(orgId, ownerUserId, { jobId, claimedBy, leaseUntil, nowIso }) {
      const job = jobs.get(jobId);
      if (!job || job.orgId !== orgId || job.ownerUserId !== ownerUserId || job.status !== "queued") {
        return { ok: false, reason: "not_queued" };
      }
      jobs.set(jobId, { ...job, status: "claimed", claimedBy, claimedAt: nowIso, leaseUntil });
      return { ok: true };
    },
    async updateJob(orgId, ownerUserId, { jobId, patch, expectStatuses, expectClaimedBy }) {
      const job = jobs.get(jobId);
      if (!job || job.orgId !== orgId || job.ownerUserId !== ownerUserId) return { ok: false, reason: "conflict" };
      if (Array.isArray(expectStatuses) && expectStatuses.length && !expectStatuses.includes(job.status)) {
        return { ok: false, reason: "conflict" };
      }
      if (expectClaimedBy && job.claimedBy !== expectClaimedBy) return { ok: false, reason: "conflict" };
      jobs.set(jobId, { ...job, ...patch });
      return { ok: true };
    },
    async deleteJob(orgId, ownerUserId, { jobId }) {
      jobs.delete(jobId);
    },
    // test inspection
    _jobs: jobs,
    _cooldowns: cooldowns,
  };
}

// agentJobService reaches the repo through getRepos() on every call, so patching the registry is
// enough — the service needs no injection seam it would not otherwise have.
function install(extraRepos = {}) {
  const repos = require("../../src/repositories");
  const fake = create();
  const original = repos.getRepos;
  repos.getRepos = () => ({ agentJobRepo: fake, ...extraRepos });
  return {
    fake,
    restore() { repos.getRepos = original; },
  };
}

module.exports = { create, install };
