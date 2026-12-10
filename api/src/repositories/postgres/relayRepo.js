// relayRepo (PostgreSQL implementation) — the same contract as dynamo/relayRepo:
//   getConversation / ensureConversation / enqueueCommand / getCommand / listCommands /
//   countPendingCommands / ackCommand / appendEvent / listEvents / putKeyEnvelope /
//   listKeyEnvelopes / putConversationAttachment / getConversationAttachment /
//   listConversationAttachments / deleteConversationAttachment / deleteConversationData / usage /
//   purgeExpired.
//
// Tables: relay_conversations, relay_commands, relay_events, relay_key_envelopes, relay_usage
// (migration 20260912000000_relay_queue.js) and relay_attachments (20260912010000_relay_attachments.js).
//
// **Envelopes are opaque text.** Read and written whole, never parsed — the server is a carrier of
// ciphertext (envelope format: protocol/README.md §2).
//
// Interface contract: column names never leave this file (camelCase domain objects). Where dynamo
// uses ConditionExpressions and a TransactWrite, this uses `onConflict` and a knex transaction, so
// the same four invariants hold: a commandId is queued once, an (conversation, generation, seq) is
// appended once, an ack never rolls a state backwards, and stored bytes are counted in the same
// unit of work that stores them.
const knex = require("./pool");

const toIso = (v) => (v == null ? null : (v instanceof Date ? v.toISOString() : new Date(v).toISOString()));
const num = (v) => (v == null ? 0 : Number(v));

const pad = (n, width) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(width, "0");
// The same cursor strings dynamo's sort keys encode, so a cursor issued by one backend is usable
// against the other.
const cmdCursor = (createdAt, commandId) => `CMD#${createdAt}#${commandId}`;
const evtCursor = (generation, seq, kind = "event") => `EVT#${pad(generation, 10)}#${pad(seq, 20)}#${kind}`;

const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const expiryFrom = (createdAt, retentionMs) => new Date(new Date(createdAt).getTime() + retentionMs).toISOString();

function conversationToDomain(row) {
  if (!row) return null;
  return {
    conversationId: row.conversation_id,
    orgId: row.org_id,
    ownerUserId: row.owner_user_id,
    deviceId: row.device_id || null,
    createdAt: toIso(row.created_at),
  };
}

function commandToDomain(row) {
  if (!row) return null;
  return {
    commandId: row.command_id,
    conversationId: row.conversation_id,
    deviceId: row.device_id,
    orgId: row.org_id,
    ownerUserId: row.owner_user_id,
    browserKeyId: row.browser_key_id || null,
    envelope: row.envelope,
    sizeBytes: num(row.size_bytes),
    expiresAtMs: row.expires_at_ms == null ? null : Number(row.expires_at_ms),
    state: row.state,
    stateRank: num(row.state_rank),
    ackedAt: toIso(row.acked_at),
    resultEnvelope: row.result_envelope == null ? null : row.result_envelope,
    resultSizeBytes: num(row.result_size_bytes),
    cursor: row.cursor_key,
    createdAt: toIso(row.created_at),
  };
}

function eventToDomain(row) {
  if (!row) return null;
  return {
    conversationId: row.conversation_id,
    orgId: row.org_id,
    deviceId: row.device_id || null,
    ownerUserId: row.owner_user_id,
    generation: num(row.generation),
    seq: Number(row.seq),
    kind: row.kind || "event",
    envelope: row.envelope,
    sizeBytes: num(row.size_bytes),
    cursor: row.cursor_key,
    createdAt: toIso(row.created_at),
  };
}

function keyEnvelopeToDomain(row) {
  if (!row) return null;
  return {
    conversationId: row.conversation_id,
    orgId: row.org_id,
    ownerUserId: row.owner_user_id,
    deviceId: row.device_id || null,
    keyGeneration: num(row.key_generation),
    browserKeyId: row.browser_key_id,
    envelope: row.envelope,
    sizeBytes: num(row.size_bytes),
    createdAt: toIso(row.created_at),
  };
}

// ── Conversation binding ───────────────────────────────────────────────────────────────────────

