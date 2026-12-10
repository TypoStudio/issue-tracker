// Code store for the OAuth 2.0 Device Authorization Grant (RFC 8628).
// Moves the device authorization flow records that Dynamo kept in the USERS table under
//   PK=DEVICE#<deviceCode> (ttl=600s) into a dedicated table.
//
// First-class columns: device_code(PK) · user_code (the code typed on the approval screen) ·
//   status (pending/approved/consumed/denied) · user_id (the approving user, nullable) ·
//   client_id · expires_at (expiry and cleanup).
// The variable body (requestedScopes/grantedScopes/rawToken/approvedAt/tokenId, …) lives in the
//   data jsonb. user_id is plain text with no FK — these are short-lived codes that get cleaned
//   up after expiry, so there is no trace to preserve.

/** @param {import("knex").Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("oauth_device_codes", (t) => {
    t.text("device_code").primary(); // genDeviceCode() — the polling key
    t.text("user_code").notNullable(); // ABCD-EFGH — typed on the approval screen
    t.text("status").notNullable().defaultTo("pending");
    t.text("user_id"); // approver. nullable (NULL while unapproved). No FK — short-lived code.
    t.text("client_id");
    t.timestamp("expires_at", { useTz: true }); // expiry (ttl) — used for cleanup and validation
    t.timestamp("created_at", { useTz: true }).defaultTo(knex.fn.now());
    t.jsonb("data").notNullable().defaultTo("{}"); // requestedScopes/grantedScopes/rawToken/...
    t.index(["user_code"], "oauth_device_user_code_idx"); // approve/deny by user_code
    t.index(["expires_at"], "oauth_device_expires_idx"); // listExpired cleanup
  });
};

/** @param {import("knex").Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("oauth_device_codes");
};
