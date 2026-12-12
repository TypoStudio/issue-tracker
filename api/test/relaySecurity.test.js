// Security verification B — the server's half (RLY-4-8).
//
// `relayQueue.test.js` is about the queue's rules: idempotency, paging, quotas, the flag. This file
// is about the one claim the relay makes that is not a rule but a *property* — design §9's
// "서버 DB·객체 저장소·HTTP/분석/오류 로그의 중계 평문·원본 키 부재" — and about the refusals a
// compromised or confused relay would have to get past.
//
// Three things are different from the file beside it, and each is deliberate:
//
//  1. **A whole round trip, not a single route.** The browser seals, the api stores, the device
//     polls and opens, the device answers, the api stores that too, the browser reads it back and
//     opens it. The canary is only meaningful end to end: a field that leaks is usually added to
//     one leg by somebody who was looking at that leg.
//  2. **Everything is recorded.** Every request body, every response body — including the 4xx ones,
//     which is where an error message likes to echo what it refused — and every console line, for
//     the whole file. The assertions are then about the recording rather than about one call.
//  3. **The crypto is real AES-256-GCM, but the key schedule is not the product's.** The record key
//     derivation and the envelope format are pinned across the two implementations by the shared
//     fixtures (`protocol/tracker/fixtures/records/`), asserted in `app/src-tauri/src/tracker/records/fixtures.rs`
//     and `web/src/agent/relay/crypto/records.test.ts`. Re-implementing HKDF and the nine-field AAD
//     a third time here would be a third reading of the spec, and this file's subject is the server
//     — which never parses any of it. So the ciphertext here is produced by a key the test holds,
//     and what is asserted is that neither the plaintext nor that key is anywhere the server can
//     see.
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
process.env.RELAY_MAX_DEVICES = "50";

const ORIGIN = "https://issue.example-a.test";
const OTHER_ORIGIN = "https://issue.example-b.test";
const USER_A = "u_alice";
const USER_B = "u_bob";
const ORG_A = "org_a";
const ORG_B = "org_b";

/** The strings that must not be anywhere the server can read. */
const PROMPT_CANARY = "CANARY-PROMPT-9d41e7a2-토큰-만료-재로그인";
const ANSWER_CANARY = "CANARY-ANSWER-4f7c1b83-diff-of-src-auth-ts";
const TOKEN_CANARY = "itk_CANARY0TOKEN_c2VjcmV0LXZhbHVl";
/** Inner field names. §7.1 keeps 명령 유형·인자 inside the ciphertext, so even the shape is secret. */
const INNER_FIELD_NAMES = ['"type"', '"text"', '"path"', '"cwd"'];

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
]);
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

/**
 * Every request and every response this file produced, kept whole.
 *
 * Whole because the canary assertion is about absence: a summarised record would only prove the
 * absence of what the summariser thought to keep.
 */
const wire = [];
/** Every console line written while the file ran. */
const logged = [];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const level of Object.keys(realConsole)) {
    console[level] = (...args) => {
      logged.push(args.map(a => (typeof a === "string" ? a : safeStringify(a))).join(" "));
    };
  }
});

test.after(() => {
  for (const [level, fn] of Object.entries(realConsole)) console[level] = fn;
  return new Promise((resolve) => server.close(resolve));
});

function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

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
  wire.push({ what: `${method} ${urlPath}`, body: payload ?? "", response: text });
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
  asUser(previous.userId, previous.orgId, previous.actorType);
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return {
    deviceId: approved.json.data.deviceId,
    privateKey: device.privateKey,
    orgId,
    ownerUserId: userId,
    browserKeyId,
  };
}

/** A `Relay-Device` request, signed over the exact bytes this request will carry (DEVAUTH-v2). */
async function deviceRequest(device, method, urlPath, { body, orgId } = {}) {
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
    "X-Org-Id": orgId === undefined ? device.orgId : orgId,
  };
  if (payload) headers["content-type"] = "application/json";

  const res = await fetch(`${base}${urlPath}`, { method, headers, body: payload || undefined });
  const text = await res.text();
  wire.push({ what: `${method} ${urlPath}`, body: payload, response: text, headers: JSON.stringify(headers) });
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

