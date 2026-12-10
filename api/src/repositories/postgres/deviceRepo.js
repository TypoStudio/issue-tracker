// deviceRepo (PostgreSQL implementation) — the same contract as dynamo/deviceRepo:
//   createPairing / getPairing / findPairing / consumePairing / putPairingProposal /
//   recordPairingResult / claimPairingResult / purgeExpiredPairings / createDevice / getDevice /
//   listDevicesByOwner / listDevicesByKeyId / revokeDevice / touchDevice.
//
// Tables: relay_pairings, relay_devices (migrations 20260911010000_relay_devices.js and
// 20260913000000_relay_pairing_proposals.js).
// Where dynamo uses a ConditionExpression to consume a pairing once, this uses an UPDATE whose
// WHERE carries the same conditions and a RETURNING — one row updated means this caller won.
//
// Interface contract: column names never leave this file (camelCase domain objects). The org scope
// of a device is `org_ids` containment, matching dynamo's single-org partition key.
const knex = require("./pool");

const toIso = (v) => (v == null ? null : (v instanceof Date ? v.toISOString() : new Date(v).toISOString()));

function pairingToDomain(row) {
  if (!row) return null;
  return {
    pairingId: row.pairing_id,
    orgId: row.org_id,
    userId: row.user_id,
    confirmCode: row.confirm_code,
    deploymentOrigin: row.deployment_origin,
    browserKeyId: row.browser_key_id,
    browserPublicKey: row.browser_public_key,
    deviceName: row.device_name || null,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
    consumedAt: toIso(row.consumed_at),
    // RLY-4-11. Reported even when empty so both backends answer one shape.
    proposals: row.proposals || [],
    result: row.result || null,
  };
}

function deviceToDomain(row) {
  if (!row) return null;
  return {
    deviceId: row.device_id,
    ownerUserId: row.owner_user_id,
    orgIds: row.org_ids || [],
    deploymentOrigin: row.deployment_origin,
    devicePublicKey: row.device_public_key,
    deviceKeyId: row.device_key_id || null,
    deviceName: row.device_name || null,
    protocolVersions: row.protocol_versions || [],
    browsers: row.browsers || [],
    loopbackPort: row.loopback_port == null ? null : Number(row.loopback_port),
    createdAt: toIso(row.created_at),
    lastSeenAt: toIso(row.last_seen_at),
    revokedAt: toIso(row.revoked_at),
  };
}

// ── Pairings ──

async function createPairing(pairing) {
  await knex("relay_pairings").insert({
    pairing_id: pairing.pairingId,
    org_id: pairing.orgId,
    user_id: pairing.userId,
    confirm_code: pairing.confirmCode,
    deployment_origin: pairing.deploymentOrigin,
    browser_key_id: pairing.browserKeyId,
    browser_public_key: JSON.stringify(pairing.browserPublicKey),
    device_name: pairing.deviceName || null,
    created_at: pairing.createdAt || new Date().toISOString(),
    expires_at: pairing.expiresAt,
  });
  return { ...pairing, consumedAt: null };
}

async function getPairing(orgId, pairingId) {
  const row = await knex("relay_pairings").where({ pairing_id: pairingId, org_id: orgId }).first();
  return pairingToDomain(row);
}

// The same record found by its id alone (RLY-4-10), for the two pairing-time routes that answer a
// caller with no session and therefore have no active org to scope the lookup with. `pairing_id` is
// the primary key here, so this is one indexed read; dynamo needs a lookup item for the same thing.
async function findPairing(pairingId) {
  const row = await knex("relay_pairings").where({ pairing_id: pairingId }).first();
  return pairingToDomain(row);
}

// One-time consume. Returns the consumed pairing, or null when it was already consumed, expired, or
// belongs to another user/org.
async function consumePairing(pairingId, { userId, orgId, nowIso = new Date().toISOString() } = {}) {
  const rows = await knex("relay_pairings")
    .where({ pairing_id: pairingId, org_id: orgId, user_id: userId })
    .whereNull("consumed_at")
    .where("expires_at", ">", nowIso)
    .update({ consumed_at: nowIso })
    .returning("*");
  return rows.length ? pairingToDomain(rows[0]) : null;
}

// One proposal, filed under its key id (RLY-4-11). Written with the same conditions dynamo writes as
// a ConditionExpression — live, unconsumed ticket — so a test that passes against either is testing
// the rule. The read and the write are in one transaction because the list is read-modify-write and
// two proposals arriving together must not lose one another; `FOR UPDATE` is what serialises them.
async function putPairingProposal(pairingId, { orgId, proposal, maxProposals = 5, nowIso = new Date().toISOString() } = {}) {
  return knex.transaction(async (trx) => {
    const row = await trx("relay_pairings")
      .where({ pairing_id: pairingId, org_id: orgId })
      .forUpdate()
      .first();
    if (!row || row.consumed_at) return null;
    if (new Date(toIso(row.expires_at)).getTime() <= new Date(nowIso).getTime()) return null;

    const existing = row.proposals || [];
    // The same key proposing again replaces its own entry rather than adding a second.
    const kept = existing.filter(p => p.deviceKeyId !== proposal.deviceKeyId);
    if (kept.length >= maxProposals) return null;

    await trx("relay_pairings")
      .where({ pairing_id: pairingId })
      .update({ proposals: JSON.stringify([...kept, proposal]) });
    return { ...proposal };
  });
}

// What the finalisation decided, filed for the proposer to collect. No secret in it — RLY-4-12 (N2)
// moved the minting to the collection so this row never holds a raw token.
async function recordPairingResult(pairingId, { orgId, result } = {}) {
  const rows = await knex("relay_pairings")
    .where({ pairing_id: pairingId, org_id: orgId })
    .update({ result: JSON.stringify(result) })
    .returning("*");
  return rows.length ? pairingToDomain(rows[0]) : null;
}

