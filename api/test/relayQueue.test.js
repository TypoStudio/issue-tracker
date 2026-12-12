// RLY-4-2 — the server relay: command queue, event log, key envelopes, quotas, retention.
//
// The relay is the one part of this feature where the server holds other people's work and cannot
// read it, so the assertions that matter are about what it refuses and what it never learns:
//
//   - a command is queued once per commandId, and a retry gets the first one back rather than a
//     second slot (protocol §3.4);
//   - a device paging by cursor never skips a command and never sees one twice — the two ways a
//     polling queue silently loses work;
//   - an event is unique on (conversation, generation, seq), because a device re-sends its outbox;
//   - an ack is monotonic, so a duplicate or out-of-order report is not an error;
//   - somebody else's device and somebody else's conversation do not exist (404), and a browser key
//     the device never approved is refused (403) — design §7.4;
//   - the quotas answer 429/413 with codes a client can act on;
//   - **the server never parses an envelope and never logs one**, which is checked statically against
//     this build of relayService.js and again at runtime by watching the logger.
//
// The routes run through the real router, the real device-auth middleware, the real flag guard and
// the real controllers; only authentication, org resolution and the repositories are stubbed. The
// parser stack is the one app.js installs, because C1 (below) is precisely a question about which
// parser ran.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";
process.env.FRONT_URL = "https://issue.example-a.test";
process.env.RELAY_AGENT_ENABLED = "true";
// This file enrols more than the four devices one user is allowed, on purpose — the cap itself is
// asserted in its own test, which lowers this to 1 for the duration.
process.env.RELAY_MAX_DEVICES = "50";

const ORIGIN = "https://issue.example-a.test";
const OTHER_ORIGIN = "https://issue.example-b.test";
const USER_A = "u_alice";
const USER_B = "u_bob";
const ADMIN = "u_root";
const ORG_A = "org_a";
const ORG_B = "org_b";

const CURRENT = { userId: USER_A, orgId: ORG_A, actorType: "human" };

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  req.user = { sub: CURRENT.userId };
  req.actor = { userId: CURRENT.userId, type: CURRENT.actorType };
  next();
});
stubModule("src/middleware/orgContext.js", {
  softOrgContext: (req, _res, next) => { req.activeOrgId = CURRENT.orgId; next(); },
});

const fakeDeviceRepo = require("./helpers/fakeDeviceRepo").create();
const fakeRelayRepo = require("./helpers/fakeRelayRepo").create();

const users = new Map([
  [USER_A, { UserID: USER_A, withdrawn: false, memberships: [{ orgId: ORG_A }, { orgId: ORG_B }] }],
  [USER_B, { UserID: USER_B, withdrawn: false, memberships: [{ orgId: ORG_A }] }],
  [ADMIN, { UserID: ADMIN, withdrawn: false, platformRole: "platform_admin", memberships: [{ orgId: ORG_A }] }],
  // The device-cap case enrols as a third person to show the cap is per user; finalisation mints that
  // person's agent token (RLY-4-11), so they have to be somebody the store knows about.
  ["u_carol", { UserID: "u_carol", withdrawn: false, memberships: [{ orgId: ORG_A }] }],
]);

// The rate counter the relay shares with rateLimitMiddleware: a per-minute integer keyed by the
// caller. Counted here so the 429 test exercises the real code path rather than a mock of it.
const rateCounters = new Map();
// RLY-4-11: finalisation mints the app's agent token, so every fake user repo that goes through
// enrolment needs somewhere to put it. The token half only — `getById` stays this file's own.
const fakeUserRepo = {
  ...require("./helpers/fakeUserTokenRepo").tokenStore(),
  async getById(userId) {
    const u = users.get(userId);
    return u ? { ...u, memberships: u.memberships.map(m => ({ ...m })) } : null;
  },
  async incrementRateCounter(key) {
    const next = (rateCounters.get(key) || 0) + 1;
    rateCounters.set(key, next);
    return next;
  },
};

const reposModule = require("../src/repositories");
reposModule.getRepos = () => ({ deviceRepo: fakeDeviceRepo, relayRepo: fakeRelayRepo, userRepo: fakeUserRepo });

const agentRoutes = require("../src/routes/agentRoutes");
const errorHandler = require("../src/middleware/errorHandler");
const relayDeviceAuth = require("../src/middleware/relayDeviceAuth");
const deviceSvc = require("../src/services/relayDeviceService");
const relaySvc = require("../src/services/relayService");
const { relayLimits } = require("../src/config/relay");

// ── Harness ────────────────────────────────────────────────────────────────────────────────────

const app = express();
// The parser stack app.js installs, in the same order: the relay's own larger JSON limit first (its
// bodies are up to 256 KiB envelopes), then the general JSON parser, then the form parser the OAuth
// token endpoint needs. That last one is what makes C1 a real question rather than a hypothetical.
const relayJson = express.json({ limit: relayLimits().maxBodyBytes, verify: relayDeviceAuth.captureRawBody });
app.use("/api/agent/devices", relayJson);
app.use("/api/agent/relay", relayJson);
app.use(express.json({ verify: relayDeviceAuth.captureRawBody }));
app.use(express.urlencoded({ extended: true }));
app.use("/api/agent", agentRoutes);
app.use(errorHandler);

let server;
let base;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, urlPath, { body, raw, headers } = {}) {
  const payload = raw !== undefined ? raw : (body !== undefined ? JSON.stringify(body) : undefined);
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(payload !== undefined ? { "content-type": "application/json" } : {}),
      ...(headers || {}),
    },
    body: payload,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

function asUser(userId, orgId = ORG_A, actorType = "human") {
  CURRENT.userId = userId;
  CURRENT.orgId = orgId;
  CURRENT.actorType = actorType;
}

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) };
}

const newBrowserKeyId = () => `brw_${crypto.randomBytes(16).toString("base64url")}`;
const newId = (prefix) => `${prefix}_${crypto.randomBytes(16).toString("base64url")}`;

