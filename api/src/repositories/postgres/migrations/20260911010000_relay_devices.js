// relay_pairings / relay_devices — the postgres side of dynamo's ORG#<orgId>#RELAYPAIR and
// ORG#<orgId>#DEVICE#<deviceId> items (RLY-2-3, dev plan D3).
//
// Two tables rather than one, because a pairing and a device are two different things with two
// different lifetimes: a pairing is a five-minute one-time ticket, a device is a long-lived
// registration that is revoked rather than deleted. The "consumed exactly once" rule is expressed
// as a WHERE clause on consumed_at, so it has to be a first-class column.
//
// Keys (JWKs), the approved browser list and orgIds are jsonb: they are read and written whole and
// never filtered on.
exports.up = async function up(knex) {
  await knex.schema.createTable("relay_pairings", (t) => {
    t.text("pairing_id").primary();
    t.text("org_id").notNullable();
    t.text("user_id").notNullable(); // the human who started the enrolment
    t.text("confirm_code").notNullable();
    t.text("deployment_origin").notNullable();
    t.text("browser_key_id").notNullable();
    t.jsonb("browser_public_key").notNullable();
    t.text("device_name");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    // Compared directly, not trusted to a cleanup job: an expired row that is still here must be
    // refused rather than consumed.
    t.timestamp("expires_at", { useTz: true }).notNullable();
    t.timestamp("consumed_at", { useTz: true });
  });

  await knex.schema.createTable("relay_devices", (t) => {
    t.text("device_id").primary();
    t.text("owner_user_id").notNullable();
    t.jsonb("org_ids").notNullable().defaultTo("[]");
    t.text("deployment_origin").notNullable();
    t.jsonb("device_public_key").notNullable();
    t.text("device_name");
    t.jsonb("protocol_versions").notNullable().defaultTo("[]");
    t.jsonb("browsers").notNullable().defaultTo("[]"); // [{ browserKeyId, browserPublicKey, approvedAt }]
    t.integer("loopback_port");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("last_seen_at", { useTz: true });
    t.timestamp("revoked_at", { useTz: true });
    // "my devices in this org" is the only list this table serves.
    t.index(["owner_user_id", "created_at"], "relay_devices_owner_created_idx");
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("relay_devices");
  await knex.schema.dropTableIfExists("relay_pairings");
};
