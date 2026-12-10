// issueLinkRepo (PostgreSQL implementation) — access to the issue_links table only.
// The same contract as dynamo/issueLinkRepo.js: inputs and outputs are domain objects without PK/SK/GSI.
//
// Dynamo writes the forward and reverse rows — sharing one link id — in a BatchWrite and reads them back through the GSI1 LINKTARGET# index.
// PG does the same, INSERTing both rows (composite PK of src_issue_id plus id) in one transaction, and
// serving the reverse lookup from issue_links_target_idx, the former GSI1.
//
// issue_links columns → domain mapping:
//   first-class column (snake_case)  domain field (camelCase)
//   ─────────────────────────  ──────────────────────
//   id                         id (the linkId, shared by forward and reverse)
//   org_id                     orgId
//   project_id                 projectId
//   src_issue_id               issueId
//   relation                   relation
//   target_project_id          targetProjectId
//   target_issue_id            targetIssueId (null for an external link)
//   target_code                targetCode
//   external_ref               externalRef (objects are stored and restored as JSON)
//   created_by                 createdBy
//   resolved_at (timestamptz)  resolvedAt (ISO string)
//   created_at (timestamptz)   createdAt (ISO string)
//   updated_at (timestamptz)   updatedAt (ISO string)
//   data (jsonb)               every remaining domain field
//
// dynamo's strip removes only PK/SK, so type:"LINK" survives — and for internal links, GSI1PK/GSI1SK do too.
// To match that domain shape rowToDomain synthesizes type:"LINK", while the physical GSI1PK/GSI1SK are never exposed.

const knex = require("./pool");

// Keys that cannot change on update, matching dynamo's IMMUTABLE set: the identifying and immutable domain fields.
const IMMUTABLE = new Set(["id", "orgId", "projectId", "issueId", "type", "createdAt"]);

function toIso(val) {
  if (!val) return val;
  return val instanceof Date ? val.toISOString() : val;
}

// external_ref (text) ↔ the domain externalRef, which may be an object or a string. Objects are held as JSON.
function externalRefToDb(v) {
  if (v == null) return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}
function externalRefFromDb(v) {
  if (v == null) return v;
  if (typeof v === "string" && /^\s*[[{]/.test(v)) {
    try { return JSON.parse(v); } catch { return v; }
  }
  return v;
}

// DB row → domain object, shaped like dynamo's strip result: no PK/SK/GSI, with type:"LINK" preserved.
function rowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    issueId: row.src_issue_id,
    relation: row.relation,
    targetProjectId: row.target_project_id,
    targetIssueId: row.target_issue_id,
    targetCode: row.target_code,
    externalRef: externalRefFromDb(row.external_ref),
    createdBy: row.created_by,
    resolvedAt: toIso(row.resolved_at),
    type: "LINK",
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain link object → { cols, extra }.
// cols holds the first-class issue_links columns (snake_case); extra becomes the data jsonb.
function splitDomain(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v;
    else if (k === "projectId") cols.project_id = v;
    else if (k === "issueId") cols.src_issue_id = v;
    else if (k === "relation") cols.relation = v;
    else if (k === "targetProjectId") cols.target_project_id = v;
    else if (k === "targetIssueId") cols.target_issue_id = v;
    else if (k === "targetCode") cols.target_code = v;
    else if (k === "externalRef") cols.external_ref = externalRefToDb(v);
    else if (k === "createdBy") cols.created_by = v;
    else if (k === "resolvedAt") cols.resolved_at = v;
    else if (k === "type") { /* dynamo-only marker: no column, ignore */ }
    else if (k === "createdAt" || k === "updatedAt") {
      // Timestamps use the DB defaults: omitted on create, and update sets updated_at = now() automatically.
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

function toInsertRow(orgId, link) {
  const { cols, extra } = splitDomain({ ...link, orgId });
  return { ...cols, data: JSON.stringify(extra) };
}

// ── CRUD ──

// INSERTs the forward link, and optionally the reverse one, in a single transaction — the equivalent of dynamo's BatchWrite.
// The inverse exists only for internal links. Returns the stored forward domain object.
async function create(orgId, forward, inverse = null) {
  const rows = [toInsertRow(orgId, forward)];
  if (inverse) rows.push(toInsertRow(orgId, inverse));

  const inserted = await knex.transaction(async (trx) => {
    const out = await trx("issue_links").insert(rows).returning("*");
    return out;
  });

  // RETURNING preserves the insert order, so the forward row comes first.
  const forwardRow =
    inserted.find((r) => r.id === forward.id && r.src_issue_id === forward.issueId) ||
    inserted[0];
  return rowToDomain(forwardRow);
}

// Every link for one issue via issue_links_src_idx, in creation order.
async function listByIssue(orgId, projectId, issueId) {
  const rows = await knex("issue_links")
    .where({ org_id: orgId, project_id: projectId, src_issue_id: issueId })
    .orderBy("created_at", "asc");
  return rows.map(rowToDomain);
}

async function get(orgId, projectId, issueId, linkId) {
  const row = await knex("issue_links")
    .where({ id: linkId, org_id: orgId, project_id: projectId, src_issue_id: issueId })
    .first();
  return rowToDomain(row || null);
}

// Only the keys in patch are updated: automatic updatedAt and protected immutable keys. Returns the equivalent of dynamo's ALL_NEW.
async function update(orgId, projectId, issueId, linkId, patch) {
  const { cols, extra } = splitDomain(patch || {});
  // Immutable domain keys are protected, matching dynamo's IMMUTABLE set. type and createdAt were already dropped by splitDomain.
  delete cols.id;
  delete cols.org_id;
  delete cols.project_id;
  delete cols.src_issue_id;

  cols.updated_at = knex.fn.now();

  const hasExtra = Object.keys(extra).length > 0;
  const updateObj = hasExtra
    ? { ...cols, data: knex.raw("data || ?::jsonb", [JSON.stringify(extra)]) }
    : cols;

  const [row] = await knex("issue_links")
    .where({ id: linkId, org_id: orgId, project_id: projectId, src_issue_id: issueId })
    .update(updateObj)
    .returning("*");

  return rowToDomain(row || null);
}

// Deletes the forward link, plus the reverse one for internal links. link is the domain link object being removed.
async function remove(orgId, link) {
  await knex("issue_links")
    .where({
      id: link.id,
      org_id: orgId,
      project_id: link.projectId,
      src_issue_id: link.issueId,
    })
    .delete();

  if (link.targetIssueId && link.targetProjectId) {
    await knex("issue_links")
      .where({
        id: link.id,
        org_id: orgId,
        project_id: link.targetProjectId,
        src_issue_id: link.targetIssueId,
      })
      .delete();
  }
}

// Reverse lookup of every link targeting a given issue, forward and reverse alike, via issue_links_target_idx (the former GSI1).
async function listByTarget(orgId, targetIssueId) {
  const rows = await knex("issue_links")
    .where({ org_id: orgId, target_issue_id: targetIssueId })
    .orderBy("created_at", "asc");
  return rows.map(rowToDomain);
}

module.exports = {
  create,
  listByIssue,
  get,
  update,
  delete: remove,
  listByTarget,
};
