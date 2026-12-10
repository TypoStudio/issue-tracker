// configService.js — the Config domain, multi-tenant (org-scoped).
//
// The org-scoped implementation of issueManagerService's getStatusOptions / putStatusOption /
// deleteStatusOption / getTypeOptions / putTypeOption / deleteTypeOption.
//
// Data access is delegated to configRepo (the backend abstraction) — DB_BACKEND picks
// dynamo or postgres.
//   dynamo: PK=ORG#<orgId>#CONFIG, SK=STATUS#<key> / TYPE#<key> / RESOLUTION#<key> (unchanged keys)
//   postgres: config_status_options / config_type_options / config_resolution_options (org_id column)
// reorder is orchestration, so it stays in the service.

"use strict";

const { getRepos } = require("../repositories");
const configRepo = () => getRepos().configRepo;

// ─── Status Options ───────────────────────────────────────────────────────────

async function getStatuses(orgId) {
  return configRepo().listStatuses(orgId);
}

// putStatus overwrites the whole option, so a caller that does not know about pausesSla — the
// settings screen sends key/label/color/order/category — would silently clear the SLA flag on
// every rename or recolor. An undefined value therefore keeps whatever is stored; only an
// explicit true/false changes it.
async function putStatus(orgId, statusObj) {
  const { key, label, color, order, category } = statusObj;
  let { pausesSla } = statusObj;
  if (pausesSla === undefined) {
    const current = (await getStatuses(orgId)).find(s => s.key === key);
    pausesSla = current ? current.pausesSla : undefined;
  }
  return configRepo().putStatus(orgId, { key, label, color, order, category, pausesSla });
}

// orderedKeys: [{ key, order }, ...] — same shape as configController's reorderStatuses
async function reorderStatuses(orgId, orderedKeys) {
  const statuses = await getStatuses(orgId);
  for (const { key, order } of orderedKeys) {
    const s = statuses.find(x => x.key === key);
    if (s) await putStatus(orgId, { key: s.key, label: s.label, color: s.color, order, category: s.category, pausesSla: s.pausesSla });
  }
}

async function deleteStatus(orgId, key) {
  return configRepo().deleteStatus(orgId, key);
}

// ─── Type Options ─────────────────────────────────────────────────────────────

async function getTypes(orgId) {
  return configRepo().listTypes(orgId);
}

async function putType(orgId, typeObj) {
  const { key, label, color, order } = typeObj;
  return configRepo().putType(orgId, { key, label, color, order });
}

// orderedKeys: [{ key, order }, ...] — same shape as configController's reorderTypes
async function reorderTypes(orgId, orderedKeys) {
  const types = await getTypes(orgId);
  for (const { key, order } of orderedKeys) {
    const tt = types.find(x => x.key === key);
    if (tt) await putType(orgId, { key: tt.key, label: tt.label, color: tt.color, order });
  }
}

async function deleteType(orgId, key) {
  return configRepo().deleteType(orgId, key);
}

// ─── Resolution Options ───────────────────────────────────────────────────────
// The resolution (해결상태) is a separate axis from status: status says where an issue sits in the
// workflow, the resolution says how it ended (fixed / duplicate / cannot reproduce / …).

async function getResolutions(orgId) {
  return configRepo().listResolutions(orgId);
}

async function putResolution(orgId, resolutionObj) {
  const { key, label, color, order } = resolutionObj;
  return configRepo().putResolution(orgId, { key, label, color, order });
}

// orderedKeys: [{ key, order }, ...] — same shape as configController's reorderResolutions
async function reorderResolutions(orgId, orderedKeys) {
  const resolutions = await getResolutions(orgId);
  for (const { key, order } of orderedKeys) {
    const r = resolutions.find(x => x.key === key);
    if (r) await putResolution(orgId, { key: r.key, label: r.label, color: r.color, order });
  }
}

async function deleteResolution(orgId, key) {
  return configRepo().deleteResolution(orgId, key);
}

// ─── Taxonomies (CRM classification) ───
async function listTaxonomies(orgId) {
  return configRepo().listTaxonomies(orgId);
}

async function getTaxonomy(orgId, key) {
  return configRepo().getTaxonomy(orgId, key);
}

async function putTaxonomy(orgId, item) {
  return configRepo().putTaxonomy(orgId, item);
}

async function deleteTaxonomy(orgId, key) {
  return configRepo().deleteTaxonomy(orgId, key);
}

module.exports = {
  getStatuses,
  putStatus,
  reorderStatuses,
  deleteStatus,
  getTypes,
  putType,
  reorderTypes,
  deleteType,
  getResolutions,
  putResolution,
  reorderResolutions,
  deleteResolution,
  listTaxonomies,
  getTaxonomy,
  putTaxonomy,
  deleteTaxonomy,
};