async function getConversation(orgId, conversationId) {
  const row = await knex("relay_conversations").where({ org_id: orgId, conversation_id: conversationId }).first();
  return conversationToDomain(row);
}

// First writer wins. `ignore()` rather than `merge()`: a second caller must not be able to rewrite
// the owner, which is the only thing standing between a stranger and someone else's conversation.
async function ensureConversation(orgId, conversationId, { ownerUserId, deviceId = null, createdAt = new Date().toISOString() }) {
  await knex("relay_conversations")
    .insert({
      org_id: orgId,
      conversation_id: conversationId,
      owner_user_id: ownerUserId,
      device_id: deviceId,
      created_at: createdAt,
    })
    .onConflict(["org_id", "conversation_id"])
    .ignore();
  return getConversation(orgId, conversationId);
}

// ── Usage counters ─────────────────────────────────────────────────────────────────────────────

async function applyUsage(trx, orgId, ownerUserId, { items = 0, bytes = 0, commands = 0, events = 0, keyEnvelopes = 0, attachments = 0 }) {
  if (!ownerUserId) return;
  await trx("relay_usage")
    .insert({
      org_id: orgId,
      user_id: ownerUserId,
      items, bytes, commands, events, key_envelopes: keyEnvelopes, attachments,
    })
    .onConflict(["org_id", "user_id"])
    .merge({
      items: trx.raw("relay_usage.items + ?", [items]),
      bytes: trx.raw("relay_usage.bytes + ?", [bytes]),
      commands: trx.raw("relay_usage.commands + ?", [commands]),
      events: trx.raw("relay_usage.events + ?", [events]),
      key_envelopes: trx.raw("relay_usage.key_envelopes + ?", [keyEnvelopes]),
      attachments: trx.raw("relay_usage.attachments + ?", [attachments]),
    });
}

// Clamped on read for the same reason as the dynamo side: a negative stored-byte count would read as
// unlimited quota, and the write has to stay one statement.
async function usage(orgId, userId) {
  const row = await knex("relay_usage").where({ org_id: orgId, user_id: userId }).first();
  const n = (v) => Math.max(0, num(v));
  return {
    orgId,
    ownerUserId: userId,
    items: n(row && row.items),
    bytes: n(row && row.bytes),
    commands: n(row && row.commands),
    events: n(row && row.events),
    keyEnvelopes: n(row && row.key_envelopes),
    attachments: n(row && row.attachments),
  };
}

// ── Commands (browser → device) ────────────────────────────────────────────────────────────────

async function getCommand(orgId, deviceId, commandId) {
  const row = await knex("relay_commands")
    .where({ org_id: orgId, device_id: deviceId, command_id: commandId })
    .first();
  return commandToDomain(row);
}

// Idempotent on (orgId, deviceId, commandId) — the primary key does it, and `ignore()` turns the
// second attempt into a read of the first rather than an error. The stored envelope is returned
// unchanged: a retry must not be able to swap ciphertext under a commandId the app already saw.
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
  const cursor = cmdCursor(createdAt, commandId);
  let inserted = false;
  await knex.transaction(async (trx) => {
    const rows = await trx("relay_commands")
      .insert({
        org_id: orgId,
        device_id: deviceId,
        command_id: commandId,
        conversation_id: conversationId,
        owner_user_id: ownerUserId,
        browser_key_id: browserKeyId || null,
        envelope,
        size_bytes: Number(sizeBytes) || 0,
        expires_at_ms: expiresAtMs == null ? null : Number(expiresAtMs),
        state: "pending",
        state_rank: 0,
        cursor_key: cursor,
        created_at: createdAt,
        expires_at: expiryFrom(createdAt, retentionMs),
      })
      .onConflict(["org_id", "device_id", "command_id"])
      .ignore()
      .returning("command_id");
    inserted = rows.length > 0;
    if (inserted) {
      await applyUsage(trx, orgId, ownerUserId, { items: 1, commands: 1, bytes: Number(sizeBytes) || 0 });
    }
  });
  const command = await getCommand(orgId, deviceId, commandId);
  return { created: inserted, command };
}

