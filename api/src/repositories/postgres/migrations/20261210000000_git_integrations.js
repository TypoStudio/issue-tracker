// Git integration — issue refs (PR / commit / branch) and org-level integrations.
// Every table carries a NOT NULL org_id so the org hard-delete purge can sweep it.
exports.up = async function up(knex) {
  await knex.schema.createTable("git_integrations", (t) => {
    t.text("org_id").notNullable();
    t.text("id").notNullable();
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(["org_id", "id"]);
    // Webhooks arrive with only an integration id, so the reverse lookup needs its own index (the former GSI1).
    t.index(["id"], "git_integrations_id_idx");
  });

  await knex.schema.createTable("git_refs", (t) => {
    t.text("org_id").notNullable();
    t.text("project_id").notNullable();
    t.text("issue_id").notNullable();
    t.text("id").notNullable();
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    // The primary key also serves the (org_id, project_id, issue_id) listing.
    t.primary(["org_id", "project_id", "issue_id", "id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("git_refs");
  await knex.schema.dropTableIfExists("git_integrations");
};
