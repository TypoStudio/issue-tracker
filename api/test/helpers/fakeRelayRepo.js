// In-memory relayRepo, so the relay queue's rules can be tested without a database.
//
// It mirrors the domain contract rather than either backend's storage, and in particular it keeps the
// four invariants both real backends express differently — dynamo as ConditionExpressions inside a
// TransactWrite, postgres as primary keys and a knex transaction:
//
//   enqueueCommand  at most one row per (orgId, deviceId, commandId); the loser reads the winner.
//   appendEvent     at most one row per (orgId, conversationId, generation, seq, kind) — a snapshot
//                   and an event share a seq by definition, so the kind has to be in the key.
//   ackCommand      monotonic on stateRank; a rank that does not advance changes nothing.
//   usage           counters move with every write and every delete, never below zero on read.
//
// Cursors are the same strings both backends hand out (`CMD#<isoTs>#<commandId>`,
// `EVT#<gen padded to 10>#<seq padded to 20>`), because a test that paged with a different cursor
// shape would not be testing the paging the device actually gets.
const pad = (n, width) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(width, "0");
const cmdCursor = (createdAt, commandId) => `CMD#${createdAt}#${commandId}`;
const evtCursor = (generation, seq, kind = "event") => `EVT#${pad(generation, 10)}#${pad(seq, 20)}#${kind}`;

