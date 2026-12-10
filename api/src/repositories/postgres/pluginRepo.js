// pluginRepo (PostgreSQL implementation) — same contract as dynamo/pluginRepo.js.
//   plugins   (org_id, id) PK, data jsonb holds the whole install record
"use strict";

const knex = require("./pool");

const toIso = (v) => (v instanceof Date ? v.toISOString() : v);

function rowToPlugin(row) {
  if (!row) return null;
  return { ...(row.data || {}), id: row.id, orgId: row.org_id };
}

async function listPlugins(orgId) {
  const rows = await knex("plugins").where({ org_id: orgId });
  return rows.map(rowToPlugin);
}

async function getPlugin(orgId, id) {
  return rowToPlugin(await knex("plugins").where({ org_id: orgId, id }).first());
}

async function putPlugin(orgId, plugin) {
  const data = { ...plugin, orgId };
  await knex("plugins")
    .insert({ org_id: orgId, id: plugin.id, data: JSON.stringify(data), updated_at: knex.fn.now() })
    .onConflict(["org_id", "id"])
    .merge(["data", "updated_at"]);
  return data;
}

async function deletePlugin(orgId, id) {
  await knex("plugins").where({ org_id: orgId, id }).delete();
}

// plugin_drafts (org_id, id) PK, data jsonb — agent-built drafts; pages live in S3.
async function listDrafts(orgId) {
  const rows = await knex("plugin_drafts").where({ org_id: orgId });
  return rows.map(rowToPlugin);
}

async function getDraft(orgId, id) {
  return rowToPlugin(await knex("plugin_drafts").where({ org_id: orgId, id }).first());
}

async function putDraft(orgId, draft) {
  const data = { ...draft, orgId };
  await knex("plugin_drafts")
    .insert({ org_id: orgId, id: draft.id, data: JSON.stringify(data), updated_at: knex.fn.now() })
    .onConflict(["org_id", "id"])
    .merge(["data", "updated_at"]);
  return data;
}

async function deleteDraft(orgId, id) {
  await knex("plugin_drafts").where({ org_id: orgId, id }).delete();
}

module.exports = { listDrafts, getDraft, putDraft, deleteDraft, listPlugins, getPlugin, putPlugin, deletePlugin };