// The one-time claim (RLY-4-12, N2 — formerly `takePairingToken`). The WHERE carries dynamo's three
// conditions — the result is there, nobody has claimed it, and the collector is the proposal that
// was chosen — so two pollers cannot both mint.
async function claimPairingResult(pairingId, { orgId, deviceKeyId, nowIso = new Date().toISOString() } = {}) {
  // In a transaction with `FOR UPDATE` rather than a bare conditional UPDATE: the row lock is what
  // makes two collectors arriving together serialise, and the second one reads a row that is already
  // marked collected and answers null.
  return knex.transaction(async (trx) => {
    const row = await trx("relay_pairings")
      .where({ pairing_id: pairingId, org_id: orgId })
      .forUpdate()
      .first();
    const result = (row && row.result) || null;
    if (!result || result.deviceKeyId !== String(deviceKeyId || "") || result.collectedAt) return null;
    const claimed = { ...result, collectedAt: nowIso };
    await trx("relay_pairings")
      .where({ pairing_id: pairingId })
      .update({ result: JSON.stringify(claimed) });
    return claimed;
  });
}

// D7 — nothing expires by itself here. An expired ticket carries `user_id` (which in this product is
// an e-mail) and, since RLY-4-10, sits in a table an unauthenticated route looks rows up in by
// primary key, so leaving spent ones forever was the wrong default. Called from
// `relayService.purgeExpired`, which is the job that already sweeps the relay tables.
async function purgeExpiredPairings({ beforeIso = new Date().toISOString(), limit = 5000 } = {}) {
  const doomed = await knex("relay_pairings")
    .where("expires_at", "<", beforeIso)
    .limit(limit)
    .pluck("pairing_id");
  if (!doomed.length) return { pairings: 0, ttlManaged: false };
  const pairings = await knex("relay_pairings").whereIn("pairing_id", doomed).del();
  return { pairings, ttlManaged: false };
}

// ── Devices ──

async function createDevice(device) {
  await knex("relay_devices").insert({
    device_id: device.deviceId,
    owner_user_id: device.ownerUserId,
    org_ids: JSON.stringify(device.orgIds || []),
    deployment_origin: device.deploymentOrigin,
    device_public_key: JSON.stringify(device.devicePublicKey),
    device_key_id: device.deviceKeyId || null,
    device_name: device.deviceName || null,
    protocol_versions: JSON.stringify(device.protocolVersions || []),
    browsers: JSON.stringify(device.browsers || []),
    loopback_port: device.loopbackPort == null ? null : device.loopbackPort,
    created_at: device.createdAt || new Date().toISOString(),
    last_seen_at: device.lastSeenAt || null,
    revoked_at: device.revokedAt || null,
  });
  return { ...device };
}

const inOrg = (q, orgId) => q.whereRaw("org_ids @> ?::jsonb", [JSON.stringify([orgId])]);

async function getDevice(orgId, deviceId) {
  const row = await inOrg(knex("relay_devices").where({ device_id: deviceId }), orgId).first();
  return deviceToDomain(row);
}

async function listDevicesByOwner(orgId, ownerUserId) {
  const rows = await inOrg(knex("relay_devices").where({ owner_user_id: ownerUserId }), orgId)
    .orderBy("created_at", "asc");
  return rows.map(deviceToDomain);
}

// Every registration of one computer in this org, whoever owns it (RLY-4-11, D4).
async function listDevicesByKeyId(orgId, deviceKeyId) {
  if (!deviceKeyId) return [];
  const rows = await inOrg(knex("relay_devices").where({ device_key_id: deviceKeyId }), orgId)
    .orderBy("created_at", "asc");
  return rows.map(deviceToDomain);
}

// Idempotent: a second revoke rewrites the same meaning rather than failing.
async function revokeDevice(orgId, deviceId, { revokedAt = new Date().toISOString() } = {}) {
  const rows = await inOrg(knex("relay_devices").where({ device_id: deviceId }), orgId)
    .update({ revoked_at: revokedAt })
    .returning("*");
  return rows.length ? deviceToDomain(rows[0]) : null;
}

// See the dynamo twin (IST-122 R), `expected` included: jsonb equality, so key order does not matter.
async function setDeviceBrowsers(orgId, deviceId, browsers, { expected } = {}) {
  let q = inOrg(knex("relay_devices").where({ device_id: deviceId }), orgId);
  if (expected !== undefined) q = q.whereRaw("browsers = ?::jsonb", [JSON.stringify(expected)]);
  const rows = await q
    .update({ browsers: JSON.stringify(browsers || []) })
    .returning("*");
  return rows.length ? deviceToDomain(rows[0]) : null;
}

// See the dynamo twin: `deviceName` is written only when given (RLY-5-72).
async function touchDevice(orgId, deviceId, { lastSeenAt = new Date().toISOString(), deviceName } = {}) {
  const patch = { last_seen_at: lastSeenAt };
  if (deviceName !== undefined) patch.device_name = deviceName;
  const rows = await inOrg(knex("relay_devices").where({ device_id: deviceId }), orgId)
    .update(patch)
    .returning("*");
  return rows.length ? deviceToDomain(rows[0]) : null;
}

module.exports = {
  createPairing, getPairing, findPairing, consumePairing,
  putPairingProposal, recordPairingResult, claimPairingResult, purgeExpiredPairings,
  createDevice, getDevice, listDevicesByOwner, listDevicesByKeyId, revokeDevice, touchDevice,
  setDeviceBrowsers,
};
