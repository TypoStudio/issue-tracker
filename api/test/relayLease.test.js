// RLY-2-11 — the device credential and the permission lease.
//
// Enrolment (relayDevice.test.js) is where a key that can drive somebody's computer gets written
// down. This is where that registration is kept alive, and the interesting assertions are again
// the refusals, because a refusal here is the *only* way a decision made on the server reaches an
// app sitting behind a home router with CLI processes open:
//
//   - a signature that does not cover this exact request is not a credential (wrong key, wrong
//     path), so a captured header cannot be pointed at anything else;
//   - a clock more than a minute out is refused, which is what stops a captured header from being
//     useful tomorrow;
//   - a revoked device gets 410 and a withdrawn owner gets 403 — 기기 회수 and 회원 탈퇴, arriving
//     as the app's next heartbeat rather than as a push nobody can deliver;
//   - a replay *inside* the window is accepted, and that is deliberate. See the test.
//
// The heartbeat is mounted ahead of `authMiddleware` (it carries `Authorization: Relay-Device …`),
// so the real router, the real flag guard, the real device-auth middleware, the real controller and
// the real service all run here; only the repositories are in memory.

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
// RLY-4-2 added a per-user cap on live devices (4 by default). These tests enrol one device per case
// for the same person in the same org, so they ask for far more than any real user would; the cap
// itself is asserted in relayQueue.test.js.
process.env.RELAY_MAX_DEVICES = "50";

const ORIGIN = "https://issue.example-a.test";
const USER_A = "u_alice";
const ORG_A = "org_a";
const ORG_B = "org_b";

const CURRENT = { userId: USER_A, orgId: ORG_A, actorType: "human" };

// ── Stubs installed before agentRoutes is required ──────────────────────────────────────────────

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

// Only the enrolment half needs a signed-in human. The heartbeat never reaches this middleware.
stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  req.user = { sub: CURRENT.userId };
  req.actor = { userId: CURRENT.userId, type: CURRENT.actorType };
  next();
});
stubModule("src/middleware/orgContext.js", {
  softOrgContext: (req, _res, next) => { req.activeOrgId = CURRENT.orgId; next(); },
});

const fakeDeviceRepo = require("./helpers/fakeDeviceRepo").create();

// The owner directory, as the lease's entitlement check reads it. Two memberships so "still a
// member of *every* org this device covers" is a question with more than one answer.
const users = new Map([[USER_A, {
  UserID: USER_A,
  withdrawn: false,
  memberships: [{ orgId: ORG_A }, { orgId: ORG_B }],
}]]);
// RLY-4-11/RLY-4-12: the collection mints the app's agent token, so every fake user repo that goes
// through a whole pairing needs somewhere to put it. The token half only — `getById` stays this
// file's own.
const fakeUserRepo = {
  ...require("./helpers/fakeUserTokenRepo").tokenStore(), async getById(userId) { const u = users.get(userId); return u ? { ...u, memberships: u.memberships.map(m => ({ ...m })) } : null; } };

const reposModule = require("../src/repositories");
reposModule.getRepos = () => ({ deviceRepo: fakeDeviceRepo, userRepo: fakeUserRepo });

const agentRoutes = require("../src/routes/agentRoutes");
const errorHandler = require("../src/middleware/errorHandler");
const svc = require("../src/services/relayDeviceService");

// ── Harness ────────────────────────────────────────────────────────────────────────────────────

const app = express();
// The same parser app.js installs: the device credential signs `sha256(body)`, so the raw bytes have
// to survive JSON parsing (결함 5). Without the hook every signed request looks body-less here.
app.use(express.json({ verify: require("../src/middleware/relayDeviceAuth").captureRawBody }));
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

// `raw` sends bytes the caller already serialised — needed wherever a device signature covers
// `sha256(body)` and a re-serialisation would hash differently (결함 5).
async function call(method, urlPath, { body, raw, headers } = {}) {
  const payload = raw !== undefined ? raw : body ? JSON.stringify(body) : undefined;
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: { ...(payload !== undefined ? { "content-type": "application/json" } : {}), ...(headers || {}) },
    body: payload,
  });
  return { status: res.status, json: await res.json() };
}

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) };
}

