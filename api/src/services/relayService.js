// RLY-4-2 — the server relay: a command queue, an event log and a set of key envelopes, none of
// which the server can read (design-browser-desktop-agent.md §7, the v1 protocol README (removed in IST-122) §6).
//
// The whole file is written around one sentence from the design: 중계 서버와 중계 DB·객체 저장소·
// 백업에는 복호화 키를 두지 않는다. What follows from that is not "be careful with the payload" but
// a different shape of service — there is nothing here that inspects a request's meaning, because
// the meaning is inside ciphertext the server cannot open. What is left is exactly four jobs:
//
//   1. routing        — put this envelope in that device's queue, hand that device's events to the
//                       browser that owns the conversation.
//   2. authorization  — on outer metadata and the authenticated identity only. Owner-only
//                       everywhere; somebody else's device or conversation does not exist (404), a
//                       browser key the device never approved is refused (403).
//   3. accounting     — sizes, counts and rates, so a relay cannot be used as free storage.
//   4. retention      — a 30-day window, because a copy nobody can read is still a copy.
//
// **The envelope is an opaque string.** This service never parses one — there is no JSON-parsing call
// anywhere in this file, and a test greps for one (`relayQueue.test.js`). Where outer metadata is
// needed for routing, it is read from the *request body express already parsed*, from a fixed
// whitelist (`OUTER_FIELDS`), and then cross-checked against the URL and the authenticated caller.
// Nothing else about an envelope is ever looked at, and nothing inside the ciphertext can be.
//
// Logging follows from the same rule (design §7.1: "HTTP 본문과 URL·분석·오류 로그에 평문 업무
// 데이터나 키를 넣지 않는다"). Every line this service logs goes through `log()`, which copies a
// fixed set of metadata keys and drops everything else, so an envelope cannot reach a log by being
// passed to a logger that happened to accept an object. A test greps this file for that too.

const { EventEmitter } = require("node:events");
const { t } = require("../i18n");
const { getRepos } = require("../repositories");
const {
  RELAY_PROTOCOL_VERSIONS,
  relayDeploymentOrigin,
  relayLimits,
  isRelayLongPollEnabled,
} = require("../config/relay");

const relayRepo = () => getRepos().relayRepo;
const deviceRepo = () => getRepos().deviceRepo;

// The ack states a device may report, and their rank. Exactly the three the protocol records
// (the v1 protocol README (removed in IST-122) §8: `command.accepted | rejected | completed`) — no more, because a
// state the app never produces is a state nothing can be reasoned about.
//
// The rank is what makes an ack monotonic: a retried or out-of-order report whose rank does not
// advance leaves the record alone and answers with what is stored. A device polling over a network
// must not be pushed into a failure path by a duplicate, and a 4xx there would make it give up.
const ACK_STATES = { accepted: 1, rejected: 2, completed: 2 };

// The only outer envelope fields this server reads, and it reads them from the parsed request body.
//
// Five of the six decide routing or authorization and are cross-checked against the URL and the
// caller (`deploymentId`, `targetId`, `conversationId`, `seq`, `expiresAtMs`); `protocolVersion` is
// the cheap early refusal README §6 already promises. Everything else in the envelope —
// `keyGeneration`, `senderId`, `direction`, `ciphertext`, `signature` — is carried and stored
// untouched. All nine are AAD fields, so the server could not alter one without breaking the AEAD
// even if it wanted to (protocol §2.1).
const OUTER_FIELDS = ["protocolVersion", "deploymentId", "targetId", "conversationId", "seq", "expiresAtMs"];

// Ids appear inside storage sort keys (`CMD#<isoTs>#<commandId>`, `KEY#<gen>#<browserKeyId>`), so a
// `#` in one would let a caller forge a key in another range. Bounded and punctuation-free for that
// reason, not for tidiness.
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

// The reserved conversation id for commands that are not about a conversation — capabilities,
// runners, templates, workspaces (protocol §2.3). It is a *shared* literal: every user in an org
// uses the same `-`, so it must never be bound to an owner the way a real conversation id is, or
// the first person to send a control command would own `-` and everybody else would get 404.
//
// Nothing is lost by not binding it. A control command is authorised through the device, which is
// owner-only already, and there is no event stream or key envelope under `-` to protect.
const CONTROL_CONVERSATION = "-";

// A record's kind, declared by the device and part of the event key (protocol §4, `RecordKind`).
// Snapshots and events share a numbering space — a snapshot's `seq` is the highest event seq it
// covers — so without this in the key, uploading a snapshot at (generation, N) would land on the
// event at (generation, N) and one of the two would silently replace the other.
//
// The server does not interpret the value; it only keeps the two apart and hands it back. Bounded
// and lowercase so it is safe in a sort key, but not an enum: a new record kind is a protocol
// change the relay should carry without a server release.
const KIND_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const DEFAULT_KIND = "event";

// What may appear in a log line from this file. A whitelist rather than a denylist: the failure mode
// worth preventing is somebody logging an object that happens to carry an envelope, and only a
// whitelist survives that.
const LOGGABLE = [
  "orgId", "userId", "deviceId", "conversationId", "commandId", "browserKeyId",
  "seq", "generation", "keyGeneration", "state", "sizeBytes", "count", "code",
  "cursor", "events", "keyEnvelopes", "commands", "conversations", "ttlManaged", "waited",
  "attachments", "attachmentObjects",
];

