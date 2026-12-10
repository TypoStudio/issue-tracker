// Documents + version snapshots.
// documents → orgs FK ON DELETE CASCADE (org hard-delete cleans every doc),
// document_versions → documents FK ON DELETE CASCADE (doc delete cleans its history).
// data.links (jsonb string array) is the forward doc→doc link index; a GIN index
// backs the containment query in documentRepo.listBacklinks.
exports.up = async function up(knex) {
  await knex.schema.createTable("documents", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.text("space_id").notNullable(); // 'org' or a projectId
    t.text("parent_id"); // page tree (null = root)
    t.text("title").notNullable();
    t.text("body_html");
    t.text("visibility").notNullable().defaultTo("org"); // org | team | private
    t.jsonb("data").notNullable().defaultTo("{}"); // bodyFormat/order/teamId/links/createdBy etc.
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["org_id", "space_id"], "documents_org_space_idx");
  });
  await knex.raw(
    "CREATE INDEX documents_links_gin_idx ON documents USING GIN ((data->'links'))"
  );

  await knex.schema.createTable("document_versions", (t) => {
    t.text("doc_id").notNullable().references("id").inTable("documents").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.text("space_id").notNullable();
    t.text("ts").notNullable(); // ISO timestamp of the snapshot
    t.text("title");
    t.text("body_html");
    t.jsonb("data").notNullable().defaultTo("{}"); // bodyFormat/updatedBy/updatedByName
    t.primary(["doc_id", "ts"]);
  });

  // doc comments — plain text body, chronological by ts.
  await knex.schema.createTable("document_comments", (t) => {
    t.text("id").primary();
    t.text("doc_id").notNullable().references("id").inTable("documents").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.text("space_id").notNullable();
    t.text("ts").notNullable(); // ISO timestamp
    t.text("author_id");
    t.text("author_name");
    t.text("body").notNullable();
    t.jsonb("attachments"); // [{ id, fileName, fileSize, contentType, s3Key, ... }] (null = none)
    t.text("updated_at"); // ISO timestamp of the last edit (null = never edited)
    t.index(["doc_id"], "document_comments_doc_idx");
  });

  // doc reactions — one row per (doc, user), value: like | dislike.
  await knex.schema.createTable("document_reactions", (t) => {
    t.text("doc_id").notNullable().references("id").inTable("documents").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.text("space_id").notNullable();
    t.text("user_id").notNullable();
    t.text("value").notNullable();
    t.text("ts");
    t.primary(["doc_id", "user_id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("document_reactions");
  await knex.schema.dropTableIfExists("document_comments");
  await knex.schema.dropTableIfExists("document_versions");
  await knex.schema.dropTableIfExists("documents");
};