// One enrolled device, through the real enrolment routes, so the stored public key is the one the
// device auth path will be checked against.
async function enrolDevice({ orgId = ORG_A } = {}) {
  CURRENT.orgId = orgId;
  const browser = keypair();
  const browserKeyId = `brw_${crypto.randomBytes(16).toString("base64url")}`;
  const started = await call("POST", "/api/agent/devices/enroll", {
    body: { browserPublicKey: browser.jwk, browserKeyId, deviceName: "Alice MacBook" },
  });
  assert.equal(started.status, 200, JSON.stringify(started.json));

  const device = keypair();
  const deviceSignature = crypto
    .sign("sha256", svc.enrollSignaturePayload({
      deploymentOrigin: ORIGIN,
      pairingId: started.json.data.pairingId,
      // Derived, not read off the enrolment response — since RLY-4-4 there is nothing there to read
      // (condition C3). Both real ends compute it from the two public keys.
      confirmCode: svc.sasCode({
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
  assert.equal(approved.status, 200, JSON.stringify(approved.json));

  // RLY-4-12 (N2): the credential is minted by the collection, not by the finalisation, so a helper
  // that stopped at `finalize` would hand back a device with no token — which is not what a paired
  // computer is. Collected with the proposal's own key, exactly as the app does.
  const deviceKeyId = svc.deviceKeyIdFor(device.jwk);
  const resultPath = `/api/agent/devices/pairings/${started.json.data.pairingId}/result`;
  const tsMs = Date.now();
  const pollSignature = crypto
    .sign("sha256", svc.pairingPollPayload({
      deploymentOrigin: ORIGIN,
      pairingId: started.json.data.pairingId,
      deviceKeyId,
      tsMs,
      method: "GET",
      path: resultPath,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
  const collected = await call("GET", resultPath, {
    headers: { Authorization: `Relay-Pairing ${deviceKeyId}.${tsMs}.${pollSignature}` },
  });
  assert.equal(collected.json.data.status, "approved", JSON.stringify(collected.json));

  return { deviceId: approved.json.data.deviceId, privateKey: device.privateKey, orgId };
}

// The header the relay app builds. Kept as one function taking overrides, so every refusal test
// differs from the happy path in exactly one field.
//
// `body` is the serialised bytes the request will carry, because DEVAUTH-v2 signs `sha256(body)`
// (결함 5) — `beat` below serialises once and hands the same string to both.
function authHeader(device, over = {}) {
  const fields = {
    deploymentOrigin: ORIGIN,
    deviceId: device.deviceId,
    tsMs: Date.now(),
    method: "POST",
    path: `/api/agent/devices/${device.deviceId}/heartbeat`,
    body: JSON.stringify({ protocolVersions: [1], runningConversations: 0 }),
    ...over,
  };
  const key = over.signWith || device.privateKey;
  const sig = crypto
    .sign("sha256", svc.deviceAuthPayload(fields), { key, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `Relay-Device ${fields.deviceId}.${fields.tsMs}.${sig}`;
}

function beat(device, { header, orgId, body } = {}) {
  const payload = JSON.stringify(body || { protocolVersions: [1], runningConversations: 0 });
  return call("POST", `/api/agent/devices/${device.deviceId}/heartbeat`, {
    raw: payload,
    headers: {
      Authorization: header === undefined ? authHeader(device, { body: payload }) : header,
      "X-Org-Id": orgId === undefined ? device.orgId : orgId,
    },
  });
}

// ── The device's own disconnection (RLY-4-10) ──────────────────────────────────────────────────

// The app's 이 서버 연결 해제. It has no human credential for the server any more — pairing hands it
// a narrow `itk_` agent token and `scopePolicy` denies that token `/api/agent/devices` outright — so
// the only way it can end its own registration is the way it renews its lease: a signature.
test("a device revokes itself, and its agent token dies with it", async () => {
  const device = await enrolDevice();
  const tokens = () => [...fakeUserRepo._tokens.values()].filter(t => t.relayDeviceId === device.deviceId);
  assert.equal(tokens().length, 1, "pairing minted the agent token");

  const path = `/api/agent/devices/${device.deviceId}`;
  const res = await call("DELETE", path, {
    headers: {
      Authorization: authHeader(device, { method: "DELETE", path, body: "" }),
      "X-Org-Id": device.orgId,
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.ok(res.json.data.revokedAt);
  assert.equal(res.json.data.tokensRevoked, 1);
  assert.equal(tokens().length, 0);
  assert.ok(fakeDeviceRepo._devices.get(device.deviceId).revokedAt);
});

test("a device cannot revoke another device the same owner enrolled", async () => {
  const mine = await enrolDevice();
  const other = await enrolDevice();

  // A valid credential for `mine`, pointed at `other`. `requireSelf` is what stops one device's key
  // from being a key for every computer the same person connected.
  const path = `/api/agent/devices/${other.deviceId}`;
  const res = await call("DELETE", path, {
    headers: {
      Authorization: authHeader(mine, { method: "DELETE", path, body: "" }),
      "X-Org-Id": mine.orgId,
    },
  });
  assert.equal(res.status, 404);
  assert.equal(res.json.error.code, "DEVICE_NOT_FOUND");
  assert.equal(fakeDeviceRepo._devices.get(other.deviceId).revokedAt, null);
});

test("an unsigned DELETE falls through to the owner's route rather than the device one", async () => {
  const device = await enrolDevice();
  // No `Relay-Device` scheme, so `deviceCredentialOnly` hands it on; the stubbed auth middleware
  // then answers as the owner, who may revoke their own device.
  const res = await call("DELETE", `/api/agent/devices/${device.deviceId}`);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.data.tokensRevoked, 1);
});

// ── The lease ──────────────────────────────────────────────────────────────────────────────────

// RLY-5-72. The name was sent once, at enrolment, so renaming the computer in the app changed
// nothing the browser could see — the picker reads this row. The heartbeat carries it now.
test("a renamed machine reaches the device row on its next heartbeat", async () => {
  const device = await enrolDevice();
  const stored = () => fakeDeviceRepo._devices.get(device.deviceId).deviceName;
  const before = stored();

  const res = await beat(device, {
    body: { protocolVersions: [1], runningConversations: 0, deviceName: "업무용 Mac" },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(stored(), "업무용 Mac");
  assert.notEqual(stored(), before);

  // And it is what the owner's device list answers, which is what the picker draws.
  const list = await call("GET", "/api/agent/devices", { headers: { "X-Org-Id": device.orgId } });
  assert.equal(list.json.data.find(d => d.deviceId === device.deviceId).deviceName, "업무용 Mac");
});

test("a heartbeat with no name of its own leaves the stored one alone", async () => {
  // The negative control, and the ordinary case: every beat from a machine that was never named
  // must not blank the name the enrolment gave it.
  const device = await enrolDevice();
  await beat(device, {
    body: { protocolVersions: [1], runningConversations: 0, deviceName: "집 PC" },
  });

  for (const body of [
    { protocolVersions: [1], runningConversations: 0 },
    { protocolVersions: [1], runningConversations: 0, deviceName: "   " },
  ]) {
    const res = await beat(device, { body });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(fakeDeviceRepo._devices.get(device.deviceId).deviceName, "집 PC");
  }
});

test("a signed heartbeat returns a one-minute lease and a renewal interval", async () => {
  const device = await enrolDevice();
  const before = fakeDeviceRepo._devices.get(device.deviceId).lastSeenAt;
  await new Promise(r => setTimeout(r, 5));

  const res = await beat(device);
  assert.equal(res.status, 200, JSON.stringify(res.json));

  const { leaseUntil, renewEveryMs, serverNowMs, revoked, orgIds } = res.json.data;
  // Epoch milliseconds, both from this one reply — the app subtracts them and stops caring how far
  // its own clock has drifted.
  assert.equal(typeof leaseUntil, "number");
  assert.equal(typeof serverNowMs, "number");
  assert.equal(leaseUntil - serverNowMs, 60 * 1000);
  // Four renewals per lease, so three may be lost before it actually runs out.
  assert.equal(renewEveryMs, 15 * 1000);
  assert.equal(revoked, false);
  assert.deepEqual(orgIds, [ORG_A]);

  assert.notEqual(fakeDeviceRepo._devices.get(device.deviceId).lastSeenAt, before);
});

test("a user JWT is not a device credential", async () => {
  const device = await enrolDevice();

  // The route sits ahead of authMiddleware, so a bearer token is simply not the scheme it reads.
  const bearer = await beat(device, { header: "Bearer itk_whatever" });
  assert.equal(bearer.status, 401);
  assert.equal(bearer.json.error.code, "DEVICE_AUTH_REQUIRED");

  const none = await beat(device, { header: null });
  assert.equal(none.status, 401);
  assert.equal(none.json.error.code, "DEVICE_AUTH_REQUIRED");

  const malformed = await beat(device, { header: "Relay-Device not-three-parts" });
  assert.equal(malformed.status, 401);
  assert.equal(malformed.json.error.code, "DEVICE_AUTH_INVALID");
});

test("a clock more than a minute out is refused", async () => {
  const device = await enrolDevice();

  for (const skew of [-61_000, 61_000]) {
    const res = await beat(device, { header: authHeader(device, { tsMs: Date.now() + skew }) });
    assert.equal(res.status, 401, `skew ${skew}`);
    assert.equal(res.json.error.code, "DEVICE_AUTH_SKEW");
  }

  // Just inside the window still works, in both directions.
  for (const skew of [-55_000, 55_000]) {
    const res = await beat(device, { header: authHeader(device, { tsMs: Date.now() + skew }) });
    assert.equal(res.status, 200, `skew ${skew}: ${JSON.stringify(res.json)}`);
  }
});

test("a signature from another key, another server or another path is not this request's", async () => {
  const device = await enrolDevice();

  const stranger = keypair();
  const wrongKey = await beat(device, { header: authHeader(device, { signWith: stranger.privateKey }) });
  assert.equal(wrongKey.status, 401);
  assert.equal(wrongKey.json.error.code, "DEVICE_AUTH_INVALID");

  // D8: a header signed for one deployment must not work on another.
  const wrongOrigin = await beat(device, {
    header: authHeader(device, { deploymentOrigin: "https://issue.example-b.test" }),
  });
  assert.equal(wrongOrigin.status, 401);
  assert.equal(wrongOrigin.json.error.code, "DEVICE_AUTH_INVALID");

  const wrongPath = await beat(device, {
    header: authHeader(device, { path: "/api/agent/devices/other/heartbeat" }),
  });
  assert.equal(wrongPath.status, 401);
  assert.equal(wrongPath.json.error.code, "DEVICE_AUTH_INVALID");

  const wrongMethod = await beat(device, { header: authHeader(device, { method: "DELETE" }) });
  assert.equal(wrongMethod.status, 401);
  assert.equal(wrongMethod.json.error.code, "DEVICE_AUTH_INVALID");
});

// RLY-4-1 결함 5. A captured header used to be good for *any* body on the same method and path for
// sixty seconds, and one of the routes this scheme guards (`PATCH …/triggers/me/jobs/:id`) carries a
// body that decides a job's outcome. DEVAUTH-v2 signs `sha256(body)`, so the capture is worth only
// the request it was taken from.
test("a captured header cannot be re-used with a different body", async () => {
  const device = await enrolDevice();
  const signed = JSON.stringify({ protocolVersions: [1], runningConversations: 0 });
  const header = authHeader(device, { body: signed });

  // Same header, same method, same path, same second — one byte of body changed.
  const swapped = await beat(device, {
    header,
    body: { protocolVersions: [1], runningConversations: 9 },
  });
  assert.equal(swapped.status, 401);
  assert.equal(swapped.json.error.code, "DEVICE_AUTH_INVALID");

  // And with the body it was actually signed for it still works, so the refusal above is the body
  // hash and not something else about the header.
  const honest = await beat(device, { header });
  assert.equal(honest.status, 200, JSON.stringify(honest.json));
});

test("replaying the same header inside its window is accepted — by design", async () => {
  const device = await enrolDevice();
  const header = authHeader(device);

  const first = await beat(device, { header });
  const second = await beat(device, { header });

  // No nonce table: the credential is stateless, so a duplicate delivery of a liveness report
  // costs one row update and means nothing. What limits a captured header is that it names the
  // method, the path and the deployment it was signed for, and is good for sixty seconds.
  // A nonce store would turn every heartbeat into a contended write for no property gained.
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.ok(second.json.data.leaseUntil >= first.json.data.leaseUntil);
});

test("naming another org finds no device", async () => {
  const device = await enrolDevice();
  // The org is a lookup hint, not part of the credential — `deviceId` is only unique under its own
  // org's partition (D8). A wrong one is answered the way a stranger is answered.
  const res = await beat(device, { orgId: ORG_B });
  assert.equal(res.status, 401);
  assert.equal(res.json.error.code, "DEVICE_AUTH_INVALID");

  const none = await beat(device, { orgId: "" });
  assert.equal(none.status, 400);
  assert.equal(none.json.error.code, "NO_ACTIVE_ORG");
});

// ── Refusals are the mechanism ─────────────────────────────────────────────────────────────────

test("a revoked device is refused with 410 and gets no further lease", async () => {
  const device = await enrolDevice();
  assert.equal((await beat(device)).status, 200);

  CURRENT.orgId = ORG_A;
  const revoked = await call("DELETE", `/api/agent/devices/${device.deviceId}`);
  assert.equal(revoked.status, 200);

  const res = await beat(device);
  assert.equal(res.status, 410);
  assert.equal(res.json.error.code, "DEVICE_REVOKED");
});

test("a withdrawn owner is refused with 403", async () => {
  const device = await enrolDevice();
  assert.equal((await beat(device)).status, 200);

  // 회원 탈퇴. The account flag alone is enough — the app has no other way to be told.
  users.get(USER_A).withdrawn = true;
  try {
    const res = await beat(device);
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "ORG_ACCESS_LOST");
  } finally {
    users.get(USER_A).withdrawn = false;
  }
});

test("losing the membership this device was enrolled for is refused with 403", async () => {
  const device = await enrolDevice();
  assert.equal((await beat(device)).status, 200);

  const owner = users.get(USER_A);
  const original = owner.memberships;
  // Archived (withdrawn) memberships never count — the same predicate every other surface uses.
  owner.memberships = [{ orgId: ORG_A, withdrawn: true }, { orgId: ORG_B }];
  try {
    const res = await beat(device);
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "ORG_ACCESS_LOST");
  } finally {
    owner.memberships = original;
  }

  // And losing an org the device was *not* enrolled for changes nothing.
  owner.memberships = [{ orgId: ORG_A }];
  try {
    assert.equal((await beat(device)).status, 200);
  } finally {
    owner.memberships = original;
  }
});

test("an unknown device and a disabled relay are refused before anything else", async () => {
  const device = await enrolDevice();

  const ghost = { deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", privateKey: keypair().privateKey, orgId: ORG_A };
  const unknown = await beat(ghost);
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.error.code, "DEVICE_AUTH_INVALID");

  process.env.RELAY_AGENT_ENABLED = "false";
  try {
    const off = await beat(device);
    assert.equal(off.status, 404);
    assert.equal(off.json.error.code, "RELAY_DISABLED");
  } finally {
    process.env.RELAY_AGENT_ENABLED = "true";
  }
});

test("a body this build cannot honour is refused rather than leased", async () => {
  const device = await enrolDevice();

  const oldProtocol = await beat(device, { body: { protocolVersions: [99], runningConversations: 0 } });
  assert.equal(oldProtocol.status, 400);
  assert.equal(oldProtocol.json.error.code, "RELAY_PROTOCOL_UNSUPPORTED");

  const badCount = await beat(device, { body: { protocolVersions: [1], runningConversations: -1 } });
  assert.equal(badCount.status, 400);
  assert.equal(badCount.json.error.code, "RELAY_INVALID_RUNNING_COUNT");
});

// ── The shared vectors ─────────────────────────────────────────────────────────────────────────

// protocol/tracker/fixtures/devauth/ is written by the Rust app's own signer
// (`app/src-tauri/src/tracker/server/signing.rs`) and read by both. Without this, "the same bytes" would be two
// readings of a sentence in a ticket rather than one artefact the two builds agree on.
test("the shared devauth vectors verify against this implementation", () => {
  const dir = path.join(__dirname, "..", "..", "protocol", "tracker", "fixtures", "devauth");
  const files = fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort();
  assert.equal(files.length, 3, "three vectors: https, loopback, a second device");

  for (const file of files) {
    const v = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const label = `${file}: ${v.label}`;

    // 1. the bytes. Built here from the six fields, compared with what Rust built.
    const payload = svc.deviceAuthPayload({
      deploymentOrigin: v.deploymentOrigin,
      deviceId: v.deviceId,
      tsMs: v.tsMs,
      method: v.method,
      path: v.path,
      body: v.body,
    });
    assert.equal(payload.toString("hex"), v.payloadHex, label);

    // 2. the header, taken apart the way the middleware takes it apart.
    const credential = v.authorization.replace(/^Relay-Device /, "");
    const [deviceId, tsMs, sig] = [
      credential.slice(0, credential.indexOf(".")),
      credential.slice(credential.indexOf(".") + 1, credential.indexOf(".", credential.indexOf(".") + 1)),
      credential.slice(credential.indexOf(".", credential.indexOf(".") + 1) + 1),
    ];
    assert.equal(deviceId, v.deviceId, label);
    assert.equal(Number(tsMs), v.tsMs, label);

    // 3. the signature, against the public key the fixture records.
    const key = crypto.createPublicKey({ key: v.publicJwk, format: "jwk" });
    const raw = Buffer.from(sig, "base64");
    assert.equal(raw.length, 64, `${label}: 64-byte r||s, never DER`);
    assert.ok(
      crypto.verify("sha256", payload, { key, dsaEncoding: "ieee-p1363" }, raw),
      `${label}: signature does not verify`
    );

    // 4. and it covers the path, so a captured heartbeat is not a capture of anything else.
    const tampered = svc.deviceAuthPayload({
      deploymentOrigin: v.deploymentOrigin,
      deviceId: v.deviceId,
      tsMs: v.tsMs,
      method: v.method,
      path: `${v.path}/../../revoke`,
      body: v.body,
    });
    assert.ok(!crypto.verify("sha256", tampered, { key, dsaEncoding: "ieee-p1363" }, raw), label);

    // 4b. and the body, which is what v2 added (결함 5): the same request line carrying something
    // else is not what this header authenticates.
    const otherBody = svc.deviceAuthPayload({
      deploymentOrigin: v.deploymentOrigin,
      deviceId: v.deviceId,
      tsMs: v.tsMs,
      method: v.method,
      path: v.path,
      body: `${v.body} `,
    });
    assert.ok(!crypto.verify("sha256", otherBody, { key, dsaEncoding: "ieee-p1363" }, raw), label);

    // 5. the private half is the public half's, so the vector can be regenerated on either side.
    const resigned = crypto.sign("sha256", payload, {
      key: crypto.createPrivateKey({ key: v.privateJwk, format: "jwk" }),
      dsaEncoding: "ieee-p1363",
    });
    assert.ok(crypto.verify("sha256", payload, { key, dsaEncoding: "ieee-p1363" }, resigned), label);
  }
});