function log(event, fields = {}) {
  const safe = {};
  for (const key of LOGGABLE) {
    if (fields[key] !== undefined) safe[key] = fields[key];
  }
  console.log(`[relay] ${event}`, safe);
}

function fail(messageKey, statusCode, errorCode, extra = {}) {
  const e = new Error(messageKey);
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  Object.assign(e, extra);
  return e;
}

function requireOrg(orgId) {
  if (!orgId) throw fail(t("errors.org.no_active_org_context"), 400, "NO_ACTIVE_ORG");
  return orgId;
}

function requireId(value, errorCode) {
  const s = String(value == null ? "" : value);
  if (!ID_PATTERN.test(s)) throw fail(t("errors.relay.invalid_id"), 400, errorCode);
  return s;
}

function requireKind(value) {
  if (value == null || value === "") return DEFAULT_KIND;
  const s = String(value);
  if (!KIND_PATTERN.test(s)) throw fail(t("errors.relay.invalid_metadata"), 400, "RELAY_INVALID_KIND");
  return s;
}

function requireInt(value, errorCode) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw fail(t("errors.relay.invalid_metadata"), 400, errorCode);
  return n;
}

// ── the envelope, as bytes we carry ────────────────────────────────────────────────────────────

// Both directions are accepted and both are stored the same way: as a string, verbatim.
//
// A device's outbox already holds a serialised frame, so it sends a string. A browser has to send an
// object, because the five routing fields above are read from it and reading them from a string
// would mean parsing — which this service does not do. `JSON.stringify` here is the only
// transformation, and it is safe precisely because the AAD is rebuilt from the byte layout rather
// than from this JSON text (protocol §2.1: "JSON 의 키 순서는 의미가 없다").
function storedEnvelope(envelope, { limits, errorCode = "RELAY_INVALID_ENVELOPE" }) {
  let text;
  if (typeof envelope === "string") text = envelope;
  else if (envelope && typeof envelope === "object" && !Array.isArray(envelope)) text = JSON.stringify(envelope);
  else throw fail(t("errors.relay.invalid_envelope"), 400, errorCode);

  if (!text.length) throw fail(t("errors.relay.invalid_envelope"), 400, errorCode);
  const sizeBytes = Buffer.byteLength(text, "utf8");
  if (sizeBytes > limits.maxEnvelopeBytes) {
    throw fail(
      t("errors.relay.envelope_too_large", undefined, { max: limits.maxEnvelopeBytes }),
      413,
      "RELAY_ENVELOPE_TOO_LARGE"
    );
  }
  return { text, sizeBytes };
}

// The outer fields, read from the parsed body and immediately checked against things the server
// already knows. This is the point the design calls out in §7.1 — "권한에 영향을 주는 바깥
// 메타데이터도 … 내부 요청과 대조하여 서버가 대상 기기·조직·프로젝트를 바꾸어 전달해도 거부한다":
// the server refuses a mismatch here, and the app refuses it again after decrypting, because a
// compromised server could otherwise route one person's ciphertext at another person's device.
function readOuter(envelope, { deviceId, conversationId }) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw fail(t("errors.relay.invalid_envelope"), 400, "RELAY_ENVELOPE_OBJECT_REQUIRED");
  }
  // A browser command travels as a §2.2 frame `{ binding, envelope }` — the signed binding rides
  // beside the outer envelope because three of its fields are in neither the AAD nor the
  // ciphertext. Events and results are bare outer envelopes. Read the routing fields from
  // whichever of the two shapes arrived; nothing else in the frame is looked at.
  const outerSource =
    envelope.envelope && typeof envelope.envelope === "object" && !Array.isArray(envelope.envelope)
      ? envelope.envelope
      : envelope;
  const outer = {};
  for (const key of OUTER_FIELDS) outer[key] = outerSource[key];

  const origin = relayDeploymentOrigin();
  if (!origin) {
    throw fail(t("errors.relay.deployment_origin_missing"), 500, "RELAY_DEPLOYMENT_ORIGIN_MISSING");
  }
  // D8. A relay that accepted another deployment's envelope would be handing its own devices
  // ciphertext keyed to a different transcript; the app would refuse it, but the queue slot, the
  // stored bytes and the routing decision would already have been spent here.
  if (outer.deploymentId !== origin) {
    throw fail(t("errors.relay.deployment_mismatch"), 400, "RELAY_DEPLOYMENT_MISMATCH");
  }
  if (!RELAY_PROTOCOL_VERSIONS.includes(Number(outer.protocolVersion))) {
    throw fail(
      t("errors.relay.protocol_unsupported", undefined, { versions: RELAY_PROTOCOL_VERSIONS.join(", ") }),
      400,
      "RELAY_PROTOCOL_UNSUPPORTED"
    );
  }
  if (outer.targetId !== deviceId) {
    throw fail(t("errors.relay.target_mismatch"), 400, "RELAY_TARGET_MISMATCH");
  }
  if (outer.conversationId !== conversationId) {
    throw fail(t("errors.relay.conversation_mismatch"), 400, "RELAY_CONVERSATION_MISMATCH");
  }
  return {
    seq: requireInt(outer.seq, "RELAY_INVALID_SEQ"),
    expiresAtMs: outer.expiresAtMs == null ? null : requireInt(outer.expiresAtMs, "RELAY_INVALID_EXPIRY"),
  };
}

