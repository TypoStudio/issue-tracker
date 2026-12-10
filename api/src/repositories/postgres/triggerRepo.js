// triggerRepo (PostgreSQL implementation) — access to the triggers and trigger_deliveries tables only.
// The same contract as Phase 1's dynamo/triggerRepo: inputs and outputs are domain objects without PK/SK.
// Orchestration — evaluating triggers, running actions, retrying and resolving orgId — stays in triggerService.
//
// triggers columns → domain mapping:
//   id                          id
//   org_id                      orgId
//   created_by                  createdBy
//   last_delivery_at (tstz)     lastDeliveryAt (ISO)   ← touch
//   last_status                 lastStatus             ← touch
//   last_error                  lastError              ← touch
//   created_at (tstz)           createdAt (ISO)
//   updated_at (tstz)           updatedAt (ISO)
//   data (jsonb)                every remaining domain field (name, filters, actions, enabled and so on)
//   (reconstructed constant)    type = "TRIGGER"
//
// trigger_deliveries columns → domain mapping:
//   id                          id (deliveryId, log.id)
//   trigger_id                  triggerId
//   org_id                      orgId
//   ts (tstz)                   ts (ISO)               ← fire time, the newest-first sort key
//   status                      status
//   data (jsonb)                every remaining log field
//   expires_at (tstz)           ttl (rebuilt as epoch seconds) ← equivalent to dynamo's epoch-second ttl, for the cron cleanup
//   (reconstructed constant)    type = "DELIVERY"

const knex = require("./pool");

// The same window as dynamo's DELIVERY_LOG_TTL_SEC: 7 days.
const DELIVERY_LOG_TTL_SEC = 7 * 24 * 3600;

// Keys that cannot change on update, matching dynamo's IMMUTABLE set. PK/SK do not exist in PG and are omitted.
const TRIGGER_IMMUTABLE = new Set(["id", "orgId", "type", "createdAt", "createdBy"]);

const now = () => new Date().toISOString();

