// orgRepo (PostgreSQL implementation) — access to orgs / org_slug_redirects / teams / projects only.
// Same contract as dynamo/orgRepo.js: inputs and outputs are domain objects without PK/SK, and module.exports has the same keys.
//
// Where dynamo juggled a metadata row, a collection row and a SLUG# reverse index through dual-writes and
// TransactWrite, PG collapses it into a single normalized row plus constraints (slug UNIQUE, FK CASCADE):
//   - Org      → orgs (one row). The UNIQUE slug column is the active index; redirects live in org_slug_redirects.
//   - Collection → none. With one row, metadata is the collection, so updateOrgCollection is a no-op.
//   - Team     → teams (one row). A NULL org_id means global (legacy).
//   - Project  → projects (one row). org_id = orgIds[0] as the FK/cascade anchor, while the full orgIds lives in the data jsonb.
//   - cascade  → deleting an org lets FK ON DELETE CASCADE clean up redirects, teams and projects.
//
// Mapping convention (as in releaseRepo): first-class columns ↔ camelCase, everything else in the data jsonb, timestamptz rendered as ISO strings.
"use strict";

const knex = require("./pool");

const now = () => new Date().toISOString();

function toIso(val) {
  if (!val) return val;
  return val instanceof Date ? val.toISOString() : val;
}

// ── Org mapping ────────────────────────────────────────────────────────────
// First-class columns: id, slug, name, owner_user_id, plan_tier. The rest (archived, deleted, avatar* and so on) live in data.
const ORG_IMMUTABLE = new Set(["id", "createdAt", "updatedAt"]);

function rowToOrg(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.id,
    slug: row.slug,
    name: row.name,
    ownerUserId: row.owner_user_id,
    planTier: row.plan_tier,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain patch → { cols, extra }: cols are the first-class orgs columns (snake_case), extra is merged into the data jsonb.
function splitOrgPatch(patch) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (ORG_IMMUTABLE.has(k)) continue;
    if (k === "slug") cols.slug = v;
    else if (k === "name") cols.name = v;
    else if (k === "ownerUserId") cols.owner_user_id = v;
    else if (k === "planTier") cols.plan_tier = v;
    else extra[k] = v;
  }
  return { cols, extra };
}

// ── Org ───────────────────────────────────────────────────────────────────────

// dynamo's TransactWrite over metadata, collection and SLUG# becomes a single INSERT into orgs inside a PG transaction.
// The UNIQUE slug column replaces dynamo's SLUG# claim guard — a collision rethrows 23505 as-is, backstopping the service's pre-check.
async function createOrg({ orgId, slug, name, ownerUserId, planTier = "free", now: ts = now() }) {
  await knex.transaction(async (trx) => {
    await trx("orgs").insert({
      id: orgId,
      slug,
      name,
      owner_user_id: ownerUserId ?? null,
      plan_tier: planTier,
      created_at: ts,
      updated_at: ts,
    });
  });
  return getOrg(orgId);
}

async function getOrg(orgId) {
  const row = await knex("orgs").where({ id: orgId }).first();
  return rowToOrg(row || null);
}

// Returns the same shape as dynamo's SLUG#/INDEX record: { kind:'active'|'redirect', orgId, slug, createdAt, [expiresAt] }.
// An active slug comes from orgs.slug; otherwise org_slug_redirects is consulted. Deciding whether it expired is service policy.
async function getOrgBySlug(slug) {
  const org = await knex("orgs").where({ slug }).first();
  if (org) {
    return { kind: "active", orgId: org.id, slug: org.slug, createdAt: toIso(org.created_at) };
  }
  const red = await knex("org_slug_redirects").where({ slug }).first();
  if (red) {
    return {
      kind: "redirect",
      orgId: red.org_id,
      slug: red.slug,
      createdAt: toIso(red.created_at),
      expiresAt: toIso(red.expires_at),
    };
  }
  return null;
}

// The equivalent of dynamo's single ORGS collection query — every org as a domain object; tombstone and archived filters belong to the service.
async function listOrgs() {
  const rows = await knex("orgs").select("*");
  return rows.map(rowToOrg);
}

