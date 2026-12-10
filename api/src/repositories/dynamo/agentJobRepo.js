// agentJobRepo (DynamoDB implementation) — the server→desktop queue for personal trigger jobs
// (docs/design-personal-triggers.md §3). Data access only: which job is next, who holds its lease,
// whether a (trigger, subject) pair is still cooling down. Deciding *whether*
// to enqueue, minting the job token and re-checking access all stay in agentJobService.
//
// Table: reuses DYNAMODB_ISSUES_TABLE (fallback IssueItems), the same table the triggers live in.
//   PK = ORG#<orgId>#AGENTQ#<ownerUserId>
//   SK = JOB#<isoTs>#<jobId>                 the job itself           (ttl = createdAt + 7 days)
//   SK = COOL#<triggerId>#<subjectId>        (trigger, subject) cooldown (ttl = expiresAt)
//
// Every key starts with ORG#<orgId>#, so an org hard delete sweeps the queue with everything else.
//
// Three operations here are atomic on purpose, and the reason is different each time:
//   createJobWithCooldown — a cooldown that survives a failed job insert silences the trigger for
//                           six hours over a write that never happened.
//   claimJob              — two machines polling the same queue must not both take one job.
//   updateJob             — a late request from a previous runner must not extend or release a
//                           lease that now belongs to somebody else.
const {
  PutCommand,
  UpdateCommand,
  QueryCommand,
  DeleteCommand,
  TransactWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

const queuePK = (orgId, ownerUserId) => {
  if (!orgId) throw new Error("agentJobRepo: orgId is required");
  if (!ownerUserId) throw new Error("agentJobRepo: ownerUserId is required");
  return `ORG#${orgId}#AGENTQ#${ownerUserId}`;
};
const jobSK = (createdAt, jobId) => `JOB#${createdAt}#${jobId}`;
const coolSK = (triggerId, subjectId) => `COOL#${triggerId}#${subjectId || "-"}`;

function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// A transaction that failed only because one of its conditions did not hold, as opposed to a
// throttle or a network error. The two must not be confused: the first is an answer ("somebody
// else got there first"), the second is a fault worth retrying.
function conditionFailures(err) {
  if (!err) return null;
  const reasons = err.CancellationReasons;
  if (!Array.isArray(reasons)) return null;
  if (!reasons.some(r => r && r.Code === "ConditionalCheckFailed")) return null;
  return reasons.map(r => (r && r.Code) || "None");
}

// ── Jobs ──

// The owner's queue, newest first. Small by construction: one user, seven days.
async function listJobs(orgId, ownerUserId, { limit = 100 } = {}) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": queuePK(orgId, ownerUserId), ":sk": "JOB#" },
    ScanIndexForward: false,
    Limit: Math.min(500, Math.max(1, Number(limit) || 100)),
  }));
  return (Items || []).map(strip);
}

// The sort key embeds the creation timestamp, and the caller only has the id from the URL, so this
// reads the partition and filters. That is a whole-partition read of one user's week of jobs —
// a handful of items — not a table scan.
async function getJob(orgId, ownerUserId, jobId) {
  const items = await listJobs(orgId, ownerUserId, { limit: 500 });
  return items.find(j => j.id === jobId) || null;
}

// Claims the cooldown and writes the job in one transaction.
//   { created: true, job }                     — enqueued
//   { created: false, reason: "cooldown" }     — a live cooldown for this (trigger, subject)
//                                                (never when `cooldown.force` — a person's own action)
//   { created: false, reason: "duplicate" }    — this jobId already exists (a retried dispatch)
//
// The cooldown condition compares expiresAt rather than testing for absence, because DynamoDB's
// TTL deletion can lag by days: an expired-but-undeleted row would keep the trigger silent long
// past its cooldown. https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html
async function createJobWithCooldown(orgId, ownerUserId, { job, cooldown, nowSec }) {
  const pk = queuePK(orgId, ownerUserId);
  const items = [{
    Put: {
      TableName: TABLE,
      Item: { ...job, PK: pk, SK: jobSK(job.createdAt, job.id), type: "AGENTJOB", orgId, ownerUserId },
      ConditionExpression: "attribute_not_exists(PK)",
    },
  }];
  if (cooldown) {
    items.push({
      Put: {
        TableName: TABLE,
        Item: {
          PK: pk,
          SK: coolSK(cooldown.triggerId, cooldown.subjectId),
          type: "AGENTCOOL",
          orgId,
          ownerUserId,
          triggerId: cooldown.triggerId,
          subjectId: cooldown.subjectId || null,
          jobId: job.id,
          firedAt: cooldown.firedAt,
          expiresAt: cooldown.expiresAt,
          ttl: cooldown.expiresAt,
        },
        ...(cooldown.force ? {} : {
          ConditionExpression: "attribute_not_exists(PK) OR expiresAt <= :now",
          ExpressionAttributeValues: { ":now": Number(nowSec) },
        }),
      },
    });
  }
  try {
    await docClient.send(new TransactWriteCommand({ TransactItems: items }));
    return { created: true, job: strip({ ...job }) };
  } catch (err) {
    const codes = conditionFailures(err);
    if (!codes) throw err;
    // items[0] is the job, items[1] the cooldown — whichever check failed names the reason.
    if (codes[0] === "ConditionalCheckFailed") return { created: false, reason: "duplicate" };
    return { created: false, reason: "cooldown" };
  }
}