// One enrolled device, through the real enrolment routes, so the public key the device-auth path is
// checked against is the one enrolment actually stored.
async function enrolDevice({ orgId = ORG_A, userId = USER_A } = {}) {
  const previous = { ...CURRENT };
  asUser(userId, orgId);
  const browserKeyId = newBrowserKeyId();
  const browser = keypair();
  const started = await call("POST", "/api/agent/devices/enroll", {
    body: { browserPublicKey: browser.jwk, browserKeyId, deviceName: "Alice MacBook" },
  });
  assert.equal(started.status, 200, JSON.stringify(started.json));

  const device = keypair();
  const deviceSignature = crypto
    .sign("sha256", deviceSvc.enrollSignaturePayload({
      deploymentOrigin: ORIGIN,
      pairingId: started.json.data.pairingId,
      // Derived, not read off the enrolment response — since RLY-4-4 there is nothing there to read
      // (condition C3). Both real ends compute it from the two public keys.
      confirmCode: deviceSvc.sasCode({
        deploymentOrigin: ORIGIN,
        pairingId: started.json.data.pairingId,
        browserPublicKey: browser.jwk,
        devicePublicKey: device.jwk,
      }),
      browserKeyId,
      browserPublicKey: browser.jwk,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");

  // RLY-4-11: the app proposes and the browser session that started the enrolment finalises.
  // Two calls where there used to be one, because only the authenticated half may create a
  // device or mint a token — see relayPairingToken.test.js for why.
  const proposed = await call("POST", `/api/agent/devices/pairings/${started.json.data.pairingId}/proposals`, {
    body: {
      devicePublicKey: device.jwk,
      deviceName: "Alice MacBook",
      loopbackPort: 27411,
      protocolVersions: [1],
      deviceSignature,
    },
  });
  const approved = proposed.status !== 202
    ? proposed
    : await call("POST", `/api/agent/devices/pairings/${started.json.data.pairingId}/finalize`, {
      body: { deviceKeyId: proposed.json.data.deviceKeyId },
    });
  asUser(previous.userId, previous.orgId, previous.actorType);
  if (approved.status !== 200) return { error: approved };
  return {
    deviceId: approved.json.data.deviceId,
    privateKey: device.privateKey,
    orgId,
    ownerUserId: userId,
    browserKeyId,
  };
}

// The credential the relay app builds, over the exact bytes the request will carry (DEVAUTH-v2).
async function deviceRequest(device, method, urlPath, { body, raw, orgId = undefined, contentType = "application/json" } = {}) {
  const payload = raw !== undefined ? raw : (body !== undefined ? JSON.stringify(body) : "");
  const tsMs = Date.now();
  const sig = crypto
    .sign("sha256", deviceSvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN,
      deviceId: device.deviceId,
      tsMs,
      method,
      path: urlPath.split("?")[0],
      body: payload,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");

  const headers = {
    Authorization: `Relay-Device ${device.deviceId}.${tsMs}.${sig}`,
    "X-Org-Id": orgId === undefined ? device.orgId : orgId,
  };
  if (payload) headers["content-type"] = contentType;

  const res = await fetch(`${base}${urlPath}`, { method, headers, body: payload || undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

// A protocol §2.1 outer envelope. Only the six fields the server reads are ever meaningful here; the
// rest is carried untouched, which is the point.
function envelope({
  deviceId,
  conversationId,
  seq = 1,
  expiresAtMs = Date.now() + 30_000,
  deploymentId = ORIGIN,
  senderId = "brw_sender",
  protocolVersion = 1,
  ciphertext = "Y2lwaGVydGV4dA",
} = {}) {
  return {
    protocolVersion,
    deploymentId,
    keyGeneration: 0,
    senderId,
    targetId: deviceId,
    conversationId,
    seq,
    expiresAtMs,
    direction: "browser-to-device",
    ciphertext,
    signature: "c2lnbmF0dXJl",
  };
}

function enqueue(device, conversationId, over = {}) {
  const commandId = over.commandId || newId("cmd");
  const env = over.envelope || envelope({ deviceId: device.deviceId, conversationId, seq: over.seq || 1 });
  return call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: {
      deviceId: over.deviceId || device.deviceId,
      commandId,
      browserKeyId: over.browserKeyId || device.browserKeyId,
      envelope: env,
      ...(over.expiresAtMs !== undefined ? { expiresAtMs: over.expiresAtMs } : {}),
    },
  }).then(res => ({ ...res, commandId, envelope: env }));
}

// Restores an env var after a test that had to change a limit, so the rest of the file keeps the
// production defaults.
async function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = String(v);
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ── The queue ──────────────────────────────────────────────────────────────────────────────────

test("a queued command reaches its device, and the device sees it once", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  const queued = await enqueue(device, conversationId);
  assert.equal(queued.status, 200, JSON.stringify(queued.json));
  assert.equal(queued.json.data.created, true);
  assert.equal(queued.json.data.state, "pending");

  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
  assert.equal(polled.status, 200, JSON.stringify(polled.json));
  assert.equal(polled.json.data.commands.length, 1);

  const [cmd] = polled.json.data.commands;
  assert.equal(cmd.commandId, queued.commandId);
  assert.equal(cmd.conversationId, conversationId);
  // The envelope comes back as the bytes it arrived as. The server stores a string and hands the
  // same string over; it has not been round-tripped through a parser that could reorder it.
  assert.equal(typeof cmd.envelope, "string");
  assert.equal(cmd.envelope, JSON.stringify(queued.envelope));

  // Reading again from the cursor it was given returns nothing — no duplicate delivery.
  const again = await deviceRequest(
    device, "GET",
    `/api/agent/devices/${device.deviceId}/commands?after=${encodeURIComponent(polled.json.data.cursor)}`
  );
  assert.equal(again.json.data.commands.length, 0);
  assert.equal(again.json.data.cursor, polled.json.data.cursor);
});

test("enqueue is idempotent on commandId — a retry is not a second queue slot", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const commandId = newId("cmd");

  const first = await enqueue(device, conversationId, { commandId });
  assert.equal(first.json.data.created, true);

  // The same id with different ciphertext: the stored command wins, and the caller is told it did
  // not create anything. A retry must not be able to swap the bytes the app is about to run.
  const retry = await enqueue(device, conversationId, {
    commandId,
    envelope: envelope({ deviceId: device.deviceId, conversationId, ciphertext: "ZGlmZmVyZW50" }),
  });
  assert.equal(retry.status, 200, JSON.stringify(retry.json));
  assert.equal(retry.json.data.created, false);
  assert.equal(retry.json.data.commandId, commandId);

  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
  assert.equal(polled.json.data.commands.length, 1);
  assert.equal(polled.json.data.commands[0].envelope, JSON.stringify(first.envelope));
});

test("cursor paging walks the queue with no gap and no duplicate", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const r = await enqueue(device, conversationId, { seq: i + 1 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    ids.push(r.commandId);
  }

  const seen = [];
  let cursor = null;
  for (let page = 0; page < 5; page += 1) {
    const url = `/api/agent/devices/${device.deviceId}/commands?limit=2`
      + (cursor ? `&after=${encodeURIComponent(cursor)}` : "");
    const res = await deviceRequest(device, "GET", url);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    if (!res.json.data.commands.length) break;
    seen.push(...res.json.data.commands.map(c => c.commandId));
    cursor = res.json.data.cursor;
  }

  assert.equal(seen.length, 5, "every command was delivered exactly once");
  assert.deepEqual(new Set(seen).size, 5, "no duplicates");
  assert.deepEqual([...seen].sort(), [...ids].sort(), "no gaps");
});

test("ack records a state, is monotonic, and refuses a state the protocol does not have", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const { commandId } = await enqueue(device, conversationId);
  const ackPath = `/api/agent/devices/${device.deviceId}/commands/${commandId}/ack`;

  const accepted = await deviceRequest(device, "POST", ackPath, { body: { state: "accepted" } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.equal(accepted.json.data.state, "accepted");

  const completed = await deviceRequest(device, "POST", ackPath, {
    body: { state: "completed", resultEnvelope: { ciphertext: "cmVzdWx0" } },
  });
  assert.equal(completed.json.data.state, "completed");

  // A retried terminal ack is a 200 no-op, and a *backwards* one changes nothing. Both matter: the
  // device stops retrying on a 4xx, so a duplicate must never be one.
  const retried = await deviceRequest(device, "POST", ackPath, { body: { state: "completed" } });
  assert.equal(retried.status, 200);
  assert.equal(retried.json.data.state, "completed");

  const backwards = await deviceRequest(device, "POST", ackPath, { body: { state: "accepted" } });
  assert.equal(backwards.status, 200);
  assert.equal(backwards.json.data.state, "completed", "a late ack cannot undo a completed command");

  const bogus = await deviceRequest(device, "POST", ackPath, { body: { state: "in_progress" } });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.json.error.code, "RELAY_INVALID_STATE");

  const missing = await deviceRequest(device, "POST",
    `/api/agent/devices/${device.deviceId}/commands/${newId("cmd")}/ack`, { body: { state: "completed" } });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, "RELAY_COMMAND_NOT_FOUND");

  // An acked command is no longer pending, which is what the per-device queue quota counts.
  assert.equal(await fakeRelayRepo.countPendingCommands(ORG_A, device.deviceId), 0);
});

// ── The answer to a command ────────────────────────────────────────────────────────────────────

test("the browser reads back the device's answer to one command", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const { commandId } = await enqueue(device, conversationId);
  const resultPath = `/api/agent/relay/conversations/${conversationId}/commands/${commandId}?deviceId=${device.deviceId}`;

  asUser(USER_A);
  const pending = await call("GET", resultPath);
  assert.equal(pending.status, 200, JSON.stringify(pending.json));
  assert.equal(pending.json.data.state, "pending");
  // A state without a result is a delivery report, not an outcome (design §7).
  assert.equal(pending.json.data.resultEnvelope, null);
  assert.equal(pending.json.data.ackedAt, null);

  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/commands/${commandId}/ack`, {
    body: { state: "completed", resultEnvelope: "sealed-answer" },
  });

  asUser(USER_A);
  const answered = await call("GET", resultPath);
  assert.equal(answered.json.data.state, "completed");
  assert.equal(answered.json.data.resultEnvelope, "sealed-answer");
  assert.ok(answered.json.data.ackedAt);

  // The command has to be the one this conversation actually holds — otherwise this would be a way
  // to read a command by guessing its id.
  const wrongConversation = await call("GET",
    `/api/agent/relay/conversations/${newId("conv")}/commands/${commandId}?deviceId=${device.deviceId}`);
  assert.equal(wrongConversation.status, 404);
  assert.equal(wrongConversation.json.error.code, "RELAY_COMMAND_NOT_FOUND");

  // And it is authorised through the device, so somebody else's is simply not there.
  asUser(USER_B);
  const stranger = await call("GET", resultPath);
  assert.equal(stranger.status, 404);
  assert.equal(stranger.json.error.code, "DEVICE_NOT_FOUND");
  asUser(USER_A);
});

test("a control command has no conversation, and still gets its answer back", async () => {
  // `conversationId: "-"` is the reserved id for commands that are not about a conversation
  // (protocol §2.3) — capabilities, runners, templates. It is the first thing a relayed session
  // sends, and by design there is no event stream under it, so the ack is the entire reply.
  const aliceDevice = await enrolDevice();
  const bobDevice = await enrolDevice({ userId: USER_B });

  asUser(USER_A);
  const alice = await enqueue(aliceDevice, "-");
  assert.equal(alice.status, 200, JSON.stringify(alice.json));

  // The control id is shared by everyone in the org, so it must never be owned by whoever used it
  // first — otherwise Bob's very first relayed session would be refused.
  asUser(USER_B);
  const bob = await enqueue(bobDevice, "-");
  assert.equal(bob.status, 200, JSON.stringify(bob.json));
  assert.equal(await fakeRelayRepo.getConversation(ORG_A, "-"), null, "the control id is never bound");

  await deviceRequest(aliceDevice, "POST",
    `/api/agent/devices/${aliceDevice.deviceId}/commands/${alice.commandId}/ack`,
    { body: { state: "completed", resultEnvelope: "capabilities-sealed" } });

  asUser(USER_A);
  const answer = await call("GET",
    `/api/agent/relay/conversations/-/commands/${alice.commandId}?deviceId=${aliceDevice.deviceId}`);
  assert.equal(answer.status, 200, JSON.stringify(answer.json));
  assert.equal(answer.json.data.resultEnvelope, "capabilities-sealed");

  // Bob's device is his own; Alice's command id is not readable through it even though both used
  // the same conversation id.
  asUser(USER_B);
  const notBobs = await call("GET",
    `/api/agent/relay/conversations/-/commands/${alice.commandId}?deviceId=${bobDevice.deviceId}`);
  assert.equal(notBobs.status, 404);
  asUser(USER_A);
});

test("waiting for an answer returns as soon as the device acks", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const { commandId } = await enqueue(device, conversationId);

  await withEnv({ RELAY_LONGPOLL: "true" }, async () => {
    asUser(USER_A);
    const waiting = call("GET",
      `/api/agent/relay/conversations/${conversationId}/commands/${commandId}?deviceId=${device.deviceId}&wait=20`);
    await new Promise(r => setTimeout(r, 50));
    await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/commands/${commandId}/ack`,
      { body: { state: "completed", resultEnvelope: "woke-you" } });

    const answered = await waiting;
    assert.equal(answered.status, 200, JSON.stringify(answered.json));
    assert.equal(answered.json.data.resultEnvelope, "woke-you");
    assert.equal(answered.json.data.waited, true);

    // An already-answered command does not wait at all — there is nothing left to change.
    const startedAt = Date.now();
    const again = await call("GET",
      `/api/agent/relay/conversations/${conversationId}/commands/${commandId}?deviceId=${device.deviceId}&wait=20`);
    assert.equal(again.json.data.waited, false);
    assert.ok(Date.now() - startedAt < 2000);
  });
});

