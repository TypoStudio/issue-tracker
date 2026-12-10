// relay_attachments — the metadata half of an encrypted relay attachment (RLY-4-6).
//
// The bytes live in S3 under `upload/relay/<orgId>/<conversationId>/<attachmentId>`, sealed with the
// conversation's record key before they leave the machine that owns them. What the server keeps is
// the three fields design §7.1 allows it: "불투명 대화·명령·객체 ID … 암호문 크기" — an opaque id,
// how many ciphertext bytes it is, and when it appeared.
//
// **There is deliberately no name and no media type column.** Both are inside the sealed manifest
// the app writes as chunk 0, and a column for them here would be a column somebody eventually
// fills. `api/test/relayAttachments.test.js` asserts the absence rather than trusting it.
//
// Mirrors dynamo's `SK = ATT#<attachmentId>` row under the same conversation partition, so
// `deleteConversationData` sweeps attachments with the events and key envelopes on share-off.
exports.up = async function up(knex) {
  await knex.schema.createTable("relay_attachments", (t) => {
    t.text("org_id").notNullable();
    t.text("conversation_id").notNullable();
    t.text("attachment_id").notNullable();
    // Whose quota the ciphertext counts against. The conversation's owner, copied at presign time so
    // a delete can give the bytes back without re-reading the binding.
    t.text("owner_user_id").notNullable();
    t.text("device_id");
    // Ciphertext bytes, as declared at presign and enforced by the per-file cap. The server cannot
    // measure the plaintext and does not try to.
    t.bigInteger("size_bytes").notNullable().defaultTo(0);
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("expires_at", { useTz: true }).notNullable();
    t.primary(["org_id", "conversation_id", "attachment_id"]);
    t.index(["expires_at"], "relay_attachments_expiry_idx");
  });

  // The fifth counter beside items/bytes/commands/events/key_envelopes, so `usage` stays one row
  // read (and so a user can be told how much of the ceiling is attachments).
  await knex.schema.alterTable("relay_usage", (t) => {
    t.bigInteger("attachments").notNullable().defaultTo(0);
  });
};

exports.down = async function down(knex) {
  await knex.schema.alterTable("relay_usage", (t) => {
    t.dropColumn("attachments");
  });
  await knex.schema.dropTableIfExists("relay_attachments");
};
