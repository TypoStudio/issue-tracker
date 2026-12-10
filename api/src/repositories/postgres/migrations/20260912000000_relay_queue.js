// relay_commands / relay_events / relay_key_envelopes (+ relay_conversations, relay_usage) —
// the postgres side of dynamo's ORG#<orgId>#RELAY#… partitions (RLY-4-2, dev plan D3).
//
// Five tables for what Dynamo keeps in one, because the access patterns really are five:
//
//   relay_conversations  the owner/device binding. The server has no conversation table otherwise
//                        (conversations live in the app), and "is this your conversation?" has to be
//                        answerable without reading an event.
//   relay_commands       browser → device queue, paged by an opaque cursor.
//   relay_events         device → browser log, unique on (conversation, generation, seq, kind).
//   relay_key_envelopes  one wrapped record key per (conversation, key generation, browser key).
//   relay_usage          per-user counters, so the 100 MiB quota is one row read rather than an
//                        aggregate over every device and conversation the user owns.
//
// **The envelope columns are opaque text.** They hold ciphertext frames the server cannot open and
// must never parse (the v1 protocol README (removed in IST-122) §6). `text` rather than `bytea` because the transport
// already hands us a string and a round trip through bytea would only invite someone to decode it.
//
// `cursor_key` duplicates what the sort key encodes on Dynamo (`CMD#<isoTs>#<commandId>`,
// `EVT#<gen padded>#<seq padded>`). It is stored rather than computed so both backends hand out
// interchangeable cursors: a device that switches deployments — or a deployment that switches
// backends — keeps paging from the string it already holds.
//
// `expires_at` is the 30-day retention window. On Dynamo it is the table's TTL attribute; here
// nothing sweeps by itself, so relayService.purgeExpired() deletes by this column and the indexes
// below are what keep that a cheap query rather than a scan.
exports.up = async function up(knex) {
  await knex.schema.createTable("relay_conversations", (t) => {
    t.text("org_id").notNullable();
    t.text("conversation_id").notNullable();
    // The first writer's claim. Everyone else is a stranger and is answered 404, so this column is
    // the whole access-control story for a conversation.
    t.text("owner_user_id").notNullable();
    t.text("device_id");
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(["org_id", "conversation_id"]);
  });

  await knex.schema.createTable("relay_commands", (t) => {
    t.text("org_id").notNullable();
    t.text("device_id").notNullable();
    t.text("command_id").notNullable();
    t.text("conversation_id").notNullable();
    t.text("owner_user_id").notNullable();
    // Declared by the browser and cross-checked against the device's approved list before the insert.
    // Stored so a later audit can say which browser key a queued command came from.
    t.text("browser_key_id");
    t.text("envelope").notNullable();
    t.integer("size_bytes").notNullable().defaultTo(0);
    t.bigInteger("expires_at_ms");
    t.text("state").notNullable().defaultTo("pending");
    // Monotonic rank of `state` (pending 0 < accepted 1 < completed/rejected 2). A retried or
    // out-of-order ack must not roll a terminal state back, and comparing ranks says so in one
    // WHERE clause instead of a transition table.
    t.integer("state_rank").notNullable().defaultTo(0);
    t.timestamp("acked_at", { useTz: true });
    t.text("result_envelope");
    t.integer("result_size_bytes").notNullable().defaultTo(0);
    t.text("cursor_key").notNullable();
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("expires_at", { useTz: true }).notNullable();
    // Idempotency: one row per (org, device, commandId), enforced by the key rather than by a check.
    t.primary(["org_id", "device_id", "command_id"]);
    // The device's poll: "everything after this cursor, in cursor order".
    t.index(["org_id", "device_id", "cursor_key"], "relay_commands_cursor_idx");
    // The 200-pending-per-device quota.
    t.index(["org_id", "device_id", "state"], "relay_commands_state_idx");
    t.index(["expires_at"], "relay_commands_expiry_idx");
  });

  await knex.schema.createTable("relay_events", (t) => {
    t.text("org_id").notNullable();
    t.text("conversation_id").notNullable();
    t.text("device_id");
    t.text("owner_user_id").notNullable();
    // The execution generation, when the device declares one. The server cannot read it out of the
    // envelope (it is inside the ciphertext), so it is metadata the device supplies and defaults
    // to 0 — which makes the uniqueness below collapse to (conversation, seq).
    t.integer("generation").notNullable().defaultTo(0);
    t.bigInteger("seq").notNullable();
    // The record kind (`event`, `snapshot`, …). Part of the key rather than a plain column: a
    // snapshot's seq is the highest event seq it covers (protocol §4), so the two legitimately share
    // (generation, seq) and one would otherwise overwrite the other.
    t.text("kind").notNullable().defaultTo("event");
    t.text("envelope").notNullable();
    t.integer("size_bytes").notNullable().defaultTo(0);
    t.text("cursor_key").notNullable();
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("expires_at", { useTz: true }).notNullable();
    // A device re-sends from its outbox whatever it has not seen acknowledged, so a duplicate append
    // is normal. This key is what makes it harmless.
    t.primary(["org_id", "conversation_id", "generation", "seq", "kind"]);
    t.index(["org_id", "conversation_id", "seq"], "relay_events_seq_idx");
    t.index(["expires_at"], "relay_events_expiry_idx");
  });

  await knex.schema.createTable("relay_key_envelopes", (t) => {
    t.text("org_id").notNullable();
    t.text("conversation_id").notNullable();
    t.integer("key_generation").notNullable();
    t.text("browser_key_id").notNullable();
    t.text("owner_user_id").notNullable();
    t.text("device_id");
    t.text("envelope").notNullable();
    t.integer("size_bytes").notNullable().defaultTo(0);
    t.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp("expires_at", { useTz: true }).notNullable();
    t.primary(["org_id", "conversation_id", "key_generation", "browser_key_id"]);
    t.index(["org_id", "conversation_id", "browser_key_id"], "relay_key_envelopes_browser_idx");
    t.index(["expires_at"], "relay_key_envelopes_expiry_idx");
  });

  await knex.schema.createTable("relay_usage", (t) => {
    t.text("org_id").notNullable();
    t.text("user_id").notNullable();
    t.bigInteger("items").notNullable().defaultTo(0);
    t.bigInteger("bytes").notNullable().defaultTo(0);
    t.bigInteger("commands").notNullable().defaultTo(0);
    t.bigInteger("events").notNullable().defaultTo(0);
    t.bigInteger("key_envelopes").notNullable().defaultTo(0);
    t.primary(["org_id", "user_id"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("relay_usage");
  await knex.schema.dropTableIfExists("relay_key_envelopes");
  await knex.schema.dropTableIfExists("relay_events");
  await knex.schema.dropTableIfExists("relay_commands");
  await knex.schema.dropTableIfExists("relay_conversations");
};
