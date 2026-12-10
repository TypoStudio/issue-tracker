// Project-sized `.itk` imports (IST-89-2) run in chunks over many requests, so the import row tracks
// progress, and each chunk records which issues it created: that is what proves an imported file
// belongs to an issue, since a row cannot list a whole project's issues.
exports.up = async function up(knex) {
  await knex.schema.alterTable("itk_imports", (t) => {
    t.text("kind").notNullable().defaultTo("issue");
    t.text("export_id");
    t.integer("next_seq").notNullable().defaultTo(0);
    t.integer("total_seq").notNullable().defaultTo(0);
    t.integer("attempt").notNullable().defaultTo(0);
    t.integer("comment_count").notNullable().defaultTo(0);
    t.integer("version_count").notNullable().defaultTo(0);
    t.bigInteger("bytes_reserved").notNullable().defaultTo(0);
    t.timestamp("lease_until", { useTz: true });
    t.boolean("created_project").notNullable().defaultTo(false);
    t.jsonb("abort_state");
  });
  await knex.schema.createTable("itk_import_chunks", (t) => {
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("import_id").notNullable();
    t.integer("seq").notNullable();
    t.jsonb("issue_ids").notNullable().defaultTo("[]");
    t.jsonb("issue_refs").notNullable().defaultTo("{}");
    t.jsonb("prepared_keys").notNullable().defaultTo("[]");
    t.primary(["org_id", "import_id", "seq"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("itk_import_chunks");
  await knex.schema.alterTable("itk_imports", (t) => {
    for (const c of ["kind", "export_id", "next_seq", "total_seq", "attempt", "comment_count", "version_count", "bytes_reserved", "lease_until", "created_project", "abort_state"]) t.dropColumn(c);
  });
};