// ── Events ─────────────────────────────────────────────────────────────────────────────────────

test("events are unique on (conversation, generation, seq) and a resend is not an error", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const post = (items) => deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, { body: items });

  const first = await post([
    { conversationId, seq: 0, envelope: "evt-0" },
    { conversationId, seq: 1, envelope: "evt-1" },
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.data.accepted, 2);
  assert.equal(first.json.data.duplicates, 0);

  // The device's outbox re-sends what it has not seen acknowledged. The stored row wins and the
  // response says so, rather than failing a batch that is half new.
  const resent = await post([
    { conversationId, seq: 1, envelope: "evt-1-rewritten" },
    { conversationId, seq: 2, envelope: "evt-2" },
  ]);
  assert.equal(resent.json.data.accepted, 1);
  assert.equal(resent.json.data.duplicates, 1);

  // `generation` is optional and defaults to 0 — the execution generation lives inside the
  // ciphertext, so the server cannot read it and does not require it. A declared generation is a
  // different row at the same seq.
  const otherGen = await post([{ conversationId, generation: 2, seq: 1, envelope: "gen2-evt-1" }]);
  assert.equal(otherGen.json.data.accepted, 1);

  asUser(USER_A);
  const read = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.equal(read.status, 200, JSON.stringify(read.json));
  assert.deepEqual(read.json.data.events.map(e => [e.generation, e.seq]), [[0, 0], [0, 1], [0, 2], [2, 1]]);
  assert.equal(read.json.data.events[1].envelope, "evt-1", "the first write is the one that stands");

  const afterSeq = await call("GET", `/api/agent/relay/conversations/${conversationId}/events?after=1&generation=0`);
  assert.deepEqual(afterSeq.json.data.events.map(e => e.seq), [2]);
  assert.equal(afterSeq.json.data.cursor, 2);

  const gen2 = await call("GET", `/api/agent/relay/conversations/${conversationId}/events?generation=2`);
  assert.deepEqual(gen2.json.data.events.map(e => e.seq), [1]);
});

