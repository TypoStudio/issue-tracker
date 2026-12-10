// Idempotency-Key store. Moves the cached responses that Dynamo kept in the USERS table under
//   PK=IDEMP#<actorId>#<key> (ttl 24h) into a dedicated table.
//
// First-class columns: key (PK = IDEMP#<actorId>#<key>) · response jsonb (captures
//   statusCode/body/method/path, …) · expires_at (expiry and cleanup —
//   cron DELETE WHERE expires_at < now()). Used only by idempotencyMiddleware.
// Both latest and rollback are idempotent (hasTable guard + dropTableIfExists).

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  if (await knex.schema.hasTable("idempotency_keys")) return;
  await knex.schema.createTable("idempotency_keys", (t) => {
    t.text("key").primary(); // IDEMP#<actorId>#<key>
    t.jsonb("response").notNullable().defaultTo("{}"); // statusCode/body/method/path/actorId/createdAt
    t.timestamp("expires_at", { useTz: true }); // TTL — cleaned up by cron
    t.index(["expires_at"], "idempotency_keys_expires_idx");
  });
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("idempotency_keys");
};
