// configRepo (PostgreSQL implementation) — data access for the three config tables only.
//   status options     → config_status_options
//   type options       → config_type_options
//   resolution options → config_resolution_options
//   custom fields      → custom_field_defs
//
// Global fallback (the legacy CONFIG): a NULL org_id row is the global one, mirroring how dynamo uses
//   PK=ORG#<orgId>#CONFIG for a truthy orgId and PK=CONFIG for a falsy one.
//   Uniqueness and lookups go through UNIQUE(COALESCE(org_id,'__global__'), key).
//
// Interface contract, as in dynamo: the org_id column is never exposed.
// Inputs are domain objects, and outputs are domain objects with org_id stripped.
// Deciding between global and org scope is the service's job; the repo just derives the key from the orgId it is given, null included.

"use strict";

const knex = require("./pool");

// The promoted first-class domain keys. These are stored in dedicated columns rather than the data jsonb.
const STATUS_COLS = ["key", "label", "color", "order", "category"];
const TYPE_COLS = ["key", "label", "color", "order"];

// Rebuilt on read: spread the data jsonb, then overwrite with the dedicated columns.
// A NULL dedicated column omits the key entirely, matching dynamo not writing that attribute at all.
function readStatus(row) {
  const out = { ...(row.data || {}), key: row.key, label: row.label, color: row.color };
  if (row.order !== null && row.order !== undefined) out.order = row.order;
  if (row.category !== null && row.category !== undefined) out.category = row.category;
  return out;
}

function readType(row) {
  const out = { ...(row.data || {}), key: row.key, label: row.label, color: row.color };
  if (row.order !== null && row.order !== undefined) out.order = row.order;
  return out;
}

function readCustomField(row) {
  // The whole definition lives in the data jsonb; the key column restores it key-first, as dynamo does.
  return { key: row.key, ...(row.data || {}) };
}

// ─── Status Options ───────────────────────────────────────────────────────────

async function listStatuses(orgId) {
  // dynamo returns SK=STATUS#<key> in ascending order, which is ascending by key — the same ordering is used here.
  const { rows } = await knex.raw(
    `SELECT * FROM config_status_options
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
     ORDER BY key ASC`,
    [orgId || null]
  );
  return rows.map(readStatus);
}

// statusObj: { key, label, color, order?, category?, pausesSla? }
async function putStatus(orgId, statusObj) {
  const { key, label, color, order, category, pausesSla } = statusObj;
  // pausesSla has no column of its own — like dynamo's extra attribute it rides in the data jsonb,
  // which readStatus spreads back out.
  const data = pausesSla === undefined ? {} : { pausesSla };
  // Upsert with dynamo's put semantics, overwriting what exists. Nothing survives outside the dedicated columns, which dynamo also drops.
  await knex.raw(
    `INSERT INTO config_status_options (org_id, key, label, color, "order", category, data)
     VALUES (?::text, ?, ?, ?, ?, ?, ?::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'), key)
     DO UPDATE SET label = EXCLUDED.label, color = EXCLUDED.color,
                   "order" = EXCLUDED."order", category = EXCLUDED.category, data = EXCLUDED.data`,
    [orgId || null, key, label ?? null, color ?? null, order ?? null, category ?? null, JSON.stringify(data)]
  );
  // dynamo returns strip(item) = { key, label, color, [order], [category], [pausesSla] }.
  const out = { key, label, color };
  if (order !== undefined) out.order = order;
  if (category !== undefined) out.category = category;
  if (pausesSla !== undefined) out.pausesSla = pausesSla;
  return out;
}

async function deleteStatus(orgId, key) {
  await knex.raw(
    `DELETE FROM config_status_options
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__') AND key = ?`,
    [orgId || null, key]
  );
}

// ─── Type Options ─────────────────────────────────────────────────────────────

async function listTypes(orgId) {
  const { rows } = await knex.raw(
    `SELECT * FROM config_type_options
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
     ORDER BY key ASC`,
    [orgId || null]
  );
  return rows.map(readType);
}