// ── quotas ─────────────────────────────────────────────────────────────────────────────────────

// Per-user request rate, on the same counter mechanism as rateLimitMiddleware (RL# keys in the users
// table, TTL 5 minutes) under its own prefix so relay polling and ordinary API traffic do not eat
// each other's budget. Keyed on the *owner*, not on the device: four devices of one person share one
// allowance, which is what the design asks for ("사용자별 … 빈도를 제한한다").
//
// A counter failure passes the request through, like the middleware does. Availability first: the
// storage limits below are the ones that bound damage, and a rate limiter that fails closed would
// turn a counter outage into a total relay outage.
async function enforceRequestRate(ownerUserId) {
  const limits = relayLimits();
  const now = new Date();
  const minute = `${now.toISOString().slice(0, 16)}`;
  const key = `RLYRL#${ownerUserId}#${minute}`;
  let count = 0;
  try {
    count = await getRepos().userRepo.incrementRateCounter(key, Math.floor(Date.now() / 1000) + 5 * 60);
  } catch (err) {
    console.error("[relay] rate counter unavailable (passing through):", err?.message || err);
    return 0;
  }
  if (count > limits.maxRequestsPerMinute) {
    throw fail(
      t("errors.relay.rate_limited", undefined, { max: limits.maxRequestsPerMinute }),
      429,
      "RELAY_RATE_LIMITED",
      { retryAfterSeconds: 60 }
    );
  }
  // RLY-5-6 — the count this request landed on, for `usage` to report as `requestsLastMinute`.
  // The rate limiter is already counting; a second counter beside it would be a second number for
  // the same fact, and the one the 429 is decided on is the one worth showing. `0` when the counter
  // was unavailable, which is the same `catch` that lets the request through.
  return count;
}

// The 100 MiB ceiling, checked before a write rather than after. Counted from the usage row, so this
// is one read regardless of how many devices and conversations the user owns.
async function assertStorageRoom(orgId, ownerUserId, incomingBytes) {
  const limits = relayLimits();
  const used = await relayRepo().usage(orgId, ownerUserId);
  if (used.bytes + incomingBytes > limits.maxStoredBytesPerUser) {
    throw fail(
      t("errors.relay.storage_full", undefined, { max: limits.maxStoredBytesPerUser }),
      413,
      "RELAY_STORAGE_FULL"
    );
  }
  return used;
}

// ── access control ─────────────────────────────────────────────────────────────────────────────

// Somebody else's device is "not found", in this org or any other — the same answer relayDevice
// gives, and for the same reason: telling a stranger that a device id exists is already telling them
// something. A revoked device is 410 rather than 404 because its owner is the one asking and needs
// to know why nothing is being delivered.
async function requireOwnedDevice(orgId, userId, deviceId) {
  const device = await deviceRepo().getDevice(orgId, requireId(deviceId, "RELAY_INVALID_DEVICE_ID"));
  if (!device || device.ownerUserId !== userId) {
    throw fail(t("errors.relay.device_not_found"), 404, "DEVICE_NOT_FOUND");
  }
  if (device.revokedAt) {
    throw fail(t("errors.relay.device_revoked"), 410, "DEVICE_REVOKED");
  }
  return device;
}

// A browser key is approved by the *app*, on the target computer, and the server only ever checks
// membership of the list that approval wrote (design §7.2).
//
// The server cannot do better and must not pretend to: it holds no private key, so it cannot verify
// a browser's signature, and verifying one would mean holding keys the design forbids it to hold.
// What this check is therefore worth is precise — it stops an *authenticated owner* from queueing
// work under a key their app never approved, which is the case where the app would accept a frame it
// should have rejected only after decrypting. It is not, and is not documented as, proof that the
// caller holds the key (the v1 protocol README (removed in IST-122) §6).
function assertBrowserApproved(device, browserKeyId) {
  const keyId = requireId(browserKeyId, "RELAY_INVALID_KEY_ID");
  const approved = (device.browsers || []).some(b => b && b.browserKeyId === keyId && !b.revokedAt);
  if (!approved) {
    throw fail(t("errors.relay.browser_not_approved"), 403, "BROWSER_NOT_APPROVED");
  }
  return keyId;
}

// The conversation binding, which is the only thing the server knows about a conversation.
//
// There is no conversation table: conversations live in the app, and the server sees an opaque id
// for the first time when something is written under it. So the first writer's identity *is* the
// ownership record, and everybody else — another user, another org's copy of the same id — is told
// it does not exist.
async function requireOwnedConversation(orgId, userId, conversationId) {
  const convId = requireId(conversationId, "RELAY_INVALID_CONVERSATION_ID");
  const conv = await relayRepo().getConversation(orgId, convId);
  if (!conv || conv.ownerUserId !== userId) {
    throw fail(t("errors.relay.conversation_not_found"), 404, "CONVERSATION_NOT_FOUND");
  }
  return conv;
}