// ── The two ends of the round trip ─────────────────────────────────────────────────────────────

/**
 * The pair of keys one conversation's records and commands travel under.
 *
 * One key per direction, as protocol §2.1 has it. Generated here rather than derived, for the
 * reason in the file header.
 */
function conversationKeys() {
  return { browserToDevice: crypto.randomBytes(32), deviceToBrowser: crypto.randomBytes(32) };
}

/** `u32(direction tag) ‖ u64(seq)`, the nonce layout of `crypto/envelope`. */
function nonce(direction, seq) {
  const out = Buffer.alloc(12);
  out.writeUInt32BE(direction === "browser-to-device" ? 1 : 2, 0);
  out.writeBigUInt64BE(BigInt(seq), 4);
  return out;
}

/** Seals `inner` into the §2.1 nine-field envelope the relay carries. */
function seal(key, header, inner) {
  const aad = Buffer.from(JSON.stringify(header), "utf8");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce(header.direction, header.seq));
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(inner), "utf8")), cipher.final()]);
  return { ...header, ciphertext: Buffer.concat([body, cipher.getAuthTag()]).toString("base64url") };
}

/** Opens one, rebuilding the associated data from the envelope's own fields. */
function open(key, envelope) {
  const { ciphertext, ...header } = envelope;
  const raw = Buffer.from(ciphertext, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce(header.direction, header.seq));
  decipher.setAAD(Buffer.from(JSON.stringify(header), "utf8"));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  const plain = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

function header(over) {
  return {
    protocolVersion: 1,
    deploymentId: ORIGIN,
    keyGeneration: 0,
    senderId: "brw_sender",
    targetId: "dev_target",
    conversationId: "conv_x",
    seq: 1,
    expiresAtMs: Date.now() + 30_000,
    direction: "browser-to-device",
    ...over,
  };
}

/** Everything the server ended up holding, as one searchable string. */
function storedRows() {
  return [
    ...fakeRelayRepo._commands.values(),
    ...fakeRelayRepo._events.values(),
    ...fakeRelayRepo._keyEnvelopes.values(),
    ...fakeRelayRepo._attachments.values(),
    ...fakeRelayRepo._conversations.values(),
  ].map(safeStringify);
}

/** Every byte the server saw or answered, plus every line it logged. */
function everythingTheServerCouldSee() {
  return [
    ...wire.flatMap(entry => [entry.what, entry.body, entry.response, entry.headers || ""]),
    ...storedRows(),
    ...logged,
  ];
}

function assertAbsent(haystacks, needles) {
  for (const [what, needle] of needles) {
    for (const hay of haystacks) {
      assert.ok(
        !String(hay).includes(needle),
        `${what} reached the server: ${String(hay).slice(0, 400)}`,
      );
    }
  }
}

// ── 1 · 평문·원본 키 부재, 왕복 전체 ────────────────────────────────────────────────────────────

test("a full relayed round trip leaves no plaintext, no key and no token anywhere the server can read", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const keys = conversationKeys();

  // 1. The browser seals a prompt and queues it.
  const commandId = newId("cmd");
  const command = seal(keys.browserToDevice, header({
    targetId: device.deviceId,
    senderId: device.browserKeyId,
    conversationId,
    seq: 1,
  }), {
    type: "conversation.prompt",
    commandId,
    clientRequestId: `req_${commandId}`,
    conversationId,
    generation: 1,
    issuedAtMs: Date.now(),
    expectedRevision: null,
    text: PROMPT_CANARY,
  });

  asUser(USER_A);
  const queued = await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: {
      deviceId: device.deviceId,
      commandId,
      browserKeyId: device.browserKeyId,
      envelope: command,
      expiresAtMs: command.expiresAtMs,
    },
  });
  assert.equal(queued.status, 200, JSON.stringify(queued.json));

  // 2. The app polls, and opens what it was given — byte for byte what the browser sealed.
  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
  assert.equal(polled.json.data.commands.length, 1);
  const delivered = JSON.parse(polled.json.data.commands[0].envelope);
  assert.deepEqual(delivered, command, "the relay carried the envelope unchanged");
  const inner = open(keys.browserToDevice, delivered);
  assert.equal(inner.text, PROMPT_CANARY, "and the app really did read the prompt");

  // 3. The app answers, sealed under the other direction's key.
  const answer = seal(keys.deviceToBrowser, header({
    targetId: device.browserKeyId,
    senderId: device.deviceId,
    conversationId,
    seq: 0,
    direction: "device-to-browser",
  }), {
    type: "command.completed",
    commandId,
    conversationId,
    generation: 1,
    seq: 0,
    emittedAtMs: Date.now(),
    revision: 1,
    result: { diff: ANSWER_CANARY },
  });
  const acked = await deviceRequest(
    device, "POST", `/api/agent/devices/${device.deviceId}/commands/${commandId}/ack`,
    { body: { state: "completed", resultEnvelope: JSON.stringify(answer) } },
  );
  assert.equal(acked.status, 200, JSON.stringify(acked.json));

  // The shared conversation's transcript goes up as a record too.
  const record = seal(keys.deviceToBrowser, header({
    targetId: device.browserKeyId,
    senderId: device.deviceId,
    conversationId,
    seq: 1,
    direction: "device-to-browser",
  }), { type: "turn.ended", conversationId, seq: 1, text: ANSWER_CANARY });
  const uploaded = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, {
    body: [{ conversationId, seq: 1, generation: 1, kind: "event", envelope: JSON.stringify(record) }],
  });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));

  // The key envelope the browser will unwrap the record key from — ciphertext to the server.
  const wrapped = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/key-envelopes`, {
    body: [{
      conversationId,
      keyGeneration: 0,
      browserKeyId: device.browserKeyId,
      envelope: crypto.randomBytes(96).toString("base64url"),
    }],
  });
  assert.equal(wrapped.status, 200, JSON.stringify(wrapped.json));

  // 4. The browser reads the answer back and opens it.
  asUser(USER_A);
  const readBack = await call("GET",
    `/api/agent/relay/conversations/${conversationId}/commands/${commandId}?deviceId=${device.deviceId}`);
  assert.equal(readBack.status, 200, JSON.stringify(readBack.json));
  const opened = open(keys.deviceToBrowser, JSON.parse(readBack.json.data.resultEnvelope));
  assert.equal(opened.result.diff, ANSWER_CANARY, "the browser got the answer it was owed");

  const events = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.equal(events.status, 200, JSON.stringify(events.json));
  assert.equal(
    open(keys.deviceToBrowser, JSON.parse(events.json.data.events[0].envelope)).text,
    ANSWER_CANARY,
  );

  // ── And now the absence. ──
  const haystacks = everythingTheServerCouldSee();
  assert.ok(haystacks.length > 20, "the recording is actually recording");

  assertAbsent(haystacks, [
    ["the prompt text", PROMPT_CANARY],
    ["the answer text", ANSWER_CANARY],
    ["the account token", TOKEN_CANARY],
    ["the browser→device key (base64url)", keys.browserToDevice.toString("base64url")],
    ["the browser→device key (hex)", keys.browserToDevice.toString("hex")],
    ["the device→browser key (base64url)", keys.deviceToBrowser.toString("base64url")],
    ["the device→browser key (hex)", keys.deviceToBrowser.toString("hex")],
    ...INNER_FIELD_NAMES.map(name => [`the inner field name ${name}`, name]),
  ]);

  // The one credential that does travel is a per-request signature over this exact body, not a
  // bearer token the server could store and replay elsewhere.
  for (const entry of wire) {
    if (!entry.headers) continue;
    assert.ok(entry.headers.includes("Relay-Device "), entry.headers);
    assert.ok(!/itk_/.test(entry.headers));
    assert.ok(!/Bearer /i.test(entry.headers));
  }

  // And the rows themselves hold exactly the metadata §7.1 allows: ids, sizes, times, state.
  const commandRow = [...fakeRelayRepo._commands.values()].find(c => c.commandId === commandId);
  assert.deepEqual(
    Object.keys(commandRow).sort(),
    [
      "ackedAt", "browserKeyId", "commandId", "conversationId", "createdAt", "cursor", "deviceId",
      "envelope", "expiresAt", "expiresAtMs", "orgId", "ownerUserId", "resultEnvelope",
      "resultSizeBytes", "sizeBytes", "state", "stateRank",
    ],
    "a new column appeared on the command row — is it metadata or is it content?",
  );
});

// ── 2 · 잘못된 사용자·기기·프로젝트로 암호문 전달 ────────────────────────────────────────────────

test("an envelope cannot be delivered to another user's device, another device, or another org", async () => {
  const alice = await enrolDevice();
  const bob = await enrolDevice({ userId: USER_B });
  const conversationId = newId("conv");
  const keys = conversationKeys();

  const commandId = newId("cmd");
  const envelope = seal(keys.browserToDevice, header({
    targetId: alice.deviceId,
    senderId: alice.browserKeyId,
    conversationId,
  }), { type: "capabilities.get", commandId, clientRequestId: `req_${commandId}` });

  asUser(USER_A);
  const queued = await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: { deviceId: alice.deviceId, commandId, browserKeyId: alice.browserKeyId, envelope },
  });
  assert.equal(queued.status, 200, JSON.stringify(queued.json));

  // (a) Bob's device does not see Alice's command, even though both are in the same org.
  const bobsQueue = await deviceRequest(bob, "GET", `/api/agent/devices/${bob.deviceId}/commands`);
  assert.equal(bobsQueue.status, 200, JSON.stringify(bobsQueue.json));
  assert.equal(bobsQueue.json.data.commands.length, 0, "another device's queue is another queue");

  // (b) Bob cannot queue for Alice's device, and the answer is "no such device" rather than
  //     "forbidden" — membership is not access (design §7.4).
  asUser(USER_B);
  const crossOwner = await call("POST", `/api/agent/relay/conversations/${newId("conv")}/commands`, {
    body: { deviceId: alice.deviceId, commandId: newId("cmd"), browserKeyId: alice.browserKeyId, envelope },
  });
  assert.equal(crossOwner.status, 404);
  assert.equal(crossOwner.json.error.code, "DEVICE_NOT_FOUND");

  // (c) Nor read the conversation it belongs to.
  const crossRead = await call("GET", `/api/agent/relay/conversations/${conversationId}/events`);
  assert.equal(crossRead.status, 404);
  assert.equal(crossRead.json.error.code, "CONVERSATION_NOT_FOUND");

  // (d) Alice's own credential, presented under the wrong org, authenticates nothing.
  asUser(USER_A);
  const wrongOrg = await deviceRequest(alice, "GET", `/api/agent/devices/${alice.deviceId}/commands`, { orgId: ORG_B });
  assert.equal(wrongOrg.status, 401);
  assert.equal(wrongOrg.json.error.code, "DEVICE_AUTH_INVALID");

  // (e) And a credential for one device is not a credential for another, however genuine it is.
  const tsMs = Date.now();
  const urlPath = `/api/agent/devices/${bob.deviceId}/commands`;
  const sig = crypto
    .sign("sha256", deviceSvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN, deviceId: alice.deviceId, tsMs, method: "GET", path: urlPath, body: "",
    }), { key: alice.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
  const borrowed = await call("GET", urlPath, {
    headers: { Authorization: `Relay-Device ${alice.deviceId}.${tsMs}.${sig}`, "X-Org-Id": ORG_A },
  });
  assert.equal(borrowed.status, 404);
  assert.equal(borrowed.json.error.code, "DEVICE_NOT_FOUND");

  // Nothing of any of that was stored: one command row, the one Alice queued.
  const rows = [...fakeRelayRepo._commands.values()].filter(c => c.conversationId === conversationId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ownerUserId, USER_A);
});

test("the outer metadata a relay could rewrite is refused before a queue slot is spent", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const keys = conversationKeys();
  const good = (over) => seal(keys.browserToDevice, header({
    targetId: device.deviceId, senderId: device.browserKeyId, conversationId, ...over,
  }), { type: "capabilities.get" });

  const cases = [
    ["another deployment", { deploymentId: OTHER_ORIGIN }, "RELAY_DEPLOYMENT_MISMATCH"],
    ["another device", { targetId: "dev_somebody_else" }, "RELAY_TARGET_MISMATCH"],
    ["another conversation", { conversationId: newId("conv") }, "RELAY_CONVERSATION_MISMATCH"],
    ["an unknown protocol version", { protocolVersion: 99 }, "RELAY_PROTOCOL_UNSUPPORTED"],
  ];

  asUser(USER_A);
  for (const [what, over, code] of cases) {
    const commandId = newId("cmd");
    const res = await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
      body: { deviceId: device.deviceId, commandId, browserKeyId: device.browserKeyId, envelope: good(over) },
    });
    assert.equal(res.status, 400, `${what}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.error.code, code, what);
    assert.equal(await fakeRelayRepo.getCommand(ORG_A, device.deviceId, commandId), null, `${what}: a row was written`);
  }

  // A browser key this device never approved cannot queue at all.
  const strangerId = newId("cmd");
  const stranger = await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: { deviceId: device.deviceId, commandId: strangerId, browserKeyId: newBrowserKeyId(), envelope: good({}) },
  });
  assert.equal(stranger.status, 403);
  assert.equal(stranger.json.error.code, "BROWSER_NOT_APPROVED");
  assert.equal(await fakeRelayRepo.getCommand(ORG_A, device.deviceId, strangerId), null);
});

