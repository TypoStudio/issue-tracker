// oauthDeviceRepo (PostgreSQL implementation) — data access for the oauth_device_codes table only.
// Same contract as dynamo/oauthDeviceRepo:
//   create / getByDeviceCode / getByUserCode / update / approvePending / denyPending /
//   consumeApproved / deleteByDeviceCode / listExpired.
//
// Table: oauth_device_codes (migration 20260629010000_oauth_device_codes.js)
//   First-class columns: device_code(PK) · user_code · status · user_id (approver) · client_id · expires_at
//   The variable body (requestedScopes/grantedScopes/rawToken/approvedAt/tokenId, …) lives in the data jsonb.
//
// Interface contract: internal keys such as column names are never exposed (camelCase domain objects).
const knex = require("./pool");

// epoch seconds (Dynamo ttl) ↔ timestamptz.
const tsFromSec = (sec) => (sec == null ? null : new Date(sec * 1000));
const secFromTs = (v) => (v == null ? undefined : Math.floor(new Date(v).getTime() / 1000));

// Domain key → first-class column. Everything else goes to the data jsonb.
const COLUMN_OF = { status: "status", approvedBy: "user_id", clientId: "client_id" };

// row (first-class columns + data) → rebuilt dynamo device domain object.
function toDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  const out = {
    ...data,
    deviceCode: row.device_code,
    userCode: row.user_code,
    status: row.status,
    clientId: row.client_id,
  };
  if (row.user_id != null) out.approvedBy = row.user_id;
  const ttl = secFromTs(row.expires_at);
  if (ttl !== undefined) out.ttl = ttl;
  return out;
}

// patch (a partial domain object) → { columns, dataMerge, dataRemove }.
// Keys whose value is undefined are cleared: columns become NULL, data keys are deleted.
function splitPatch(patch) {
  const columns = {}, dataMerge = {}, dataRemove = [];
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === "ttl") {
      columns.expires_at = v === undefined ? null : tsFromSec(v);
      continue;
    }
    const col = COLUMN_OF[k];
    if (col) {
      columns[col] = v === undefined ? null : v;
    } else if (v === undefined) {
      dataRemove.push(k);
    } else {
      dataMerge[k] = v;
    }
  }
  return { columns, dataMerge, dataRemove };
}

async function create(record) {
  const { deviceCode, userCode, clientId, status, ttl, approvedBy, ...rest } = record;
  await knex("oauth_device_codes").insert({
    device_code: deviceCode,
    user_code: userCode,
    status: status == null ? "pending" : status,
    user_id: approvedBy == null ? null : approvedBy,
    client_id: clientId == null ? null : clientId,
    expires_at: tsFromSec(ttl),
    data: rest,
  });
  return { ...record };
}

async function getByDeviceCode(deviceCode) {
  const row = await knex("oauth_device_codes").where({ device_code: deviceCode }).first();
  return toDomain(row);
}

async function getByUserCode(userCode, { status } = {}) {
  let q = knex("oauth_device_codes").where({ user_code: userCode });
  if (status) q = q.where({ status });
  const row = await q.orderBy("created_at", "desc").first();
  return toDomain(row);
}

// patch → the knex update object (first-class columns + a data jsonb expression).
// data jsonb: merge (||) first, then drop unwanted keys (-). Both are built as raw expressions.
function buildUpdate(patch) {
  const { columns, dataMerge, dataRemove } = splitPatch(patch);
  const update = { ...columns };
  if (Object.keys(dataMerge).length || dataRemove.length) {
    let expr = "data";
    const bindings = [];
    if (Object.keys(dataMerge).length) {
      expr = `(${expr} || ?::jsonb)`;
      bindings.push(JSON.stringify(dataMerge));
    }
    for (const k of dataRemove) {
      expr = `(${expr} - ?)`;
      bindings.push(k);
    }
    update.data = knex.raw(expr, bindings);
  }
  return update;
}

async function update(deviceCode, patch) {
  const update = buildUpdate(patch);
  if (Object.keys(update).length) {
    await knex("oauth_device_codes").where({ device_code: deviceCode }).update(update);
  }
  return getByDeviceCode(deviceCode);
}

// Conditional status transition, the counterpart of dynamo's ConditionExpression. The WHERE clause
// carries the expected status, so of two callers racing on the same code exactly one updates a row
// and the other gets null — "one approval, one grant" and "one exchange, one token" hold under
// concurrency, which a read-then-write could not guarantee.
// Returns the updated record, or null when the row was no longer in `expected`.
async function updateIfStatus(deviceCode, expected, patch) {
  const update = buildUpdate(patch);
  if (!Object.keys(update).length) return null;
  const rows = await knex("oauth_device_codes")
    .where({ device_code: deviceCode, status: expected })
    .update(update)
    .returning("*");
  return rows.length ? toDomain(rows[0]) : null;
}

const approvePending = (deviceCode, patch) => updateIfStatus(deviceCode, "pending", patch);
const denyPending = (deviceCode, patch) => updateIfStatus(deviceCode, "pending", patch);
const consumeApproved = (deviceCode, patch) => updateIfStatus(deviceCode, "approved", patch);

async function deleteByDeviceCode(deviceCode) {
  await knex("oauth_device_codes").where({ device_code: deviceCode }).del();
}

async function listExpired(nowSec) {
  const rows = await knex("oauth_device_codes")
    .where("expires_at", "<", tsFromSec(nowSec))
    .orderBy("expires_at", "asc");
  return rows.map(toDomain);
}

module.exports = {
  create, getByDeviceCode, getByUserCode, update,
  approvePending, denyPending, consumeApproved,
  deleteByDeviceCode, listExpired,
};
