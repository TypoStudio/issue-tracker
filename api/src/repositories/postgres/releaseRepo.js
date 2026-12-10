// releaseRepo (PostgreSQL implementation) — data access for the releases table only.
// Same contract as dynamo/releaseRepo.js: inputs and outputs are domain objects without PK/SK.
//
// releases column → domain mapping:
//   First-class column         Domain field (camelCase)
//   ─────────────────────────  ────────────────────────
//   id                         id
//   org_id                     orgId
//   project_id                 projectId
//   name                       name
//   status                     status
//   created_at (timestamptz)   createdAt (ISO string)
//   updated_at (timestamptz)   updatedAt (ISO string)
//   data (jsonb)               every remaining domain field

const knex = require("./pool");

// Keys that cannot change on update (same as dynamo's IMMUTABLE).
const IMMUTABLE = new Set(["id", "orgId", "projectId"]);

// Domain keys backed by first-class columns — used by create/update to split column vs data.
const COL_DOMAIN_KEYS = new Set(["id", "orgId", "projectId", "name", "status"]);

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
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    name: row.name,
    status: row.status,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain object → { cols, extra }.
// cols: first-class column values of the releases table (snake_case).
// extra: every remaining field → data jsonb.
function splitDomain(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v;
    else if (k === "projectId") cols.project_id = v;
    else if (k === "name") cols.name = v;
    else if (k === "status") cols.status = v;
    else if (k === "createdAt" || k === "updatedAt") {
      // timestamps: use the DB defaults — omitted on create, updated_at = now() on update.
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

async function listByProject(orgId, projectId) {
  const rows = await knex("releases")
    .where({ org_id: orgId, project_id: projectId })
    .orderBy("created_at", "asc");
  return rows.map(rowToDomain);
}

async function getById(orgId, projectId, releaseId) {
  const row = await knex("releases")
    .where({ id: releaseId, org_id: orgId, project_id: projectId })
    .first();
  return rowToDomain(row || null);
}

// release: domain object (includes id). The orgId/projectId parameters take precedence.
async function create(orgId, projectId, release) {
  const domain = { ...release, orgId, projectId };
  const { cols, extra } = splitDomain(domain);

  const [row] = await knex("releases")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return rowToDomain(row);
}

// Partial update of the keys in patch only. updatedAt is automatic. Returns ALL_NEW (dynamo-equivalent).
async function update(orgId, projectId, releaseId, patch) {
  const colUpdates = {};
  const extraUpdates = {};

  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    if (k === "name") colUpdates.name = v;
    else if (k === "status") colUpdates.status = v;
    else if (k === "createdAt" || k === "updatedAt") {
      // ignored: timestamps are managed automatically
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

  const [row] = await knex("releases")
    .where({ id: releaseId, org_id: orgId, project_id: projectId })
    .update(updateObj)
    .returning("*");

  return rowToDomain(row || null);
}

async function remove(orgId, projectId, releaseId) {
  await knex("releases")
    .where({ id: releaseId, org_id: orgId, project_id: projectId })
    .delete();
}

// Delete every release of a project (single DELETE). No batching needed, so it always
// returns { done:true } (same contract as dynamo).
async function deleteByProjectBatch(orgId, projectId, _opts = {}) {
  const deleted = await knex("releases").where({ org_id: orgId, project_id: projectId }).delete();
  return { deleted, done: true };
}

module.exports = {
  listByProject,
  getById,
  create,
  update,
  delete: remove,
  deleteByProjectBatch,
};
