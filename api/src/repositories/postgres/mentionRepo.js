// mentionRepo (PostgreSQL implementation) — data access for the mentions table only.
// Same contract as dynamo/mentionRepo.js: inputs and outputs are domain objects without PK/SK.
//
// Design §3: dynamo's two records (forward and reverse) collapse into a single PG row with
// indexes for both directions.
//   Forward lookup (listFromSource) → mentions_source_idx
//   Reverse lookup (listReverse)    → mentions_target_idx
// Despite the single row, both lookup methods return the same domain shape as the dynamo
// forward/reverse queries.
//
// mentions column → domain mapping (all first-class columns, no data jsonb):
//   Column (snake_case)         Domain field (camelCase)
//   ─────────────────────────  ────────────────────────
//   org_id                      orgId
//   src_project_id              sourceProjectId
//   src_issue_id                sourceIssueId
//   src_code                    sourceCode
//   target_code                 targetCode
//   scope                       scope
//   created_at (timestamptz)    createdAt (ISO string)

const knex = require("./pool");

function toIso(val) {
  if (!val) return val;
  return val instanceof Date ? val.toISOString() : val;
}

// DB row → domain object (same shape as dynamo's strip result: no PK/SK).
function rowToDomain(row) {
  if (!row) return null;
  return {
    orgId: row.org_id,
    sourceProjectId: row.src_project_id,
    sourceIssueId: row.src_issue_id,
    sourceCode: row.src_code,
    targetCode: row.target_code,
    scope: row.scope,
    createdAt: toIso(row.created_at),
  };
}

// Forward mention list for a source issue. Filtered when scope is given. (mentions_source_idx)
async function listFromSource(orgId, projectId, issueId, scope) {
  const where = {
    org_id: orgId,
    src_project_id: projectId,
    src_issue_id: issueId,
  };
  if (scope) where.scope = scope;
  const rows = await knex("mentions").where(where);
  return rows.map(rowToDomain);
}

// Reverse mention list for a target code. (mentions_target_idx)
async function listReverse(orgId, targetCode) {
  const rows = await knex("mentions").where({
    org_id: orgId,
    target_code: targetCode,
  });
  return rows.map(rowToDomain);
}

// Upsert the single row covering both directions. Conflict key =
// (org_id, src_project_id, src_issue_id, target_code, scope).
// Collapses dynamo's forward/reverse dual-write into one PG row.
// mentionData: { sourceProjectId, sourceIssueId, sourceCode, targetCode, scope }
async function upsertPair(orgId, { sourceProjectId, sourceIssueId, sourceCode, targetCode, scope }) {
  await knex("mentions")
    .insert({
      org_id: orgId,
      src_project_id: sourceProjectId,
      src_issue_id: sourceIssueId,
      src_code: sourceCode,
      target_code: targetCode,
      scope,
    })
    .onConflict(["org_id", "src_project_id", "src_issue_id", "target_code", "scope"])
    .merge({ src_code: sourceCode });
}

// DELETE the single row covering both directions (source + target + scope predicate).
// mentionData: { sourceProjectId, sourceIssueId, targetCode, scope }
async function deletePair(orgId, { sourceProjectId, sourceIssueId, targetCode, scope }) {
  await knex("mentions")
    .where({
      org_id: orgId,
      src_project_id: sourceProjectId,
      src_issue_id: sourceIssueId,
      target_code: targetCode,
      scope,
    })
    .delete();
}

module.exports = {
  listFromSource,
  listReverse,
  upsertPair,
  deletePair,
};