// ── 13 · 서버가 공격자일 때: 재생·치환 ──────────────────────────────────────────────────────────

test("a relay cannot swap the bytes under a commandId, and a replay is answered from the first row", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const keys = conversationKeys();
  const commandId = newId("cmd");
  const build = (text) => seal(keys.browserToDevice, header({
    targetId: device.deviceId, senderId: device.browserKeyId, conversationId,
  }), { type: "conversation.prompt", commandId, text });

  asUser(USER_A);
  const first = build("the command the user actually sent");
  const queued = await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: { deviceId: device.deviceId, commandId, browserKeyId: device.browserKeyId, envelope: first },
  });
  assert.equal(queued.json.data.created, true);

  // The same id, different bytes — the shape a relay that wanted a different command to run would
  // produce. The stored envelope wins and the caller is told it created nothing.
  const second = await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
    body: {
      deviceId: device.deviceId,
      commandId,
      browserKeyId: device.browserKeyId,
      envelope: build("a command the user never sent"),
    },
  });
  assert.equal(second.json.data.created, false);

  const polled = await deviceRequest(device, "GET", `/api/agent/devices/${device.deviceId}/commands`);
  assert.equal(polled.json.data.commands.length, 1, "one row, not two");
  assert.equal(
    polled.json.data.commands[0].envelope,
    JSON.stringify(first),
    "and it is the first bytes, verbatim",
  );

  // An ack never rolls backwards, so a relay replaying an old report — `accepted` after
  // `completed` — cannot un-complete a command.
  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/commands/${commandId}/ack`,
    { body: { state: "completed", resultEnvelope: "the-real-answer" } });
  const backwards = await deviceRequest(device, "POST",
    `/api/agent/devices/${device.deviceId}/commands/${commandId}/ack`,
    { body: { state: "accepted" } });
  assert.equal(backwards.status, 200, JSON.stringify(backwards.json));
  const row = await fakeRelayRepo.getCommand(ORG_A, device.deviceId, commandId);
  assert.equal(row.state, "completed");
  assert.equal(row.resultEnvelope, "the-real-answer");

  // A replayed event is not an error and not a second row (protocol §4.3's gapless counter is the
  // browser's to check; the server's job is to store each coordinate once).
  const evt = [{ conversationId, seq: 7, generation: 1, kind: "event", envelope: "sealed-7" }];
  await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, { body: evt });
  const again = await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, { body: evt });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.data.accepted, 0, "a resend stored nothing");
  assert.equal(again.json.data.duplicates, 1, "and was told so rather than failed");
  const stored = [...fakeRelayRepo._events.values()].filter(e => e.conversationId === conversationId);
  assert.equal(stored.length, 1);
});

// ── 1 (계속) · 오류 응답과 로그 ─────────────────────────────────────────────────────────────────

test("no refusal echoes the ciphertext it refused, and no log line carries one", async () => {
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const MARKER = "CANARY-CIPHERTEXT-6b19ff30";
  const limits = relayLimits();

  asUser(USER_A);
  // Four refusals, each on a different path through the service, each carrying the marker.
  const refusals = [
    await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
      body: {
        deviceId: device.deviceId, commandId: newId("cmd"), browserKeyId: device.browserKeyId,
        envelope: { ...header({ targetId: device.deviceId, conversationId, deploymentId: OTHER_ORIGIN }), ciphertext: MARKER },
      },
    }),
    await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
      body: {
        deviceId: device.deviceId, commandId: newId("cmd"), browserKeyId: newBrowserKeyId(),
        envelope: { ...header({ targetId: device.deviceId, conversationId }), ciphertext: MARKER },
      },
    }),
    await call("POST", `/api/agent/relay/conversations/${conversationId}/commands`, {
      body: {
        deviceId: device.deviceId, commandId: newId("cmd"), browserKeyId: device.browserKeyId,
        envelope: {
          ...header({ targetId: device.deviceId, conversationId }),
          ciphertext: MARKER + "A".repeat(limits.maxEnvelopeBytes),
        },
      },
    }),
    await deviceRequest(device, "POST", `/api/agent/devices/${device.deviceId}/events`, {
      body: [{ conversationId, seq: -1, envelope: MARKER }],
    }),
  ];
  assert.ok(refusals.every(r => r.status >= 400), refusals.map(r => r.status).join(","));

  for (const refusal of refusals) {
    assert.ok(
      !JSON.stringify(refusal.json).includes(MARKER),
      `a refusal echoed what it refused: ${JSON.stringify(refusal.json)}`,
    );
  }
  assert.deepEqual(logged.filter(line => line.includes(MARKER)), [], "an envelope reached a log line");
  assert.deepEqual(storedRows().filter(row => row.includes(MARKER)), [], "a refused envelope was stored");
});

// ── 12 · 두 데이터베이스 ────────────────────────────────────────────────────────────────────────

test("both backends carry the relay under the same contract, and the invariants are in both", () => {
  const { REQUIRED_METHODS } = require("../src/repositories/contracts/runContractTests");
  const { REPO_NAMES } = require("../src/repositories/contracts/repoNames");
  assert.ok(REPO_NAMES.includes("relayRepo"));

  const dynamo = require("../src/repositories/dynamo/relayRepo");
  const postgres = require("../src/repositories/postgres/relayRepo");
  for (const method of REQUIRED_METHODS.relayRepo) {
    assert.equal(typeof dynamo[method], "function", `dynamo relayRepo.${method}`);
    assert.equal(typeof postgres[method], "function", `postgres relayRepo.${method}`);
    assert.equal(typeof fakeRelayRepo[method], "function", `fakeRelayRepo.${method}`);
  }
  assert.deepEqual(Object.keys(dynamo).sort(), Object.keys(postgres).sort());

  // The tests above ran against one in-memory repo. What makes them statements about **both**
  // deployments is that the four invariants the fake keeps are expressed — differently — in both
  // real backends. Asserted against the source, because there is no live DynamoDB or PostgreSQL in
  // this suite to assert them against; the gap is recorded in
  // `docs/relay-security-verification.md` §검증 B.
  const dynamoSource = fs.readFileSync(
    path.join(__dirname, "..", "src", "repositories", "dynamo", "relayRepo.js"), "utf8");
  const postgresSource = fs.readFileSync(
    path.join(__dirname, "..", "src", "repositories", "postgres", "relayRepo.js"), "utf8");

  // Queue-once and append-once: a conditional write in dynamo, a primary key in postgres.
  assert.ok(/attribute_not_exists\(PK\)/.test(dynamoSource), "dynamo lost its conditional write");
  assert.ok(/onConflict/.test(postgresSource), "postgres lost its conflict clause");
  // Monotonic ack.
  assert.ok(/stateRank\s*<\s*:curRank/.test(dynamoSource), "dynamo lost its monotonic ack condition");
  assert.ok(/state_rank/.test(postgresSource), "postgres lost its state_rank column");
  // Counted in the same unit of work that stores the bytes.
  assert.ok(/TransactWriteCommand/.test(dynamoSource), "dynamo lost its transaction");
  assert.ok(/knex\.transaction|trx\(/.test(postgresSource), "postgres lost its transaction");
  // And neither of them may read what it stores.
  for (const [name, source] of [["dynamo", dynamoSource], ["postgres", postgresSource]]) {
    assert.equal(/JSON\.parse/.test(source), false, `${name}/relayRepo must not parse envelopes`);
  }
});

// ── C5(ii) · 캡처한 기기 자격 증명의 재사용 ─────────────────────────────────────────────────────

test("a captured Relay-Device credential cannot be put in front of a different body, path or method", async () => {
  // RLY-4-1's 결함 5 and condition C1: the credential is a signature over `(origin, deviceId, ts,
  // method, path, sha256(body))`, so a relay that captured a live header has captured a credential
  // for *that request* and nothing else. Each case below changes exactly one of the five.
  const device = await enrolDevice();
  const conversationId = newId("conv");
  const body = JSON.stringify([{ conversationId, seq: 0, generation: 1, kind: "event", envelope: "sealed-0" }]);
  const urlPath = `/api/agent/devices/${device.deviceId}/events`;
  const tsMs = Date.now();
  const authorization = `Relay-Device ${device.deviceId}.${tsMs}.${crypto
    .sign("sha256", deviceSvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN, deviceId: device.deviceId, tsMs, method: "POST", path: urlPath, body,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64")}`;

  const send = (over = {}) => call(over.method || "POST", over.path || urlPath, {
    raw: over.noBody ? undefined : (over.body === undefined ? body : over.body),
    headers: { Authorization: authorization, "X-Org-Id": ORG_A, "content-type": "application/json" },
  });

  // The honest request goes through, so the refusals below are about the change and not the header.
  const honest = await send();
  assert.equal(honest.status, 200, JSON.stringify(honest.json));
  assert.equal(honest.json.data.accepted, 1);

  const swappedBody = await send({
    body: JSON.stringify([{ conversationId, seq: 1, generation: 1, kind: "event", envelope: "not-what-was-signed" }]),
  });
  assert.equal(swappedBody.status, 401, JSON.stringify(swappedBody.json));
  assert.equal(swappedBody.json.error.code, "DEVICE_AUTH_INVALID");

  const swappedPath = await send({ path: `/api/agent/devices/${device.deviceId}/key-envelopes` });
  assert.equal(swappedPath.status, 401, JSON.stringify(swappedPath.json));

  // The method is in the signed payload too. It cannot be isolated over HTTP here — every other
  // method on this path is a 404 from the router, before the credential is looked at — so it is
  // asserted where it is decided: the payload differs, therefore the signature does.
  const forOneMethod = (method) => deviceSvc.deviceAuthPayload({
    deploymentOrigin: ORIGIN, deviceId: device.deviceId, tsMs, method, path: urlPath, body,
  });
  assert.notDeepEqual(forOneMethod("POST"), forOneMethod("GET"));
  assert.notDeepEqual(forOneMethod("POST"), forOneMethod("DELETE"));

  // And only the one event the signed body carried was ever stored.
  const stored = [...fakeRelayRepo._events.values()].filter(e => e.conversationId === conversationId);
  assert.deepEqual(stored.map(e => e.envelope), ["sealed-0"]);
});