// Claims the binding for a writer, and refuses when it already belongs to somebody else. Used on
// both write paths, so a conversation id cannot be squatted: whoever wrote first keeps it.
//
// The control id is the one exception — see CONTROL_CONVERSATION.
async function bindConversation(orgId, ownerUserId, conversationId, deviceId) {
  const convId = requireId(conversationId, "RELAY_INVALID_CONVERSATION_ID");
  if (convId === CONTROL_CONVERSATION) return null;
  const conv = await relayRepo().ensureConversation(orgId, convId, { ownerUserId, deviceId });
  if (!conv || conv.ownerUserId !== ownerUserId) {
    throw fail(t("errors.relay.conversation_not_found"), 404, "CONVERSATION_NOT_FOUND");
  }
  return conv;
}

// ── the long poll ──────────────────────────────────────────────────────────────────────────────

// One in-process notifier, so a device's poll returns the moment a browser enqueues instead of after
// its full wait. Deliberately the simplest thing that works and deliberately optional: it only wakes
// listeners in *this* process, which on Lambda means the poll that sleeps and the enqueue that
// should wake it are usually in different containers. `isRelayLongPollEnabled()` is off by default
// for that reason, and with it off `wait` is accepted and ignored — a correct, chattier poll.
const notifier = new EventEmitter();
notifier.setMaxListeners(0);

const commandChannel = (orgId, deviceId) => `cmd:${orgId}:${deviceId}`;
const eventChannel = (orgId, conversationId) => `evt:${orgId}:${conversationId}`;
// One channel per command, so a browser waiting for *this* answer is woken by this ack and not by
// every other ack on the conversation.
const resultChannel = (orgId, deviceId, commandId) => `res:${orgId}:${deviceId}:${commandId}`;

function notify(channel) {
  // Never carries a payload. A notifier that passed the new row along would be one more place an
  // envelope could end up, and the listener re-reads from storage anyway.
  notifier.emit(channel);
}

function waitForChannel(channel, ms) {
  if (ms <= 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      notifier.off(channel, onWake);
      resolve(false);
    }, ms);
    function onWake() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      notifier.off(channel, onWake);
      resolve(true);
    }
    notifier.once(channel, onWake);
  });
}

// `wait` is clamped rather than validated: a client asking for 10 minutes is asking for something no
// proxy between us would tolerate, and answering it with an error would be less useful than
// answering it in 25 seconds.
function waitMillis(wait) {
  const limits = relayLimits();
  const seconds = Math.min(limits.maxLongPollSeconds, Math.max(0, Number(wait) || 0));
  return isRelayLongPollEnabled() ? seconds * 1000 : 0;
}

// ── device side: the app reads its queue and reports ───────────────────────────────────────────

async function listCommandsForDevice({ orgId, device, afterCursor, wait, limit }) {
  requireOrg(orgId);
  await enforceRequestRate(device.ownerUserId);

  const first = await relayRepo().listCommands(orgId, device.deviceId, { afterCursor, limit });
  if (first.items.length) {
    return { commands: first.items.map(toWireCommand), cursor: first.cursor, waited: false };
  }

  const ms = waitMillis(wait);
  if (ms > 0) {
    await waitForChannel(commandChannel(orgId, device.deviceId), ms);
    const again = await relayRepo().listCommands(orgId, device.deviceId, { afterCursor, limit });
    return { commands: again.items.map(toWireCommand), cursor: again.cursor, waited: true };
  }
  return { commands: [], cursor: first.cursor, waited: false };
}

// What a device is told about a command. The envelope, and metadata it already knows how to check
// itself — nothing derived, because anything derived would be the server having an opinion about
// content it cannot read.
function toWireCommand(c) {
  return {
    commandId: c.commandId,
    conversationId: c.conversationId,
    seq: c.seq == null ? null : Number(c.seq),
    expiresAtMs: c.expiresAtMs == null ? null : Number(c.expiresAtMs),
    envelope: c.envelope,
    sizeBytes: c.sizeBytes,
    state: c.state,
    createdAt: c.createdAt,
    cursor: c.cursor,
  };
}

async function ackCommand({ orgId, device, commandId, state, resultEnvelope }) {
  requireOrg(orgId);
  await enforceRequestRate(device.ownerUserId);

  const id = requireId(commandId, "RELAY_INVALID_COMMAND_ID");
  const rank = ACK_STATES[String(state)];
  if (!rank) {
    throw fail(
      t("errors.relay.invalid_state", undefined, { states: Object.keys(ACK_STATES).join(", ") }),
      400,
      "RELAY_INVALID_STATE"
    );
  }

  const limits = relayLimits();
  let result = null;
  if (resultEnvelope != null) {
    result = storedEnvelope(resultEnvelope, { limits });
    await assertStorageRoom(orgId, device.ownerUserId, result.sizeBytes);
  }

  const updated = await relayRepo().ackCommand(orgId, device.deviceId, id, {
    state,
    stateRank: rank,
    resultEnvelope: result ? result.text : null,
    resultSizeBytes: result ? result.sizeBytes : 0,
  });
  if (!updated) {
    throw fail(t("errors.relay.command_not_found"), 404, "RELAY_COMMAND_NOT_FOUND");
  }
  // Whoever is waiting on this command's result. Not the conversation's event channel: an ack does
  // not append an event, so waking an events poll would only cost it a round trip to learn nothing.
  notify(resultChannel(orgId, device.deviceId, id));
  log("command.acked", {
    orgId, deviceId: device.deviceId, commandId: id, state: updated.state, sizeBytes: result ? result.sizeBytes : 0,
  });
  return { commandId: id, state: updated.state, ackedAt: updated.ackedAt };
}

