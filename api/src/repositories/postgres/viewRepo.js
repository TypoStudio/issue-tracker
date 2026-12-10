// viewRepo (PostgreSQL implementation) — data access for the saved_views table only.
// Same contract as dynamo/viewRepo.js: inputs and outputs are domain objects without PK/SK.
//
// saved_views column → domain mapping:
//   First-class column         Domain field (camelCase)
//   ─────────────────────────  ────────────────────────
//   id                         id
//   org_id                     orgId
//   owner_user_id              ownerUserId
//   owner_team_id              ownerTeamId
//   scope                      scope
//   type                       type
//   name                       name
//   pinned                     pinned
//   query (jsonb)              query
//   created_at (timestamptz)   createdAt (ISO string)
//   updated_at (timestamptz)   updatedAt (ISO string)
//   data (jsonb)               every remaining domain field

const knex = require("./pool");

// Keys that cannot change on update (same as dynamo's IMMUTABLE).
const IMMUTABLE = new Set(["id", "orgId", "ownerUserId", "createdAt"]);

function toIso(val) {
  if (!val) return val;
  return val instanceof Date ? val.toISOString() : val;
}

// DB row → domain object.
// Spread the data jsonb first, then overwrite with column-derived fields (columns win).
function rowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id:          row.id,
    orgId:       row.org_id,
    ownerUserId: row.owner_user_id,
    ownerTeamId: row.owner_team_id,
    scope:       row.scope,
    type:        row.type,
    name:        row.name,
    pinned:      row.pinned,
    query:       row.query,
    createdAt:   toIso(row.created_at),
    updatedAt:   toIso(row.updated_at),
  };
}

// Domain object → { cols, extra }.
// cols: first-class column values of saved_views (snake_case).
// extra: every remaining field → data jsonb.
function splitDomain(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    if      (k === "id")          cols.id = v;
    else if (k === "orgId")       cols.org_id = v;
    else if (k === "ownerUserId") cols.owner_user_id = v;
    else if (k === "ownerTeamId") cols.owner_team_id = v;
    else if (k === "scope")       cols.scope = v;
    else if (k === "type")        cols.type = v;
    else if (k === "name")        cols.name = v;
    else if (k === "pinned")      cols.pinned = v;
    else if (k === "query")       cols.query = JSON.stringify(v);
    else if (k === "createdAt" || k === "updatedAt") {
      // timestamps: use the DB defaults — omitted on create, updated_at = now() on update.
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

// view: domain object (includes id). The orgId/ownerUserId parameters take precedence.
async function create(orgId, userId, view) {
  const domain = { ...view, orgId, ownerUserId: userId };
  const { cols, extra } = splitDomain(domain);

  const [row] = await knex("saved_views")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return rowToDomain(row);
}

async function getById(orgId, userId, viewId) {
  const row = await knex("saved_views")
    .where({ id: viewId, org_id: orgId, owner_user_id: userId })
    .first();
  return rowToDomain(row || null);
}

async function listByUser(orgId, userId) {
  const rows = await knex("saved_views")
    .where({ org_id: orgId, owner_user_id: userId })
    .orderBy("created_at", "asc");
  return rows.map(rowToDomain);
}

// List every type="VIEW" row in the org. Scope filtering (scope/team matching) is the
// service's job. Equivalent to the dynamo ScanCommand FilterExpression
// type="VIEW" AND orgId=orgId.
async function listSharedByOrg(orgId) {
  const rows = await knex("saved_views")
    .where({ org_id: orgId, type: "VIEW" });
  return rows.map(rowToDomain);
}

// Partial update of the keys in patch only. updatedAt is automatic. Returns ALL_NEW (dynamo-equivalent).
async function update(orgId, userId, viewId, patch) {
  const colUpdates = {};
  const extraUpdates = {};

  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    if      (k === "ownerTeamId") colUpdates.owner_team_id = v;
    else if (k === "scope")       colUpdates.scope = v;
    else if (k === "type")        colUpdates.type = v;
    else if (k === "name")        colUpdates.name = v;
    else if (k === "pinned")      colUpdates.pinned = v;
    else if (k === "query")       colUpdates.query = JSON.stringify(v);
    else if (k === "updatedAt") {
      // ignored: updated_at is managed automatically
    } else {
      extraUpdates[k] = v;
    }
  }

  colUpdates.updated_at = knex.fn.now();

  const hasExtra = Object.keys(extraUpdates).length > 0;
  const updateObj = hasExtra
    ? {
        ...colUpdates,
        data: knex.raw("data || ?::jsonb", [JSON.stringify(extraUpdates)]),
      }
    : colUpdates;

  const [row] = await knex("saved_views")
    .where({ id: viewId, org_id: orgId, owner_user_id: userId })
    .update(updateObj)
    .returning("*");

  return rowToDomain(row || null);
}

async function remove(orgId, userId, viewId) {
  await knex("saved_views")
    .where({ id: viewId, org_id: orgId, owner_user_id: userId })
    .delete();
}

module.exports = {
  create,
  getById,
  listByUser,
  listSharedByOrg,
  update,
  delete: remove,
};
