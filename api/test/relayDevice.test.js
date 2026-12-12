// RLY-2-3 — relay device enrolment (docs/design-browser-desktop-agent.md §6 steps 1–3, §7).
//
// The interesting assertions here are all refusals, because enrolment is where a key that can drive
// somebody's computer gets written down. Four of them carry the whole feature:
//   - a pairing is consumed once (a replayed approval must not mint a second device),
//   - a pairing expires (a link left open in a tab is not a standing invitation),
//   - the device signature has to cover *this* pairing, code and browser key (otherwise the server
//     is simply believing whatever public key it was handed — design §7.2),
//   - a device belongs to one person in one org, and to everybody else it does not exist.
//
// Since RLY-4-11 approval is two calls: `POST …/pairings/:id/proposals` with no credential, which
// files a proposal and creates nothing, and `POST …/pairings/:id/finalize` from the owning browser's
// session, which is the only thing that registers a device. The refusals above are unchanged; what
// moved is *which* call answers them — a malformed signature, port or protocol version is refused at
// proposal time, and the ticket is consumed at finalisation.
//
// The routes are exercised through the real agentRoutes router over a real HTTP server, so the
// mounting and the RELAY_AGENT_ENABLED gate are under test too, with only authentication and org
// context stubbed.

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
// RLY-4-2 added a per-user cap on live devices (4 by default). These tests enrol one device per case
// for the same person in the same org, so they ask for far more than any real user would; the cap
// itself is asserted in relayQueue.test.js.
process.env.RELAY_MAX_DEVICES = "50";

const ORIGIN = "https://issue.example-a.test";
const USER_A = "u_alice";
const USER_B = "u_bob";
const ORG_A = "org_a";
const ORG_B = "org_b";

// Who the next request is from. The stubbed auth middleware reads it, so a test switches accounts
// or organisations by assignment rather than by minting tokens.
const CURRENT = { userId: USER_A, orgId: ORG_A, actorType: "human" };

// ── Stubs installed before agentRoutes is required ──────────────────────────────────────────────
// Authentication and org resolution are not what this ticket changed; everything else in the chain
// (the router, the flag guard, the controller, the service) is the real thing.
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
// RLY-4-11: finalisation mints the app's agent token, so the user store is part of the path now.
// Memberships because the same call asks whether the owner is still entitled to the org (D9).
const fakeUserRepo = require("./helpers/fakeUserTokenRepo").create([
  { userId: USER_A, name: "Alice", email: "alice@example.test", approved: true, tokenVersion: 0, memberships: [{ orgId: ORG_A }, { orgId: ORG_B }] },
  { userId: USER_B, name: "Bob", email: "bob@example.test", approved: true, tokenVersion: 0, memberships: [{ orgId: ORG_A }, { orgId: ORG_B }] },
]);
const reposModule = require("../src/repositories");
// The service captures getRepos at require time, so the patch has to land first.
reposModule.getRepos = () => ({ deviceRepo: fakeDeviceRepo, userRepo: fakeUserRepo });

const agentRoutes = require("../src/routes/agentRoutes");
const errorHandler = require("../src/middleware/errorHandler");
const { enrollSignaturePayload, sasCode, deviceKeyIdFor } = require("../src/services/relayDeviceService");

// ── Harness ────────────────────────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());
app.use("/api/agent", agentRoutes);
app.use(errorHandler);