// typeObj: { key, label, color, order? }
async function putType(orgId, typeObj) {
  const { key, label, color, order } = typeObj;
  await knex.raw(
    `INSERT INTO config_type_options (org_id, key, label, color, "order", data)
     VALUES (?::text, ?, ?, ?, ?, '{}'::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'), key)
     DO UPDATE SET label = EXCLUDED.label, color = EXCLUDED.color,
                   "order" = EXCLUDED."order", data = EXCLUDED.data`,
    [orgId || null, key, label ?? null, color ?? null, order ?? null]
  );
  const out = { key, label, color };
  if (order !== undefined) out.order = order;
  return out;
}

async function deleteType(orgId, key) {
  await knex.raw(
    `DELETE FROM config_type_options
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__') AND key = ?`,
    [orgId || null, key]
  );
}

// ─── Resolution Options ───────────────────────────────────────────────────────
// Same shape as type options: { key, label, color, order? }.

async function listResolutions(orgId) {
  const { rows } = await knex.raw(
    `SELECT * FROM config_resolution_options
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
     ORDER BY key ASC`,
    [orgId || null]
  );
  return rows.map(readType);
}

// resolutionObj: { key, label, color, order? }
async function putResolution(orgId, resolutionObj) {
  const { key, label, color, order } = resolutionObj;
  await knex.raw(
    `INSERT INTO config_resolution_options (org_id, key, label, color, "order", data)
     VALUES (?::text, ?, ?, ?, ?, '{}'::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'), key)
     DO UPDATE SET label = EXCLUDED.label, color = EXCLUDED.color,
                   "order" = EXCLUDED."order", data = EXCLUDED.data`,
    [orgId || null, key, label ?? null, color ?? null, order ?? null]
  );
  const out = { key, label, color };
  if (order !== undefined) out.order = order;
  return out;
}

async function deleteResolution(orgId, key) {
  await knex.raw(
    `DELETE FROM config_resolution_options
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__') AND key = ?`,
    [orgId || null, key]
  );
}

// ─── Custom Fields ────────────────────────────────────────────────────────────

async function getCustomField(orgId, key) {
  const { rows } = await knex.raw(
    `SELECT * FROM custom_field_defs
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__') AND key = ?`,
    [orgId || null, key]
  );
  return rows[0] ? readCustomField(rows[0]) : null;
}

async function listCustomFields(orgId) {
  const { rows } = await knex.raw(
    `SELECT * FROM custom_field_defs
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
     ORDER BY key ASC`,
    [orgId || null]
  );
  return rows.map(readCustomField);
}

// domainItem: the whole definition. Only key is promoted to a column; the rest goes to the data jsonb.
async function putCustomField(orgId, domainItem) {
  const { key, ...rest } = domainItem;
  await knex.raw(
    `INSERT INTO custom_field_defs (org_id, key, data)
     VALUES (?::text, ?, ?::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'), key)
     DO UPDATE SET data = EXCLUDED.data`,
    [orgId || null, key, JSON.stringify(rest)]
  );
  // dynamo returns strip(item) = the domainItem verbatim, key-first. Rebuilt identically here.
  return { key, ...rest };
}

async function deleteCustomField(orgId, key) {
  await knex.raw(
    `DELETE FROM custom_field_defs
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__') AND key = ?`,
    [orgId || null, key]
  );
}

// ─── Email Templates ────────────────────────────────────────────────────────
// Two kinds of row share the email_templates table, mirroring dynamo's two SKs in one partition:
//   lang IS NOT NULL → a body row (subject/html/text)
//   lang IS NULL     → the send on/off row (enabled, language-independent)
// The global fallback keys off COALESCE(org_id,'__global__'), exactly as in dynamo.

// Rebuilt on read: spread the data jsonb (updatedAt and so on), then overwrite with the dedicated columns.
function readEmailTemplate(row) {
  return {
    ...(row.data || {}),
    templateKey: row.template_key,
    lang: row.lang,
    subject: row.subject ?? "",
    html: row.html ?? "",
    text: row.text ?? "",
  };
}

