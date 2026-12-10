// itk_imports — the postgres side of dynamo's ORG#<orgId>#ITKIMPORT items (IST-89-1). One row per
// `.itk` import: the status makes its token single-use, and the prepared rows past expires_at are
// the uploads nobody committed.
exports.up = async function up(knex) {
  await knex.schema.createTable("itk_imports", (t) => {
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("import_id").notNullable();
    t.text("project_id").notNullable();
    t.text("user_id").notNullable();
    t.text("status").notNullable();
    t.jsonb("inline_keys").notNullable().defaultTo("[]");
    t.jsonb("issue_ids").notNullable().defaultTo("[]");
    t.timestamp("expires_at", { useTz: true }).notNullable();
    t.timestamp("created_at", { useTz: true }).notNullable();
    t.timestamp("updated_at", { useTz: true }).notNullable();
    t.primary(["org_id", "import_id"]);
    t.index(["org_id", "status", "expires_at"], "itk_imports_expired_idx");
  });

  // Held only for the length of a commit: what stops a second import afterwards is the issue itself.
  await knex.schema.createTable("itk_import_locks", (t) => {
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("project_id").notNullable();
    t.text("export_id").notNullable();
    t.text("import_id").notNullable();
    t.timestamp("locked_until", { useTz: true }).notNullable();
    t.primary(["org_id", "project_id", "export_id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("itk_import_locks");
  await knex.schema.dropTableIfExists("itk_imports");
};
