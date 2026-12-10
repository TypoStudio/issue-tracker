// widgetRepo (PostgreSQL implementation) — same contract as dynamo/widgetRepo.js.
//   widget_integrations (org_id, id) PK, unique key (public widget key), issue_count,
//                       data jsonb holds the remaining fields
//   widget_pages        (org_id, integration_id, page_key, issue_id) PK; index on
//                       (org_id, integration_id, issue_id) for the "did this widget file it" check
// Ordering mirrors the Dynamo sort key (byte order), hence COLLATE "C".
"use strict";

const knex = require("./pool");

const toIso = (v) => (v instanceof Date ? v.toISOString() : v);

const FIRST_CLASS = ["id", "orgId", "key", "projectId", "issueCount", "createdAt", "updatedAt"];

function rowToIntegration(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.id,
    orgId: row.org_id,
    key: row.key,
    projectId: row.project_id,
    issueCount: row.issue_count,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function rowToPointer(row) {
  return {
    orgId: row.org_id,
    integrationId: row.integration_id,
    issueId: row.issue_id,
    projectId: row.project_id,
    reporterId: row.reporter_id,
    pageKey: row.page_key,
    pageUrl: row.page_url,
    hostOrigin: row.host_origin,
    createdAt: toIso(row.created_at),
  };
}

async function listIntegrations(orgId) {
  const rows = await knex("widget_integrations").where({ org_id: orgId }).orderByRaw('id COLLATE "C"');
  return rows.map(rowToIntegration);
}

async function getIntegration(orgId, id) {
  return rowToIntegration(await knex("widget_integrations").where({ org_id: orgId, id }).first());
}

async function getIntegrationByKey(key) {
  if (!key || typeof key !== "string") return null;
  return rowToIntegration(await knex("widget_integrations").where({ key }).first());
}

// Whole-record upsert (create, update and key rotation); the unique key column makes a rotated key
// stop resolving as soon as the row is updated.
async function putIntegration(orgId, integration) {
  const data = { ...integration };
  for (const f of FIRST_CLASS) delete data[f];
  const now = new Date().toISOString();
  const row = {
    org_id: orgId,
    id: integration.id,
    key: integration.key,
    project_id: integration.projectId,
    issue_count: integration.issueCount || 0,
    data: JSON.stringify(data),
    created_at: integration.createdAt || now,
    updated_at: integration.updatedAt || now,
  };
  const [saved] = await knex("widget_integrations")
    .insert(row)
    .onConflict(["org_id", "id"])
    .merge(["key", "project_id", "issue_count", "data", "created_at", "updated_at"])
    .returning("*");
  return rowToIntegration(saved);
}

// Page index and integration go together; the issues they point at are untouched.
async function deleteIntegration(orgId, id) {
  await knex.transaction(async (trx) => {
    await trx("widget_pages").where({ org_id: orgId, integration_id: id }).delete();
    await trx("widget_integrations").where({ org_id: orgId, id }).delete();
  });
}

async function incrementIssueCount(orgId, id) {
  await knex("widget_integrations").where({ org_id: orgId, id }).increment("issue_count", 1);
}

// pointers: [{ pageKey, issueId, projectId, reporterId, pageUrl, hostOrigin, createdAt }]
// Re-indexing the same (pageKey, issueId) overwrites the row, like a Dynamo Put.
async function putPagePointers(orgId, integrationId, pointers) {
  if (!pointers.length) return;
  const now = new Date().toISOString();
  const rows = pointers.map((p) => ({
    org_id: orgId,
    integration_id: integrationId,
    page_key: p.pageKey,
    issue_id: p.issueId,
    project_id: p.projectId ?? null,
    reporter_id: p.reporterId || null,
    page_url: p.pageUrl || null,
    host_origin: p.hostOrigin || null,
    created_at: p.createdAt || now,
  }));
  await knex("widget_pages")
    .insert(rows)
    .onConflict(["org_id", "integration_id", "page_key", "issue_id"])
    .merge(["project_id", "reporter_id", "page_url", "host_origin", "created_at"]);
}

// Pointers under any of the page keys, in page-key order then issue order, one per issue.
async function listPagePointers(orgId, integrationId, pageKeys) {
  if (!pageKeys.length) return [];
  const rows = await knex("widget_pages")
    .where({ org_id: orgId, integration_id: integrationId })
    .whereIn("page_key", pageKeys)
    .orderByRaw('issue_id COLLATE "C"');
  const seen = new Map();
  for (const pageKey of pageKeys) {
    for (const row of rows) {
      if (row.page_key === pageKey && !seen.has(row.issue_id)) seen.set(row.issue_id, rowToPointer(row));
    }
  }
  return [...seen.values()];
}

async function issueBelongsToIntegration(orgId, integrationId, issueId) {
  const row = await knex("widget_pages")
    .where({ org_id: orgId, integration_id: integrationId, issue_id: issueId })
    .first("issue_id");
  return !!row;
}

module.exports = {
  listIntegrations,
  getIntegration,
  getIntegrationByKey,
  putIntegration,
  deleteIntegration,
  incrementIssueCount,
  putPagePointers,
  listPagePointers,
  issueBelongsToIntegration,
};
