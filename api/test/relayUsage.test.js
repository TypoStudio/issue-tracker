// RLY-5-6 — what `GET /api/agent/relay/usage` can tell a browser about the relay's health.
//
// The app measures what happens on the machine (command→first event, poll rate, outbox backlog) and
// the server measures what the app has *not* collected: the queue depth, how long the oldest
// command has sat there, the stored bytes and this minute's request count. A remote browser has no
// loopback to ask, so this route is the only half of design §9 available to it — and
// `docs/relay-rollout.md` gates the relay stage on exactly these numbers, so the assertions below
// are about them being true rather than merely present.
//
// The routes run through the real router, the real device-auth middleware, the real flag guard and
// the real controller; only authentication, org resolution and the repositories are stubbed — the
// same arrangement as `relayQueue.test.js`, because a usage number computed by a fake service would
// say nothing about the one the browser reads.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";
process.env.FRONT_URL = "https://issue.example-a.test";
process.env.RELAY_AGENT_ENABLED = "true";
// Each test here enrols its own devices rather than sharing one, so that a revocation in one cannot
// change the queue another is counting. That runs past the four-device cap, which has its own test
// in `relayDevice.test.js` and is not what this file is about.
process.env.RELAY_MAX_DEVICES = "50";

const ORIGIN = "https://issue.example-a.test";
const USER_A = "u_alice";
const USER_B = "u_bob";
const ORG_A = "org_a";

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
  [USER_A, { UserID: USER_A, withdrawn: false, memberships: [{ orgId: ORG_A }] }],
  [USER_B, { UserID: USER_B, withdrawn: false, memberships: [{ orgId: ORG_A }] }],
]);

// The per-minute counter the relay shares with rateLimitMiddleware. Real arithmetic, because
// `requestsLastMinute` is that counter and a mock returning a constant would assert nothing.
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
const { relayLimits } = require("../src/config/relay");

// ── Harness ────────────────────────────────────────────────────────────────────────────────────

const app = express();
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

async function call(method, urlPath, { body, headers } = {}) {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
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

function asUser(userId, orgId = ORG_A) {
  CURRENT.userId = userId;
  CURRENT.orgId = orgId;
  CURRENT.actorType = "human";
}

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) };
}

const newBrowserKeyId = () => `brw_${crypto.randomBytes(16).toString("base64url")}`;
const newId = (prefix) => `${prefix}_${crypto.randomBytes(16).toString("base64url")}`;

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
  asUser(previous.userId, previous.orgId);
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return {
    deviceId: approved.json.data.deviceId,
    privateKey: device.privateKey,
    orgId,
    ownerUserId: userId,
    browserKeyId,
  };
}

async function deviceRequest(device, method, urlPath, { body } = {}) {
  const payload = body !== undefined ? JSON.stringify(body) : "";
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
    "X-Org-Id": device.orgId,
  };
  if (payload) headers["content-type"] = "application/json";
  const res = await fetch(`${base}${urlPath}`, { method, headers, body: payload || undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

function envelope(deviceId, conversationId, seq = 1) {
  return {
    protocolVersion: 1,
    deploymentId: ORIGIN,
    keyGeneration: 0,
    senderId: "brw_sender",
    targetId: deviceId,
    conversationId,
    seq,
    expiresAtMs: Date.now() + 30_000,
    direction: "browser-to-device",
    ciphertext: "Y2lwaGVydGV4dA",
    signature: "c2lnbmF0dXJl",
  };
}

function enqueue(device, conversationId, seq = 1) {
  const commandId = newId("cmd");
  return call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: {
      deviceId: device.deviceId,
      commandId,
      browserKeyId: device.browserKeyId,
      envelope: envelope(device.deviceId, conversationId, seq),
    },
  }).then(res => ({ ...res, commandId }));
}

const usage = () => call("GET", "/api/agent/relay/usage");

// ── The counters ───────────────────────────────────────────────────────────────────────────────