function toIso(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

// ── Trigger mapping ──

// Trigger row → domain object: spread data first, then overwrite with the column-derived fields, which win.
function triggerRowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id: row.id,
    orgId: row.org_id,
    createdBy: row.created_by,
    lastDeliveryAt: toIso(row.last_delivery_at),
    lastStatus: row.last_status,
    lastError: row.last_error,
    type: "TRIGGER",
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Trigger domain object → { cols, extra }: cols are the first-class columns (snake_case), extra becomes data.
function splitTrigger(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v;
    else if (k === "createdBy") cols.created_by = v;
    else if (k === "lastDeliveryAt") cols.last_delivery_at = v;
    else if (k === "lastStatus") cols.last_status = v;
    else if (k === "lastError") cols.last_error = v;
    else if (k === "type" || k === "createdAt" || k === "updatedAt") {
      // type is a reconstructed constant and the timestamps are database-managed — both ignored.
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

// ── Trigger CRUD ──

// Fetches every global trigger. The service does not depend on the order, which is the natural created_at ascending.
async function list(orgId) {
  const rows = await knex("triggers").where({ org_id: orgId }).orderBy("created_at", "asc");
  return rows.map(triggerRowToDomain);
}

async function get(orgId, id) {
  const row = await knex("triggers").where({ id, org_id: orgId }).first();
  return triggerRowToDomain(row || null);
}

// trigger: the domain object including id. The orgId parameter wins. The domain is split, INSERTed and rebuilt on return.
async function create(orgId, trigger) {
  const domain = { ...trigger, orgId };
  const { cols, extra } = splitTrigger(domain);
  const [row] = await knex("triggers")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return triggerRowToDomain(row);
}

// Only the keys in patch are updated: data is merged and updated_at set to now(). Immutable keys are ignored. Returns the equivalent of ALL_NEW.
async function update(orgId, id, patch) {
  const colUpdates = {};
  const extraUpdates = {};

  for (const [k, v] of Object.entries(patch || {})) {
    if (TRIGGER_IMMUTABLE.has(k)) continue;
    if (k === "lastDeliveryAt") colUpdates.last_delivery_at = v;
    else if (k === "lastStatus") colUpdates.last_status = v;
    else if (k === "lastError") colUpdates.last_error = v;
    else if (k === "updatedAt") {
      // Ignored — updated_at is managed automatically.
    } else {
      extraUpdates[k] = v;
    }
  }

  colUpdates.updated_at = knex.fn.now();

  const hasExtra = Object.keys(extraUpdates).length > 0;
  const updateObj = hasExtra
    ? { ...colUpdates, data: knex.raw("data || ?::jsonb", [JSON.stringify(extraUpdates)]) }
    : colUpdates;

  const [row] = await knex("triggers")
    .where({ id, org_id: orgId })
    .update(updateObj)
    .returning("*");

  return triggerRowToDomain(row || null);
}

// Records the fire result (lastDeliveryAt, lastStatus, lastError). As in dynamo, it returns nothing.
async function touch(orgId, id, { status, error } = {}) {
  await knex("triggers")
    .where({ id, org_id: orgId })
    .update({
      last_delivery_at: knex.fn.now(),
      last_status: status,
      last_error: error || null,
    });
}

async function remove(orgId, id) {
  await knex("triggers").where({ id, org_id: orgId }).delete();
}

// ── Delivery log mapping ──

// Delivery row → domain object, equivalent to dynamo's strip(item): type, orgId, triggerId, ts, ttl plus the log fields.
function deliveryRowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    type: "DELIVERY",
    id: row.id,
    orgId: row.org_id,
    triggerId: row.trigger_id,
    status: row.status,
    ts: toIso(row.ts),
    // Rebuilds expires_at (tstz) as dynamo's epoch-second ttl.
    ttl: row.expires_at ? Math.floor(new Date(row.expires_at).getTime() / 1000) : null,
  };
}

// Log domain object → { cols, extra }: id and status are first-class columns, while ts, ttl, type, orgId and triggerId are managed or reconstructed and stay out of data.
function splitDelivery(log) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(log || {})) {
    if (k === "id") cols.id = v;
    else if (k === "status") cols.status = v;
    else if (
      k === "ts" ||
      k === "ttl" ||
      k === "type" ||
      k === "orgId" ||
      k === "triggerId" ||
      k === "expiresAt" ||
      k === "createdAt"
    ) {
      // Managed or reconstructed fields — never duplicated into data.
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

// ── Delivery log ──

// log: the domain object including id. ts is now() and expires_at is now() plus 7 days, matching dynamo's ttl window. As in dynamo, it returns nothing.
async function recordDelivery(orgId, triggerId, log) {
  const ts = now();
  const expiresAt = new Date(Date.now() + DELIVERY_LOG_TTL_SEC * 1000).toISOString();
  const { cols, extra } = splitDelivery(log);
  await knex("trigger_deliveries").insert({
    ...cols,
    trigger_id: triggerId,
    org_id: orgId,
    ts,
    expires_at: expiresAt,
    data: JSON.stringify(extra),
  });
}

// A trigger's delivery log, newest first (ts DESC with id as the tie-break). limit is clamped exactly as in dynamo: 1..100, default 20.
async function listDeliveries(orgId, triggerId, { limit = 20 } = {}) {
  const lim = Math.min(100, Math.max(1, Number(limit) || 20));
  const rows = await knex("trigger_deliveries")
    .where({ org_id: orgId, trigger_id: triggerId })
    .orderBy([
      { column: "ts", order: "desc" },
      { column: "id", order: "desc" },
    ])
    .limit(lim);
  return rows.map(deliveryRowToDomain);
}

module.exports = {
  // trigger CRUD
  list,
  get,
  create,
  update,
  touch,
  delete: remove,
  // delivery log
  recordDelivery,
  listDeliveries,
};
