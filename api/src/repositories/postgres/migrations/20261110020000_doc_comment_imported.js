// Marks a document comment that came from an `.itk` file, whose author may now be a member's name.
exports.up = async function up(knex) {
  await knex.schema.alterTable("document_comments", (t) => {
    t.boolean("imported_marker").notNullable().defaultTo(false);
  });
};

exports.down = async function down(knex) {
  await knex.schema.alterTable("document_comments", (t) => {
    t.dropColumn("imported_marker");
  });
};