test("a snapshot does not overwrite the event it shares a seq with", async () => {
  // A snapshot's seq is defined as the highest event seq it covers (protocol §4), so the two
  // legitimately collide on (generation, seq). With `kind` out of the key one would silently replace
  // the other and an event would disappear.
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const post = (items) => deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, { body: items });

  const written = await post([
    { conversationId, seq: 0, envelope: "evt-0" },
    { conversationId, seq: 1, envelope: "evt-1" },
    { conversationId, seq: 1, kind: "snapshot", envelope: "snapshot-through-1" },
  ]);
  assert.equal(written.status, 200, JSON.stringify(written.json));
  assert.equal(written.json.data.accepted, 3, "the snapshot is a row of its own");

  asUser(USER_A);
  const all = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.deepEqual(all.json.data.events.map(e => [e.seq, e.kind, e.envelope]), [
    [0, "event", "evt-0"],
    [1, "event", "evt-1"],
    [1, "snapshot", "snapshot-through-1"],
  ]);

  // A browser loading history wants the snapshot alone; one tailing wants everything.
  const snapshots = await call("GET", `/api/agent/relay/conversations/${conversationId}/events?kind=snapshot`);
  assert.deepEqual(snapshots.json.data.events.map(e => e.envelope), ["snapshot-through-1"]);
  const events = await call("GET", `/api/agent/relay/conversations/${conversationId}/events?kind=event`);
  assert.deepEqual(events.json.data.events.map(e => e.envelope), ["evt-0", "evt-1"]);

  // Re-uploading the same snapshot on a re-share is a duplicate, not a second transcript.
  const resent = await post([{ conversationId, seq: 1, kind: "snapshot", envelope: "snapshot-through-1" }]);
  assert.equal(resent.json.data.duplicates, 1);

  const bogus = await post([{ conversationId, seq: 2, kind: "Not A Kind", envelope: "x" }]);
  assert.equal(bogus.status, 400);
  assert.equal(bogus.json.error.code, "RELAY_INVALID_KIND");
});

