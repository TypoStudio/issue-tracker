// Phase 2 addition — the user audit log. Moves the non-issue activity (sign-in, profile
//   changes, token issuance, org membership changes, …) that Dynamo kept in the ACTIVITY table
//   under PK=USER#<userId>, SK=AUDIT#<isoTs>#<eventId> into a dedicated table.
//
// Trace preservation: an action record must outlive the user and the org, so user_id and org_id
//   are both plain text with no FK. (Dynamo behaves the same — a hard org delete does not
//   cascade into the USER# audit partition.)
// user_id = the subject of the history (Dynamo PK=USER#<userId>). The actor lives in payload.
// org_id NULL = not tied to an org (global/account events such as sign-in).

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("audit", (t) => {
    t.text("id").primary(); // eventId
    t.text("user_id"); // subject of the history (USER#<userId>). No FK — traces are preserved.
    t.text("org_id"); // nullable. No FK — the audit record survives an org delete.
    t.timestamp("event_ts", { useTz: true }); // the former AUDIT#<isoTs> sort key
    t.text("type"); // eventType (user.login, …)
    t.jsonb("payload").notNullable().defaultTo("{}"); // actor/ip/userAgent/before/after/meta
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.index(["user_id", "event_ts"], "audit_user_ts_idx"); // listByUser, newest first
    t.index(["org_id", "event_ts"], "audit_org_ts_idx"); // listAll(orgId) / countByOrg
  });
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("audit");
};
