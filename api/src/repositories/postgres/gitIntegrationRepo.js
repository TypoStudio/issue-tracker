// gitIntegrationRepo (PostgreSQL implementation) — same contract as dynamo/gitIntegrationRepo.js.
//   git_refs          (org_id, project_id, issue_id, id) PK, data jsonb holds the remaining ref fields,
//                     created_at (timestamptz) is the ref's createdAt
//   git_integrations  (org_id, id) PK, data jsonb holds the remaining integration fields (secret and token stay
//                     encrypted, as the service wrote them), created_at / updated_at are createdAt / updatedAt;
//                     git_integrations_id_idx serves the reverse lookup by id alone (the former GSI1)
// Timestamps come back as ISO strings, as the service wrote them.
"use strict";

const knex = require("./pool");

const toIso = (v) => (v instanceof Date ? v.toISOString() : v);

// Same ordering as the Dynamo sort key (byte order of the id).
const orderById = (qb) => qb.orderByRaw('id COLLATE "C"');

function rowToRef(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    issueId: row.issue_id,
    createdAt: toIso(row.created_at),
  };
}

function rowToIntegration(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.id,
    orgId: row.org_id,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// ── GITREF ──

async function listRefs(orgId, projectId, issueId) {
  const rows = await orderById(knex("git_refs").where({ org_id: orgId, project_id: projectId, issue_id: issueId }));
  return rows.map(rowToRef);
}

// Whole-record upsert by (orgId, projectId, issueId, id). Returns the stored domain object.
async function putRef(ref) {
  const data = {
    provider: ref.provider,
    kind: ref.kind,
    number: ref.number ?? null,
    sha: ref.sha || null,
    branch: ref.branch || null,
    url: ref.url || null,
    title: ref.title || null,
    state: ref.state || null,
    repo: ref.repo || null,
  };
  await knex("git_refs")
    .insert({
      org_id: ref.orgId,
      project_id: ref.projectId,
      issue_id: ref.issueId,
      id: ref.id,
      data: JSON.stringify(data),
      created_at: ref.createdAt || knex.fn.now(),
    })
    .onConflict(["org_id", "project_id", "issue_id", "id"])
    .merge(["data", "created_at"]);
  return {
    ...data,
    id: ref.id,
    orgId: ref.orgId,
    projectId: ref.projectId,
    issueId: ref.issueId,
    createdAt: ref.createdAt,
  };
}

async function deleteRef(orgId, projectId, issueId, refId) {
  await knex("git_refs").where({ org_id: orgId, project_id: projectId, issue_id: issueId, id: refId }).delete();
}

// ── Integrations ──

async function getIntegration(orgId, id) {
  return rowToIntegration(await knex("git_integrations").where({ org_id: orgId, id }).first());
}

// Reverse lookup with no orgId, used by webhooks.
async function getIntegrationById(id) {
  if (!id) return null;
  return rowToIntegration(await knex("git_integrations").where({ id }).first());
}

async function listIntegrations(orgId) {
  const rows = await orderById(knex("git_integrations").where({ org_id: orgId }));
  return rows.map(rowToIntegration);
}

// Whole-record upsert by (orgId, id). Returns the stored domain object.
async function putIntegration(integration) {
  const { orgId, id, createdAt, updatedAt, ...rest } = integration;
  const row = { org_id: orgId, id, data: JSON.stringify(rest) };
  if (createdAt) row.created_at = createdAt;
  row.updated_at = updatedAt || knex.fn.now();
  const merge = ["data", "updated_at"];
  if (createdAt) merge.push("created_at");
  await knex("git_integrations").insert(row).onConflict(["org_id", "id"]).merge(merge);
  return { ...rest, id, orgId, createdAt, updatedAt };
}

async function deleteIntegration(orgId, id) {
  await knex("git_integrations").where({ org_id: orgId, id }).delete();
}

module.exports = {
  listRefs,
  putRef,
  deleteRef,
  getIntegration,
  getIntegrationById,
  listIntegrations,
  putIntegration,
  deleteIntegration,
};
