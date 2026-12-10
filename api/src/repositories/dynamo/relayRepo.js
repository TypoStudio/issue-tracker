// relayRepo (DynamoDB implementation) — the server relay's command queue, event log, key envelopes
// and per-user usage counters (RLY-4-2, dev plan D3).
//
// Data access only. Who may read a conversation, how big an envelope may be and when a command has
// expired are relayService's business.
//
// **Envelopes are opaque strings here and everywhere else.** This file stores and returns them; it
// never looks inside one. The server is a carrier of ciphertext (the v1 protocol README (removed in IST-122) §6), and
// the only fields it is allowed to know are the outer metadata the *caller* hands it as named
// arguments — never something read back out of the envelope.
//
// Table: DYNAMODB_ISSUES_TABLE (fallback IssueItems), the same table the devices, triggers and the
// agent job queue live in.
//
//   PK = ORG#<orgId>#RELAY#<deviceId>      SK = CMD#<isoTs>#<commandId>      a queued command (ttl)
//                                          SK = CMDID#<commandId>            id → sort key pointer (ttl)
//   PK = ORG#<orgId>#RELAYCONV#<convId>    SK = META                         owner/device binding
//                                          SK = EVT#<gen>#<seq>#<kind>       an event (ttl)
//                                          SK = KEY#<keyGen>#<browserKeyId>  a record-key envelope (ttl)
//                                          SK = ATT#<attachmentId>           an encrypted attachment (ttl)
//   PK = ORG#<orgId>#RELAYUSE#<userId>     SK = TOTALS                       usage counters (no ttl)
//
// Three of those five are not in D3's sketch, and each buys something D3's four lines cannot:
//
//   CMDID#  — enqueue has to be idempotent on (org, device, commandId), but the queue's sort key
//             embeds a timestamp the retrying caller does not know. The pointer is the lookup by
//             id, written in the same transaction as the command so the two cannot disagree.
//   META    — the server holds no conversation table (conversations live in the app), yet it must
//             answer "is this your conversation?" without reading a single event. The first writer
//             binds the conversation to an owner and a device; everyone else is a stranger and gets
//             404. Deleting it is what "share off" means.
//   TOTALS  — the 100 MiB-per-user quota is a question about rows spread across every device and
//             conversation that user owns. Counting them on each write would be a scan, so writes
//             ADD to a counter in the same transaction instead.
//
// `<gen>` and `<seq>` are zero-padded (10 and 20 digits) because Dynamo sorts strings, and
// `EVT#0#10` must not sort before `EVT#0#9`. The padding is an encoding detail of the sort key;
// the domain objects carry plain numbers, and the postgres implementation stores the same padded
// string in a `cursor_key` column so both backends hand out interchangeable cursors.
//
// Every key starts with ORG#<orgId>#, so an org hard delete sweeps the relay with everything else
// (orgService.deleteOrg).
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  TransactWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

const queuePK = (orgId, deviceId) => {
  if (!orgId) throw new Error("relayRepo: orgId is required");
  if (!deviceId) throw new Error("relayRepo: deviceId is required");
  return `ORG#${orgId}#RELAY#${deviceId}`;
};
const convPK = (orgId, conversationId) => {
  if (!orgId) throw new Error("relayRepo: orgId is required");
  if (!conversationId) throw new Error("relayRepo: conversationId is required");
  return `ORG#${orgId}#RELAYCONV#${conversationId}`;
};
const usePK = (orgId, userId) => {
  if (!orgId) throw new Error("relayRepo: orgId is required");
  if (!userId) throw new Error("relayRepo: ownerUserId is required");
  return `ORG#${orgId}#RELAYUSE#${userId}`;
};