// `afterCursor` is exclusive, so a device holding the last cursor it saw can neither skip a command
// nor see one twice.
async function listCommands(orgId, deviceId, { afterCursor, limit = 50 } = {}) {
  const cap = Math.min(500, Math.max(1, Number(limit) || 50));
  const q = knex("relay_commands")
    .where({ org_id: orgId, device_id: deviceId })
    .orderBy("cursor_key", "asc")
    .limit(cap);
  if (afterCursor) q.where("cursor_key", ">", afterCursor);
  const rows = await q;
  const items = rows.map(commandToDomain);
  return { items, cursor: items.length ? items[items.length - 1].cursor : (afterCursor || null) };
}

// Depth and age of the pending queue in one aggregate (RLY-5-6). See the dynamo twin for why the
// two travel together: a deep queue that is draining and a shallow one that has not moved for an
// hour are different problems, and two queries could report them out of step.
async function pendingSummary(orgId, deviceId) {
  const row = await knex("relay_commands")
    .where({ org_id: orgId, device_id: deviceId, state: "pending" })
    .count({ n: "*" })
    .min({ oldest: "created_at" })
    .first();
  return {
    count: Number((row && row.n) || 0),
    oldestCreatedAt: toIso(row && row.oldest),
  };
}

async function countPendingCommands(orgId, deviceId) {
  return (await pendingSummary(orgId, deviceId)).count;
}

// Monotonic on `stateRank`: a rank that does not advance leaves the row alone and returns it
// unchanged, so a retried or out-of-order ack is a no-op rather than an error.
async function ackCommand(orgId, deviceId, commandId, {
  state,
  stateRank,
  resultEnvelope = null,
  resultSizeBytes = 0,
  ackedAt = new Date().toISOString(),
} = {}) {
  let out = null;
  await knex.transaction(async (trx) => {
    const current = await trx("relay_commands")
      .where({ org_id: orgId, device_id: deviceId, command_id: commandId })
      .first();
    if (!current) return;

    if (num(current.state_rank) >= (Number(stateRank) || 0)) {
      out = commandToDomain(current);
      return;
    }

    const patch = { state, state_rank: Number(stateRank) || 0, acked_at: ackedAt };
    if (resultEnvelope != null) {
      patch.result_envelope = resultEnvelope;
      patch.result_size_bytes = Number(resultSizeBytes) || 0;
    }
    const rows = await trx("relay_commands")
      .where({ org_id: orgId, device_id: deviceId, command_id: commandId })
      .update(patch)
      .returning("*");
    out = commandToDomain(rows[0]);

    const added = (Number(resultSizeBytes) || 0) - num(current.result_size_bytes);
    if (resultEnvelope != null && added !== 0) {
      await applyUsage(trx, orgId, current.owner_user_id, { bytes: added });
    }
  });
  return out;
}

// ── Events (device → browser) ──────────────────────────────────────────────────────────────────

// Unique on (conversationId, generation, seq). A repeated append is normal (the device's outbox
// re-sends what it has not seen acknowledged) and the stored row wins.
async function appendEvent(orgId, conversationId, {
  deviceId = null,
  ownerUserId,
  generation = 0,
  seq,
  kind = "event",
  envelope,
  sizeBytes,
  createdAt = new Date().toISOString(),
  retentionMs = DEFAULT_RETENTION_MS,
}) {
  const gen = Number(generation) || 0;
  let inserted = false;
  await knex.transaction(async (trx) => {
    const rows = await trx("relay_events")
      .insert({
        org_id: orgId,
        conversation_id: conversationId,
        device_id: deviceId,
        owner_user_id: ownerUserId,
        generation: gen,
        seq: Number(seq),
        kind,
        envelope,
        size_bytes: Number(sizeBytes) || 0,
        cursor_key: evtCursor(gen, seq, kind),
        created_at: createdAt,
        expires_at: expiryFrom(createdAt, retentionMs),
      })
      .onConflict(["org_id", "conversation_id", "generation", "seq", "kind"])
      .ignore()
      .returning("seq");
    inserted = rows.length > 0;
    if (inserted) {
      await applyUsage(trx, orgId, ownerUserId, { items: 1, events: 1, bytes: Number(sizeBytes) || 0 });
    }
  });
  const row = await knex("relay_events")
    .where({ org_id: orgId, conversation_id: conversationId, generation: gen, seq: Number(seq), kind })
    .first();
  return { created: inserted, event: eventToDomain(row) };
}

