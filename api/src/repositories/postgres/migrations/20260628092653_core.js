// Phase 2 — PostgreSQL schema (core): orgs, slug redirects, users, api_tokens,
// invites, rate and meter counters, teams and projects.
//
// Design reference: docs/postgresql-backend-design.md §3 and §4. The first-class columns were derived from
// the query patterns the Dynamo repos actually use; everything mutable or never queried lives in the `data jsonb` catch-all.
//
// Multi-tenant: org-dependent tables carry an org_id FK with ON DELETE CASCADE, so the database performs the §4.2 cascade.
// Legacy global rows (no orgId) are represented by a NULL org_id (design §3).

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  // orgs — id is the domain identifier (org_xxxxx). owner_user_id is plain text to avoid a circular FK.
  await knex.schema.createTable("orgs", (t) => {
    t.text("id").primary();
    t.text("slug").notNullable().unique(); // §4.1 slug UNIQUE
    t.text("name").notNullable();
    t.text("owner_user_id"); // informational only; no FK, to avoid a cycle with users
    t.text("plan_tier").notNullable().defaultTo("free");
    t.jsonb("data").notNullable().defaultTo("{}"); // metadata such as archived, tombstone and avatar
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
  });

  // org_slug_redirects — the kind=redirect rows of Dynamo's SLUG#/INDEX. The active slug is orgs.slug.
  // On a slug change the old one becomes a redirect with an expires_at, cleaned up by a periodic cron.
  await knex.schema.createTable("org_slug_redirects", (t) => {
    t.text("slug").primary();
    t.text("org_id").notNullable().references("id").inTable("orgs").onDelete("CASCADE");
    t.timestamp("expires_at", { useTz: true });
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
  });

  // users — real users only; tokens and counters are normalized into their own tables. Search uses pg_trgm per §4.5, added by the extension migration.
  // memberships stays a jsonb array on the user record, matching what Dynamo and authService actually do, rather than the separate table in §3.
  await knex.schema.createTable("users", (t) => {
    t.text("id").primary(); // UserID
    t.text("email"); // uniqueness comes from the lower(email) expression index, matching case-insensitive findByEmail
    t.text("name");
    t.text("password_hash");
    t.integer("token_version").notNullable().defaultTo(0);
    t.text("platform_role");
    t.text("user_role");
    t.text("actor_type"); // 'agent' and friends — used by listAgents
    t.boolean("withdrawn").notNullable().defaultTo(false);
    t.timestamp("withdrawn_at", { useTz: true });
    t.text("last_active_org_id");
    t.jsonb("memberships").notNullable().defaultTo("[]"); // [{ orgId, role, withdrawn, ... }]
    t.jsonb("data").notNullable().defaultTo("{}"); // phoneNumber, color, photoKey, teamId, projectIds, approved, webhookUrl and so on
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
  });
  // Case-insensitive email uniqueness, applied only where an email exists so agent rows without one are allowed.
  await knex.raw(
    "CREATE UNIQUE INDEX users_email_lower_unique ON users (lower(email)) WHERE email IS NOT NULL"
  );
  await knex.raw("CREATE INDEX users_actor_type_idx ON users (actor_type) WHERE actor_type IS NOT NULL");

  // api_tokens — Dynamo's UserID=TOKEN#<id>, with the sha256 unique.
  await knex.schema.createTable("api_tokens", (t) => {
    t.text("id").primary(); // tokenId
    t.text("user_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    t.text("token_sha256").notNullable().unique();
    t.text("name");
    t.timestamp("expires_at", { useTz: true }); // null, or 'never' which is also stored as null
    t.timestamp("last_used_at", { useTz: true });
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["user_id"], "api_tokens_user_idx");
  });

  // user_invites — Dynamo's UserID=INVITE#<id>: a single-use sha256 token with a TTL.
  await knex.schema.createTable("user_invites", (t) => {
    t.text("id").primary();
    t.text("token_sha256").notNullable();
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE");
    t.boolean("used").notNullable().defaultTo(false);
    t.timestamp("used_at", { useTz: true });
    t.timestamp("expires_at", { useTz: true }); // TTL, cleaned up by cron
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
  });

  // rate_counters — Dynamo's UserID=RL#<uid>#<minute>: atomic increments plus a TTL in expires_at, cleaned up by cron.
  await knex.schema.createTable("rate_counters", (t) => {
    t.text("key").primary(); // RL#<uid>#<minute>
    t.text("user_id");
    t.bigInteger("count").notNullable().defaultTo(0);
    t.timestamp("expires_at", { useTz: true });
    t.index(["expires_at"], "rate_counters_expires_idx");
  });

  // meter_counters — Dynamo's UserID=METER#<uid>#<yyyy-MM>: a monthly total plus a TTL.
  await knex.schema.createTable("meter_counters", (t) => {
    t.text("key").primary(); // METER#<uid>#<yyyy-MM>
    t.text("user_id");
    t.bigInteger("count").notNullable().defaultTo(0);
    t.timestamp("last_at", { useTz: true });
    t.timestamp("expires_at", { useTz: true });
    t.index(["expires_at"], "meter_counters_expires_idx");
  });

  // teams — org-dependent; legacy global teams carry a NULL org_id.
  await knex.schema.createTable("teams", (t) => {
    t.text("id").primary();
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE"); // nullable means global (legacy)
    t.text("name");
    t.jsonb("data").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["org_id"], "teams_org_idx");
  });

  // projects — org-dependent; legacy global projects carry a NULL org_id. The team is optional.
  // issue_seq: the monotonic counter allocating issue codes per §4.6, incremented atomically with UPDATE ... RETURNING. Gaps remain acceptable, as before.
  await knex.schema.createTable("projects", (t) => {
    t.text("id").primary();
    t.text("org_id").references("id").inTable("orgs").onDelete("CASCADE");
    t.text("team_id").references("id").inTable("teams").onDelete("SET NULL");
    t.text("prefix");
    t.integer("issue_seq").notNullable().defaultTo(0); // allocation counter for top-level issues
    t.jsonb("data").notNullable().defaultTo("{}"); // color, webhookUrl, maxFileSizeMb, isPublicReadable, createdBy and so on
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["org_id"], "projects_org_idx");
    t.index(["org_id", "prefix"], "projects_org_prefix_idx");
  });
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  // Drop in reverse, against the FK dependency order.
  await knex.schema.dropTableIfExists("projects");
  await knex.schema.dropTableIfExists("teams");
  await knex.schema.dropTableIfExists("meter_counters");
  await knex.schema.dropTableIfExists("rate_counters");
  await knex.schema.dropTableIfExists("user_invites");
  await knex.schema.dropTableIfExists("api_tokens");
  await knex.schema.dropTableIfExists("users");
  await knex.schema.dropTableIfExists("org_slug_redirects");
  await knex.schema.dropTableIfExists("orgs");
};