const pad = (n, width) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(width, "0");
const cmdSK = (createdAt, commandId) => `CMD#${createdAt}#${commandId}`;
const cmdIdSK = (commandId) => `CMDID#${commandId}`;
// `kind` is in the key, not just an attribute. A snapshot's `seq` is defined as the highest event
// seq it covers (protocol §4), so a snapshot and an event legitimately share (generation, seq) — and
// without the kind one would overwrite the other and an event would vanish silently.
const evtSK = (generation, seq, kind = "event") => `${evtSeqPrefix(generation, seq)}#${kind}`;
// The same key without the kind. Used as an inclusive range bound, where it sorts below every kind
// at that seq.
const evtSeqPrefix = (generation, seq) => `EVT#${pad(generation, 10)}#${pad(seq, 20)}`;
const keySK = (keyGeneration, browserKeyId) => `KEY#${pad(keyGeneration, 10)}#${browserKeyId}`;
// RLY-4-6. One row per encrypted attachment object; the bytes themselves are in S3.
const attSK = (attachmentId) => `ATT#${attachmentId}`;
const CONV_SK = "META";
const USE_SK = "TOTALS";

// The character after "#" (0x23 → 0x24). An inclusive BETWEEN with this as the upper bound covers
// every "<prefix>#…" key and nothing else, which is how a prefix range is expressed without
// mixing `begins_with` and `>` on one sort key (Dynamo allows only one condition per key).
const prefixEnd = (prefix) => `${prefix.slice(0, -1)}$`;

function strip(item) {
  if (!item) return null;
  const { PK, SK, ttl, ...rest } = item;
  return rest;
}

const epochSec = (ms) => Math.floor(ms / 1000);

// Only a fallback. relayService passes the deployment's configured window on every write; this keeps
// a forgotten argument from producing a NaN ttl, which Dynamo rejects and which would otherwise turn
// a retention bug into a write outage.
const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// Dynamo stops a Query at 1 MB and hands back a continuation key. For a page of commands that is
// fine — the caller asked for a page. For "how many are pending", "every key envelope" and "delete
// everything under this conversation" it is not: a partial answer there would loosen a quota, hide a
// key envelope, or leave rows behind after a share-off. Those three paginate.
async function queryAll(params) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await docClient.send(new QueryCommand({ ...params, ExclusiveStartKey }));
    items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

function conditionFailed(err) {
  if (!err) return false;
  if (err.name === "ConditionalCheckFailedException") return true;
  const reasons = err.CancellationReasons;
  return Array.isArray(reasons) && reasons.some(r => r && r.Code === "ConditionalCheckFailed");
}

// ── Conversation binding ───────────────────────────────────────────────────────────────────────

async function getConversation(orgId, conversationId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: convPK(orgId, conversationId), SK: CONV_SK },
  }));
  return strip(Item);
}

// First writer wins, and the winner is whoever the caller says it is. A second call by the same
// owner is a no-op; a second call by anybody else leaves the original standing, which is what makes
// the ownership check above trustworthy.
async function ensureConversation(orgId, conversationId, { ownerUserId, deviceId, createdAt = new Date().toISOString() }) {
  const item = {
    PK: convPK(orgId, conversationId),
    SK: CONV_SK,
    conversationId,
    orgId,
    ownerUserId,
    deviceId: deviceId || null,
    createdAt,
  };
  try {
    await docClient.send(new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK)",
    }));
    return strip(item);
  } catch (e) {
    if (conditionFailed(e)) return getConversation(orgId, conversationId);
    throw e;
  }
}

// ── Usage counters ─────────────────────────────────────────────────────────────────────────────

// The TransactWrite fragment that moves a user's totals. Signed deltas, so a delete passes negatives
// and the same code path serves both directions.
function usageDelta(orgId, ownerUserId, { items = 0, bytes = 0, commands = 0, events = 0, keyEnvelopes = 0, attachments = 0 }) {
  return {
    Update: {
      TableName: TABLE,
      Key: { PK: usePK(orgId, ownerUserId), SK: USE_SK },
      UpdateExpression:
        "ADD #items :items, #bytes :bytes, #commands :commands, #events :events, #keys :keys, #att :att "
        + "SET ownerUserId = if_not_exists(ownerUserId, :uid), orgId = if_not_exists(orgId, :org)",
      ExpressionAttributeNames: {
        "#items": "items", "#bytes": "bytes", "#commands": "commands", "#events": "events", "#keys": "keyEnvelopes",
        "#att": "attachments",
      },
      ExpressionAttributeValues: {
        ":items": items, ":bytes": bytes, ":commands": commands, ":events": events, ":keys": keyEnvelopes,
        ":att": attachments, ":uid": ownerUserId, ":org": orgId,
      },
    },
  };
}

