// suggestionRepo (PostgreSQL implementation) — data access for the suggestions table only.
// Same contract as dynamo/suggestionRepo.js: inputs and outputs are domain objects without PK/SK.
//
// suggestions column → domain mapping:
//   First-class column         Domain field (camelCase)
//   ─────────────────────────  ────────────────────────
//   id                         id
//   org_id                     orgId
//   project_id                 projectId
//   issue_id                   issueId
//   status                     status
//   created_by                 createdBy
//   created_at (timestamptz)   createdAt (ISO string)
//   updated_at (timestamptz)   updatedAt (ISO string)
//   data (jsonb)               every remaining domain field

const knex = require("./pool");

// Keys that cannot change on update (same as dynamo's IMMUTABLE).
const IMMUTABLE = new Set(["id", "orgId", "projectId", "issueId"]);

// Domain keys backed by first-class columns — used by create/update to split column vs data.
const COL_DOMAIN_KEYS = new Set(["id", "orgId", "projectId", "issueId", "status", "createdBy"]);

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
    issueId: row.issue_id,
    status: row.status,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain object → { cols, extra }.
// cols: first-class column values of the suggestions table (snake_case).
// extra: every remaining field → data jsonb.
function splitDomain(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v;
    else if (k === "projectId") cols.project_id = v;
    else if (k === "issueId") cols.issue_id = v;
    else if (k === "status") cols.status = v;
    else if (k === "createdBy") cols.created_by = v;
    else if (k === "createdAt" || k === "updatedAt") {
      // timestamps: use the DB defaults — omitted on create, updated_at = now() on update.
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

// domainItem: domain object built by the service (includes id and issueId, no PK/SK).
async function create(orgId, projectId, issueId, domainItem) {
  const domain = { ...domainItem, orgId, projectId, issueId };
  const { cols, extra } = splitDomain(domain);

  const [row] = await knex("suggestions")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return rowToDomain(row);
}

// options.status: optional filter. Ordered by creation time (same as dynamo's SK order).
async function listByIssue(orgId, projectId, issueId, { status } = {}) {
  const query = knex("suggestions")
    .where({ org_id: orgId, project_id: projectId, issue_id: issueId })
    .orderBy("created_at", "asc");
  if (status) {
    query.where({ status });
  }
  const rows = await query;
  return rows.map(rowToDomain);
}

async function getById(orgId, projectId, issueId, sid) {
  const row = await knex("suggestions")
    .where({ id: sid, org_id: orgId, project_id: projectId, issue_id: issueId })
    .first();
  return rowToDomain(row || null);
}

// Partial update of the keys in patch only. updatedAt is automatic. Returns ALL_NEW (dynamo-equivalent).
async function update(orgId, projectId, issueId, sid, patch) {
  const colUpdates = {};
  const extraUpdates = {};

  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    if (k === "status") colUpdates.status = v;
    else if (k === "createdBy") colUpdates.created_by = v;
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

  const [row] = await knex("suggestions")
    .where({ id: sid, org_id: orgId, project_id: projectId, issue_id: issueId })
    .update(updateObj)
    .returning("*");

  return rowToDomain(row || null);
}

async function remove(orgId, projectId, issueId, sid) {
  await knex("suggestions")
    .where({ id: sid, org_id: orgId, project_id: projectId, issue_id: issueId })
    .delete();
}

module.exports = {
  create,
  listByIssue,
  getById,
  update,
  delete: remove,
};
