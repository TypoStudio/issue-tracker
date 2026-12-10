// CRM taxonomies — the same scheme as config_status_options (org_id FK with cascade).
// The whole definition (label/levels/items) lives in the data jsonb. Org-scoped only, with no
// global fallback.
exports.up = async function up(knex) {
  await knex.schema.createTable("config_taxonomies", (t) => {
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("key").notNullable();
    t.jsonb("data").notNullable().defaultTo("{}"); // label/levels/items
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
  });
  await knex.raw(
    "CREATE UNIQUE INDEX config_taxonomies_org_key_unique ON config_taxonomies (org_id, key)"
  );
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("config_taxonomies");
};