// Partial update of the orgs row (updatedAt automatic), returning the updated domain object. An empty patch returns null, as in dynamo's applyUpdate.
async function updateOrgMeta(orgId, patch) {
  const { cols, extra } = splitOrgPatch(patch);
  const hasExtra = Object.keys(extra).length > 0;
  if (!Object.keys(cols).length && !hasExtra) return null;

  cols.updated_at = knex.fn.now();
  const updateObj = hasExtra
    ? { ...cols, data: knex.raw("data || ?::jsonb", [JSON.stringify(extra)]) }
    : cols;

  const [row] = await knex("orgs").where({ id: orgId }).update(updateObj).returning("*");
  return rowToOrg(row || null);
}

// dynamo updated a separate ORGS collection row; with a single PG row metadata is the collection, so this is a no-op.
// The method exists to honour the contract but safely returns void — updateOrgMeta has already applied the change.
async function updateOrgCollection(_orgId, _patch) {
  // intentional no-op (single normalized row)
}

// dynamo's TransactWrite (old slug → redirect, create the new SLUG#, update the metadata and collection) becomes a PG transaction.
// The old slug is written to org_slug_redirects with an expiresAt and orgs.slug becomes the new one. A UNIQUE collision on the new slug throws.
async function changeSlug({ orgId, oldSlug, newSlug, now: ts = now(), expiresAt }) {
  await knex.transaction(async (trx) => {
    await trx("org_slug_redirects")
      .insert({ slug: oldSlug, org_id: orgId, expires_at: expiresAt ?? null, created_at: ts })
      .onConflict("slug")
      .merge({ org_id: orgId, expires_at: expiresAt ?? null });
    await trx("orgs").where({ id: orgId }).update({ slug: newSlug, updated_at: ts });
  });
}

// Gives back every slug the org holds (the active one and its redirects) while the row stays, for a
// deleted org. orgs.slug is NOT NULL UNIQUE, so the row takes a placeholder no slug can equal ("~" is
// not a slug character) and the old one is kept in data.releasedSlug. Safe to repeat.
async function releaseSlugs(orgId) {
  await knex.transaction(async (trx) => {
    const row = await trx("orgs").where({ id: orgId }).first();
    if (!row) return;
    await trx("org_slug_redirects").where({ org_id: orgId }).delete();
    if (String(row.slug).startsWith("~")) return;
    await trx("orgs").where({ id: orgId }).update({
      slug: `~${orgId}`,
      data: knex.raw("data || ?::jsonb", [JSON.stringify({ releasedSlug: row.slug })]),
      updated_at: knex.fn.now(),
    });
  });
}

// DELETEs the orgs row; FK ON DELETE CASCADE clears redirects, teams and projects, so the database owns the multi-table cascade.
async function deleteOrgRecord(orgId) {
  await knex("orgs").where({ id: orgId }).delete();
}

// ── Org-scoped bulk operations (backup, count, destroy) ────────────────────
// The equivalent of dynamo's `ORG#<orgId>#` prefix Scan. PG queries and deletes through each domain table's org_id column.
// The org-scoped tables carrying an org_id column, listed child-to-parent so a purge can DELETE them in that order.
const ORG_SCOPED_TABLES = [
  "widget_pages",
  "widget_integrations",
  "git_refs",
  "git_integrations",
  "itk_import_chunks",
  "itk_import_locks",
  "itk_imports",
  "plugin_drafts",
  "plugins",
  "agent_job_cooldowns",
  "agent_job_locks",
  "agent_jobs",
  "trigger_deliveries",
  "triggers",
  "issue_assignees",
  "issue_links",
  "suggestions",
  "mentions",
  "activity",
  "notifications",
  "saved_views",
  "webhooks",
  "config_status_options",
  "config_type_options",
  "custom_field_defs",
  "releases",
  "issues",
  "projects",
  "teams",
  "org_slug_redirects",
];

