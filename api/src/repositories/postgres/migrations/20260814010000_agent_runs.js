// agent_runs / agent_run_events — the postgres side of dynamo's ORG#<orgId>#RUN#<runId> keys.
//
// A run is the unit the user sees in the agent panel: what was asked, which tools were called,
// what is waiting on approval, what changed. It is stored rather than derived because the
// interesting states — planning, awaiting_approval — leave no trace in the activity log, which
// only records changes that already happened.
exports.up = async function up(knex) {
  await knex.schema.createTable("agent_runs", (t) => {
    t.text("run_id").primary();
    t.text("org_id").notNullable();
    t.text("actor_id");
    t.text("actor_type");
    t.text("status").notNullable(); // see agentRunService.TRANSITIONS
    t.text("intent");
    t.text("question");
    t.jsonb("data").notNullable().defaultTo("{}"); // tool calls, scope, token usage, error
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("updated_at", { useTz: true }).defaultTo(knex.fn.now());
    t.timestamp("finished_at", { useTz: true });
    // The panel lists newest-first within one organization; that pair is every listing query.
    t.index(["org_id", "created_at"], "agent_runs_org_created_idx");
    t.index(["org_id", "actor_id"], "agent_runs_org_actor_idx");
  });

  await knex.schema.createTable("agent_run_events", (t) => {
    t.increments("id").primary();
    t.text("run_id")
      .notNullable()
      .references("run_id")
      .inTable("agent_runs")
      .onDelete("CASCADE");
    t.integer("seq").notNullable(); // ties events issued in the same millisecond
    t.text("type").notNullable(); // tool_call | approval | result | error | status
    t.jsonb("payload").notNullable().defaultTo("{}");
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.unique(["run_id", "seq"], "agent_run_events_run_seq_uniq");
    t.index(["run_id", "seq"], "agent_run_events_run_seq_idx");
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("agent_run_events");
  await knex.schema.dropTableIfExists("agent_runs");
};