// `afterSeq` is exclusive. Without `generation` every generation is walked in (generation, seq)
// order — what a browser reconnecting without knowing the current execution generation needs.
async function listEvents(orgId, conversationId, { afterSeq, generation, kind, limit = 100 } = {}) {
  const cap = Math.min(500, Math.max(1, Number(limit) || 100));
  const hasGen = generation != null && generation !== "";
  const after = afterSeq == null || afterSeq === "" ? -1 : Number(afterSeq);

  const q = knex("relay_events")
    .where({ org_id: orgId, conversation_id: conversationId })
    .where("seq", ">", after)
    .orderBy([{ column: "generation", order: "asc" }, { column: "seq", order: "asc" }, { column: "kind", order: "asc" }])
    .limit(cap);
  if (hasGen) q.where({ generation: Number(generation) });
  if (kind) q.where({ kind });

  const items = (await q).map(eventToDomain);
  return {
    items,
    cursor: items.length ? items[items.length - 1].seq : after,
    generation: hasGen ? Number(generation) : (items.length ? items[items.length - 1].generation : null),
  };
}

// ── Record-key envelopes (device → one approved browser) ───────────────────────────────────────

// Replacing an existing (conversation, keyGeneration, browserKeyId) is allowed and harmless: the app
// may re-wrap a key after a browser re-approval, and design §7.2 requires a repeated upload to grant
// nothing rather than to fail. The byte delta keeps the quota honest across the replacement.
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
  const gen = Number(keyGeneration) || 0;
  let created = false;
  await knex.transaction(async (trx) => {
    const prev = await trx("relay_key_envelopes")
      .where({ org_id: orgId, conversation_id: conversationId, key_generation: gen, browser_key_id: browserKeyId })
      .first();
    created = !prev;
    await trx("relay_key_envelopes")
      .insert({
        org_id: orgId,
        conversation_id: conversationId,
        key_generation: gen,
        browser_key_id: browserKeyId,
        owner_user_id: ownerUserId,
        device_id: deviceId,
        envelope,
        size_bytes: Number(sizeBytes) || 0,
        created_at: createdAt,
        expires_at: expiryFrom(createdAt, retentionMs),
      })
      .onConflict(["org_id", "conversation_id", "key_generation", "browser_key_id"])
      .merge(["owner_user_id", "device_id", "envelope", "size_bytes", "created_at", "expires_at"]);
    await applyUsage(trx, orgId, ownerUserId, {
      items: created ? 1 : 0,
      keyEnvelopes: created ? 1 : 0,
      bytes: (Number(sizeBytes) || 0) - num(prev && prev.size_bytes),
    });
  });
  const row = await knex("relay_key_envelopes")
    .where({ org_id: orgId, conversation_id: conversationId, key_generation: gen, browser_key_id: browserKeyId })
    .first();
  return { created, keyEnvelope: keyEnvelopeToDomain(row) };
}

async function listKeyEnvelopes(orgId, conversationId, browserKeyId) {
  const q = knex("relay_key_envelopes")
    .where({ org_id: orgId, conversation_id: conversationId })
    .orderBy([{ column: "key_generation", order: "asc" }, { column: "browser_key_id", order: "asc" }]);
  if (browserKeyId) q.where({ browser_key_id: browserKeyId });
  return (await q).map(keyEnvelopeToDomain);
}

// ── Attachment metadata (RLY-4-6) ──────────────────────────────────────────────────────────────

// Three fields and no fourth: an opaque id, the ciphertext size, and when it appeared (design §7.1).
// The name and the media type are inside the sealed manifest the app writes as chunk 0, so there is
// no column that could hold them.
function attachmentToDomain(row) {
  if (!row) return null;
  return {
    attachmentId: row.attachment_id,
    conversationId: row.conversation_id,
    orgId: row.org_id,
    ownerUserId: row.owner_user_id,
    deviceId: row.device_id || null,
    sizeBytes: num(row.size_bytes),
    createdAt: toIso(row.created_at),
  };
}