// For backups: gathers the rows with org_id=$1 per table and returns them in the same shape as the dynamo snapshot ({ table: rows[] }).
// The orgs row itself is included for backup fidelity even though deleteOrgRecord removes it. Rows stay raw (snake_case columns, Date values) and serialize to JSON fine.
async function snapshotOrgScoped(orgId) {
  const byTable = {};
  for (const table of ORG_SCOPED_TABLES) {
    byTable[table] = await knex(table).where({ org_id: orgId });
  }
  byTable.orgs = await knex("orgs").where({ id: orgId });
  return byTable;
}

// Count: the org's notifications, equivalent to dynamo's countOrgScoped.
async function countOrgScoped(orgId) {
  const [{ count }] = await knex("notifications").where({ org_id: orgId }).count("* as count");
  return { notifications: Number(count) };
}

// Destroy: explicit DELETEs over the org-scoped tables child-to-parent, which is deterministic, all inside one transaction.
// The orgs row itself is deleted by deleteOrgRecord — FK ON DELETE CASCADE would handle it too, but deleting explicitly keeps the order deterministic.
// Returns a per-table map of deleted row counts.
async function purgeOrgScoped(orgId) {
  const deleted = {};
  await knex.transaction(async (trx) => {
    for (const table of ORG_SCOPED_TABLES) {
      deleted[table] = await trx(table).where({ org_id: orgId }).delete();
    }
  });
  return deleted;
}

// ── Team mapping ───────────────────────────────────────────────────────────
// First-class columns: id, org_id, name. The rest (color and so on) live in data. A NULL org_id means global (legacy).
const TEAM_IMMUTABLE = new Set(["id", "createdAt", "updatedAt"]);

function rowToTeam(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.id,
    orgId: row.org_id ?? "",
    name: row.name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function splitTeam(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain || {})) {
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v || null; // "" or null → global
    else if (k === "name") cols.name = v;
    else if (k === "createdAt") cols.created_at = v;
    else if (k === "updatedAt") {
      /* managed by the database */
    } else extra[k] = v;
  }
  return { cols, extra };
}

// ── Teams ───────────────────────────────────────────────────────────────────────

// team: the domain object, id included. The dual-write becomes a single-row INSERT, and the domain object is returned.
async function createTeam(team) {
  const { cols, extra } = splitTeam(team);
  const [row] = await knex("teams")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return rowToTeam(row);
}

async function getTeam(id) {
  if (!id) return null;
  const row = await knex("teams").where({ id }).first();
  return rowToTeam(row || null);
}

// As in dynamo: with orgId, that org's teams plus global ones (org_id NULL); without it, everything.
async function getTeams(orgId) {
  let q = knex("teams").select("*");
  // With an orgId context, only that org's teams. Legacy global teams with a NULL org_id are not exposed to
  // every org — a backfill must assign them an org_id before they appear in one.
  if (orgId) q = q.where("org_id", orgId);
  const rows = await q;
  return rows.map(rowToTeam);
}

// Teams belonging directly to this org, excluding global ones. Used by the org-delete cascade.
async function getTeamsByOrgId(orgId) {
  const rows = await knex("teams").where({ org_id: orgId });
  return rows.map(rowToTeam);
}

async function updateTeam(id, patch) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (TEAM_IMMUTABLE.has(k)) continue;
    if (k === "orgId") cols.org_id = v || null;
    else if (k === "name") cols.name = v;
    else extra[k] = v;
  }
  const hasExtra = Object.keys(extra).length > 0;
  cols.updated_at = knex.fn.now();
  const updateObj = hasExtra
    ? { ...cols, data: knex.raw("data || ?::jsonb", [JSON.stringify(extra)]) }
    : cols;
  const [row] = await knex("teams").where({ id }).update(updateObj).returning("*");
  return rowToTeam(row || null);
}

async function deleteTeam(id) {
  // projects.team_id is detached automatically by FK ON DELETE SET NULL.
  await knex("teams").where({ id }).delete();
}

