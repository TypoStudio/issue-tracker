// IST-60 — org plugins (install records).
// Per-issue plugin data needs no column: issues keep non-column fields in `data` jsonb,
// so `pluginData` lands there like any other domain field.
exports.up = async function up(knex) {
  await knex.schema.createTable("plugins", (t) => {
    t.text("org_id").notNullable();
    t.text("id").notNullable();
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(["org_id", "id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("plugins");
};