// Idempotent on (org, conversation, attachmentId): re-presigning the same id is a retry, and the
// quota delta is the size *difference* so a retry that re-declares the same size moves nothing.
async function putConversationAttachment(orgId, conversationId, {
  attachmentId,
  ownerUserId,
  deviceId = null,
  sizeBytes,
  createdAt = new Date().toISOString(),
  retentionMs = DEFAULT_RETENTION_MS,
}) {
  const size = Number(sizeBytes) || 0;
  let created = false;
  let row = null;
  await knex.transaction(async (trx) => {
    const prev = await trx("relay_attachments")
      .where({ org_id: orgId, conversation_id: conversationId, attachment_id: attachmentId })
      .first();
    created = !prev;
    const record = {
      org_id: orgId,
      conversation_id: conversationId,
      attachment_id: attachmentId,
      owner_user_id: ownerUserId,
      device_id: deviceId,
      size_bytes: size,
      created_at: prev ? prev.created_at : createdAt,
      expires_at: expiryFrom(createdAt, retentionMs),
    };
    await trx("relay_attachments")
      .insert(record)
      .onConflict(["org_id", "conversation_id", "attachment_id"])
      .merge({ size_bytes: size, expires_at: record.expires_at });
    await applyUsage(trx, orgId, ownerUserId, {
      items: prev ? 0 : 1,
      attachments: prev ? 0 : 1,
      bytes: size - (prev ? num(prev.size_bytes) : 0),
    });
    row = attachmentToDomain(record);
  });
  return { created, attachment: row };
}

async function getConversationAttachment(orgId, conversationId, attachmentId) {
  const row = await knex("relay_attachments")
    .where({ org_id: orgId, conversation_id: conversationId, attachment_id: attachmentId })
    .first();
  return attachmentToDomain(row);
}

async function listConversationAttachments(orgId, conversationId) {
  const rows = await knex("relay_attachments")
    .where({ org_id: orgId, conversation_id: conversationId })
    .orderBy([{ column: "created_at", order: "asc" }, { column: "attachment_id", order: "asc" }]);
  return rows.map(attachmentToDomain);
}

// Used when the app refuses a remote upload after decrypting it: the object goes from the bucket and
// the row that counted its bytes goes with it, or the quota keeps paying for the refusal.
async function deleteConversationAttachment(orgId, conversationId, attachmentId) {
  let row = null;
  await knex.transaction(async (trx) => {
    const [deleted] = await trx("relay_attachments")
      .where({ org_id: orgId, conversation_id: conversationId, attachment_id: attachmentId })
      .del()
      .returning(["org_id", "conversation_id", "attachment_id", "owner_user_id", "device_id", "size_bytes", "created_at"]);
    if (!deleted) return;
    row = attachmentToDomain(deleted);
    await applyUsage(trx, orgId, row.ownerUserId, {
      items: -1, attachments: -1, bytes: -row.sizeBytes,
    });
  });
  return row;
}

// ── Deletion and retention ─────────────────────────────────────────────────────────────────────