// ── Project mapping ────────────────────────────────────────────────────────
// First-class columns: id, org_id (= orgIds[0], the cascade anchor), team_id, prefix. name, color and the rest live in data.
// The orgIds array does not fold into a single org_id column, so it is preserved in full in the data jsonb to keep the visibility filter correct.
const PROJECT_IMMUTABLE = new Set(["id", "createdAt", "updatedAt"]);

function rowToProject(row) {
  if (!row) return null;
  const data = row.data || {};
  const orgIds = Array.isArray(data.orgIds) ? data.orgIds : row.org_id ? [row.org_id] : [];
  const out = {
    ...data,
    id: row.id,
    orgIds,
    teamId: row.team_id ?? "",
    prefix: row.prefix,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
  return out;
}

function splitProject(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain || {})) {
    if (k === "id") cols.id = v;
    else if (k === "orgIds") {
      cols.org_id = Array.isArray(v) && v.length ? v[0] : null;
      extra.orgIds = Array.isArray(v) ? v : []; // keep the whole array
    } else if (k === "teamId") cols.team_id = v || null;
    else if (k === "prefix") cols.prefix = v;
    else if (k === "createdAt") cols.created_at = v;
    else if (k === "updatedAt") {
      /* managed by the database */
    } else extra[k] = v;
  }
  return { cols, extra };
}

// ── Projects ───────────────────────────────────────────────────────────────────

// project: the domain object including id and orgIds, whose derivation belongs to the service's resolveProjectOrgIds. The dual-write becomes a single-row INSERT.
async function createProject(project) {
  const { cols, extra } = splitProject(project);
  const [row] = await knex("projects")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return rowToProject(row);
}

async function getProject(id) {
  if (!id) return null;
  const row = await knex("projects").where({ id }).first();
  return rowToProject(row || null);
}

// As in dynamo: with orgId, an org-visibility filter applies (member plus legacy/global). Archive and permission checks belong to the service.
async function getProjects(orgId) {
  const rows = await knex("projects").select("*");
  const all = rows.map(rowToProject);
  if (!orgId) return all;
  return all.filter(
    (p) => !Array.isArray(p.orgIds) || p.orgIds.length === 0 || p.orgIds.includes(orgId)
  );
}

// Projects carrying this orgId in orgIds directly, excluding legacy ones. Used by the org-delete cascade.
async function getProjectsByOrgId(orgId) {
  const rows = await knex("projects").select("*");
  return rows
    .map(rowToProject)
    .filter((p) => Array.isArray(p.orgIds) && p.orgIds.includes(orgId));
}

async function updateProject(id, patch) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (PROJECT_IMMUTABLE.has(k)) continue;
    if (k === "orgIds") {
      cols.org_id = Array.isArray(v) && v.length ? v[0] : null;
      extra.orgIds = Array.isArray(v) ? v : [];
    } else if (k === "teamId") cols.team_id = v || null;
    else if (k === "prefix") cols.prefix = v;
    else extra[k] = v;
  }
  const hasExtra = Object.keys(extra).length > 0;
  cols.updated_at = knex.fn.now();
  const updateObj = hasExtra
    ? { ...cols, data: knex.raw("data || ?::jsonb", [JSON.stringify(extra)]) }
    : cols;
  const [row] = await knex("projects").where({ id }).update(updateObj).returning("*");
  return rowToProject(row || null);
}

async function deleteProject(id) {
  await knex("projects").where({ id }).delete();
}

module.exports = {
  // Org
  createOrg,
  getOrg,
  getOrgBySlug,
  listOrgs,
  updateOrgMeta,
  updateOrgCollection,
  changeSlug,
  releaseSlugs,
  deleteOrgRecord,
  // org-scoped bulk operations (cascade / backup / count)
  snapshotOrgScoped,
  countOrgScoped,
  purgeOrgScoped,
  // Teams
  createTeam,
  getTeam,
  getTeams,
  getTeamsByOrgId,
  updateTeam,
  deleteTeam,
  // Projects
  createProject,
  getProject,
  getProjects,
  getProjectsByOrgId,
  updateProject,
  deleteProject,
};
