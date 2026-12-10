// deviceRepo (DynamoDB implementation) — relay device enrolment storage (RLY-2-3, dev plan D3).
// Data access only: pairing requests and device records. Generating ids and confirm codes,
// verifying the enrolment signature and deciding who may see a device stay in relayDeviceService.
//
// Table: DYNAMODB_ISSUES_TABLE (fallback IssueItems) — the same table the triggers and the agent
// job queue use. Not the users table where oauthDeviceRepo lives: that one is keyed by a single
// `UserID` attribute, and both records here need a sort key (a device has an owner index, a pairing
// lives in a shared partition).
//
//   PK = ORG#<orgId>#DEVICE#<deviceId>        SK = METADATA            the device record
//   PK = ORG#<orgId>#RELAYDEV#<ownerUserId>   SK = DEVICE#<deviceId>   owner index (id only)
//   PK = ORG#<orgId>#DEVKEY#<deviceKeyId>     SK = DEVICE#<deviceId>   key index (id only, RLY-4-11)
//   PK = ORG#<orgId>#RELAYPAIR                SK = PAIR#<pairingId>    one-time pairing (ttl)
//   PK = RELAYPAIRIDX#<pairingId>             SK = METADATA            org lookup for a pairing (ttl)
//
// The last one is the only key here that is not org-scoped, and it exists because of RLY-4-10: the
// two pairing-time routes are answered to a caller with no session, so there is no active org to
// build the partition key from — the pairing id is all the app has. It holds nothing but the org id
// and dies with the pairing's own ttl, so it is not something an org delete has to sweep.
//
// The owner index holds nothing but the id, so revoke and heartbeat write one item and cannot leave
// two copies disagreeing about whether a device is still live. The key index (RLY-4-11, D4) is the
// same shape and exists for one question the owner index cannot answer: "is this *computer* already
// registered here, whoever registered it". Superseding had been searched within one owner, so a
// second account pairing the same machine left the first account's device and its unexpiring token
// live while the app — whose `enrollments` table is keyed by deployment alone — replaced its own row
// and forgot they existed.
//
// Every key but the pairing lookup starts with ORG#<orgId>#, so an org hard delete sweeps devices
// and pairings with everything else (see orgService.deleteOrg).
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  BatchGetCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

const devicePK = (orgId, deviceId) => {
  if (!orgId) throw new Error("deviceRepo: orgId is required");
  if (!deviceId) throw new Error("deviceRepo: deviceId is required");
  return `ORG#${orgId}#DEVICE#${deviceId}`;
};
const keyPK = (orgId, deviceKeyId) => {
  if (!orgId) throw new Error("deviceRepo: orgId is required");
  if (!deviceKeyId) throw new Error("deviceRepo: deviceKeyId is required");
  return `ORG#${orgId}#DEVKEY#${deviceKeyId}`;
};
const ownerPK = (orgId, ownerUserId) => {
  if (!orgId) throw new Error("deviceRepo: orgId is required");
  if (!ownerUserId) throw new Error("deviceRepo: ownerUserId is required");
  return `ORG#${orgId}#RELAYDEV#${ownerUserId}`;
};
const pairPK = (orgId) => {
  if (!orgId) throw new Error("deviceRepo: orgId is required");
  return `ORG#${orgId}#RELAYPAIR`;
};

const pairIndexPK = (pairingId) => {
  if (!pairingId) throw new Error("deviceRepo: pairingId is required");
  return `RELAYPAIRIDX#${pairingId}`;
};

const DEVICE_SK = "METADATA";
const ownerSK = (deviceId) => `DEVICE#${deviceId}`;
const pairSK = (pairingId) => `PAIR#${pairingId}`;

function strip(item) {
  if (!item) return null;
  const { PK, SK, ttl, ...rest } = item;
  return rest;
}