async function applyUsage(orgId, ownerUserId, delta) {
  if (!ownerUserId) return;
  const { Update } = usageDelta(orgId, ownerUserId, delta);
  await docClient.send(new UpdateCommand(Update));
}

// Counters never go negative in the domain, but a lost decrement would make them, and a negative
// stored byte count would hand a user unlimited quota. Clamped on read rather than on write: the
// write is the thing that has to stay a single atomic ADD.
function usageToDomain(item, orgId, userId) {
  const n = (v) => Math.max(0, Number(v || 0));
  return {
    orgId,
    ownerUserId: userId,
    items: n(item && item.items),
    bytes: n(item && item.bytes),
    commands: n(item && item.commands),
    events: n(item && item.events),
    keyEnvelopes: n(item && item.keyEnvelopes),
    attachments: n(item && item.attachments),
  };
}

async function usage(orgId, userId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: usePK(orgId, userId), SK: USE_SK },
  }));
  return usageToDomain(Item, orgId, userId);
}

// ── Commands (browser → device) ────────────────────────────────────────────────────────────────

async function getCommandBySortKey(orgId, deviceId, sk) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: queuePK(orgId, deviceId), SK: sk },
  }));
  return strip(Item);
}

async function getCommand(orgId, deviceId, commandId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: queuePK(orgId, deviceId), SK: cmdIdSK(commandId) },
  }));
  if (!Item || !Item.cursor) return null;
  return getCommandBySortKey(orgId, deviceId, Item.cursor);
}

// Idempotent on (orgId, deviceId, commandId).
//   { created: true,  command }  — enqueued
//   { created: false, command }  — this commandId was already queued; the stored one is returned
//                                  unchanged, envelope included, because a retry must not be able
//                                  to swap the ciphertext under a commandId the app already saw.
//
// The command, its id pointer and the owner's usage counters move in one transaction: a pointer
// without a command would make the id permanently unusable, and a command without its bytes counted
// would be free storage.
async function enqueueCommand(orgId, deviceId, {
  commandId,
  conversationId,
  browserKeyId,
  ownerUserId,
  envelope,
  sizeBytes,
  expiresAtMs,
  createdAt = new Date().toISOString(),
  retentionMs = DEFAULT_RETENTION_MS,
}) {
  const existing = await getCommand(orgId, deviceId, commandId);
  if (existing) return { created: false, command: existing };

  const cursor = cmdSK(createdAt, commandId);
  const command = {
    commandId,
    conversationId,
    deviceId,
    orgId,
    ownerUserId,
    browserKeyId,
    envelope,
    sizeBytes: Number(sizeBytes) || 0,
    expiresAtMs: expiresAtMs == null ? null : Number(expiresAtMs),
    state: "pending",
    ackedAt: null,
    resultEnvelope: null,
    resultSizeBytes: 0,
    cursor,
    createdAt,
  };
  const ttl = epochSec(new Date(createdAt).getTime() + retentionMs);

  try {
    await docClient.send(new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: TABLE,
            Item: { ...command, PK: queuePK(orgId, deviceId), SK: cursor, ttl },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        {
          Put: {
            TableName: TABLE,
            Item: { PK: queuePK(orgId, deviceId), SK: cmdIdSK(commandId), commandId, cursor, ttl },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        usageDelta(orgId, ownerUserId, { items: 1, commands: 1, bytes: command.sizeBytes }),
      ],
    }));
    return { created: true, command };
  } catch (e) {
    if (conditionFailed(e)) {
      // Two enqueues of the same id arriving together: the loser reports the winner's row.
      const won = await getCommand(orgId, deviceId, commandId);
      if (won) return { created: false, command: won };
    }
    throw e;
  }
}

