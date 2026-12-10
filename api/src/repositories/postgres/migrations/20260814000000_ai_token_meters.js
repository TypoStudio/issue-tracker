// ai_token_meters — Dynamo's UserID=AIMETER#{ORG|USER}#<id>#<yyyy-MM>.
//
// Separate from meter_counters, which counts API calls for rate limiting. Model spend has to be
// measured in tokens: a summarize and a search are one call each but differ by orders of magnitude
// in cost, so a call counter can neither price usage nor bound a runaway agent loop.
exports.up = async function up(knex) {
  await knex.schema.createTable("ai_token_meters", (t) => {
    t.text("key").primary(); // AIMETER#ORG#<orgId>#<yyyy-MM> | AIMETER#USER#<userId>#<yyyy-MM>
    t.text("scope"); // "org" | "user" — denormalized from the key for reporting queries
    t.text("scope_id"); // orgId or userId
    t.text("period"); // yyyy-MM
    t.bigInteger("input_tokens").notNullable().defaultTo(0);
    t.bigInteger("output_tokens").notNullable().defaultTo(0);
    t.bigInteger("cache_read_tokens").notNullable().defaultTo(0);
    t.bigInteger("cache_write_tokens").notNullable().defaultTo(0);
    t.bigInteger("calls").notNullable().defaultTo(0);
    t.timestamp("last_at", { useTz: true });
    t.timestamp("expires_at", { useTz: true });
    t.index(["scope", "period"], "ai_token_meters_scope_period_idx");
    t.index(["expires_at"], "ai_token_meters_expires_idx");
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("ai_token_meters");
};