let server;
let base;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api/agent`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, urlPath, body) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

function asUser(userId, orgId = ORG_A, actorType = "human") {
  CURRENT.userId = userId;
  CURRENT.orgId = orgId;
  CURRENT.actorType = actorType;
}

// A real P-256 keypair, exactly as the relay app would hold one: the private key signs, the public
// JWK is what the server stores.
function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) };
}

function browserKeyId() {
  return `brw_${crypto.randomBytes(16).toString("base64url")}`;
}

function sign(privateKey, fields) {
  return crypto
    .sign("sha256", enrollSignaturePayload(fields), { key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
}

async function startEnrolment({ keyId = browserKeyId() } = {}) {
  const browser = keypair();
  const res = await call("POST", "/devices/enroll", {
    browserPublicKey: browser.jwk,
    browserKeyId: keyId,
    deviceName: "Alice MacBook",
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  // The browser's public key comes back with the pairing rather than from the response: since
  // RLY-4-4 the confirmation code is derived from it and from the device key, so a test that wants
  // to sign an approval has to hold both halves the way the two real ends do.
  return { ...res.json.data, browserKeyId: keyId, browserPublicKey: browser.jwk };
}

// The six digits both ends derive (RLY-4-4, condition C3). Not read off the enrolment response —
// there is nothing there to read, which is the point.
function codeFor(pairing, device, over = {}) {
  return sasCode({
    deploymentOrigin: ORIGIN,
    pairingId: pairing.pairingId,
    browserPublicKey: pairing.browserPublicKey,
    devicePublicKey: device.jwk,
    ...over,
  });
}

function approvalBody(device, pairing, over = {}) {
  return {
    devicePublicKey: device.jwk,
    deviceName: "Alice MacBook",
    loopbackPort: 27411,
    protocolVersions: [1],
    deviceSignature: sign(device.privateKey, {
      deploymentOrigin: ORIGIN,
      pairingId: pairing.pairingId,
      confirmCode: codeFor(pairing, device),
      browserKeyId: pairing.browserKeyId,
      browserPublicKey: pairing.browserPublicKey,
    }),
    ...over,
  };
}

// RLY-4-11 — the app's half. No credential; it settles nothing.
const propose = (pairing, device, over) =>
  call("POST", `/devices/pairings/${pairing.pairingId}/proposals`, approvalBody(device, pairing, over));

// RLY-4-11 — the browser's half, and the only call that registers anything.
const finalize = (pairing, device) =>
  call("POST", `/devices/pairings/${pairing.pairingId}/finalize`, { deviceKeyId: deviceKeyIdFor(device.jwk) });

// Both halves, for the cases whose subject is what a finished registration looks like.
async function approve(pairing, device, over) {
  const proposed = await propose(pairing, device, over);
  if (proposed.status !== 202) return proposed;
  return finalize(pairing, device);
}

// ── Enrolment ──────────────────────────────────────────────────────────────────────────────────

test("enroll issues a one-time pairing bound to this deployment", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();

  assert.match(pairing.pairingId, /^pair_[A-Za-z0-9_-]{22}$/);
  // RLY-4-4 / C3: no code comes back, and none is stored. A code this server could hand out is a
  // code this server could choose, which is what made the user's comparison meaningless before.
  assert.equal(pairing.confirmCode, undefined);
  assert.equal(fakeDeviceRepo._pairings.get(pairing.pairingId).confirmCode, "");
  assert.equal(pairing.deploymentOrigin, ORIGIN);
  // Five minutes, per design §6: long enough to walk to the app window, short enough that a link
  // left in a tab is not a standing invitation.
  const ttlMs = new Date(pairing.expiresAt).getTime() - Date.now();
  assert.ok(ttlMs > 4 * 60 * 1000 && ttlMs <= 5 * 60 * 1000, `ttl ${ttlMs}`);
});

test("enroll refuses a key id or public key of the wrong shape", async () => {
  asUser(USER_A);
  const browser = keypair();

  const badId = await call("POST", "/devices/enroll", {
    browserPublicKey: browser.jwk,
    browserKeyId: "dev_19CAqY3_VUp3r-nz-R9mxA", // right length, wrong prefix
  });
  assert.equal(badId.status, 400);
  assert.equal(badId.json.error.code, "RELAY_INVALID_KEY_ID");

  // A private key is refused rather than quietly stored — GET /devices would otherwise hand it back.
  const withPrivate = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ format: "jwk" });
  const badKey = await call("POST", "/devices/enroll", {
    browserPublicKey: withPrivate,
    browserKeyId: browserKeyId(),
  });
  assert.equal(badKey.status, 400);
  assert.equal(badKey.json.error.code, "RELAY_INVALID_PUBLIC_KEY");

  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" });
  const wrongCurve = await call("POST", "/devices/enroll", {
    browserPublicKey: rsa,
    browserKeyId: browserKeyId(),
  });
  assert.equal(wrongCurve.status, 400);
  assert.equal(wrongCurve.json.error.code, "RELAY_INVALID_PUBLIC_KEY");
});

test("a proposal settles nothing and finalisation registers the device, listed masked", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  const device = keypair();

  const proposed = await propose(pairing, device);
  // 202, and deliberately nothing else: a proposal is a statement about a key, not a permission.
  assert.equal(proposed.status, 202, JSON.stringify(proposed.json));
  assert.equal(proposed.json.data.deviceKeyId, deviceKeyIdFor(device.jwk));
  assert.equal(proposed.json.data.deviceId, undefined);
  assert.equal((await call("GET", "/devices")).json.data.length, 0);

  const res = await finalize(pairing, device);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.match(res.json.data.deviceId, /^dev_[A-Za-z0-9_-]{22}$/);
  assert.equal(res.json.data.loopbackPort, 27411);
  assert.equal(res.json.data.browserKeyId, pairing.browserKeyId);
  assert.deepEqual(res.json.data.devicePublicKey, { kty: "EC", crv: "P-256", x: device.jwk.x, y: device.jwk.y });

  const list = await call("GET", "/devices");
  assert.equal(list.status, 200);
  const found = list.json.data.find(d => d.deviceId === res.json.data.deviceId);
  assert.ok(found);
  assert.deepEqual(found.orgIds, [ORG_A]);
  assert.deepEqual(found.protocolVersions, [1]);
  assert.equal(found.revokedAt, null);
  assert.deepEqual(found.browsers.map(b => b.browserKeyId), [pairing.browserKeyId]);
  // The approved browsers' public keys are not part of the list — nothing reads them there.
  assert.ok(found.browsers.every(b => b.browserPublicKey === undefined));
});

test("a pairing is consumed exactly once", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  const device = keypair();

  assert.equal((await approve(pairing, device)).status, 200);

  // A second finalisation of the same ticket, and a fresh proposal onto it, are both refused.
  const again = await finalize(pairing, device);
  assert.equal(again.status, 409);
  assert.equal(again.json.error.code, "PAIRING_CONSUMED");
  assert.equal((await propose(pairing, keypair())).status, 409);
});

test("an expired pairing cannot be proposed to or finalised", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  // Age it rather than sleep for five minutes. Expiry is compared, never inferred from a deleter.
  fakeDeviceRepo._pairings.get(pairing.pairingId).expiresAt = new Date(Date.now() - 1000).toISOString();

  const res = await propose(pairing, keypair());
  assert.equal(res.status, 410);
  assert.equal(res.json.error.code, "PAIRING_EXPIRED");
  assert.equal((await finalize(pairing, keypair())).status, 410);
});

test("a signature over the wrong pairing, code or browser key is refused — and does not burn the pairing", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  const device = keypair();

  const variants = {
    "wrong confirm code": { confirmCode: "000000" },
    "another pairing id": { pairingId: `pair_${crypto.randomBytes(16).toString("base64url")}` },
    "another browser key": { browserKeyId: browserKeyId() },
    "another deployment": { deploymentOrigin: "https://issue.example-b.test" },
    // RLY-4-4 / C3: the browser **public key** is in the payload now, so the substitution v1 could
    // not see — same id, different key — is refused here rather than enrolled.
    "another browser public key": { browserPublicKey: keypair().jwk },
  };
  for (const [label, over] of Object.entries(variants)) {
    const signature = sign(device.privateKey, {
      deploymentOrigin: ORIGIN,
      pairingId: pairing.pairingId,
      confirmCode: codeFor(pairing, device),
      browserKeyId: pairing.browserKeyId,
      browserPublicKey: pairing.browserPublicKey,
      ...over,
    });
    const res = await propose(pairing, device, { deviceSignature: signature });
    assert.equal(res.status, 400, label);
    assert.equal(res.json.error.code, "ENROLL_SIGNATURE_INVALID", label);
  }

  // A signature by a key that is not the one being registered fails too, which is the case that
  // matters: it is what stops a third party's public key from being enrolled as somebody's device.
  const other = keypair();
  const swapped = await propose(pairing, device, { deviceSignature: sign(other.privateKey, {
    deploymentOrigin: ORIGIN, pairingId: pairing.pairingId,
    confirmCode: codeFor(pairing, device), browserKeyId: pairing.browserKeyId,
    browserPublicKey: pairing.browserPublicKey,
  }) });
  assert.equal(swapped.status, 400);

  const garbage = await propose(pairing, device, { deviceSignature: "not-a-signature" });
  assert.equal(garbage.status, 400);

  // The rejections cost the user nothing: the correct signature still works.
  assert.equal((await approve(pairing, device)).status, 200);
});

test("a proposal with an unusable port or protocol version is refused", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  const device = keypair();

  const badPort = await propose(pairing, device, { loopbackPort: 0 });
  assert.equal(badPort.status, 400);
  assert.equal(badPort.json.error.code, "RELAY_INVALID_LOOPBACK_PORT");

  const badVersion = await propose(pairing, device, { protocolVersions: [99] });
  assert.equal(badVersion.status, 400);
  assert.equal(badVersion.json.error.code, "RELAY_PROTOCOL_UNSUPPORTED");
});

test("a device that speaks protocol v2 only is proposed like a v1 one (IST-122 T3)", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  const res = await propose(pairing, keypair(), { protocolVersions: [2] });
  assert.equal(res.status, 202, JSON.stringify(res.json));
  assert.match(res.json.data.deviceKeyId, /^dk_/);
});

// ── Isolation ──────────────────────────────────────────────────────────────────────────────────

async function enrolDevice() {
  const pairing = await startEnrolment();
  const device = keypair();
  const res = await approve(pairing, device);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return { pairing, deviceId: res.json.data.deviceId, device };
}

test("another user cannot see or revoke my device", async () => {
  asUser(USER_A);
  const mine = await enrolDevice();

  asUser(USER_B, ORG_A);
  const list = await call("GET", "/devices");
  assert.equal(list.status, 200);
  assert.ok(!list.json.data.some(d => d.deviceId === mine.deviceId));

  const del = await call("DELETE", `/devices/${mine.deviceId}`);
  assert.equal(del.status, 404);
  assert.equal(del.json.error.code, "DEVICE_NOT_FOUND");

  // And the refusals left it alone.
  asUser(USER_A);
  const stillThere = await call("GET", "/devices");
  assert.ok(stillThere.json.data.some(d => d.deviceId === mine.deviceId && d.revokedAt === null));
});

test("the same person in another org sees nothing of the first org's device", async () => {
  asUser(USER_A, ORG_A);
  const mine = await enrolDevice();

  asUser(USER_A, ORG_B);
  const list = await call("GET", "/devices");
  assert.equal(list.status, 200);
  assert.ok(!list.json.data.some(d => d.deviceId === mine.deviceId));

  assert.equal((await call("DELETE", `/devices/${mine.deviceId}`)).status, 404);
});

// RLY-4-11 — the ticket authorises a proposal; the ticket's *owner* authorises the registration.
//
// RLY-4-10 dropped the owner comparison from approval entirely, which is what let anyone holding the
// pairing id register a device and collect the agent token (검토 D1). The comparison is back, and it
// is on the call that creates something: a proposal may come from a caller with no account at all
// (which is how the relay app makes it), and finalisation may only come from the account the ticket
// was issued to. The device still lands on the ticket's owner's list rather than the finaliser's,
// because those are the same person by construction.
test("anyone may propose, only the ticket's owner may finalise, and the device is the owner's", async () => {
  asUser(USER_A, ORG_A);
  const pairing = await startEnrolment();
  const device = keypair();

  // Proposed from a completely different account — which is how the relay app will do it, holding
  // no account at all.
  asUser(USER_B, ORG_B);
  assert.equal((await propose(pairing, device)).status, 202);

  // And that account cannot finish the job. 404, not 403: somebody else's ticket is not a fact this
  // caller gets to learn.
  const stranger = await finalize(pairing, device);
  assert.equal(stranger.status, 404);
  assert.equal(stranger.json.error.code, "PAIRING_NOT_FOUND");
  assert.deepEqual((await call("GET", "/devices")).json.data, []);

  asUser(USER_A, ORG_A);
  const approved = await finalize(pairing, device);
  assert.equal(approved.status, 200, JSON.stringify(approved.json));

  // It landed on Alice's list in Alice's org, not on Bob's.
  asUser(USER_B, ORG_B);
  assert.ok(!(await call("GET", "/devices")).json.data.some(d => d.deviceId === approved.json.data.deviceId));
  asUser(USER_A, ORG_A);
  assert.ok((await call("GET", "/devices")).json.data.some(d => d.deviceId === approved.json.data.deviceId));
});

// ── Revocation ─────────────────────────────────────────────────────────────────────────────────

test("revocation marks the device and is idempotent", async () => {
  asUser(USER_A);
  const { deviceId } = await enrolDevice();

  const first = await call("DELETE", `/devices/${deviceId}`);
  assert.equal(first.status, 200);
  assert.ok(first.json.data.revokedAt);

  const second = await call("DELETE", `/devices/${deviceId}`);
  assert.equal(second.status, 200);
  assert.equal(second.json.data.revokedAt, first.json.data.revokedAt);

  const list = await call("GET", "/devices");
  assert.equal(list.json.data.find(d => d.deviceId === deviceId).revokedAt, first.json.data.revokedAt);
});

// What a revoked device then hears when it reports in — and the lease itself — is relayLease.test.js:
// the heartbeat stopped being a human's call in RLY-2-11 and is authenticated by device signature.

// ── Configuration gates ────────────────────────────────────────────────────────────────────────

test("every route is 404 while RELAY_AGENT_ENABLED is off", async () => {
  asUser(USER_A);
  const { deviceId, pairing } = await enrolDevice();

  process.env.RELAY_AGENT_ENABLED = "false";
  try {
    const calls = [
      ["POST", "/devices/enroll", { browserPublicKey: keypair().jwk, browserKeyId: browserKeyId() }],
      ["GET", "/devices"],
      ["POST", `/devices/${pairing.pairingId}/approve`, { devicePublicKey: keypair().jwk }],
      ["DELETE", `/devices/${deviceId}`],
      ["POST", `/devices/${deviceId}/heartbeat`],
    ];
    for (const [method, urlPath, body] of calls) {
      const res = await call(method, urlPath, body);
      assert.equal(res.status, 404, `${method} ${urlPath}`);
      assert.equal(res.json.error.code, "RELAY_DISABLED", `${method} ${urlPath}`);
    }
  } finally {
    process.env.RELAY_AGENT_ENABLED = "true";
  }
});

test("enrolment refuses to run without a deployment origin", async () => {
  asUser(USER_A);
  const saved = process.env.FRONT_URL;
  delete process.env.FRONT_URL;
  try {
    const res = await call("POST", "/devices/enroll", {
      browserPublicKey: keypair().jwk,
      browserKeyId: browserKeyId(),
    });
    // A configuration fault, not a bad request: without an origin there is no namespace to bind the
    // registration to (dev plan D8), so nothing the client sends could make the call valid.
    assert.equal(res.status, 500);
    assert.equal(res.json.error.code, "RELAY_DEPLOYMENT_ORIGIN_MISSING");
  } finally {
    process.env.FRONT_URL = saved;
  }
});

test("a non-human actor is refused", async () => {
  asUser(USER_A, ORG_A, "agent_job");
  try {
    const res = await call("GET", "/devices");
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "RELAY_HUMAN_REQUIRED");
  } finally {
    asUser(USER_A);
  }
});

test("API tokens are denied the device surface outright", () => {
  const { requiredScopesFor, DENY } = require("../src/config/scopePolicy");
  // Registering a key that can drive a computer is credential creation, the same class as
  // /api/auth/me/tokens. The general /api/agent rule below it must not swallow this one.
  assert.equal(requiredScopesFor("GET", "/api/agent/devices"), DENY);
  assert.equal(requiredScopesFor("POST", "/api/agent/devices/enroll"), DENY);
  assert.equal(requiredScopesFor("DELETE", "/api/agent/devices/dev_x"), DENY);
});

// ── Repository contract ────────────────────────────────────────────────────────────────────────

test("both backends implement the same deviceRepo contract", () => {
  const { REQUIRED_METHODS } = require("../src/repositories/contracts/runContractTests");
  const { REPO_NAMES } = require("../src/repositories/contracts/repoNames");
  assert.ok(REPO_NAMES.includes("deviceRepo"));

  const dynamo = require("../src/repositories/dynamo/deviceRepo");
  const postgres = require("../src/repositories/postgres/deviceRepo");
  for (const method of REQUIRED_METHODS.deviceRepo) {
    assert.equal(typeof dynamo[method], "function", `dynamo deviceRepo.${method}`);
    assert.equal(typeof postgres[method], "function", `postgres deviceRepo.${method}`);
  }
  assert.deepEqual(Object.keys(dynamo).sort(), Object.keys(postgres).sort());
});
