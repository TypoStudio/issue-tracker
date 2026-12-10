// config_resolution_options — resolution (해결상태) options, org-scoped on the same scheme as
// config_status_options / config_type_options. A NULL org_id row is the legacy global fallback.
//
// The resolution answers "how did this end" (fixed / duplicate / cannot reproduce / …), a separate
// axis from status, which answers "where is this in the workflow".

exports.up = async function up(knex) {
  await knex.schema.createTable("config_resolution_options", (t) => {
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE");
    t.text("key").notNullable();
    t.text("label");
    t.text("color");
    t.integer("order");
    t.jsonb("data").notNullable().defaultTo("{}");
  });
  await knex.raw(
    "CREATE UNIQUE INDEX config_resolution_org_key_unique ON config_resolution_options (COALESCE(org_id, '__global__'), key)"
  );
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("config_resolution_options");
};
