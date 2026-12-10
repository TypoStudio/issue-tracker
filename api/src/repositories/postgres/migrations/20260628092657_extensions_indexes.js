// Phase 2 — PostgreSQL schema (extensions & search indexes).
// §4.5 user search: the old UserName/EmailLocalIndex bucket GSIs are retired in favour of
// pg_trgm GIN + ILIKE. Trigram indexes go on users.name and lower(email), supporting prefix and
// substring matching.

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  await knex.raw("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await knex.raw("CREATE INDEX users_name_trgm_idx ON users USING gin (name gin_trgm_ops)");
  await knex.raw("CREATE INDEX users_email_trgm_idx ON users USING gin (lower(email) gin_trgm_ops)");
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.raw("DROP INDEX IF EXISTS users_email_trgm_idx");
  await knex.raw("DROP INDEX IF EXISTS users_name_trgm_idx");
  // The extension is kept because other objects may depend on it — DROP EXTENSION manually if needed.
};