test("a batch larger than the cap is refused whole", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const limits = relayLimits();
  const items = Array.from({ length: limits.maxEventBatch + 1 }, (_, i) => ({
    conversationId, seq: i, envelope: `evt-${i}`,
  }));

  const res = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, { body: items });
  assert.equal(res.status, 400);
  assert.equal(res.json.error.code, "RELAY_BATCH_TOO_LARGE");

  asUser(USER_A);
  const read = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  // Nothing of the batch was stored, so the conversation was never even bound.
  assert.equal(read.status, 404);
});

// ── Key envelopes ──────────────────────────────────────────────────────────────────────────────

test("a record key is stored per browser key, and only for browsers the device approved", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  // A second approved browser, added the way a re-approval would: on the device record itself.
  const secondKeyId = newBrowserKeyId();
  fakeDeviceRepo._devices.get(device.deviceId).browsers.push({
    browserKeyId: secondKeyId,
    browserPublicKey: keypair().jwk,
    approvedAt: new Date().toISOString(),
  });

  const stored = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/key-envelopes`, {
    body: [
      { conversationId, keyGeneration: 0, browserKeyId: device.browserKeyId, envelope: "wrapped-for-1" },
      { conversationId, keyGeneration: 0, browserKeyId: secondKeyId, envelope: "wrapped-for-2" },
      { conversationId, keyGeneration: 1, browserKeyId: device.browserKeyId, envelope: "wrapped-for-1-gen1" },
    ],
  });
  assert.equal(stored.status, 200, JSON.stringify(stored.json));
  assert.equal(stored.json.data.stored, 3);

  // A key the device never approved has no envelope to hand out, and an envelope under it would take
  // a slot a future approval wants.
  const unapproved = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/key-envelopes`, {
    body: [{ conversationId, keyGeneration: 0, browserKeyId: newBrowserKeyId(), envelope: "wrapped-for-stranger" }],
  });
  assert.equal(unapproved.status, 403);
  assert.equal(unapproved.json.error.code, "BROWSER_NOT_APPROVED");

  asUser(USER_A);
  const mine = await call("GET",
    `/api/agent/relay/conversations/${conversationId}/key-envelopes?browserKeyId=${device.browserKeyId}`);
  assert.equal(mine.status, 200, JSON.stringify(mine.json));
  assert.deepEqual(mine.json.data.keyEnvelopes.map(k => [k.keyGeneration, k.envelope]),
    [[0, "wrapped-for-1"], [1, "wrapped-for-1-gen1"]]);

  const other = await call("GET",
    `/api/agent/relay/conversations/${conversationId}/key-envelopes?browserKeyId=${secondKeyId}`);
  assert.deepEqual(other.json.data.keyEnvelopes.map(k => k.envelope), ["wrapped-for-2"]);

  // Re-wrapping the same (generation, key) replaces rather than duplicates — design §7.2 requires a
  // repeated upload to grant nothing, not to fail.
  const again = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/key-envelopes`, {
    body: { conversationId, keyGeneration: 0, browserKeyId: device.browserKeyId, envelope: "rewrapped" },
  });
  assert.equal(again.json.data.replaced, 1);
  const after = await call("GET",
    `/api/agent/relay/conversations/${conversationId}/key-envelopes?browserKeyId=${device.browserKeyId}`);
  assert.equal(after.json.data.keyEnvelopes.length, 2);
  assert.equal(after.json.data.keyEnvelopes[0].envelope, "rewrapped");
});

// ── Access control ─────────────────────────────────────────────────────────────────────────────

test("another user's device and conversation do not exist", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  await enqueue(device, conversationId);

  asUser(USER_B);
  // Bob is a member of the same org, so this is the case the design is explicit about: membership is
  // not access. He gets "no such device", not "forbidden".
  const stranger = await enqueue(device, newId("conv"));
  assert.equal(stranger.status, 404);
  assert.equal(stranger.json.error.code, "DEVICE_NOT_FOUND");

  const events = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.equal(events.status, 404);
  assert.equal(events.json.error.code, "CONVERSATION_NOT_FOUND");

  const keys = await call("GET", `/api/agent/relay/conversations/${conversationId}/key-envelopes`);
  assert.equal(keys.status, 404);

  const deleted = await call("DELETE", `/api/agent/relay/conversations/${conversationId}`);
  assert.equal(deleted.status, 404);

  asUser(USER_A);
});

test("the same ids in another org are a different relay", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  await enqueue(device, conversationId);

  // Same user, same conversation id, different org: the device was enrolled for org A and the
  // conversation is stored under it, so from org B neither exists (D8 — ids are unique per org).
  asUser(USER_A, ORG_B);
  const wrongOrg = await enqueue(device, conversationId);
  assert.equal(wrongOrg.status, 404);
  assert.equal(wrongOrg.json.error.code, "DEVICE_NOT_FOUND");

  const events = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.equal(events.status, 404);
  asUser(USER_A);

  // And a device credential presented with the wrong org header finds no device either.
  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`, { orgId: ORG_B });
  assert.equal(polled.status, 401);
  assert.equal(polled.json.error.code, "DEVICE_AUTH_INVALID");
});

test("a browser key the device never approved cannot queue a command", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  const res = await enqueue(device, conversationId, { browserKeyId: newBrowserKeyId() });
  assert.equal(res.status, 403);
  assert.equal(res.json.error.code, "BROWSER_NOT_APPROVED");

  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
  assert.equal(polled.json.data.commands.length, 0, "nothing was queued");
});

test("a device credential is only a credential for the device it names", async () => {
  const mine = await enrolDevice();
  const other = await enrolDevice();

  // A valid signature from `mine`, pointed at `other`'s queue. The middleware authenticates it —
  // the signature is genuine — and `requireSelf` is what refuses it.
  const tsMs = Date.now();
  const urlPath = `/api/agent/devices/${other.deviceId}/commands`;
  const sig = crypto
    .sign("sha256", deviceSvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN, deviceId: mine.deviceId, tsMs, method: "GET", path: urlPath, body: "",
    }), { key: mine.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");

  const res = await call("GET", urlPath, {
    headers: { Authorization: `Relay-Device ${mine.deviceId}.${tsMs}.${sig}`, "X-Org-Id": ORG_A },
  });
  assert.equal(res.status, 404);
  assert.equal(res.json.error.code, "DEVICE_NOT_FOUND");
});