// An unconsumed pairing carries no `consumedAt` attribute at all, so the one-time claim can be
// written as attribute_not_exists — the idiom Dynamo evaluates unambiguously. The domain object
// still reports the field, so both backends answer the same shape.
function stripPairing(item) {
  const p = strip(item);
  if (!p) return null;
  // `proposals` and `result` are reported even when absent, so both backends and the fake answer one
  // shape and a caller never has to know which of them wrote the row (RLY-4-11).
  return {
    ...p,
    consumedAt: p.consumedAt || null,
    proposals: p.proposals || [],
    result: p.result || null,
  };
}

const epochSec = (iso) => Math.floor(new Date(iso).getTime() / 1000);

// ── Pairings ──

// pairing: { pairingId, orgId, userId, confirmCode, expiresAt, deploymentOrigin,
//            browserPublicKey, browserKeyId, deviceName, createdAt }
async function createPairing(pairing) {
  const item = {
    ...pairing,
    PK: pairPK(pairing.orgId),
    SK: pairSK(pairing.pairingId),
    // Dynamo deletes lazily, so expiry is decided by comparing expiresAt — this only keeps the
    // partition from growing without bound.
    ttl: epochSec(pairing.expiresAt) + 3600,
  };
  delete item.consumedAt;
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  // The org lookup (RLY-4-10). Written after the record, so an index entry never points at a
  // pairing that does not exist; the reverse order would let `findPairing` answer "org X has this
  // pairing" about a write that failed.
  await docClient.send(new PutCommand({
    TableName: TABLE,
    Item: {
      PK: pairIndexPK(pairing.pairingId),
      SK: DEVICE_SK,
      orgId: pairing.orgId,
      ttl: item.ttl,
    },
  }));
  return stripPairing(item);
}

async function getPairing(orgId, pairingId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: pairPK(orgId), SK: pairSK(pairingId) },
  }));
  return stripPairing(Item);
}

// The same record, found by its id alone (RLY-4-10). Two point reads, never a scan: the index item
// carries the org and the org carries the partition. A pairing id that names no index entry — or
// one whose org partition no longer holds it — is simply not found.
async function findPairing(pairingId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: pairIndexPK(pairingId), SK: DEVICE_SK },
  }));
  if (!Item || !Item.orgId) return null;
  return getPairing(Item.orgId, pairingId);
}

// One-time consume. The condition is the whole point: two approvals of the same pairing arriving
// together must not both produce a device. Returns the consumed pairing, or null when it was
// already consumed, expired, or belongs to another user/org.
async function consumePairing(pairingId, { userId, orgId, nowIso = new Date().toISOString() } = {}) {
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pairPK(orgId), SK: pairSK(pairingId) },
      UpdateExpression: "SET consumedAt = :now",
      ConditionExpression:
        "attribute_exists(PK) AND attribute_not_exists(consumedAt) AND userId = :uid AND expiresAt > :now",
      ExpressionAttributeValues: { ":now": nowIso, ":uid": userId },
      ReturnValues: "ALL_NEW",
    }));
    return stripPairing(r.Attributes);
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

// One proposal, filed under its key id (RLY-4-11). The unauthenticated route that calls this may
// only ever reach here — no device, no token — so what this has to get right is that the list stays
// bounded and that a live ticket is the only one that grows.
//
// Optimistic concurrency rather than a document-level lock: the update is conditional on the list
// still having the length it had when it was read, so two proposals arriving together cannot lose
// one another. Three attempts, because the honest contention here is two retries of one app.
async function putPairingProposal(pairingId, { orgId, proposal, maxProposals = 5, nowIso = new Date().toISOString() } = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await getPairing(orgId, pairingId);
    if (!current || current.consumedAt) return null;
    if (new Date(current.expiresAt).getTime() <= new Date(nowIso).getTime()) return null;

    const existing = current.proposals || [];
    // The same key proposing again replaces its own entry: a retry after a dropped response is the
    // honest case, and two rows for one key would be two names for one thing.
    const kept = existing.filter(p => p.deviceKeyId !== proposal.deviceKeyId);
    if (kept.length >= maxProposals) return null;
    const next = [...kept, proposal];

    const sizeCondition = existing.length === 0
      ? "attribute_not_exists(proposals)"
      : "size(proposals) = :len";
    try {
      await docClient.send(new UpdateCommand({
        TableName: TABLE,
        Key: { PK: pairPK(orgId), SK: pairSK(pairingId) },
        UpdateExpression: "SET proposals = :next",
        ConditionExpression:
          `attribute_exists(PK) AND attribute_not_exists(consumedAt) AND expiresAt > :now AND (${sizeCondition})`,
        ExpressionAttributeValues: existing.length === 0
          ? { ":next": next, ":now": nowIso }
          : { ":next": next, ":now": nowIso, ":len": existing.length },
      }));
      return { ...proposal };
    } catch (e) {
      if (e.name !== "ConditionalCheckFailedException") throw e;
      // Somebody else wrote in between, or the ticket was spent. Re-read and decide again.
    }
  }
  return null;
}