// Share off (design §7). Events, key envelopes and the owner binding itself, so a later re-share
// starts a fresh binding. Queued commands are keyed by device rather than by conversation and expire
// with the retention window — a command already handed to an app cannot be un-handed.
async function deleteConversationData(orgId, conversationId) {
  const counts = { events: 0, keyEnvelopes: 0, attachments: 0, conversations: 0 };
  await knex.transaction(async (trx) => {
    const scope = { org_id: orgId, conversation_id: conversationId };
    const events = await trx("relay_events").where(scope).del().returning(["owner_user_id", "size_bytes"]);
    const keys = await trx("relay_key_envelopes").where(scope).del().returning(["owner_user_id", "size_bytes"]);
    // The rows only — the S3 objects under the conversation's prefix are deleted by
    // `relayAttachmentService.purgeConversation`, which the service calls alongside this.
    const atts = await trx("relay_attachments").where(scope).del().returning(["owner_user_id", "size_bytes"]);
    counts.conversations = await trx("relay_conversations").where(scope).del();
    counts.events = events.length;
    counts.keyEnvelopes = keys.length;
    counts.attachments = atts.length;

    const perOwner = new Map();
    const bump = (owner, delta) => {
      if (!owner) return;
      const cur = perOwner.get(owner) || { items: 0, bytes: 0, events: 0, keyEnvelopes: 0, attachments: 0 };
      for (const [k, v] of Object.entries(delta)) cur[k] += v;
      perOwner.set(owner, cur);
    };
    for (const r of events) bump(r.owner_user_id, { items: -1, events: -1, bytes: -num(r.size_bytes) });
    for (const r of keys) bump(r.owner_user_id, { items: -1, keyEnvelopes: -1, bytes: -num(r.size_bytes) });
    for (const r of atts) bump(r.owner_user_id, { items: -1, attachments: -1, bytes: -num(r.size_bytes) });
    for (const [owner, delta] of perOwner) await applyUsage(trx, orgId, owner, delta);
  });
  return counts;
}

// Retention, run as a job. Postgres has no TTL, so the 30-day window only exists if something
// deletes by it — relayService.purgeExpired(), from the admin route or a cron. The deleted rows'
// bytes are given back to their owners in the same transaction, otherwise a user's quota would fill
// up permanently with storage they no longer occupy.
async function purgeExpired({ beforeIso = new Date().toISOString(), limit = 5000 } = {}) {
  const out = { ttlManaged: false, commands: 0, events: 0, keyEnvelopes: 0 };
  await knex.transaction(async (trx) => {
    const perOwner = new Map();
    const bump = (owner, delta) => {
      if (!owner) return;
      const cur = perOwner.get(owner) || {};
      for (const [k, v] of Object.entries(delta)) cur[k] = (cur[k] || 0) + v;
      perOwner.set(owner, cur);
    };

    const cmds = await trx("relay_commands")
      .whereIn(["org_id", "device_id", "command_id"], (qb) => qb
        .select("org_id", "device_id", "command_id")
        .from("relay_commands")
        .where("expires_at", "<", beforeIso)
        .limit(limit))
      .del()
      .returning(["org_id", "owner_user_id", "size_bytes", "result_size_bytes"]);
    const evts = await trx("relay_events")
      .whereIn(["org_id", "conversation_id", "generation", "seq", "kind"], (qb) => qb
        .select("org_id", "conversation_id", "generation", "seq", "kind")
        .from("relay_events")
        .where("expires_at", "<", beforeIso)
        .limit(limit))
      .del()
      .returning(["org_id", "owner_user_id", "size_bytes"]);
    const keys = await trx("relay_key_envelopes")
      .whereIn(["org_id", "conversation_id", "key_generation", "browser_key_id"], (qb) => qb
        .select("org_id", "conversation_id", "key_generation", "browser_key_id")
        .from("relay_key_envelopes")
        .where("expires_at", "<", beforeIso)
        .limit(limit))
      .del()
      .returning(["org_id", "owner_user_id", "size_bytes"]);

    out.commands = cmds.length;
    out.events = evts.length;
    out.keyEnvelopes = keys.length;

    for (const r of cmds) bump(`${r.org_id} ${r.owner_user_id}`, { items: -1, commands: -1, bytes: -(num(r.size_bytes) + num(r.result_size_bytes)) });
    for (const r of evts) bump(`${r.org_id} ${r.owner_user_id}`, { items: -1, events: -1, bytes: -num(r.size_bytes) });
    for (const r of keys) bump(`${r.org_id} ${r.owner_user_id}`, { items: -1, keyEnvelopes: -1, bytes: -num(r.size_bytes) });

    for (const [scoped, delta] of perOwner) {
      const [orgId, owner] = scoped.split(" ");
      await applyUsage(trx, orgId, owner, { items: 0, bytes: 0, commands: 0, events: 0, keyEnvelopes: 0, ...delta });
    }
  });
  return out;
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