const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function create() {
  const conversations = new Map(); // `${orgId}|${conversationId}` → binding
  const commands = new Map();      // `${orgId}|${deviceId}|${commandId}` → command
  const events = new Map();        // `${orgId}|${conversationId}|${gen}|${seq}` → event
  const keyEnvelopes = new Map();  // `${orgId}|${conversationId}|${gen}|${browserKeyId}` → row
  const attachments = new Map();   // `${orgId}|${conversationId}|${attachmentId}` → row (RLY-4-6)
  const usageRows = new Map();     // `${orgId}|${userId}` → counters

  const convKey = (o, c) => `${o}|${c}`;
  const cmdKey = (o, d, c) => `${o}|${d}|${c}`;

  function bumpUsage(orgId, ownerUserId, delta) {
    if (!ownerUserId) return;
    const k = `${orgId}|${ownerUserId}`;
    const cur = usageRows.get(k) || { items: 0, bytes: 0, commands: 0, events: 0, keyEnvelopes: 0, attachments: 0 };
    for (const [field, value] of Object.entries(delta)) cur[field] = (cur[field] || 0) + value;
    usageRows.set(k, cur);
  }

  return {
    _commands: commands,
    _events: events,
    _keyEnvelopes: keyEnvelopes,
    _attachments: attachments,
    _conversations: conversations,
    _usage: usageRows,

    async getConversation(orgId, conversationId) {
      const c = conversations.get(convKey(orgId, conversationId));
      return c ? { ...c } : null;
    },

    async ensureConversation(orgId, conversationId, { ownerUserId, deviceId = null, createdAt = new Date().toISOString() }) {
      const k = convKey(orgId, conversationId);
      if (!conversations.has(k)) {
        conversations.set(k, { conversationId, orgId, ownerUserId, deviceId, createdAt });
      }
      return { ...conversations.get(k) };
    },

    async enqueueCommand(orgId, deviceId, {
      commandId, conversationId, browserKeyId, ownerUserId, envelope, sizeBytes, expiresAtMs,
      createdAt = new Date().toISOString(), retentionMs = DEFAULT_RETENTION_MS,
    }) {
      const k = cmdKey(orgId, deviceId, commandId);
      if (commands.has(k)) return { created: false, command: { ...commands.get(k) } };
      const command = {
        commandId, conversationId, deviceId, orgId, ownerUserId,
        browserKeyId: browserKeyId || null,
        envelope,
        sizeBytes: Number(sizeBytes) || 0,
        expiresAtMs: expiresAtMs == null ? null : Number(expiresAtMs),
        state: "pending",
        stateRank: 0,
        ackedAt: null,
        resultEnvelope: null,
        resultSizeBytes: 0,
        cursor: cmdCursor(createdAt, commandId),
        createdAt,
        expiresAt: new Date(new Date(createdAt).getTime() + retentionMs).toISOString(),
      };
      commands.set(k, command);
      bumpUsage(orgId, ownerUserId, { items: 1, commands: 1, bytes: command.sizeBytes });
      return { created: true, command: { ...command } };
    },

    async getCommand(orgId, deviceId, commandId) {
      const c = commands.get(cmdKey(orgId, deviceId, commandId));
      return c ? { ...c } : null;
    },

    async listCommands(orgId, deviceId, { afterCursor, limit = 50 } = {}) {
      const cap = Math.min(500, Math.max(1, Number(limit) || 50));
      const rows = [...commands.values()]
        .filter(c => c.orgId === orgId && c.deviceId === deviceId)
        .filter(c => !afterCursor || c.cursor > afterCursor)
        .sort((a, b) => a.cursor.localeCompare(b.cursor))
        .slice(0, cap)
        .map(c => ({ ...c }));
      return { items: rows, cursor: rows.length ? rows[rows.length - 1].cursor : (afterCursor || null) };
    },

    async countPendingCommands(orgId, deviceId) {
      return (await this.pendingSummary(orgId, deviceId)).count;
    },

    // RLY-5-6 — depth and age of the pending queue, the pair `/relay/usage` reports.
    async pendingSummary(orgId, deviceId) {
      const pending = [...commands.values()]
        .filter(c => c.orgId === orgId && c.deviceId === deviceId && c.state === "pending");
      let oldestCreatedAt = null;
      for (const c of pending) {
        if (c.createdAt && (oldestCreatedAt === null || c.createdAt < oldestCreatedAt)) oldestCreatedAt = c.createdAt;
      }
      return { count: pending.length, oldestCreatedAt };
    },

    async ackCommand(orgId, deviceId, commandId, { state, stateRank, resultEnvelope = null, resultSizeBytes = 0, ackedAt = new Date().toISOString() } = {}) {
      const c = commands.get(cmdKey(orgId, deviceId, commandId));
      if (!c) return null;
      if ((c.stateRank || 0) >= (Number(stateRank) || 0)) return { ...c };
      c.state = state;
      c.stateRank = Number(stateRank) || 0;
      c.ackedAt = ackedAt;
      if (resultEnvelope != null) {
        const added = (Number(resultSizeBytes) || 0) - (c.resultSizeBytes || 0);
        c.resultEnvelope = resultEnvelope;
        c.resultSizeBytes = Number(resultSizeBytes) || 0;
        if (added !== 0) bumpUsage(orgId, c.ownerUserId, { bytes: added });
      }
      return { ...c };
    },

    async appendEvent(orgId, conversationId, {
      deviceId = null, ownerUserId, generation = 0, seq, kind = "event", envelope, sizeBytes,
      createdAt = new Date().toISOString(), retentionMs = DEFAULT_RETENTION_MS,
    }) {
      const gen = Number(generation) || 0;
      const k = `${orgId}|${conversationId}|${gen}|${Number(seq)}|${kind}`;
      if (events.has(k)) return { created: false, event: { ...events.get(k) } };
      const event = {
        conversationId, orgId, deviceId, ownerUserId,
        generation: gen,
        seq: Number(seq),
        kind,
        envelope,
        sizeBytes: Number(sizeBytes) || 0,
        cursor: evtCursor(gen, seq, kind),
        createdAt,
        expiresAt: new Date(new Date(createdAt).getTime() + retentionMs).toISOString(),
      };
      events.set(k, event);
      bumpUsage(orgId, ownerUserId, { items: 1, events: 1, bytes: event.sizeBytes });
      return { created: true, event: { ...event } };
    },

    async listEvents(orgId, conversationId, { afterSeq, generation, kind, limit = 100 } = {}) {
      const cap = Math.min(500, Math.max(1, Number(limit) || 100));
      const after = afterSeq == null || afterSeq === "" ? -1 : Number(afterSeq);
      const hasGen = generation != null && generation !== "";
      const rows = [...events.values()]
        .filter(e => e.orgId === orgId && e.conversationId === conversationId)
        .filter(e => (hasGen ? e.generation === Number(generation) : true))
        .filter(e => (kind ? e.kind === kind : true))
        .filter(e => e.seq > after)
        .sort((a, b) => (a.generation - b.generation) || (a.seq - b.seq) || String(a.kind).localeCompare(String(b.kind)))
        .slice(0, cap)
        .map(e => ({ ...e }));
      return {
        items: rows,
        cursor: rows.length ? rows[rows.length - 1].seq : after,
        generation: hasGen ? Number(generation) : (rows.length ? rows[rows.length - 1].generation : null),
      };
    },

    async putKeyEnvelope(orgId, conversationId, {
      keyGeneration, browserKeyId, ownerUserId, deviceId = null, envelope, sizeBytes,
      createdAt = new Date().toISOString(), retentionMs = DEFAULT_RETENTION_MS,
    }) {
      const gen = Number(keyGeneration) || 0;
      const k = `${orgId}|${conversationId}|${gen}|${browserKeyId}`;
      const prev = keyEnvelopes.get(k) || null;
      const row = {
        conversationId, orgId, ownerUserId, deviceId,
        keyGeneration: gen,
        browserKeyId,
        envelope,
        sizeBytes: Number(sizeBytes) || 0,
        createdAt,
        expiresAt: new Date(new Date(createdAt).getTime() + retentionMs).toISOString(),
      };
      keyEnvelopes.set(k, row);
      bumpUsage(orgId, ownerUserId, {
        items: prev ? 0 : 1,
        keyEnvelopes: prev ? 0 : 1,
        bytes: row.sizeBytes - (prev ? prev.sizeBytes : 0),
      });
      return { created: !prev, keyEnvelope: { ...row } };
    },

    async listKeyEnvelopes(orgId, conversationId, browserKeyId) {
      return [...keyEnvelopes.values()]
        .filter(k => k.orgId === orgId && k.conversationId === conversationId)
        .filter(k => !browserKeyId || k.browserKeyId === browserKeyId)
        .sort((a, b) => (a.keyGeneration - b.keyGeneration) || a.browserKeyId.localeCompare(b.browserKeyId))
        .map(k => ({ ...k }));
    },

    // RLY-4-6. Three fields and no fourth — the fake refuses to carry a name or a media type for
    // the same reason the two real backends have no column for one.
    async putConversationAttachment(orgId, conversationId, {
      attachmentId, ownerUserId, deviceId = null, sizeBytes,
      createdAt = new Date().toISOString(), retentionMs = DEFAULT_RETENTION_MS,
    }) {
      const k = `${orgId}|${conversationId}|${attachmentId}`;
      const prev = attachments.get(k) || null;
      const row = {
        attachmentId, conversationId, orgId, ownerUserId, deviceId,
        sizeBytes: Number(sizeBytes) || 0,
        createdAt: prev ? prev.createdAt : createdAt,
        expiresAt: new Date(new Date(createdAt).getTime() + retentionMs).toISOString(),
      };
      attachments.set(k, row);
      bumpUsage(orgId, ownerUserId, {
        items: prev ? 0 : 1,
        attachments: prev ? 0 : 1,
        bytes: row.sizeBytes - (prev ? prev.sizeBytes : 0),
      });
      return { created: !prev, attachment: { ...row } };
    },

    async getConversationAttachment(orgId, conversationId, attachmentId) {
      const row = attachments.get(`${orgId}|${conversationId}|${attachmentId}`);
      return row ? { ...row } : null;
    },

    async listConversationAttachments(orgId, conversationId) {
      return [...attachments.values()]
        .filter(a => a.orgId === orgId && a.conversationId === conversationId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.attachmentId.localeCompare(b.attachmentId))
        .map(a => ({ ...a }));
    },

    async deleteConversationAttachment(orgId, conversationId, attachmentId) {
      const k = `${orgId}|${conversationId}|${attachmentId}`;
      const row = attachments.get(k);
      if (!row) return null;
      attachments.delete(k);
      bumpUsage(orgId, row.ownerUserId, { items: -1, attachments: -1, bytes: -row.sizeBytes });
      return { ...row };
    },

    async deleteConversationData(orgId, conversationId) {
      const counts = { events: 0, keyEnvelopes: 0, attachments: 0, conversations: 0 };
      for (const [k, e] of [...events]) {
        if (e.orgId !== orgId || e.conversationId !== conversationId) continue;
        events.delete(k);
        counts.events += 1;
        bumpUsage(orgId, e.ownerUserId, { items: -1, events: -1, bytes: -e.sizeBytes });
      }
      for (const [k, r] of [...keyEnvelopes]) {
        if (r.orgId !== orgId || r.conversationId !== conversationId) continue;
        keyEnvelopes.delete(k);
        counts.keyEnvelopes += 1;
        bumpUsage(orgId, r.ownerUserId, { items: -1, keyEnvelopes: -1, bytes: -r.sizeBytes });
      }
      for (const [k, a] of [...attachments]) {
        if (a.orgId !== orgId || a.conversationId !== conversationId) continue;
        attachments.delete(k);
        counts.attachments += 1;
        bumpUsage(orgId, a.ownerUserId, { items: -1, attachments: -1, bytes: -a.sizeBytes });
      }
      if (conversations.delete(convKey(orgId, conversationId))) counts.conversations = 1;
      return counts;
    },

    async usage(orgId, userId) {
      const row = usageRows.get(`${orgId}|${userId}`) || {};
      const n = (v) => Math.max(0, Number(v || 0));
      return {
        orgId,
        ownerUserId: userId,
        items: n(row.items),
        bytes: n(row.bytes),
        commands: n(row.commands),
        events: n(row.events),
        keyEnvelopes: n(row.keyEnvelopes),
        attachments: n(row.attachments),
      };
    },

    // The postgres behaviour, because that is the one a test can observe: dynamo's answer is
    // `ttlManaged: true` having deleted nothing, which asserts only that the method exists.
    async purgeExpired({ beforeIso = new Date().toISOString(), limit = 5000 } = {}) {
      const out = { ttlManaged: false, commands: 0, events: 0, keyEnvelopes: 0 };
      const expired = (row) => row.expiresAt && row.expiresAt < beforeIso;
      for (const [k, c] of [...commands]) {
        if (out.commands >= limit || !expired(c)) continue;
        commands.delete(k);
        out.commands += 1;
        bumpUsage(c.orgId, c.ownerUserId, { items: -1, commands: -1, bytes: -(c.sizeBytes + (c.resultSizeBytes || 0)) });
      }
      for (const [k, e] of [...events]) {
        if (out.events >= limit || !expired(e)) continue;
        events.delete(k);
        out.events += 1;
        bumpUsage(e.orgId, e.ownerUserId, { items: -1, events: -1, bytes: -e.sizeBytes });
      }
      for (const [k, r] of [...keyEnvelopes]) {
        if (out.keyEnvelopes >= limit || !expired(r)) continue;
        keyEnvelopes.delete(k);
        out.keyEnvelopes += 1;
        bumpUsage(r.orgId, r.ownerUserId, { items: -1, keyEnvelopes: -1, bytes: -r.sizeBytes });
      }
      return out;
    },
  };
}

module.exports = { create };