// The device's queue in sort-key order, which is (createdAt, commandId) order. `afterCursor` is
// exclusive, so a device that keeps the last cursor it saw can never skip a command or see one
// twice — the two failure modes of a polling queue.
async function listCommands(orgId, deviceId, { afterCursor, limit = 50 } = {}) {
  const lo = afterCursor || "CMD#";
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK BETWEEN :lo AND :hi",
    ExpressionAttributeValues: { ":pk": queuePK(orgId, deviceId), ":lo": lo, ":hi": prefixEnd("CMD#") },
    // +1 because `lo` is inclusive in Dynamo and exclusive in the contract: the cursor row itself
    // may come back and is dropped below.
    Limit: Math.min(500, Math.max(1, Number(limit) || 50)) + 1,
  }));
  const rows = (Items || []).filter(i => !afterCursor || i.SK > afterCursor);
  const items = rows.slice(0, Math.min(500, Math.max(1, Number(limit) || 50))).map(strip);
  return { items, cursor: items.length ? items[items.length - 1].cursor : (afterCursor || null) };
}

// How deep this device's queue is and how long the oldest thing in it has been waiting.
//
// One query for both (RLY-5-6): "50 commands pending" and "the oldest has been pending 40 minutes"
// are different facts — a deep queue that is draining is healthy and a queue of one that has not
// moved since morning is not — and asking twice would let them disagree.
//
// `createdAt` rather than the sort key's timestamp even though the two are the same string: the
// padding and the `#<commandId>` suffix are an encoding detail of the key, and the domain object is
// what the caller reads. Projected, so nothing pulls an envelope back to count it.
async function pendingSummary(orgId, deviceId) {
  const rows = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK BETWEEN :lo AND :hi",
    FilterExpression: "#s = :pending",
    ExpressionAttributeNames: { "#s": "state", "#c": "createdAt" },
    ExpressionAttributeValues: { ":pk": queuePK(orgId, deviceId), ":lo": "CMD#", ":hi": prefixEnd("CMD#"), ":pending": "pending" },
    ProjectionExpression: "SK, #c",
  });
  let oldestCreatedAt = null;
  for (const row of rows) {
    if (row.createdAt && (oldestCreatedAt === null || row.createdAt < oldestCreatedAt)) {
      oldestCreatedAt = row.createdAt;
    }
  }
  return { count: rows.length, oldestCreatedAt };
}

async function countPendingCommands(orgId, deviceId) {
  return (await pendingSummary(orgId, deviceId)).count;
}

// Records the device's own report about a command it was handed.
//
// Monotonic: `stateRank` is supplied by the service, and a rank that does not advance leaves the row
// alone and returns it unchanged. An out-of-order or retried ack is therefore not an error — the
// device is polling over a network and must not be pushed into a failure path by a duplicate.
async function ackCommand(orgId, deviceId, commandId, {
  state,
  stateRank,
  resultEnvelope = null,
  resultSizeBytes = 0,
  ackedAt = new Date().toISOString(),
} = {}) {
  const pointer = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: queuePK(orgId, deviceId), SK: cmdIdSK(commandId) },
  }));
  const cursor = pointer.Item && pointer.Item.cursor;
  if (!cursor) return null;

  const current = await getCommandBySortKey(orgId, deviceId, cursor);
  if (!current) return null;

  const sets = ["#s = :state", "stateRank = :rank", "ackedAt = :at"];
  const values = { ":state": state, ":rank": Number(stateRank) || 0, ":at": ackedAt, ":curRank": Number(stateRank) || 0 };
  if (resultEnvelope != null) {
    sets.push("resultEnvelope = :res", "resultSizeBytes = :resSize");
    values[":res"] = resultEnvelope;
    values[":resSize"] = Number(resultSizeBytes) || 0;
  }

  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { PK: queuePK(orgId, deviceId), SK: cursor },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(stateRank) OR stateRank < :curRank)",
      ExpressionAttributeNames: { "#s": "state" },
      ExpressionAttributeValues: values,
      ReturnValues: "ALL_NEW",
    }));
    const updated = strip(r.Attributes);
    const added = (Number(resultSizeBytes) || 0) - (Number(current.resultSizeBytes) || 0);
    if (added !== 0) await applyUsage(orgId, current.ownerUserId, { bytes: added });
    return updated;
  } catch (e) {
    if (conditionFailed(e)) return current; // the rank did not advance — the recorded state stands
    throw e;
  }
}

