// IST-60 — plugin drafts an agent builds through MCP save_plugin_draft. A draft is inert (nobody can
// run it); an org admin previews it and installs it from the plugin screen.
exports.up = async function up(knex) {
  await knex.schema.createTable("plugin_drafts", (t) => {
    t.text("org_id").notNullable();
    t.text("id").notNullable();
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(["org_id", "id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("plugin_drafts");
};