// One or many. A device batches its outbox drain, and the batch cap is what keeps a single request
// from being an unbounded write — the per-envelope and per-user limits bound the bytes, this bounds
// the number of storage round trips one request can buy.
function normalizeBatch(body, limits) {
  const items = Array.isArray(body) ? body : (Array.isArray(body && body.items) ? body.items : [body]);
  if (!items.length || items.some(i => !i || typeof i !== "object")) {
    throw fail(t("errors.relay.invalid_metadata"), 400, "RELAY_INVALID_BATCH");
  }
  if (items.length > limits.maxEventBatch) {
    throw fail(
      t("errors.relay.batch_too_large", undefined, { max: limits.maxEventBatch }),
      400,
      "RELAY_BATCH_TOO_LARGE"
    );
  }
  return items;
}

// The app reports events. `generation` is optional and defaults to 0, and that is not laziness: the
// execution generation lives *inside* the ciphertext (protocol §4.1), so the server cannot read it
// and will not ask the device to decrypt on its behalf. When the device declares one it is used as
// the grouping key; when it does not, uniqueness is (conversation, seq), which is enough — both
// fields are AAD-bound and `seq` is monotonic per conversation.
async function appendEvents({ orgId, device, body }) {
  requireOrg(orgId);
  await enforceRequestRate(device.ownerUserId);
  const limits = relayLimits();
  const items = normalizeBatch(body, limits);

  // Every envelope is sized and every conversation bound before anything is written, so a batch
  // whose tail is over quota does not leave its head stored.
  const prepared = [];
  let totalBytes = 0;
  for (const item of items) {
    const conversationId = requireId(item.conversationId, "RELAY_INVALID_CONVERSATION_ID");
    const seq = requireInt(item.seq, "RELAY_INVALID_SEQ");
    const generation = item.generation == null ? 0 : requireInt(item.generation, "RELAY_INVALID_GENERATION");
    const kind = requireKind(item.kind);
    const { text, sizeBytes } = storedEnvelope(item.envelope, { limits });
    totalBytes += sizeBytes;
    prepared.push({ conversationId, seq, generation, kind, text, sizeBytes });
  }
  await assertStorageRoom(orgId, device.ownerUserId, totalBytes);

  const conversations = new Set(prepared.map(p => p.conversationId));
  for (const conversationId of conversations) {
    await bindConversation(orgId, device.ownerUserId, conversationId, device.deviceId);
  }

  let accepted = 0;
  let duplicates = 0;
  for (const p of prepared) {
    const { created } = await relayRepo().appendEvent(orgId, p.conversationId, {
      deviceId: device.deviceId,
      ownerUserId: device.ownerUserId,
      generation: p.generation,
      seq: p.seq,
      kind: p.kind,
      envelope: p.text,
      sizeBytes: p.sizeBytes,
      retentionMs: retentionMs(),
    });
    if (created) accepted += 1;
    else duplicates += 1;
  }
  for (const conversationId of conversations) notify(eventChannel(orgId, conversationId));

  log("events.appended", { orgId, deviceId: device.deviceId, count: prepared.length, sizeBytes: totalBytes });
  return {
    accepted,
    duplicates,
    // The highest seq the server now holds for each conversation in this batch, so the device can
    // retire its outbox without a second round trip.
    cursors: [...conversations].map(conversationId => ({
      conversationId,
      cursor: Math.max(...prepared.filter(p => p.conversationId === conversationId).map(p => p.seq)),
    })),
  };
}

// The app hands each approved browser its wrapped record key (design §7.2: "기록 열람을 승인한 각
// 브라우저의 검증된 키에만 키를 암호화하여 전달한다"). The server stores one wrapped blob per
// (conversation, key generation, browser key) and can open none of them.
async function putKeyEnvelopes({ orgId, device, body }) {
  requireOrg(orgId);
  await enforceRequestRate(device.ownerUserId);
  const limits = relayLimits();
  const items = normalizeBatch(body, limits);

  const prepared = [];
  let totalBytes = 0;
  for (const item of items) {
    const conversationId = requireId(item.conversationId, "RELAY_INVALID_CONVERSATION_ID");
    const keyGeneration = requireInt(item.keyGeneration, "RELAY_INVALID_GENERATION");
    // The device is handing out a key for one of *its own* approved browsers. A key id it never
    // approved would be a key envelope nobody can open, taking up a slot under a name a future
    // approval might want.
    const browserKeyId = assertBrowserApproved(device, item.browserKeyId);
    const { text, sizeBytes } = storedEnvelope(item.envelope, { limits });
    totalBytes += sizeBytes;
    prepared.push({ conversationId, keyGeneration, browserKeyId, text, sizeBytes });
  }
  await assertStorageRoom(orgId, device.ownerUserId, totalBytes);

  for (const conversationId of new Set(prepared.map(p => p.conversationId))) {
    await bindConversation(orgId, device.ownerUserId, conversationId, device.deviceId);
  }

  let stored = 0;
  let replaced = 0;
  for (const p of prepared) {
    const { created } = await relayRepo().putKeyEnvelope(orgId, p.conversationId, {
      keyGeneration: p.keyGeneration,
      browserKeyId: p.browserKeyId,
      ownerUserId: device.ownerUserId,
      deviceId: device.deviceId,
      envelope: p.text,
      sizeBytes: p.sizeBytes,
      retentionMs: retentionMs(),
    });
    if (created) stored += 1;
    else replaced += 1;
  }
  log("keyEnvelopes.stored", { orgId, deviceId: device.deviceId, count: prepared.length, sizeBytes: totalBytes });
  return { stored, replaced };
}

