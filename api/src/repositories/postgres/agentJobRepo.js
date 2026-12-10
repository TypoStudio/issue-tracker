// agentJobRepo (PostgreSQL implementation) — the same contract as dynamo/agentJobRepo:
// inputs and outputs are domain objects, and the three atomic operations stay atomic.
//
// Where dynamo uses TransactWriteItems with condition expressions, this uses one knex transaction
// with SELECT … FOR UPDATE. The guarantees are the same and the reasons are the same
// (docs/design-personal-triggers.md §3):
//   - a cooldown must not survive a job insert that failed,
//   - two machines must not both claim one job,
//   - a previous runner's late request must not extend or release somebody else's lease.
//
// agent_jobs columns → domain:
//   id, org_id→orgId, owner_user_id→ownerUserId, trigger_id→triggerId, status,
//   claimed_by→claimedBy, lease_until→leaseUntil (ISO), created_at→createdAt (ISO),
//   expires_at→expiresAt (ISO), data (jsonb)→every remaining field.
const knex = require("./pool");

const JOB_COLUMN_KEYS = new Set([
  "id", "orgId", "ownerUserId", "triggerId", "status", "claimedBy", "leaseUntil", "createdAt", "expiresAt",
]);

function toIso(v) {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function jobRowToDomain(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.id,
    orgId: row.org_id,
    ownerUserId: row.owner_user_id,
    triggerId: row.trigger_id,
    status: row.status,
    claimedBy: row.claimed_by || null,
    leaseUntil: toIso(row.lease_until),
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

function splitJob(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain || {})) {
    if (!JOB_COLUMN_KEYS.has(k)) { extra[k] = v; continue; }
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v;
    else if (k === "ownerUserId") cols.owner_user_id = v;
    else if (k === "triggerId") cols.trigger_id = v;
    else if (k === "status") cols.status = v;
    else if (k === "claimedBy") cols.claimed_by = v ?? null;
    else if (k === "leaseUntil") cols.lease_until = v ?? null;
    else if (k === "createdAt") cols.created_at = v;
    else if (k === "expiresAt") cols.expires_at = v;
  }
  return { cols, extra };
}

// A patch touching both first-class columns and data. data is merged rather than replaced, so a
// status report never drops the prompt.
function jobPatchToUpdate(patch) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === "id" || k === "createdAt" || k === "ownerUserId" || k === "orgId") continue;
    if (k === "status") cols.status = v;
    else if (k === "claimedBy") cols.claimed_by = v ?? null;
    else if (k === "leaseUntil") cols.lease_until = v ?? null;
    else if (k === "expiresAt") cols.expires_at = v;
    else if (k === "triggerId") cols.trigger_id = v;
    else extra[k] = v;
  }
  const update = { ...cols };
  if (Object.keys(extra).length) {
    update.data = knex.raw("data || ?::jsonb", [JSON.stringify(extra)]);
  }
  return update;
}

// ── Jobs ──

async function listJobs(orgId, ownerUserId, { limit = 100 } = {}) {
  const rows = await knex("agent_jobs")
    .where({ org_id: orgId, owner_user_id: ownerUserId })
    .orderBy("created_at", "desc")
    .limit(Math.min(500, Math.max(1, Number(limit) || 100)));
  return rows.map(jobRowToDomain);
}

async function getJob(orgId, ownerUserId, jobId) {
  const row = await knex("agent_jobs").where({ id: jobId, org_id: orgId, owner_user_id: ownerUserId }).first();
  return jobRowToDomain(row || null);
}

// See the dynamo twin. The cooldown is compared on expires_at rather than on existence, so an
// expired row that no cleanup has removed yet does not keep the trigger silent.
async function createJobWithCooldown(orgId, ownerUserId, { job, cooldown, nowSec }) {
  try {
    return await knex.transaction(async (trx) => {
      const existing = await trx("agent_jobs").where({ id: job.id }).first();
      if (existing) return { created: false, reason: "duplicate" };

      if (cooldown) {
        const key = {
          org_id: orgId,
          owner_user_id: ownerUserId,
          trigger_id: cooldown.triggerId,
          subject_id: cooldown.subjectId || "-",
        };
        const live = await trx("agent_job_cooldowns").where(key).forUpdate().first();
        const expiresAt = new Date(Number(cooldown.expiresAt) * 1000).toISOString();
        if (!cooldown.force && live && new Date(live.expires_at).getTime() > Number(nowSec) * 1000) {
          return { created: false, reason: "cooldown" };
        }
        const row = {
          ...key,
          job_id: job.id,
          fired_at: new Date(Number(cooldown.firedAt) * 1000).toISOString(),
          expires_at: expiresAt,
        };
        if (live) await trx("agent_job_cooldowns").where(key).update(row);
        else await trx("agent_job_cooldowns").insert(row);
      }

      const { cols, extra } = splitJob({ ...job, orgId, ownerUserId });
      await trx("agent_jobs").insert({ ...cols, data: JSON.stringify(extra) });
      return { created: true, job: { ...job, orgId, ownerUserId } };
    });
  } catch (err) {
    // A concurrent insert of the same id races past the SELECT above; the primary key settles it.
    if (err && err.code === "23505") return { created: false, reason: "duplicate" };
    throw err;
  }
}

async function putJob(orgId, ownerUserId, job) {
  const { cols, extra } = splitJob({ ...job, orgId, ownerUserId });
  await knex("agent_jobs")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .onConflict("id")
    .merge();
  return { ...job, orgId, ownerUserId };
}

// See the dynamo twin: the lease is on the job row, and there is no per-owner lock any more
// (IST-29). agent_job_locks is left in place by its migration but nothing reads or writes it.
async function claimJob(orgId, ownerUserId, { jobId, claimedBy, leaseUntil, nowIso }) {
  const n = await knex("agent_jobs")
    .where({ id: jobId, org_id: orgId, owner_user_id: ownerUserId, status: "queued" })
    .update({
      status: "claimed", claimed_by: claimedBy, lease_until: leaseUntil,
      data: knex.raw("data || ?::jsonb", [JSON.stringify({ claimedAt: nowIso })]),
    });
  return n ? { ok: true } : { ok: false, reason: "not_queued" };
}

async function updateJob(orgId, ownerUserId, { jobId, patch, expectStatuses, expectClaimedBy }) {
  return knex.transaction(async (trx) => {
    const job = await trx("agent_jobs")
      .where({ id: jobId, org_id: orgId, owner_user_id: ownerUserId })
      .forUpdate()
      .first();
    if (!job) return { ok: false, reason: "conflict" };
    if (Array.isArray(expectStatuses) && expectStatuses.length && !expectStatuses.includes(job.status)) {
      return { ok: false, reason: "conflict" };
    }
    if (expectClaimedBy && job.claimed_by !== expectClaimedBy) return { ok: false, reason: "conflict" };

    const update = jobPatchToUpdate(patch);
    if (!Object.keys(update).length) return { ok: false, reason: "conflict" };
    await trx("agent_jobs").where({ id: jobId }).update(update);
    return { ok: true };
  });
}

async function deleteJob(orgId, ownerUserId, { jobId }) {
  await knex("agent_jobs").where({ id: jobId, org_id: orgId, owner_user_id: ownerUserId }).delete();
}

module.exports = {
  listJobs,
  getJob,
  createJobWithCooldown,
  putJob,
  claimJob,
  updateJob,
  deleteJob,
};