async function getEmailTemplateEnabled(orgId, key) {
  const { rows } = await knex.raw(
    `SELECT template_key, enabled, data FROM email_templates
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
       AND template_key = ? AND lang IS NULL`,
    [orgId || null, key]
  );
  if (!rows[0]) return null;
  return { ...(rows[0].data || {}), templateKey: rows[0].template_key, enabled: rows[0].enabled !== false };
}

async function setEmailTemplateEnabled(orgId, key, enabled) {
  const updatedAt = new Date().toISOString();
  await knex.raw(
    `INSERT INTO email_templates (org_id, template_key, lang, enabled, data)
     VALUES (?::text, ?, NULL, ?, ?::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'), template_key, COALESCE(lang, '__settings__'))
     DO UPDATE SET enabled = EXCLUDED.enabled, data = EXCLUDED.data`,
    [orgId || null, key, enabled !== false, JSON.stringify({ updatedAt })]
  );
  return { templateKey: key, enabled: enabled !== false, updatedAt };
}

async function getEmailTemplate(orgId, key, lang) {
  const { rows } = await knex.raw(
    `SELECT * FROM email_templates
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
       AND template_key = ? AND lang = ?`,
    [orgId || null, key, lang]
  );
  return rows[0] ? readEmailTemplate(rows[0]) : null;
}

async function listEmailTemplates(orgId) {
  const { rows } = await knex.raw(
    `SELECT * FROM email_templates
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
       AND lang IS NOT NULL
     ORDER BY template_key ASC, lang ASC`,
    [orgId || null]
  );
  return rows.map(readEmailTemplate);
}

// Upserts a body. With overwrite=false it writes only when absent, which makes seeding idempotent.
// Returns the domain object when written, or null when skipped because it already existed. updatedAt is filled in by the repo.
async function putEmailTemplate(orgId, key, lang, fields, { overwrite = true } = {}) {
  const { subject, html, text } = fields || {};
  const updatedAt = new Date().toISOString();
  const conflict = overwrite
    ? `DO UPDATE SET subject = EXCLUDED.subject, html = EXCLUDED.html,
                     "text" = EXCLUDED."text", data = EXCLUDED.data`
    : "DO NOTHING";
  const { rowCount } = await knex.raw(
    `INSERT INTO email_templates (org_id, template_key, lang, subject, html, "text", data)
     VALUES (?::text, ?, ?, ?, ?, ?, ?::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'), template_key, COALESCE(lang, '__settings__'))
     ${conflict}`,
    [orgId || null, key, lang, subject ?? "", html ?? "", text ?? "", JSON.stringify({ updatedAt })]
  );
  if (!overwrite && rowCount === 0) return null;
  return { templateKey: key, lang, subject: subject ?? "", html: html ?? "", text: text ?? "", updatedAt };
}

async function deleteEmailTemplate(orgId, key, lang) {
  await knex.raw(
    `DELETE FROM email_templates
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')
       AND template_key = ? AND lang = ?`,
    [orgId || null, key, lang]
  );
}

// ─── Mail Config ──────────────────────────────────────────────────────────────
// The single mail-delivery setting for the global or org scope. smtp_pass_enc arrives already encrypted by the service.

const MAIL_COLS = ["transport", "smtpHost", "smtpPort", "smtpSecure", "smtpUser", "smtpPassEnc", "mailFrom"];

function readMailConfig(row) {
  return {
    ...(row.data || {}),
    transport: row.transport ?? "",
    smtpHost: row.smtp_host ?? "",
    smtpPort: row.smtp_port ?? null,
    smtpSecure: row.smtp_secure ?? false,
    smtpUser: row.smtp_user ?? "",
    smtpPassEnc: row.smtp_pass_enc ?? null,
    mailFrom: row.mail_from ?? "",
  };
}

async function getMailConfig(orgId) {
  const { rows } = await knex.raw(
    `SELECT * FROM mail_config
     WHERE COALESCE(org_id, '__global__') = COALESCE(?::text, '__global__')`,
    [orgId || null]
  );
  return rows[0] ? readMailConfig(rows[0]) : null;
}