// ── browser side: the human's session ──────────────────────────────────────────────────────────

async function enqueueCommand({ orgId, userId, conversationId, deviceId, commandId, browserKeyId, envelope, expiresAtMs }) {
  requireOrg(orgId);
  await enforceRequestRate(userId);
  const limits = relayLimits();

  const convId = requireId(conversationId, "RELAY_INVALID_CONVERSATION_ID");
  const cmdId = requireId(commandId, "RELAY_INVALID_COMMAND_ID");
  const device = await requireOwnedDevice(orgId, userId, deviceId);
  const keyId = assertBrowserApproved(device, browserKeyId);

  const outer = readOuter(envelope, { deviceId: device.deviceId, conversationId: convId });
  // `expiresAtMs` is signed as part of the command binding, so a body value that disagrees with the
  // envelope is either a bug or an attempt to have the server store one expiry while the app checks
  // another. Refused rather than reconciled.
  if (expiresAtMs != null && Number(expiresAtMs) !== outer.expiresAtMs) {
    throw fail(t("errors.relay.expiry_mismatch"), 400, "RELAY_EXPIRY_MISMATCH");
  }
  const { text, sizeBytes } = storedEnvelope(envelope, { limits });

  const pending = await relayRepo().countPendingCommands(orgId, device.deviceId);
  if (pending >= limits.maxPendingCommandsPerDevice) {
    throw fail(
      t("errors.relay.queue_full", undefined, { max: limits.maxPendingCommandsPerDevice }),
      429,
      "RELAY_QUEUE_FULL",
      { retryAfterSeconds: 5 }
    );
  }
  await assertStorageRoom(orgId, userId, sizeBytes);
  await bindConversation(orgId, userId, convId, device.deviceId);

  const { created, command } = await relayRepo().enqueueCommand(orgId, device.deviceId, {
    commandId: cmdId,
    conversationId: convId,
    browserKeyId: keyId,
    ownerUserId: userId,
    envelope: text,
    sizeBytes,
    expiresAtMs: outer.expiresAtMs,
    retentionMs: retentionMs(),
  });
  if (created) notify(commandChannel(orgId, device.deviceId));

  log("command.enqueued", {
    orgId, userId, deviceId: device.deviceId, conversationId: convId, commandId: cmdId,
    seq: outer.seq, sizeBytes, state: command.state,
  });
  // `created: false` is the idempotent answer, not an error: a browser that lost the response and
  // retried must get the same commandId back rather than a second queue slot (protocol §3.4).
  return { commandId: cmdId, created, state: command.state, cursor: command.cursor, deviceId: device.deviceId };
}

async function listEventsForBrowser({ orgId, userId, conversationId, afterSeq, generation, kind, wait, limit }) {
  requireOrg(orgId);
  await enforceRequestRate(userId);
  const conv = await requireOwnedConversation(orgId, userId, conversationId);

  // `kind` is a filter here rather than a default: a browser loading history wants the snapshot
  // alone, and one tailing wants everything. Absent means everything.
  const kindFilter = kind == null || kind === "" ? null : requireKind(kind);
  const read = () => relayRepo().listEvents(orgId, conv.conversationId, { afterSeq, generation, kind: kindFilter, limit });
  const first = await read();
  if (first.items.length) {
    return { events: first.items.map(toWireEvent), cursor: first.cursor, generation: first.generation, waited: false };
  }

  const ms = waitMillis(wait);
  if (ms > 0) {
    await waitForChannel(eventChannel(orgId, conv.conversationId), ms);
    const again = await read();
    return { events: again.items.map(toWireEvent), cursor: again.cursor, generation: again.generation, waited: true };
  }
  return { events: [], cursor: first.cursor, generation: first.generation, waited: false };
}

function toWireEvent(e) {
  return {
    conversationId: e.conversationId,
    seq: Number(e.seq),
    generation: Number(e.generation),
    // Without this a browser could not tell a snapshot from the event it shares a seq with.
    kind: e.kind || DEFAULT_KIND,
    envelope: e.envelope,
    sizeBytes: e.sizeBytes,
    createdAt: e.createdAt,
  };
}

