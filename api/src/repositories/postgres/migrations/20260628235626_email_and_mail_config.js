// Phase 2 addition — email templates (email_templates) + global mail delivery settings
// (mail_config). In both tables org_id is nullable so the legacy global fallback (design §3)
// keeps working — a NULL row is the global one.
//
// email_templates: moves the dynamo layout, which used two kinds of SK inside a single
//   partition (PK=ORG#<orgId>#CONFIG or CONFIG), into one table.
//     - Body (per language) : SK=EMAILTPL#<key>#<lang>  → rows where lang IS NOT NULL
//     - Delivery ON/OFF     : SK=EMAILTPLENABLED#<key>  → rows where lang IS NULL
//                                                         (per template, language-agnostic)
//   So lang is nullable and NULL marks the delivery ON/OFF (settings) row.
//   Uniqueness uses a COALESCE expression index to stay consistent with the global fallback.
// mail_config: one row per org (or global). smtp_pass_enc holds the AES-GCM value encrypted
// by the service.

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  // email_templates — per-language bodies + delivery ON/OFF (lang NULL). org_id NULL = legacy global.
  await knex.schema.createTable("email_templates", (t) => {
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE"); // nullable = global
    t.text("template_key").notNullable();
    t.text("lang"); // NULL = delivery ON/OFF settings row (language-agnostic); otherwise the body row for that language
    t.boolean("enabled"); // only meaningful on lang IS NULL rows. Unset is treated as true by the service
    t.text("subject");
    t.text("html");
    t.text("text"); // plain-text body
    t.jsonb("data").notNullable().defaultTo("{}"); // non-queried metadata such as updatedAt
  });
  await knex.raw(
    "CREATE UNIQUE INDEX email_templates_org_key_lang_unique " +
      "ON email_templates (COALESCE(org_id, '__global__'), template_key, COALESCE(lang, '__settings__'))"
  );

  // mail_config — a single mail delivery setting per org (or globally). org_id NULL = global
  // (the service currently only uses the global row).
  await knex.schema.createTable("mail_config", (t) => {
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE"); // nullable = global
    t.text("transport"); // 'ses' | 'smtp' | ''
    t.text("smtp_host");
    t.integer("smtp_port");
    t.boolean("smtp_secure");
    t.text("smtp_user");
    t.text("smtp_pass_enc"); // base64 encrypted by the service (never store plaintext)
    t.text("mail_from");
    t.jsonb("data").notNullable().defaultTo("{}"); // updatedAt and similar
  });
  await knex.raw(
    "CREATE UNIQUE INDEX mail_config_org_unique ON mail_config (COALESCE(org_id, '__global__'))"
  );
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("mail_config");
  await knex.schema.dropTableIfExists("email_templates");
};