// ── Events (device → browser) ──────────────────────────────────────────────────────────────────

// Unique on (conversationId, generation, seq). A repeated append is not an error: the device keeps
// an outbox and re-sends whatever it has not seen acknowledged, so a duplicate is the normal
// consequence of a lost response. The stored row wins.
async function appendEvent(orgId, conversationId, {
  deviceId,
  ownerUserId,
  generation = 0,
  seq,
  kind = "event",
  envelope,
  sizeBytes,
  createdAt = new Date().toISOString(),
  retentionMs = DEFAULT_RETENTION_MS,
}) {
  const sk = evtSK(generation, seq, kind);
  const event = {
    conversationId,
    orgId,
    deviceId,
    ownerUserId,
    generation: Number(generation) || 0,
    seq: Number(seq),
    kind,
    envelope,
    sizeBytes: Number(sizeBytes) || 0,
    cursor: sk,
    createdAt,
  };
  const ttl = epochSec(new Date(createdAt).getTime() + retentionMs);

  try {
    await docClient.send(new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: TABLE,
            Item: { ...event, PK: convPK(orgId, conversationId), SK: sk, ttl },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        usageDelta(orgId, ownerUserId, { items: 1, events: 1, bytes: event.sizeBytes }),
      ],
    }));
    return { created: true, event };
  } catch (e) {
    if (conditionFailed(e)) {
      const { Item } = await docClient.send(new GetCommand({
        TableName: TABLE,
        Key: { PK: convPK(orgId, conversationId), SK: sk },
      }));
      return { created: false, event: strip(Item) };
    }
    throw e;
  }
}

// `afterSeq` is exclusive. With `generation` the range is one generation's slice; without it every
// generation is walked in (generation, seq) order and `afterSeq` is applied per row — which is what
// a browser reconnecting without knowing the current execution generation needs.
async function listEvents(orgId, conversationId, { afterSeq, generation, kind, limit = 100 } = {}) {
  const cap = Math.min(500, Math.max(1, Number(limit) || 100));
  const hasGen = generation != null && generation !== "";
  const after = afterSeq == null || afterSeq === "" ? -1 : Number(afterSeq);

  // Inclusive lower bound, and deliberately without the kind suffix so it sorts below every kind at
  // that seq; the `seq > after` filter below is what makes `afterSeq` exclusive.
  const lo = hasGen ? evtSeqPrefix(generation, Math.max(0, after)) : "EVT#";
  const hi = hasGen ? prefixEnd(`EVT#${pad(generation, 10)}#`) : prefixEnd("EVT#");

  // `kind` filters rather than narrows the range: it is the last key segment, so a range would not
  // help, and one conversation's page is small.
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK BETWEEN :lo AND :hi",
    ...(kind ? { FilterExpression: "#k = :kind", ExpressionAttributeNames: { "#k": "kind" }, ExpressionAttributeValues: { ":pk": convPK(orgId, conversationId), ":lo": lo, ":hi": hi, ":kind": kind } }
             : { ExpressionAttributeValues: { ":pk": convPK(orgId, conversationId), ":lo": lo, ":hi": hi } }),
    Limit: cap + 1,
  }));
  const rows = (Items || [])
    .map(strip)
    .filter(e => Number(e.seq) > after)
    .slice(0, cap);
  return {
    items: rows,
    cursor: rows.length ? Number(rows[rows.length - 1].seq) : after,
    generation: hasGen ? Number(generation) : (rows.length ? Number(rows[rows.length - 1].generation) : null),
  };
}

// ── Record-key envelopes (device → one approved browser) ───────────────────────────────────────