test("the outer metadata has to agree with the request and with this deployment", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  // D8: another deployment's envelope is refused before a queue slot is spent on it.
  const foreign = await enqueue(device, conversationId, {
    envelope: envelope({ deviceId: device.deviceId, conversationId, deploymentId: OTHER_ORIGIN }),
  });
  assert.equal(foreign.status, 400);
  assert.equal(foreign.json.error.code, "RELAY_DEPLOYMENT_MISMATCH");

  const wrongTarget = await enqueue(device, conversationId, {
    envelope: envelope({ deviceId: "dev_somebody_else", conversationId }),
  });
  assert.equal(wrongTarget.status, 400);
  assert.equal(wrongTarget.json.error.code, "RELAY_TARGET_MISMATCH");

  const wrongConversation = await enqueue(device, conversationId, {
    envelope: envelope({ deviceId: device.deviceId, conversationId: newId("conv") }),
  });
  assert.equal(wrongConversation.status, 400);
  assert.equal(wrongConversation.json.error.code, "RELAY_CONVERSATION_MISMATCH");

  const wrongVersion = await enqueue(device, conversationId, {
    envelope: envelope({ deviceId: device.deviceId, conversationId, protocolVersion: 99 }),
  });
  assert.equal(wrongVersion.status, 400);
  assert.equal(wrongVersion.json.error.code, "RELAY_PROTOCOL_UNSUPPORTED");

  // Both versions the server lists go through as they are (IST-122 T3): a v1 browser keeps working
  // while the app on protocol v2 arrives, and the server never reads past the outer fields.
  for (const protocolVersion of [1, 2]) {
    const ok = await enqueue(device, conversationId, {
      envelope: envelope({ deviceId: device.deviceId, conversationId, protocolVersion }),
    });
    assert.equal(ok.status, 200, `v${protocolVersion}: ${JSON.stringify(ok.json)}`);
  }

  // The expiry is signed as part of the command binding, so a body that disagrees with the envelope
  // is refused rather than reconciled — the server must not store one expiry while the app checks
  // another.
  const env = envelope({ deviceId: device.deviceId, conversationId });
  const wrongExpiry = await enqueue(device, conversationId, { envelope: env, expiresAtMs: env.expiresAtMs + 1000 });
  assert.equal(wrongExpiry.status, 400);
  assert.equal(wrongExpiry.json.error.code, "RELAY_EXPIRY_MISMATCH");
});

// ── Quotas ─────────────────────────────────────────────────────────────────────────────────────

test("an envelope over the size limit is 413 and is not stored", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const limits = relayLimits();
  assert.equal(limits.maxEnvelopeBytes, 256 * 1024);

  const res = await enqueue(device, conversationId, {
    envelope: envelope({ deviceId: device.deviceId, conversationId, ciphertext: "A".repeat(limits.maxEnvelopeBytes + 1) }),
  });
  assert.equal(res.status, 413, JSON.stringify(res.json && res.json.error));
  assert.equal(res.json.error.code, "RELAY_ENVELOPE_TOO_LARGE");

  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
  assert.equal(polled.json.data.commands.length, 0);
});

test("the per-device pending queue has a ceiling", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  await withEnv({ RELAY_MAX_PENDING_COMMANDS: 1 }, async () => {
    const first = await enqueue(device, conversationId);
    assert.equal(first.status, 200, JSON.stringify(first.json));

    const second = await enqueue(device, conversationId, { seq: 2 });
    assert.equal(second.status, 429);
    assert.equal(second.json.error.code, "RELAY_QUEUE_FULL");

    // Draining makes room: the ceiling counts *pending* commands, not rows.
    const ack = await deviceRequest(device, "POST",
      `/api/agent/devices/${device.deviceId}/commands/${first.commandId}/ack`, { body: { state: "completed" } });
    assert.equal(ack.status, 200);

    const third = await enqueue(device, conversationId, { seq: 3 });
    assert.equal(third.status, 200, JSON.stringify(third.json));
  });
});

test("the per-user storage ceiling refuses a write rather than growing", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  await withEnv({ RELAY_MAX_STORED_BYTES: 64 }, async () => {
    const res = await enqueue(device, conversationId);
    assert.equal(res.status, 413);
    assert.equal(res.json.error.code, "RELAY_STORAGE_FULL");

    const events = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, {
      body: [{ conversationId, seq: 0, envelope: "x".repeat(100) }],
    });
    assert.equal(events.status, 413);
    assert.equal(events.json.error.code, "RELAY_STORAGE_FULL");
  });
});

test("relay requests are rate limited per user", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  await withEnv({ RELAY_MAX_REQUESTS_PER_MINUTE: 1 }, async () => {
    // The counter for this user is already well past 1 by now — every relay call in this file has
    // incremented it — so the very next one is over.
    const res = await enqueue(device, conversationId);
    assert.equal(res.status, 429);
    assert.equal(res.json.error.code, "RELAY_RATE_LIMITED");
  });
});

test("one person may only have so many computers connected", async () => {
  await withEnv({ RELAY_MAX_DEVICES: 1 }, async () => {
    // The fake repo already holds several devices for Alice in org A, so the next enrolment is over
    // the cap. The pairing is refused at approval, before the device row is written.
    const blocked = await enrolDevice();
    assert.ok(blocked.error, "enrolment should have been refused");
    assert.equal(blocked.error.status, 429);
    assert.equal(blocked.error.json.error.code, "RELAY_DEVICE_LIMIT");

    // Revoking makes room: the cap counts live devices, not rows. Alice's devices are all live, so
    // a user with none can still enrol under the same cap.
    const fresh = await enrolDevice({ userId: "u_carol", orgId: ORG_A });
    assert.ok(fresh.deviceId, JSON.stringify(fresh.error && fresh.error.json));
  });
});

// ── Share off, usage and retention ─────────────────────────────────────────────────────────────