// What the finalisation decided, filed for the proposer to collect (RLY-4-11). Written after the
// device exists, so a result never names a device that was not created. It carries no secret —
// RLY-4-12 (N2) moved the minting to the collection precisely so that this row never holds one.
async function recordPairingResult(pairingId, { orgId, result } = {}) {
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pairPK(orgId), SK: pairSK(pairingId) },
      UpdateExpression: "SET #result = :r",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: { "#result": "result" },
      ExpressionAttributeValues: { ":r": result },
      ReturnValues: "ALL_NEW",
    }));
    return stripPairing(r.Attributes);
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

// The one-time claim on the result (RLY-4-12, N2 — this was `takePairingToken`, which handed over a
// stored secret; the secret is now minted by whoever wins this write, so what has to be atomic is
// the claim). Conditional on the result being there, on nobody having claimed it yet, and on the
// collector being the proposal the human chose — so two pollers arriving together cannot both mint
// and a losing proposal cannot claim at all. `ALL_OLD` is what tells the winner it won: it returns
// the row as it was *before* `collectedAt` existed.
async function claimPairingResult(pairingId, { orgId, deviceKeyId, nowIso = new Date().toISOString() } = {}) {
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pairPK(orgId), SK: pairSK(pairingId) },
      UpdateExpression: "SET #result.collectedAt = :now",
      ConditionExpression:
        "attribute_exists(#result) AND attribute_not_exists(#result.collectedAt) AND #result.deviceKeyId = :k",
      ExpressionAttributeNames: { "#result": "result" },
      ExpressionAttributeValues: { ":k": deviceKeyId, ":now": nowIso },
      ReturnValues: "ALL_OLD",
    }));
    const previous = (r.Attributes && r.Attributes.result) || null;
    return previous ? { ...previous, collectedAt: nowIso } : null;
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

// D7's postgres counterpart is a real delete; here the table's TTL already does it, and a sweep
// would be a full-table scan of a table this repo shares with issues. Reported rather than silently
// skipped, so `relayService.purgeExpired` can say which backend did what.
async function purgeExpiredPairings() {
  return { pairings: 0, ttlManaged: true };
}

// ── Devices ──

// device: { deviceId, ownerUserId, orgIds, deploymentOrigin, devicePublicKey, deviceName,
//           protocolVersions, browsers, loopbackPort, createdAt, lastSeenAt, revokedAt }
async function createDevice(device) {
  const orgId = (device.orgIds || [])[0];
  const item = { ...device, PK: devicePK(orgId, device.deviceId), SK: DEVICE_SK };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  await docClient.send(new PutCommand({
    TableName: TABLE,
    Item: {
      PK: ownerPK(orgId, device.ownerUserId),
      SK: ownerSK(device.deviceId),
      deviceId: device.deviceId,
    },
  }));
  // The key index (RLY-4-11, D4). Written only when the record carries a key id, so a row from
  // before this ticket is simply not in it — superseding also searches the owner's own list by
  // public key, which is what covers those.
  if (device.deviceKeyId) {
    await docClient.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: keyPK(orgId, device.deviceKeyId),
        SK: ownerSK(device.deviceId),
        deviceId: device.deviceId,
      },
    }));
  }
  return strip(item);
}

async function getDevice(orgId, deviceId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: devicePK(orgId, deviceId), SK: DEVICE_SK },
  }));
  return strip(Item);
}

