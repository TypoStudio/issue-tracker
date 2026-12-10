// Site widget: integrations (public key -> org/project) and the page index (issue pointers).
// Every table carries org_id so the org hard-delete purge can sweep it.
exports.up = async function up(knex) {
  await knex.schema.createTable("widget_integrations", (t) => {
    t.text("org_id").notNullable();
    t.text("id").notNullable();
    t.text("key").notNullable();
    t.text("project_id").notNullable();
    t.integer("issue_count").notNullable().defaultTo(0);
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(["org_id", "id"]);
    // A widget request carries only the public key, so lookups by key must be unique and fast.
    t.unique(["key"], { indexName: "widget_integrations_key_uq" });
  });

  await knex.schema.createTable("widget_pages", (t) => {
    t.text("org_id").notNullable();
    t.text("integration_id").notNullable();
    t.text("page_key").notNullable();
    t.text("issue_id").notNullable();
    t.text("project_id");
    t.text("reporter_id");
    t.text("page_url");
    t.text("host_origin");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(["org_id", "integration_id", "page_key", "issue_id"]);
    t.index(["org_id", "integration_id", "issue_id"], "widget_pages_issue_idx");
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("widget_pages");
  await knex.schema.dropTableIfExists("widget_integrations");
};