// One row per (conversation, keyGeneration, browserKeyId). Re-uploading the same one replaces it —
// the app may legitimately re-wrap a key after a browser re-approval, and "같은 기록의 암호화 객체를
// 여러 번 업로드해도 명령 실행 권한이 생기지 않아야 한다" (design §7.2) means a repeat must be
// harmless, not refused. The byte delta keeps the quota honest across the replacement.
async function putKeyEnvelope(orgId, conversationId, {
  keyGeneration,
  browserKeyId,
  ownerUserId,
  deviceId = null,
  envelope,
  sizeBytes,
  createdAt = new Date().toISOString(),
  retentionMs = DEFAULT_RETENTION_MS,
}) {
  const sk = keySK(keyGeneration, browserKeyId);
  const { Item: prev } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: convPK(orgId, conversationId), SK: sk },
  }));

  const row = {
    conversationId,
    orgId,
    ownerUserId,
    deviceId,
    keyGeneration: Number(keyGeneration) || 0,
    browserKeyId,
    envelope,
    sizeBytes: Number(sizeBytes) || 0,
    createdAt,
  };
  await docClient.send(new PutCommand({
    TableName: TABLE,
    Item: { ...row, PK: convPK(orgId, conversationId), SK: sk, ttl: epochSec(new Date(createdAt).getTime() + retentionMs) },
  }));

  await applyUsage(orgId, ownerUserId, {
    items: prev ? 0 : 1,
    keyEnvelopes: prev ? 0 : 1,
    bytes: row.sizeBytes - (Number(prev && prev.sizeBytes) || 0),
  });
  return { created: !prev, keyEnvelope: row };
}

// Every generation's envelope for one browser key, oldest first, so a browser that was approved for
// past history reads the keys it is entitled to and nothing else. Without a key id the whole set
// comes back — only the owner ever gets that far, and the app needs it to audit what it uploaded.
async function listKeyEnvelopes(orgId, conversationId, browserKeyId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK BETWEEN :lo AND :hi",
    ExpressionAttributeValues: { ":pk": convPK(orgId, conversationId), ":lo": "KEY#", ":hi": prefixEnd("KEY#") },
  });
  return items
    .map(strip)
    .filter(k => !browserKeyId || k.browserKeyId === browserKeyId);
}

// ── Attachment metadata (RLY-4-6) ──────────────────────────────────────────────────────────────

// What the server knows about an encrypted attachment, which is three fields and no fourth.
//
// Design §7.1 lists what the relay may hold: "불투명 대화·명령·객체 ID … 암호문 크기". The file's
// name and media type are in the sealed manifest the app writes as chunk 0, so they are not here
// and cannot be — a column for them would be a column somebody eventually fills.
//
// The row lives in the conversation's own partition, beside the events and key envelopes, so
// `deleteConversationData` sweeps it with everything else on share-off and an org hard delete
// reaches it through the same `ORG#<orgId>#` prefix.
async function putConversationAttachment(orgId, conversationId, {
  attachmentId,
  ownerUserId,
  deviceId = null,
  sizeBytes,
  createdAt = new Date().toISOString(),
  retentionMs = DEFAULT_RETENTION_MS,
}) {
  const sk = attSK(attachmentId);
  const { Item: prev } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: convPK(orgId, conversationId), SK: sk },
  }));

  const row = {
    conversationId,
    orgId,
    ownerUserId,
    deviceId,
    attachmentId,
    sizeBytes: Number(sizeBytes) || 0,
    createdAt: prev ? prev.createdAt : createdAt,
  };
  await docClient.send(new PutCommand({
    TableName: TABLE,
    Item: { ...row, PK: convPK(orgId, conversationId), SK: sk, ttl: epochSec(new Date(createdAt).getTime() + retentionMs) },
  }));

  // Re-presigning the same id is a retry, not a second file: the delta is the size difference so a
  // retry that re-declares the same size moves the quota by zero.
  await applyUsage(orgId, ownerUserId, {
    items: prev ? 0 : 1,
    attachments: prev ? 0 : 1,
    bytes: row.sizeBytes - (Number(prev && prev.sizeBytes) || 0),
  });
  return { created: !prev, attachment: row };
}

async function getConversationAttachment(orgId, conversationId, attachmentId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: convPK(orgId, conversationId), SK: attSK(attachmentId) },
  }));
  return strip(Item);
}

async function listConversationAttachments(orgId, conversationId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK BETWEEN :lo AND :hi",
    ExpressionAttributeValues: { ":pk": convPK(orgId, conversationId), ":lo": "ATT#", ":hi": prefixEnd("ATT#") },
  });
  return items.map(strip);
}