// A browser asks for the record keys it can open. Scoped to one browser key, because a browser has
// no use for another browser's envelope and handing it over would widen what a compromised tab can
// hoard. Owner-only on top of that, and the key has to be one the device approved.
// The browser reads back the answer to one command it sent.
//
// This is the only way an answer comes back for two whole classes of command, and leaving it out
// made them impossible rather than slow (raised by the RLY-4-3 device loop):
//
//   - a control command (`conversationId: "-"`, protocol §2.3) — `capabilities.get` is the first
//     thing a relayed session sends, and there is no conversation for it to have events in;
//   - any command on a conversation that was never shared — by design the server holds no events,
//     no snapshot and no key envelope for those, so the ack is the entire reply.
//
// Authorised through the **device**, not through the conversation: the control id is shared by
// everyone in the org and is deliberately unbound, so there is no conversation owner to check. The
// device is owner-only, the command row lives under it, and the path's conversation must match the
// row's — which is what keeps this from being a way to read a command by guessing its id.
//
// `deviceId` is required rather than inferred: the command's storage key is (org, device, command),
// and searching every device of the caller for a guessed id would be a worse trade than asking for
// the one value the browser certainly has — it just sent the command.
async function getCommandResult({ orgId, userId, conversationId, deviceId, commandId, wait }) {
  requireOrg(orgId);
  await enforceRequestRate(userId);
  const convId = requireId(conversationId, "RELAY_INVALID_CONVERSATION_ID");
  const cmdId = requireId(commandId, "RELAY_INVALID_COMMAND_ID");
  const device = await requireOwnedDevice(orgId, userId, deviceId);

  const read = async () => {
    const row = await relayRepo().getCommand(orgId, device.deviceId, cmdId);
    // A command that belongs to another conversation is reported missing rather than refused: the
    // caller is being told nothing it did not already supply.
    if (!row || row.conversationId !== convId) return null;
    return row;
  };

  let command = await read();
  if (!command) throw fail(t("errors.relay.command_not_found"), 404, "RELAY_COMMAND_NOT_FOUND");

  // Waiting here is what turns "send a control command, then poll" into one round trip. Only worth
  // doing while the command is still open — an acked one is not going to change again.
  const ms = command.ackedAt ? 0 : waitMillis(wait);
  let waited = false;
  if (ms > 0) {
    waited = true;
    await waitForChannel(resultChannel(orgId, device.deviceId, cmdId), ms);
    command = (await read()) || command;
  }

  return {
    commandId: cmdId,
    conversationId: convId,
    deviceId: device.deviceId,
    state: command.state,
    ackedAt: command.ackedAt || null,
    // Null until the device acks with one. A state without a result is a delivery report, not an
    // answer — the design is explicit that a relay's delivery confirmation is not an outcome.
    resultEnvelope: command.resultEnvelope || null,
    expiresAtMs: command.expiresAtMs == null ? null : Number(command.expiresAtMs),
    createdAt: command.createdAt,
    waited,
  };
}

async function listKeyEnvelopesForBrowser({ orgId, userId, conversationId, browserKeyId }) {
  requireOrg(orgId);
  await enforceRequestRate(userId);
  const conv = await requireOwnedConversation(orgId, userId, conversationId);

  let keyId = null;
  if (browserKeyId != null && browserKeyId !== "") {
    // The approval list lives on the device the conversation is bound to. A conversation with no
    // device bound has no list to check against, and the safe reading of "is this key approved?"
    // with no approver is no.
    if (!conv.deviceId) throw fail(t("errors.relay.browser_not_approved"), 403, "BROWSER_NOT_APPROVED");
    const device = await requireOwnedDevice(orgId, userId, conv.deviceId);
    keyId = assertBrowserApproved(device, browserKeyId);
  }
  const rows = await relayRepo().listKeyEnvelopes(orgId, conv.conversationId, keyId);
  return {
    keyEnvelopes: rows.map(k => ({
      conversationId: k.conversationId,
      keyGeneration: Number(k.keyGeneration),
      browserKeyId: k.browserKeyId,
      envelope: k.envelope,
      sizeBytes: k.sizeBytes,
      createdAt: k.createdAt,
    })),
  };
}

// Share off (design §7: "공유 해제 후에는 업로드를 중단하고 서버 복사본 삭제를 요청하며, 백업 보존
// 정책에 따른 삭제 시점은 안내한다"). The second half of that sentence is why the reply carries
// `backupRetentionDays`: the rows are gone from the live tables now, and the caller has to be able to
// tell the user that a backup may still hold them for the window this deployment keeps.
async function deleteConversation({ orgId, userId, conversationId }) {
  requireOrg(orgId);
  await enforceRequestRate(userId);
  const conv = await requireOwnedConversation(orgId, userId, conversationId);

  const counts = await relayRepo().deleteConversationData(orgId, conv.conversationId);
  // RLY-4-6 — the ciphertext in the object store goes with the rows. By prefix rather than by the
  // rows just deleted: a presigned PUT that landed late, or a row lost to a partial failure, would
  // otherwise leave bytes in the bucket that nothing remembers. Required lazily because the
  // attachment service requires this one back (for the shared guards), and a static pair of requires
  // would be a cycle.
  const objects = await require("./relayAttachmentService").purgeConversation(orgId, conv.conversationId);
  log("conversation.deleted", {
    orgId, userId, conversationId: conv.conversationId,
    events: counts.events, keyEnvelopes: counts.keyEnvelopes, conversations: counts.conversations,
  });
  return {
    ...counts,
    attachmentObjects: objects,
    backupRetentionDays: relayLimits().retentionDays,
  };
}

/**
 * What this user is storing, what the ceilings are, and — RLY-5-6 — what the server can see of how
 * the relay is behaving for them right now.
 *
 * The `counters` half is the server's side of design §9's four measurements. It is deliberately not
 * the app's: the relay app measures 명령→첫 이벤트 and its own polling, which the server cannot see,
 * and the server measures the queue the app has not drained, which the app cannot see. A browser on
 * a remote target has no loopback to ask, so this is the only side available to it — which is why
 * `docs/relay-rollout.md` reads the relay gate off `queueDepth`/`oldestPendingAgeMs` and the
 * loopback gate off the app.
 *
 * Cost: one read per live device (four of them, by default) plus the usage row. The alternative —
 * a maintained counter — would be a number to keep in step with three write paths and a retention
 * job, for a call a dialog makes twice a minute.
 */
