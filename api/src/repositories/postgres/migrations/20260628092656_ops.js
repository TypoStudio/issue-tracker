// Phase 2 — PostgreSQL schema (ops): releases, webhooks, triggers, trigger_deliveries and more.
// config(status·type·customfield) / notifications / activity / saved_views.
// It also adds the issues.release_id FK, which is only possible once releases exists.
//
// Legacy global fallback (design §3): org_id is nullable on config and notifications, and a NULL row is the global one.
// TTL (design §3): trigger_deliveries.expires_at, swept by a cron DELETE WHERE expires_at < now().

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  // releases — dependent on a project.
  await knex.schema.createTable("releases", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable().references("id").inTable("projects").onDelete("CASCADE");
    t.text("name");
    t.text("status");
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["project_id"], "releases_project_idx"); // listByProject
  });

  // issues.release_id → releases FK, so deleting a release nulls the issue's release_id. Indexed for the releaseId filter.
  await knex.schema.alterTable("issues", (t) => {
    t.foreign("release_id", "issues_release_fk").references("id").inTable("releases").onDelete("SET NULL");
    t.index(["release_id"], "issues_release_idx");
  });

  // webhooks — dependent on a project; formerly WEBHOOK# in the ISSUES table.
  await knex.schema.createTable("webhooks", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable().references("id").inTable("projects").onDelete("CASCADE");
    t.jsonb("data").notNullable().defaultTo("{}"); // url, events, secret, active and so on
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["project_id"], "webhooks_project_idx");
  });

  // triggers — global, multi-project triggers, dependent on an org.
  await knex.schema.createTable("triggers", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("created_by");
    t.timestamp("last_delivery_at", { useTz: true }); // touch
    t.text("last_status");
    t.text("last_error");
    t.jsonb("data").notNullable().defaultTo("{}"); // filters, actions, name, enabled and so on
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["org_id"], "triggers_org_idx"); // list(orgId)
  });

  // trigger_deliveries — the delivery log, with a TTL in expires_at swept by cron. Dependent on a trigger.
  await knex.schema.createTable("trigger_deliveries", (t) => {
    t.text("id").notNullable(); // deliveryId
    t.text("trigger_id").notNullable().references("id").inTable("triggers").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.timestamp("ts", { useTz: true }); // fire time, sorted newest first
    t.text("status");
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("expires_at", { useTz: true }); // the former 7-day TTL
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.primary(["trigger_id", "id"]);
    t.index(["trigger_id", "ts"], "trigger_deliveries_trigger_ts_idx"); // listDeliveries, newest first
    t.index(["expires_at"], "trigger_deliveries_expires_idx"); // the cron sweep
  });

  // config_status_options — status options. A NULL org_id is the legacy global row. (org_id, key) is unique, and the constraint holds with NULL included.
  await knex.schema.createTable("config_status_options", (t) => {
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE"); // nullable means global
    t.text("key").notNullable();
    t.text("label");
    t.text("color");
    t.integer("order");
    t.text("category");
    t.jsonb("data").notNullable().defaultTo("{}");
  });
  await knex.raw(
    "CREATE UNIQUE INDEX config_status_org_key_unique ON config_status_options (COALESCE(org_id, '__global__'), key)"
  );

  // config_type_options — issue type options, on the same scheme.
  await knex.schema.createTable("config_type_options", (t) => {
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE");
    t.text("key").notNullable();
    t.text("label");
    t.text("color");
    t.integer("order");
    t.jsonb("data").notNullable().defaultTo("{}");
  });
  await knex.raw(
    "CREATE UNIQUE INDEX config_type_org_key_unique ON config_type_options (COALESCE(org_id, '__global__'), key)"
  );

  // custom_field_defs — custom field definitions, with the same global fallback. The whole definition lives in the data jsonb.
  await knex.schema.createTable("custom_field_defs", (t) => {
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE");
    t.text("key").notNullable();
    t.jsonb("data").notNullable().defaultTo("{}"); // the definition: label, type, options, required and so on
  });
  await knex.raw(
    "CREATE UNIQUE INDEX custom_field_org_key_unique ON custom_field_defs (COALESCE(org_id, '__global__'), key)"
  );

  // notifications — per-user notifications. A NULL org_id is the legacy global row. Queried newest first.
  await knex.schema.createTable("notifications", (t) => {
    t.text("id").primary();
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE"); // nullable is the global fallback
    t.text("recipient_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    t.boolean("read").notNullable().defaultTo(false);
    t.jsonb("data").notNullable().defaultTo("{}"); // message, type, link, actor, issueCode and so on
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    // (org_id, recipient_id, created_at desc) for the newest-first list, plus a partial index on unread.
    t.index(["org_id", "recipient_id", "created_at"], "notifications_recipient_idx");
  });
  await knex.raw(
    "CREATE INDEX notifications_unread_idx ON notifications (org_id, recipient_id) WHERE read = false"
  );

  // activity — the issue change history (event sourcing). It survives issue deletion, so issue_id carries no FK.
  await knex.schema.createTable("activity", (t) => {
    t.text("id").primary(); // eventId
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable().references("id").inTable("projects").onDelete("CASCADE");
    t.text("issue_id"); // no FK, so the history survives the issue being deleted (event sourcing)
    t.timestamp("event_ts", { useTz: true }); // formerly the EVENT#<isoTs> sort key
    t.text("type");
    t.jsonb("payload").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["project_id", "event_ts"], "activity_project_ts_idx"); // listByProject, newest first
    t.index(["project_id", "issue_id", "event_ts"], "activity_issue_ts_idx"); // listByIssue
  });

  // saved_views — per-user saved views, scoped to an org.
  await knex.schema.createTable("saved_views", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("owner_user_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    t.text("owner_team_id");
    t.text("scope"); // private/team/global
    t.text("type");
    t.text("name");
    t.boolean("pinned");
    t.jsonb("query").notNullable().defaultTo("{}"); // the filter definition
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["org_id", "owner_user_id"], "saved_views_owner_idx"); // listByUser
    t.index(["org_id", "scope"], "saved_views_org_scope_idx"); // listSharedByOrg
  });
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("saved_views");
  await knex.schema.dropTableIfExists("activity");
  await knex.schema.dropTableIfExists("notifications");
  await knex.schema.dropTableIfExists("custom_field_defs");
  await knex.schema.dropTableIfExists("config_type_options");
  await knex.schema.dropTableIfExists("config_status_options");
  await knex.schema.dropTableIfExists("trigger_deliveries");
  await knex.schema.dropTableIfExists("triggers");
  await knex.schema.dropTableIfExists("webhooks");
  // Drop the issues.release_id FK and index first, then releases.
  await knex.schema.alterTable("issues", (t) => {
    t.dropForeign("release_id", "issues_release_fk");
    t.dropIndex(["release_id"], "issues_release_idx");
  });
  await knex.schema.dropTableIfExists("releases");
};
