// auditRepo (PostgreSQL implementation) — data access for the audit table only.
// Same contract as dynamo/auditRepo: record / listByUser / listAll / countByOrg.
//
// Table: audit (migration 20260629000000_audit.js)
//   First-class columns: id(eventId) · user_id (the subject) · org_id · event_ts · type(eventType)
//   The variable body (actor/ip/userAgent/before/after/meta) lives in the payload jsonb and is
//   rebuilt into the dynamo domain object on read.
//
// Interface contract: storage-internal keys such as column names are never exposed
// (camelCase domain objects).
const knex = require("./pool");

function toIso(v) {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

// Opaque keyset cursor used by listByUser: { ts, id } — the resume point for newest-first paging.
function decodeKeyset(cursor) {
  if (!cursor) return undefined;
  try {
    const obj = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
    return obj && obj.ts ? obj : undefined;
  } catch { return undefined; }
}

function encodeKeyset(row) {
  if (!row) return null;
  return Buffer.from(JSON.stringify({ ts: toIso(row.event_ts), id: row.id })).toString("base64");
}

// row (first-class columns + payload) → rebuilt dynamo audit domain object.
function toDomain(row) {
  if (!row) return row;
  const payload = row.payload || {};
  return {
    ...payload,
    eventId: row.id,
    userId: row.user_id,
    eventType: row.type,
    orgId: row.org_id,
    createdAt: toIso(row.event_ts),
  };
}

// entry: audit domain object (eventId/userId/eventType/orgId/createdAt plus the actor/ip/… body).
// Split into first-class columns and payload for the INSERT, then the input entry is returned
// unchanged (equivalent to dynamo's strip).
async function record(entry) {
  const { eventId, userId, eventType, orgId, createdAt, ...payload } = entry;
  await knex("audit").insert({
    id: eventId,
    user_id: userId == null ? null : userId,
    org_id: orgId == null ? null : orgId,
    event_ts: createdAt,
    type: eventType == null ? null : eventType,
    payload,
  });
  return { ...entry };
}

// Audit history of one user (newest first). Returns { items, nextCursor }; cursor is the
// keyset (ts, id) in base64.
async function listByUser(userId, { limit = 50, cursor } = {}) {
  const lim = Math.max(1, Math.min(200, parseInt(limit, 10) || 50));
  const cur = decodeKeyset(cursor);
  let q = knex("audit")
    .where({ user_id: userId })
    .orderBy([
      { column: "event_ts", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .limit(lim + 1);
  if (cur) q = q.whereRaw("(event_ts, id) < (?, ?)", [cur.ts, cur.id]);
  const rows = await q;
  const hasMore = rows.length > lim;
  const page = hasMore ? rows.slice(0, lim) : rows;
  return { items: page.map(toDomain), nextCursor: hasMore ? encodeKeyset(page[page.length - 1]) : null };
}

// Paginate the audit log of all users, newest first (offset cursor — same as dynamo).
// Org isolation (mirrors dynamo's includeItem):
//  - with orgId: org_id = orgId  OR (org_id IS NULL AND (no allow list OR user_id ∈ allow))
//  - without orgId: user_id ∈ allow when an allow list is given, otherwise everything.
async function listAll({ limit = 100, cursor, allowedUserIds, orgId } = {}) {
  const allow = allowedUserIds instanceof Set
    ? [...allowedUserIds]
    : (Array.isArray(allowedUserIds) ? allowedUserIds : null);
  const pageSize = Math.max(1, Math.min(500, parseInt(limit, 10) || 100));
  let offset = 0;
  if (cursor) {
    try { offset = Math.max(0, parseInt(JSON.parse(Buffer.from(cursor, "base64").toString()).off, 10) || 0); }
    catch { /* legacy or corrupted cursor → start from the beginning */ }
  }

  const base = knex("audit");
  if (orgId) {
    base.where((b) => {
      b.where("org_id", orgId);
      b.orWhere((g) => {
        g.whereNull("org_id");
        if (allow) g.whereIn("user_id", allow.length ? allow : ["__none__"]);
      });
    });
  } else if (allow) {
    base.whereIn("user_id", allow.length ? allow : ["__none__"]);
  }

  const totalRow = await base.clone().count({ c: "*" }).first();
  const total = parseInt(totalRow && totalRow.c, 10) || 0;
  const rows = await base.clone()
    .orderBy([
      { column: "event_ts", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .offset(offset)
    .limit(pageSize);
  const nextOff = offset + pageSize;
  return {
    items: rows.map(toDomain),
    nextCursor: nextOff < total ? Buffer.from(JSON.stringify({ off: nextOff })).toString("base64") : null,
  };
}

// Number of audit events that happened in one org (org_id matches).
async function countByOrg(orgId) {
  const row = await knex("audit").where({ org_id: orgId }).count({ c: "*" }).first();
  return parseInt(row && row.c, 10) || 0;
}

module.exports = { record, listByUser, listAll, countByOrg };