async function usage({ orgId, userId }) {
  requireOrg(orgId);
  const limits = relayLimits();
  // Counted like every other relay call, and the count is the answer's `requestsLastMinute`. A
  // diagnostics route exempt from the limit it reports would be the one way to keep polling after
  // everything else was refused.
  const requestsLastMinute = await enforceRequestRate(userId);
  const used = await relayRepo().usage(orgId, userId);

  // Revoked devices are skipped: their rows are unreachable (the device can no longer authenticate)
  // and counting them would report a queue nothing will ever drain as backlog.
  const devices = (await deviceRepo().listDevicesByOwner(orgId, userId)).filter((d) => !d.revokedAt);
  const summaries = await Promise.all(
    devices.map((device) => relayRepo().pendingSummary(orgId, device.deviceId))
  );
  const now = Date.now();
  let queueDepth = 0;
  let oldestPendingAgeMs = null;
  for (const summary of summaries) {
    queueDepth += summary.count || 0;
    if (!summary.oldestCreatedAt) continue;
    const age = now - new Date(summary.oldestCreatedAt).getTime();
    if (Number.isFinite(age) && (oldestPendingAgeMs === null || age > oldestPendingAgeMs)) {
      oldestPendingAgeMs = Math.max(0, age);
    }
  }

  return {
    used: { items: used.items, bytes: used.bytes, commands: used.commands, events: used.events, keyEnvelopes: used.keyEnvelopes },
    counters: {
      devices: devices.length,
      queueDepth,
      // `null`, not `0`: an empty queue has no oldest entry, and a gate reading 0 ms as "instant"
      // would pass on a relay nobody is using.
      oldestPendingAgeMs,
      storedBytes: used.bytes,
      requestsLastMinute,
    },
    limits: {
      maxDevices: limits.maxDevices,
      maxPendingCommandsPerDevice: limits.maxPendingCommandsPerDevice,
      maxEnvelopeBytes: limits.maxEnvelopeBytes,
      maxStoredBytesPerUser: limits.maxStoredBytesPerUser,
      maxRequestsPerMinute: limits.maxRequestsPerMinute,
      maxEventBatch: limits.maxEventBatch,
      retentionDays: limits.retentionDays,
    },
  };
}

// ── retention ──────────────────────────────────────────────────────────────────────────────────

const retentionMs = () => relayLimits().retentionDays * 24 * 60 * 60 * 1000;

// The 30-day window, from wherever a deployment can run it:
//
//   cron / scheduler — `node -e "require('./src/services/relayService').purgeExpired()"`, or any
//                      scheduled worker that can require this module.
//   admin route      — `POST /api/agent/relay/purge`, platform admin only. The same call, for a
//                      deployment with no cron and for verifying the job by hand.
//
// On DynamoDB the window is the table's TTL attribute and this reports `ttlManaged: true` having
// deleted nothing — Dynamo is already doing it, and a sweep would be a full table scan. On postgres
// nothing expires by itself, so this is the only thing that enforces the window, and it gives the
// deleted bytes back to their owners' quotas as it goes.
async function purgeExpired({ beforeIso = new Date().toISOString(), limit = 5000 } = {}) {
  const result = await relayRepo().purgeExpired({ beforeIso, limit });
  // RLY-4-11 (D7): spent pairings on the same pass. They are not relay traffic, but they are the
  // other relay table with an expiry, they carry `user_id` — which in this product is an e-mail —
  // and since RLY-4-10 an unauthenticated route looks rows up in them by primary key. Dynamo answers
  // `ttlManaged` and deletes nothing; postgres has no TTL and this is the only thing that sweeps it.
  // Not wrapped in a catch: this is a cron job and an admin route, both of which want to know that a
  // sweep did not happen. Swallowing it would also put a third `console.error` in this file, and the
  // rule here is that every log line goes through `log()`'s whitelist (relayQueue.test.js).
  const swept = await deviceRepo().purgeExpiredPairings({ beforeIso, limit });
  log("retention.purged", {
    commands: result.commands, events: result.events, keyEnvelopes: result.keyEnvelopes,
    pairings: swept.pairings, ttlManaged: result.ttlManaged,
  });
  return { ...result, pairings: swept.pairings, retentionDays: relayLimits().retentionDays, before: beforeIso };
}

module.exports = {
  ACK_STATES,
  OUTER_FIELDS,
  LOGGABLE,
  // The guards `relayAttachmentService` shares with this file. Exported rather than copied: "whose
  // conversation is this", "is this id well-formed" and "is there room in the 100 MiB" each have one
  // answer, and a second copy of any of them would be a second policy nobody updates.
  internals: {
    fail,
    requireOrg,
    requireId,
    requireInt,
    enforceRequestRate,
    assertStorageRoom,
    requireOwnedDevice,
    requireOwnedConversation,
  },
  listCommandsForDevice,
  ackCommand,
  appendEvents,
  putKeyEnvelopes,
  enqueueCommand,
  getCommandResult,
  listEventsForBrowser,
  listKeyEnvelopesForBrowser,
  deleteConversation,
  usage,
  purgeExpired,
};
