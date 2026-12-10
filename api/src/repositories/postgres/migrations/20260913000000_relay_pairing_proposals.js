// RLY-4-11 — the proposal list a pairing carries, the result a finalisation files on it, and the
// key index that makes "is this computer already registered here" answerable across owners.
//
// Why on the pairing row rather than in a table of their own: a proposal has no life outside its
// pairing. It is created by the same five-minute ticket, read only through it, and dies with it —
// so a separate table would be a second thing to expire, a second thing to cascade and a second
// thing an org delete has to remember. `relay_devices` gets a column instead of a join for the same
// reason dynamo gets an index item: the question is "which rows share this key", and the answer has
// to be an index lookup rather than a scan.
exports.up = async function up(knex) {
  await knex.schema.alterTable("relay_pairings", (t) => {
    // [{ deviceKeyId, devicePublicKey, deviceName, loopbackPort, protocolVersions, deviceSignature,
    //    proposedAt }] — read and written whole, never filtered on, like every other key column here.
    t.jsonb("proposals").notNullable().defaultTo("[]");
    // { deviceKeyId, deviceId, agentToken, finalizedAt }. `agentToken` is cleared on collection, so
    // the credential is on this row for the moments between one authenticated human confirming and
    // the proposer that they confirmed picking it up.
    t.jsonb("result");
  });

  await knex.schema.alterTable("relay_devices", (t) => {
    // `dk_` + base64url(sha256(SEC1)) of device_public_key. Nullable because a row written before
    // this migration has none; superseding also searches the owner's own devices by public key,
    // which is what covers those.
    t.text("device_key_id");
    t.index(["device_key_id"], "relay_devices_key_idx");
  });
};

exports.down = async function down(knex) {
  await knex.schema.alterTable("relay_devices", (t) => {
    t.dropIndex(["device_key_id"], "relay_devices_key_idx");
    t.dropColumn("device_key_id");
  });
  await knex.schema.alterTable("relay_pairings", (t) => {
    t.dropColumn("result");
    t.dropColumn("proposals");
  });
};