test("share off deletes the server copy of a conversation", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, {
    body: [{ conversationId, seq: 0, envelope: "evt-0" }, { conversationId, seq: 1, envelope: "evt-1" }],
  });
  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/key-envelopes`, {
    body: { conversationId, keyGeneration: 0, browserKeyId: device.browserKeyId, envelope: "wrapped" },
  });

  asUser(USER_A);
  const before = await call("GET", "/api/agent/relay/usage");
  assert.ok(before.json.data.used.events >= 2);

  const off = await call("DELETE", `/api/agent/relay/conversations/${conversationId}`);
  assert.equal(off.status, 200, JSON.stringify(off.json));
  assert.equal(off.json.data.events, 2);
  assert.equal(off.json.data.keyEnvelopes, 1);
  assert.equal(off.json.data.conversations, 1);
  // The second half of design §7's sentence: the live rows are gone, and the caller is told how long
  // a backup may still hold them.
  assert.equal(off.json.data.backupRetentionDays, relayLimits().retentionDays);

  // Gone, and the ownership binding with it — the conversation no longer exists at all.
  const after = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.equal(after.status, 404);

  const usage = await call("GET", "/api/agent/relay/usage");
  assert.equal(usage.json.data.used.events, before.json.data.used.events - 2);
  assert.ok(usage.json.data.used.bytes < before.json.data.used.bytes, "the bytes came back");
});

test("the retention job deletes what has aged out, and only that", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, {
    body: [{ conversationId, seq: 0, envelope: "old" }, { conversationId, seq: 1, envelope: "new" }],
  });

  // Age one row past the window. Dynamo would have removed it by TTL; postgres needs this job, which
  // is the whole reason it exists.
  const aged = [...fakeRelayRepo._events.values()].find(e => e.conversationId === conversationId && e.seq === 0);
  aged.expiresAt = new Date(Date.now() - 1000).toISOString();

  const purged = await relaySvc.purgeExpired({});
  assert.equal(purged.events, 1);
  assert.equal(purged.retentionDays, relayLimits().retentionDays);

  asUser(USER_A);
  const left = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.deepEqual(left.json.data.events.map(e => e.envelope), ["new"]);
});

test("the purge route is platform-admin only", async () => {
  asUser(USER_A);
  const denied = await call("POST", "/api/agent/relay/purge");
  assert.equal(denied.status, 403);
  assert.equal(denied.json.error.code, "RELAY_PURGE_FORBIDDEN");

  asUser(ADMIN);
  const allowed = await call("POST", "/api/agent/relay/purge");
  assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
  assert.equal(typeof allowed.json.data.events, "number");
  asUser(USER_A);
});

// ── The long poll ──────────────────────────────────────────────────────────────────────────────

test("a long poll returns as soon as something is queued, and empty when nothing is", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  await withEnv({ RELAY_LONGPOLL: "true" }, async () => {
    // Nothing to deliver: the request waits its (short) wait and answers with an empty list rather
    // than an error, which is what keeps a polling client simple.
    const startedAt = Date.now();
    const timedOut = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands?wait=1`);
    assert.equal(timedOut.status, 200);
    assert.deepEqual(timedOut.json.data.commands, []);
    assert.equal(timedOut.json.data.waited, true);
    assert.ok(Date.now() - startedAt >= 900, "it actually waited");

    // And it comes back early when a command arrives mid-wait.
    const poll = deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands?wait=20`);
    await new Promise(r => setTimeout(r, 50));
    asUser(USER_A);
    const queued = await enqueue(device, conversationId);
    assert.equal(queued.status, 200, JSON.stringify(queued.json));

    const woke = await poll;
    assert.equal(woke.status, 200);
    assert.equal(woke.json.data.commands.length, 1);
    assert.equal(woke.json.data.commands[0].commandId, queued.commandId);
  });
});

test("with the notifier off, wait is accepted and ignored (Lambda-safe)", async () => {
  const device = await enrolDevice();

  await withEnv({ RELAY_LONGPOLL: undefined }, async () => {
    const startedAt = Date.now();
    const res = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands?wait=25`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.data.commands, []);
    assert.equal(res.json.data.waited, false);
    assert.ok(Date.now() - startedAt < 2000, "it did not hold the request open");
  });
});

// ── C1: the body has to be the body that was signed ────────────────────────────────────────────

test("C1 — a Relay-Device request whose declared body was not captured is refused", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  // A genuinely signed request: the signature covers exactly these bytes. The only thing wrong with
  // it is the content type — and that is the point. `express.json({ verify })` only runs its hook for
  // JSON, so with a form content type `req.rawBody` never arrives, the payload would be rebuilt over
  // `sha256("")`, and `express.urlencoded` would still fill `req.body` with the sender's values
  // (R-2 in docs/relay-crypto-decision.md). It is now a hard refusal instead.
  const raw = "conversationId=hijacked&seq=0&envelope=evil";
  const tsMs = Date.now();
  const urlPath = `/api/agent/devices/${device.deviceId}/events`;
  const sig = crypto
    .sign("sha256", deviceSvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN, deviceId: device.deviceId, tsMs, method: "POST", path: urlPath, body: raw,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");

  const res = await call("POST", urlPath, {
    raw,
    headers: {
      Authorization: `Relay-Device ${device.deviceId}.${tsMs}.${sig}`,
      "X-Org-Id": ORG_A,
      "content-type": "application/x-www-form-urlencoded",
    },
  });
  assert.ok(res.status === 400 || res.status === 401, `expected a refusal, got ${res.status}`);
  assert.equal(res.json.error.code, "DEVICE_AUTH_BODY_UNCAPTURED");

  // And it was refused *before* anything was processed: no conversation was bound, no event stored.
  assert.equal(await fakeRelayRepo.getConversation(ORG_A, "hijacked"), null);
  assert.equal([...fakeRelayRepo._events.values()].some(e => e.conversationId === "hijacked"), false);

  // The same bytes with the content type the app actually sends are accepted, so the refusal is
  // about the missing capture and not about the body being unusual.
  const json = await deviceRequest(device, "POST", urlPath, {
    body: [{ conversationId, seq: 0, envelope: "evt-0" }],
  });
  assert.equal(json.status, 200, JSON.stringify(json.json));
});

