// activityRepo (PostgreSQL implementation) — data access for the activity table only.
// Same contract as Phase 1's dynamo/activityRepo: record / listByIssue / listByProject.
//
// Table: activity  (migration 20260628092656_ops.js)
//   First-class columns: id(eventId) · org_id · project_id · issue_id (no FK) · event_ts · type
//   The variable event body lives in the payload jsonb column; reads rebuild the exact
//   dynamo event object shape.
//
// Interface contract: storage-internal keys such as column names or SKs are never exposed.
// Inputs and outputs are domain objects (camelCase). cursor is an opaque token wrapping the
// keyset (event_ts, id) in base64.
const knex = require("./pool");

// Same clamp range as dynamo (default 50, 1..200).
function clampLimit(limit) {
  return Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
}

function toIso(v) {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

// Opaque keyset cursor: { ts, id } — the resume point for newest-first paging.
function decodeCursor(cursor) {
  if (!cursor) return undefined;
  try {
    const obj = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
    return obj && obj.ts ? obj : undefined;
  } catch {
    return undefined;
  }
}

function encodeCursor(row) {
  if (!row) return null;
  return Buffer.from(JSON.stringify({ ts: toIso(row.event_ts), id: row.id })).toString("base64");
}

// row (first-class columns + payload) → rebuilt dynamo event domain object.
function toDomain(row) {
  if (!row) return row;
  const payload = row.payload || {};
  return {
    ...payload,
    type: row.type,
    eventId: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    issueId: row.issue_id,
    createdAt: toIso(row.event_ts),
  };
}

// Split a limit+1 result set into a page plus the next cursor (avoids an empty trailing
// page — equivalent to dynamo's LastEvaluatedKey).
function paginate(rows, lim) {
  const hasMore = rows.length > lim;
  const page = hasMore ? rows.slice(0, lim) : rows;
  const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;
  return { items: page.map(toDomain), nextCursor };
}

// INSERT an event as an activity row. runner is knex or a transaction (trx) —
// issueRepo.updateWithActivity injects trx to record the activity in the same transaction.
async function recordTx(runner, orgId, projectId, event) {
  const { type, eventId, orgId: _orgId, projectId: _projectId, issueId, createdAt, ...payload } = event;
  await runner("activity").insert({
    id: eventId,
    org_id: orgId,
    project_id: projectId,
    issue_id: issueId == null ? null : issueId,
    event_ts: createdAt,
    type: type == null ? null : type,
    payload,
  });
  // Same as dynamo's strip(item): return the domain event as-is, without PK/SK.
  return { ...event };
}

// event: domain object (includes eventId/createdAt). Split into first-class columns plus
// payload for the INSERT, then returned in the same shape.
async function record(orgId, projectId, event) {
  return recordTx(knex, orgId, projectId, event);
}

// Activity log for a single issue (newest first). Returns { items, nextCursor }.
async function listByIssue(orgId, projectId, issueId, { limit = 50, cursor } = {}) {
  const lim = clampLimit(limit);
  const cur = decodeCursor(cursor);
  let q = knex("activity")
    .where({ org_id: orgId, project_id: projectId, issue_id: issueId })
    .orderBy([
      { column: "event_ts", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .limit(lim + 1);
  if (cur) q = q.whereRaw("(event_ts, id) < (?, ?)", [cur.ts, cur.id]);
  return paginate(await q, lim);
}

// Activity log for a whole project (newest first). When since (ISO) is given, event_ts >= since.
// Returns { items, nextCursor }.
async function listByProject(orgId, projectId, { since, limit = 50, cursor } = {}) {
  const lim = clampLimit(limit);
  const cur = decodeCursor(cursor);
  let q = knex("activity")
    .where({ org_id: orgId, project_id: projectId })
    .orderBy([
      { column: "event_ts", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .limit(lim + 1);
  if (since) q = q.where("event_ts", ">=", since);
  if (cur) q = q.whereRaw("(event_ts, id) < (?, ?)", [cur.ts, cur.id]);
  return paginate(await q, lim);
}

// Delete every activity row of a project (single DELETE). No batching needed, so it always
// returns { done:true } (same contract as dynamo).
async function deleteByProjectBatch(orgId, projectId, _opts = {}) {
  const deleted = await knex("activity").where({ org_id: orgId, project_id: projectId }).delete();
  return { deleted, done: true };
}

// Collect every activity event for a runId (payload->>'actorRunId'), ordered by event_ts asc.
async function listByRunId(runId) {
  if (!runId) return [];
  const rows = await knex("activity")
    .whereRaw("payload->>'actorRunId' = ?", [runId])
    .orderBy([
      { column: "event_ts", order: "asc" },
      { column: "id", order: "asc" },
    ]);
  return rows.map(toDomain);
}

module.exports = {
  record,
  recordTx,
  listByIssue,
  listByProject,
  deleteByProjectBatch,
  listByRunId,
};
