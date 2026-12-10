// agent_jobs / agent_job_locks / agent_job_cooldowns — the postgres side of dynamo's
// ORG#<orgId>#AGENTQ#<ownerUserId> partition (docs/design-personal-triggers.md §3).
//
// Three tables rather than one, because the three rows in that partition are three different
// things with three different lifetimes: a job is history, a lock is a live claim held by exactly
// one runner, and a cooldown is a timer. Folding them together would make the "one lock per owner"
// rule a convention instead of a primary key.
exports.up = async function up(knex) {
  await knex.schema.createTable("agent_jobs", (t) => {
    t.text("id").primary();
    t.text("org_id").notNullable();
    t.text("owner_user_id").notNullable();
    t.text("trigger_id").notNullable();
    t.text("status").notNullable(); // queued|claimed|running|waiting_permission|done|failed|cancelling|cancelled|skipped
    t.text("claimed_by");
    t.timestamp("lease_until", { useTz: true });
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    // The job's own deadline, not a cleanup hint: claim refuses an expired job even if the row is
    // still here, so this is compared directly rather than trusted to a deleter.
    t.timestamp("expires_at", { useTz: true }).notNullable();
    t.jsonb("data").notNullable().defaultTo("{}"); // prompt, permissionMode, contextIssueIds, error…
    // The desktop poll is "this owner's queue, newest first" and nothing else.
    t.index(["org_id", "owner_user_id", "created_at"], "agent_jobs_owner_created_idx");
  });

  // One row per owner. The primary key *is* the "one job at a time" rule.
  await knex.schema.createTable("agent_job_locks", (t) => {
    t.text("org_id").notNullable();
    t.text("owner_user_id").notNullable();
    t.text("job_id").notNullable();
    t.text("claimed_by").notNullable();
    t.timestamp("lease_until", { useTz: true }).notNullable();
    t.primary(["org_id", "owner_user_id"]);
  });

  await knex.schema.createTable("agent_job_cooldowns", (t) => {
    t.text("org_id").notNullable();
    t.text("owner_user_id").notNullable();
    t.text("trigger_id").notNullable();
    t.text("subject_id").notNullable(); // issue or release id; "-" when the event has neither
    t.text("job_id");
    t.timestamp("fired_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("expires_at", { useTz: true }).notNullable();
    t.primary(["org_id", "owner_user_id", "trigger_id", "subject_id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("agent_job_cooldowns");
  await knex.schema.dropTableIfExists("agent_job_locks");
  await knex.schema.dropTableIfExists("agent_jobs");
};