// Used when the app refuses a remote upload after decrypting it: the object is deleted from the
// bucket and the row that counted its bytes has to go with it, or the quota keeps the refusal.
async function deleteConversationAttachment(orgId, conversationId, attachmentId) {
  const row = await getConversationAttachment(orgId, conversationId, attachmentId);
  if (!row) return null;
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: convPK(orgId, conversationId), SK: attSK(attachmentId) },
  }));
  await applyUsage(orgId, row.ownerUserId, {
    items: -1, attachments: -1, bytes: -(Number(row.sizeBytes) || 0),
  });
  return row;
}

// ── Deletion and retention ─────────────────────────────────────────────────────────────────────

// Share off, and the server copy goes (design §7: "공유 해제 후에는 업로드를 중단하고 서버 복사본
// 삭제를 요청하며"). Everything under the conversation partition: events, key envelopes and the
// owner binding itself, so a later re-share starts a fresh binding.
//
// Queued commands are *not* deleted here. They live under the device partition, keyed by device
// rather than conversation, and a command already handed to an app cannot be un-handed — it expires
// with the retention window like everything else.
async function deleteConversationData(orgId, conversationId) {
  const pk = convPK(orgId, conversationId);
  const rows = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": pk },
  });

  const counts = { events: 0, keyEnvelopes: 0, attachments: 0, conversations: 0 };
  const perOwner = new Map();
  const bump = (ownerUserId, delta) => {
    if (!ownerUserId) return;
    const cur = perOwner.get(ownerUserId) || { items: 0, bytes: 0, events: 0, keyEnvelopes: 0, attachments: 0 };
    for (const [k, v] of Object.entries(delta)) cur[k] = (cur[k] || 0) + v;
    perOwner.set(ownerUserId, cur);
  };

  for (const row of rows) {
    await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: pk, SK: row.SK } }));
    if (String(row.SK).startsWith("EVT#")) {
      counts.events += 1;
      bump(row.ownerUserId, { items: -1, events: -1, bytes: -(Number(row.sizeBytes) || 0) });
    } else if (String(row.SK).startsWith("KEY#")) {
      counts.keyEnvelopes += 1;
      bump(row.ownerUserId, { items: -1, keyEnvelopes: -1, bytes: -(Number(row.sizeBytes) || 0) });
    } else if (String(row.SK).startsWith("ATT#")) {
      // The row only. The S3 objects are deleted by `relayAttachmentService.purgeConversation`,
      // which the service calls in the same breath — a repo has no business holding a bucket.
      counts.attachments += 1;
      bump(row.ownerUserId, { items: -1, attachments: -1, bytes: -(Number(row.sizeBytes) || 0) });
    } else if (row.SK === CONV_SK) {
      counts.conversations += 1;
    }
  }
  for (const [ownerUserId, delta] of perOwner) await applyUsage(orgId, ownerUserId, delta);
  return counts;
}

// Retention on DynamoDB is the table's TTL attribute, not a job.
//
// Every command, event and key envelope carries `ttl`, so the 30-day window is enforced by the
// service that owns the table rather than by a cron this deployment may never run. Dynamo's
// deletion can lag by days, which matters wherever a stale row would change an answer — and here it
// does not: reads are scoped to a conversation or device the caller already owns, and `expiresAtMs`
// is compared explicitly by relayService. A sweep would be a full table scan for rows Dynamo is
// already removing, so this reports what it did (nothing) and says why.
async function purgeExpired() {
  return { ttlManaged: true, commands: 0, events: 0, keyEnvelopes: 0 };
}

module.exports = {
  getConversation,
  ensureConversation,
  enqueueCommand,
  getCommand,
  listCommands,
  countPendingCommands,
  pendingSummary,
  ackCommand,
  appendEvent,
  listEvents,
  putKeyEnvelope,
  listKeyEnvelopes,
  putConversationAttachment,
  getConversationAttachment,
  listConversationAttachments,
  deleteConversationAttachment,
  deleteConversationData,
  usage,
  purgeExpired,
};