// The owner's devices in this org. The index Query gives the ids, and the records are read in one
// BatchGet — a user has a handful of computers, not a table's worth.
async function listDevicesByOwner(orgId, ownerUserId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": ownerPK(orgId, ownerUserId), ":sk": "DEVICE#" },
  }));
  const ids = (Items || []).map(i => i.deviceId).filter(Boolean);
  if (!ids.length) return [];

  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const r = await docClient.send(new BatchGetCommand({
      RequestItems: {
        [TABLE]: { Keys: chunk.map(id => ({ PK: devicePK(orgId, id), SK: DEVICE_SK })) },
      },
    }));
    out.push(...((r.Responses || {})[TABLE] || []).map(strip));
  }
  out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return out;
}

// Every registration of one computer in this org, whoever owns it (RLY-4-11, D4). Same shape as the
// owner index: the ids come from a Query and the records from a BatchGet.
async function listDevicesByKeyId(orgId, deviceKeyId) {
  if (!deviceKeyId) return [];
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": keyPK(orgId, deviceKeyId), ":sk": "DEVICE#" },
  }));
  const ids = (Items || []).map(i => i.deviceId).filter(Boolean);
  if (!ids.length) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const r = await docClient.send(new BatchGetCommand({
      RequestItems: {
        [TABLE]: { Keys: chunk.map(id => ({ PK: devicePK(orgId, id), SK: DEVICE_SK })) },
      },
    }));
    out.push(...((r.Responses || {})[TABLE] || []).map(strip));
  }
  out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return out;
}

// Revocation is idempotent: a second call overwrites revokedAt with the same meaning rather than
// failing, because the caller's intent ("this device must not be used") is already satisfied.
async function revokeDevice(orgId, deviceId, { revokedAt = new Date().toISOString() } = {}) {
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: devicePK(orgId, deviceId), SK: DEVICE_SK },
      UpdateExpression: "SET revokedAt = :at",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":at": revokedAt },
      ReturnValues: "ALL_NEW",
    }));
    return strip(r.Attributes);
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

// IST-122 R: the device's approved-browser list, replaced whole (a browser the app revoked is kept
// with its `revokedAt`, so a re-pairing of the same computer does not carry it over). With `expected`
// the write happens only while the stored list is still that one — the list it was computed from — and
// answers null otherwise, as for a missing device; the caller re-reads.
async function setDeviceBrowsers(orgId, deviceId, browsers, { expected } = {}) {
  const values = { ":b": browsers };
  let condition = "attribute_exists(PK)";
  if (expected !== undefined) {
    values[":prev"] = expected;
    // A device written before the field existed has no list; an empty one is what it was read as.
    condition += expected.length
      ? " AND browsers = :prev"
      : " AND (attribute_not_exists(browsers) OR browsers = :prev)";
  }
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: devicePK(orgId, deviceId), SK: DEVICE_SK },
      UpdateExpression: "SET browsers = :b",
      ConditionExpression: condition,
      ExpressionAttributeValues: values,
      ReturnValues: "ALL_NEW",
    }));
    return strip(r.Attributes);
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

// `deviceName` is optional and only written when the caller passes one — the heartbeat carries it
// when the machine has been renamed (RLY-5-72), and every other caller leaves the stored name alone.
async function touchDevice(orgId, deviceId, { lastSeenAt = new Date().toISOString(), deviceName } = {}) {
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: devicePK(orgId, deviceId), SK: DEVICE_SK },
      UpdateExpression: deviceName === undefined
        ? "SET lastSeenAt = :at"
        : "SET lastSeenAt = :at, deviceName = :name",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: deviceName === undefined
        ? { ":at": lastSeenAt }
        : { ":at": lastSeenAt, ":name": deviceName },
      ReturnValues: "ALL_NEW",
    }));
    return strip(r.Attributes);
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

module.exports = {
  createPairing, getPairing, findPairing, consumePairing,
  putPairingProposal, recordPairingResult, claimPairingResult, purgeExpiredPairings,
  createDevice, getDevice, listDevicesByOwner, listDevicesByKeyId, revokeDevice, touchDevice,
  setDeviceBrowsers,
};
