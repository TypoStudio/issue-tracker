// notificationRepo (PostgreSQL implementation) — data access for the notifications table only.
// Same contract as Phase 1's dynamo/notificationRepo. Dynamo's two PK patterns (V2 org-scoped
// and legacy global) collapse into one PG table distinguished by org_id (value vs NULL).
//   V2 methods     → org_id = the given orgId
//   Legacy methods → org_id NULL (global fallback rows)
//
// First-class columns ↔ camelCase domain fields: id, org_id→orgId, recipient_id→recipientId,
// read, created_at→createdAt (ISO). Everything else (type/message/detail/issueId, …) lives in
// the data jsonb.

const knex = require("./pool");

const TABLE = "notifications";

// Same limit clamp as dynamo's _listRaw (1..200, default 50).
function clampLimit(limit) {
  return Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
}

// Domain → row. First-class columns are extracted, the rest goes to the data jsonb. The caller
// decides org_id (V2 = a value, legacy = null).
function toRow(notiData, orgId, recipientId) {
  const {
    id,
    orgId: _orgId,
    recipientId: _recipientId,
    read,
    createdAt,
    ...rest
  } = notiData;
  return {
    id,
    org_id: orgId == null ? null : orgId,
    recipient_id: recipientId,
    read: read == null ? false : read,
    created_at: createdAt,
    data: rest,
  };
}

// Row → domain. Spread data first, then overwrite with first-class columns; timestamptz → ISO.
function fromRow(row) {
  if (!row) return null;
  const data = row.data || {};
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at;
  return {
    ...data,
    id: row.id,
    orgId: row.org_id,
    recipientId: row.recipient_id,
    read: row.read,
    createdAt,
  };
}

// Newest first per recipient (created_at DESC with id DESC as tie-break) — preserves dynamo's
// ScanIndexForward=false ordering.
async function _list(orgScope, recipientId, limit) {
  const rows = await knex(TABLE)
    .where(orgScope)
    .andWhere({ recipient_id: recipientId })
    .orderBy([
      { column: "created_at", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .limit(clampLimit(limit));
  return rows.map(fromRow);
}

async function _unreadCount(orgScope, recipientId) {
  const row = await knex(TABLE)
    .where(orgScope)
    .andWhere({ recipient_id: recipientId, read: false })
    .count({ c: "*" })
    .first();
  return Number(row ? row.c : 0) || 0;
}

// Set read=true on one notification. Returns null when it does not exist. Same as dynamo's markRead.
async function _markRead(orgScope, recipientId, notificationId) {
  const rows = await knex(TABLE)
    .where(orgScope)
    .andWhere({ recipient_id: recipientId, id: notificationId })
    .update({ read: true })
    .returning("*");
  return rows.length ? fromRow(rows[0]) : null;
}

// Set read=true on all of a recipient's unread notifications. Returns nothing (void), like dynamo.
async function _markAllRead(orgScope, recipientId) {
  await knex(TABLE)
    .where(orgScope)
    .andWhere({ recipient_id: recipientId, read: false })
    .update({ read: true });
}

// ── V2 (org-scoped: org_id = orgId) ──────────────────────────────────────────

async function create(orgId, userId, notiData) {
  const rows = await knex(TABLE)
    .insert(toRow(notiData, orgId, userId))
    .returning("*");
  return fromRow(rows[0]);
}

async function list(orgId, userId, limit = 50) {
  return _list({ org_id: orgId }, userId, limit);
}

async function getUnreadCount(orgId, userId) {
  return _unreadCount({ org_id: orgId }, userId);
}

async function markRead(orgId, userId, notificationId) {
  return _markRead({ org_id: orgId }, userId, notificationId);
}

async function markAllRead(orgId, userId) {
  return _markAllRead({ org_id: orgId }, userId);
}

// ── Legacy global (org_id NULL) ──────────────────────────────────────────────

async function createLegacy(userId, notiData) {
  const rows = await knex(TABLE)
    .insert(toRow(notiData, null, userId))
    .returning("*");
  return fromRow(rows[0]);
}

async function listLegacy(userId, limit = 50) {
  return _list({ org_id: null }, userId, limit);
}

async function getUnreadCountLegacy(userId) {
  return _unreadCount({ org_id: null }, userId);
}

async function markReadLegacy(userId, notificationId) {
  return _markRead({ org_id: null }, userId, notificationId);
}

async function markAllReadLegacy(userId) {
  return _markAllRead({ org_id: null }, userId);
}

module.exports = {
  // V2 (org-scoped)
  create,
  list,
  getUnreadCount,
  markRead,
  markAllRead,
  // Legacy global
  createLegacy,
  listLegacy,
  getUnreadCountLegacy,
  markReadLegacy,
  markAllReadLegacy,
};