test("C1 — a chunked body with no captured bytes is refused too", async () => {
  const device = await enrolDevice();
  const urlPath = `/api/agent/devices/${device.deviceId}/events`;
  const raw = "[]";
  const tsMs = Date.now();
  const sig = crypto
    .sign("sha256", deviceSvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN, deviceId: device.deviceId, tsMs, method: "POST", path: urlPath, body: raw,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");

  // `transfer-encoding` without a content-length is the other way a body can be declared, and the
  // check has to read both or it only covers the common case. `text/plain` keeps the JSON parser's
  // verify hook out of it.
  const res = await call("POST", urlPath, {
    raw,
    headers: {
      Authorization: `Relay-Device ${device.deviceId}.${tsMs}.${sig}`,
      "X-Org-Id": ORG_A,
      "content-type": "text/plain",
    },
  });
  assert.equal(res.json.error.code, "DEVICE_AUTH_BODY_UNCAPTURED");
});

// ── The server cannot read what it carries ─────────────────────────────────────────────────────

test("the service never parses an envelope", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "services", "relayService.js"), "utf8");

  // The whole claim of this feature rests on the server being a carrier. A `JSON.parse` in here would
  // be the first step of it becoming a reader, so the absence is asserted rather than reviewed.
  assert.equal(/JSON\.parse/.test(source), false, "relayService must not parse envelopes");

  // The repositories are the other place a stored envelope could be opened.
  for (const backend of ["dynamo", "postgres"]) {
    const repoSource = fs.readFileSync(
      path.join(__dirname, "..", "src", "repositories", backend, "relayRepo.js"), "utf8");
    assert.equal(/JSON\.parse/.test(repoSource), false, `${backend}/relayRepo must not parse envelopes`);
  }
});

test("no log line can carry envelope bytes", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  // The whitelist is the mechanism, so it is asserted directly: no key that could hold an envelope is
  // loggable, whatever a future caller passes.
  for (const forbidden of ["envelope", "resultEnvelope", "ciphertext", "signature", "body", "payload", "plaintext"]) {
    assert.equal(relaySvc.LOGGABLE.includes(forbidden), false, `${forbidden} must not be loggable`);
  }

  // Every console call in the service goes through `log()` — otherwise the whitelist could be
  // bypassed by logging directly. Two are allowed: the one inside `log` itself and the rate-counter
  // failure, which logs an error message and nothing from the request.
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "services", "relayService.js"), "utf8");
  const consoleCalls = source.match(/console\.(log|error|warn|info|debug)\(/g) || [];
  assert.equal(consoleCalls.length, 2, `unexpected logger calls in relayService: ${consoleCalls.join(", ")}`);

  // And at runtime: a recognisable marker inside the ciphertext must not appear in anything logged
  // while the envelope is queued, read back and acked.
  const MARKER = "PLAINTEXT-MARKER-c2VjcmV0";
  const logged = [];
  const realLog = console.log;
  const realError = console.error;
  console.log = (...args) => { logged.push(args.map(a => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
  console.error = (...args) => { logged.push(args.map(a => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
  try {
    const queued = await enqueue(device, conversationId, {
      envelope: envelope({ deviceId: device.deviceId, conversationId, ciphertext: MARKER }),
    });
    assert.equal(queued.status, 200);
    await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
    await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/commands/${queued.commandId}/ack`,
      { body: { state: "completed", resultEnvelope: MARKER } });
    await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`,
      { body: [{ conversationId, seq: 0, envelope: MARKER }] });
  } finally {
    console.log = realLog;
    console.error = realError;
  }

  assert.ok(logged.length > 0, "the service did log something, so this test is watching the right thing");
  const offending = logged.filter(line => line.includes(MARKER));
  assert.deepEqual(offending, [], "an envelope reached a log line");
});

// ── The flag and the repository contract ───────────────────────────────────────────────────────

test("with RELAY_AGENT_ENABLED off the whole relay surface is 404", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");

  await withEnv({ RELAY_AGENT_ENABLED: "false" }, async () => {
    const enqueued = await enqueue(device, conversationId);
    assert.equal(enqueued.status, 404);
    assert.equal(enqueued.json.error.code, "RELAY_DISABLED");

    const events = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
    assert.equal(events.status, 404);

    const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
    assert.equal(polled.status, 404);
    assert.equal(polled.json.error.code, "RELAY_DISABLED");
  });
});

test("API tokens are denied the relay surface outright", () => {
  const { requiredScopesFor, DENY } = require("../src/config/scopePolicy");
  // A token that could queue a command would be a bearer credential able to drive the owner's
  // computer — and one their app could not tell apart from their own browser.
  assert.equal(requiredScopesFor("POST", "/api/agent/relay/conversations/conv_x/commands"), DENY);
  assert.equal(requiredScopesFor("GET", "/api/agent/relay/conversations/conv_x/events"), DENY);
  assert.equal(requiredScopesFor("DELETE", "/api/agent/relay/conversations/conv_x"), DENY);
});

test("both backends implement the same relayRepo contract", () => {
  const { REQUIRED_METHODS } = require("../src/repositories/contracts/runContractTests");
  const { REPO_NAMES } = require("../src/repositories/contracts/repoNames");
  assert.ok(REPO_NAMES.includes("relayRepo"));

  const dynamo = require("../src/repositories/dynamo/relayRepo");
  const postgres = require("../src/repositories/postgres/relayRepo");
  for (const method of REQUIRED_METHODS.relayRepo) {
    assert.equal(typeof dynamo[method], "function", `dynamo relayRepo.${method}`);
    assert.equal(typeof postgres[method], "function", `postgres relayRepo.${method}`);
  }
  assert.deepEqual(Object.keys(dynamo).sort(), Object.keys(postgres).sort());

  // The in-memory repo the tests above ran against has to satisfy the same contract, or those tests
  // were asserting the rules of something no deployment uses.
  for (const method of REQUIRED_METHODS.relayRepo) {
    assert.equal(typeof fakeRelayRepo[method], "function", `fakeRelayRepo.${method}`);
  }
});