// Moves the job queued → claimed and gives it its lease, in one conditional write.
//
// The lease lives on the job itself. There used to be a per-owner LOCK item beside it that let one
// job run per owner at a time; IST-29 dropped it, because how many run at once is now a setting
// of the relay app on each computer, and the working-tree conflict the lock guarded against is
// decided there too — per path, which is the only place the path is known.
//   { ok: true } | { ok: false, reason: "not_queued" }
async function claimJob(orgId, ownerUserId, { jobId, createdAt, claimedBy, leaseUntil, nowIso }) {
  try {
    await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: queuePK(orgId, ownerUserId), SK: jobSK(createdAt, jobId) },
      UpdateExpression: "SET #s = :claimed, claimedBy = :by, claimedAt = :now, leaseUntil = :lease",
      ConditionExpression: "attribute_exists(PK) AND #s = :queued",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":claimed": "claimed", ":queued": "queued",
        ":by": claimedBy, ":now": nowIso, ":lease": leaseUntil,
      },
    }));
    return { ok: true };
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") return { ok: false, reason: "not_queued" };
    throw err;
  }
}

// Conditional job update.
//
// expectStatuses guards the transition (a closed job cannot be reopened by a late report) and
// expectClaimedBy guards the runner (a previous holder's delayed PATCH cannot extend or release a
// lease that has since moved on). Both are checked inside the transaction, not read first.
//   { ok: true, job } | { ok: false, reason: "conflict" }
async function updateJob(orgId, ownerUserId, { jobId, createdAt, patch, expectStatuses, expectClaimedBy }) {
  const pk = queuePK(orgId, ownerUserId);
  const sets = [];
  const names = { "#s": "status" };
  const values = {};
  let i = 0;
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === "id" || k === "createdAt" || k === "ownerUserId" || k === "orgId") continue;
    const n = `#p${i}`, val = `:p${i}`;
    names[n] = k;
    values[val] = v;
    sets.push(`${n} = ${val}`);
    i += 1;
  }
  if (!sets.length) return { ok: false, reason: "conflict" };

  const conds = ["attribute_exists(PK)"];
  if (Array.isArray(expectStatuses) && expectStatuses.length) {
    const keys = expectStatuses.map((st, n) => {
      values[`:es${n}`] = st;
      return `:es${n}`;
    });
    conds.push(`#s IN (${keys.join(", ")})`);
  }
  if (expectClaimedBy) {
    values[":ecb"] = expectClaimedBy;
    conds.push("claimedBy = :ecb");
  }

  try {
    await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pk, SK: jobSK(createdAt, jobId) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ConditionExpression: conds.join(" AND "),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }));
    return { ok: true };
  } catch (err) {
    if (err?.name === "ConditionalCheckFailedException") return { ok: false, reason: "conflict" };
    throw err;
  }
}

async function deleteJob(orgId, ownerUserId, { jobId, createdAt }) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: queuePK(orgId, ownerUserId), SK: jobSK(createdAt, jobId) },
  }));
}

// Only used by the test fire path, which must never write a cooldown.
async function putJob(orgId, ownerUserId, job) {
  const item = { ...job, PK: queuePK(orgId, ownerUserId), SK: jobSK(job.createdAt, job.id), type: "AGENTJOB", orgId, ownerUserId };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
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