// row: the domain object including smtpPassEnc and updatedAt. Anything outside the dedicated columns, updatedAt included, goes to the data jsonb.
async function putMailConfig(orgId, row) {
  const r = row || {};
  const rest = {};
  for (const [k, v] of Object.entries(r)) {
    if (!MAIL_COLS.includes(k)) rest[k] = v;
  }
  await knex.raw(
    `INSERT INTO mail_config
       (org_id, transport, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, mail_from, data)
     VALUES (?::text, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)
     ON CONFLICT (COALESCE(org_id, '__global__'))
     DO UPDATE SET transport = EXCLUDED.transport, smtp_host = EXCLUDED.smtp_host,
                   smtp_port = EXCLUDED.smtp_port, smtp_secure = EXCLUDED.smtp_secure,
                   smtp_user = EXCLUDED.smtp_user, smtp_pass_enc = EXCLUDED.smtp_pass_enc,
                   mail_from = EXCLUDED.mail_from, data = EXCLUDED.data`,
    [
      orgId || null,
      r.transport ?? "",
      r.smtpHost ?? "",
      r.smtpPort ?? null,
      r.smtpSecure ?? false,
      r.smtpUser ?? "",
      r.smtpPassEnc ?? null,
      r.mailFrom ?? "",
      JSON.stringify(rest),
    ]
  );
  return readMailConfig({
    transport: r.transport ?? "",
    smtp_host: r.smtpHost ?? "",
    smtp_port: r.smtpPort ?? null,
    smtp_secure: r.smtpSecure ?? false,
    smtp_user: r.smtpUser ?? "",
    smtp_pass_enc: r.smtpPassEnc ?? null,
    mail_from: r.mailFrom ?? "",
    data: rest,
  });
}

// ─── Taxonomies (CRM classification) ──────────────────────────────────────────
// config_taxonomies(org_id, key, data jsonb, updated_at). The whole definition — label, levels, items — lives in data.
function readTaxonomy(row) {
  if (!row) return null;
  const ua = row.updated_at;
  return {
    key: row.key,
    ...(row.data || {}),
    updatedAt: ua instanceof Date ? ua.toISOString() : ua || null,
  };
}

async function listTaxonomies(orgId) {
  const { rows } = await knex.raw(
    `SELECT * FROM config_taxonomies WHERE org_id = ?::text ORDER BY key ASC`,
    [orgId || null]
  );
  return rows.map(readTaxonomy);
}

async function getTaxonomy(orgId, key) {
  const { rows } = await knex.raw(
    `SELECT * FROM config_taxonomies WHERE org_id = ?::text AND key = ? LIMIT 1`,
    [orgId || null, key]
  );
  return rows.length ? readTaxonomy(rows[0]) : null;
}

async function putTaxonomy(orgId, item) {
  const { key, ...rest } = item || {};
  await knex.raw(
    `INSERT INTO config_taxonomies (org_id, key, data, updated_at)
     VALUES (?::text, ?, ?::jsonb, now())
     ON CONFLICT (org_id, key)
     DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [orgId || null, key, JSON.stringify(rest)]
  );
  return { key, ...rest };
}

async function deleteTaxonomy(orgId, key) {
  await knex.raw(`DELETE FROM config_taxonomies WHERE org_id = ?::text AND key = ?`, [
    orgId || null,
    key,
  ]);
}

module.exports = {
  // Status Options
  listStatuses,
  putStatus,
  deleteStatus,
  // Taxonomies (CRM)
  listTaxonomies,
  getTaxonomy,
  putTaxonomy,
  deleteTaxonomy,
  // Type Options
  listTypes,
  putType,
  deleteType,
  // Resolution Options
  listResolutions,
  putResolution,
  deleteResolution,
  // Custom Fields
  getCustomField,
  listCustomFields,
  putCustomField,
  deleteCustomField,
  // Email Templates
  getEmailTemplateEnabled,
  setEmailTemplateEnabled,
  getEmailTemplate,
  listEmailTemplates,
  putEmailTemplate,
  deleteEmailTemplate,
  // Mail Config
  getMailConfig,
  putMailConfig,
};