test("usage reports the queue depth of every live device of this owner", async () => {
  asUser(USER_A);
  const one = await enrolDevice();
  const two = await enrolDevice();
  const conversationId = newId("conv");

  const before = await usage();
  assert.equal(before.status, 200, JSON.stringify(before.json));
  const baseline = before.json.data.counters.queueDepth;

  await enqueue(one, conversationId);
  await enqueue(one, conversationId, 2);
  await enqueue(two, conversationId, 3);

  const after = await usage();
  assert.equal(after.json.data.counters.queueDepth, baseline + 3, "both devices count");

  // Delivered is not drained: the device has to ack. Only then does the depth fall — which is the
  // property that makes `queueDepth` mean "work the app has not finished" rather than "work sent".
  const polled = await deviceRequest(one, "GET", `/api/agent/devices/${one.deviceId}/commands`);
  assert.equal(polled.status, 200, JSON.stringify(polled.json));
  const still = await usage();
  assert.equal(still.json.data.counters.queueDepth, baseline + 3, "a poll is not an ack");

  const first = polled.json.data.commands[0];
  const acked = await deviceRequest(
    one,
    "POST",
    `/api/agent/devices/${one.deviceId}/commands/${first.commandId}/ack`,
    { body: { state: "completed" } },
  );
  assert.equal(acked.status, 200, JSON.stringify(acked.json));
  const drained = await usage();
  assert.equal(drained.json.data.counters.queueDepth, baseline + 2);
});

test("usage reports how long the oldest pending command has waited, and null when there is none", async () => {
  asUser(USER_B);
  const device = await enrolDevice({ userId: USER_B });
  const conversationId = newId("conv");

  const empty = await usage();
  assert.equal(empty.json.data.counters.queueDepth, 0);
  assert.equal(
    empty.json.data.counters.oldestPendingAgeMs,
    null,
    "an empty queue has no oldest entry — and 0 would read as instant",
  );

  const queued = await enqueue(device, conversationId);
  assert.equal(queued.status, 200, JSON.stringify(queued.json));

  // Age the row by hand: the point of the assertion is that the reported age comes from the
  // command's own `createdAt`, not from when the question was asked.
  const row = [...fakeRelayRepo._commands.values()].find(c => c.commandId === queued.commandId);
  row.createdAt = new Date(Date.now() - 90_000).toISOString();

  const aged = await usage();
  assert.ok(
    aged.json.data.counters.oldestPendingAgeMs >= 90_000,
    `expected ≥90 s, got ${aged.json.data.counters.oldestPendingAgeMs}`,
  );
  assert.ok(aged.json.data.counters.oldestPendingAgeMs < 600_000, "and not an absurd number");
});

test("usage reports stored bytes and the request count the rate limiter decides 429 on", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = newId("conv");

  const before = await usage();
  const beforeBytes = before.json.data.counters.storedBytes;
  assert.equal(beforeBytes, before.json.data.used.bytes, "one number, not two");

  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, {
    body: [{ conversationId, seq: 0, envelope: "0123456789" }],
  });

  const after = await usage();
  assert.ok(after.json.data.counters.storedBytes > beforeBytes, "the event's bytes are counted");

  // Two consecutive reads inside the same minute: the second has to be higher, because this route
  // is counted like every other relay call. A diagnostics route exempt from the limit it reports
  // would be the one path left open after everything else was refused.
  const again = await usage();
  assert.ok(
    again.json.data.counters.requestsLastMinute > after.json.data.counters.requestsLastMinute,
    "the usage call counts itself",
  );
  assert.ok(again.json.data.counters.requestsLastMinute <= relayLimits().maxRequestsPerMinute);
});

test("usage never counts another owner's devices", async () => {
  asUser(USER_B);
  const mine = await enrolDevice({ userId: USER_B });
  const conversationId = newId("conv");
  await enqueue(mine, conversationId);
  const beforeTheirs = (await usage()).json.data.counters.queueDepth;

  // Somebody else's device, with work on it.
  asUser(USER_A);
  const theirs = await enrolDevice({ userId: USER_A });
  await enqueue(theirs, newId("conv"));

  asUser(USER_B);
  const after = await usage();
  assert.equal(after.json.data.counters.queueDepth, beforeTheirs, "design §7.4 — not their numbers");
});

test("a revoked device's queue is not reported as backlog", async () => {
  asUser(USER_B);
  const device = await enrolDevice({ userId: USER_B });
  await enqueue(device, newId("conv"));
  const before = (await usage()).json.data.counters;
  assert.ok(before.queueDepth >= 1);

  const revoked = await call("DELETE", `/api/agent/devices/${device.deviceId}`);
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));

  const after = (await usage()).json.data.counters;
  assert.equal(after.devices, before.devices - 1);
  assert.equal(
    after.queueDepth,
    before.queueDepth - 1,
    "a revoked device cannot authenticate, so its queue is not work anybody is waiting on",
  );
});

test("usage carries no envelope and no ciphertext", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = newId("conv");
  await enqueue(device, conversationId);

  const body = JSON.stringify((await usage()).json);
  assert.ok(!body.includes("Y2lwaGVydGV4dA"), "the answer is counts, never content");
  assert.ok(!body.includes(conversationId), "and not an id either");
});
