// Participant index, for looking up the issues a user is involved in. A join table shaped like
// issue_assignees, used for the reverse lookup of "involved but not assigned" people — reporters,
// commenters, mentions. Corresponds to Dynamo's INVOLVED_REF pointer.
exports.up = async function up(knex) {
  await knex.schema.createTable("issue_participants", (t) => {
    t.text("issue_id").notNullable().references("id").inTable("issues").onDelete("CASCADE");
    t.text("user_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    t.text("org_id").notNullable();
    t.text("project_id");
    t.primary(["issue_id", "user_id"]);
    t.index(["org_id", "user_id"], "issue_participants_org_user_idx"); // supports listByInvolved
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("issue_participants");
};
