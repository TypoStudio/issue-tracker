// RLY-2-4 — GET /api/agent/devices/pairings/:pairingId (design §6 steps 2–3).
//
// The deep link the browser opens carries the pairing id and nothing else, so the relay app has to
// read the browser key from the server before it can put the native window up. That makes this
// route the one place a pairing's public fields leave the server outside the browser that created
// it, and the answers it may give are what is asserted here:
//
//   - a live ticket is answered with public values only — no code (RLY-4-4 took it away from this
//     server) and nothing else a holder could not already see;
//   - an unknown or malformed id is 404, because "there is a pairing with that id" is a fact worth
//     withholding from somebody guessing ids;
//   - an expired pairing is 410 and a consumed one 409, so the app can tell "start again" from
//     "somebody already approved this" instead of showing a code that can no longer be used.
//
// Since RLY-4-10 the route is answered with **no session at all** — what authorises it is holding
// the pairing id, and since RLY-4-11 that is all it authorises. The three-step flow that replaced
// `approve`, the masking of the owner's address here (D3) and the credential a finalisation mints
// are all in relayPairingToken.test.js; this file stays on the ticket's own lifecycle.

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

const ORIGIN = "https://issue.example-a.test";
const USER_A = "u_alice";
const USER_B = "u_bob";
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
// RLY-4-11: finalisation mints the app's agent token, so the user store is part of the path now.
const fakeUserRepo = require("./helpers/fakeUserTokenRepo").create([
  { userId: USER_A, name: "Alice", email: "alice@example.test", approved: true, tokenVersion: 0, memberships: [{ orgId: ORG_A }] },
  { userId: USER_B, name: "Bob", email: "bob@example.test", approved: true, tokenVersion: 0, memberships: [{ orgId: ORG_B }] },
]);
const reposModule = require("../src/repositories");
reposModule.getRepos = () => ({ deviceRepo: fakeDeviceRepo, userRepo: fakeUserRepo });

const agentRoutes = require("../src/routes/agentRoutes");
const errorHandler = require("../src/middleware/errorHandler");
const { enrollSignaturePayload, sasCode, deviceKeyIdFor } = require("../src/services/relayDeviceService");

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

function asUser(userId, orgId = ORG_A) {
  CURRENT.userId = userId;
  CURRENT.orgId = orgId;
  CURRENT.actorType = "human";
}

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) };
}

async function startEnrolment() {
  const browser = keypair();
  const keyId = `brw_${crypto.randomBytes(16).toString("base64url")}`;
  const res = await call("POST", "/devices/enroll", {
    browserPublicKey: browser.jwk,
    browserKeyId: keyId,
    deviceName: "Alice MacBook",
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return { ...res.json.data, browserKeyId: keyId, browserJwk: browser.jwk };
}

// ── The owner ──────────────────────────────────────────────────────────────────────────────────

test("the owner reads the browser key and the deployment the pairing belongs to, and no code", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();

  const res = await call("GET", `/devices/pairings/${pairing.pairingId}`);
  assert.equal(res.status, 200, JSON.stringify(res.json));

  const got = res.json.data;
  assert.equal(got.pairingId, pairing.pairingId);
  // RLY-4-4 / C3: no code. The app derives it from `browserPublicKey` below and its own identity
  // key, so what this route hands over is the *input* to the code rather than the code — which is
  // what makes the user's comparison a check on this server rather than a check by it.
  assert.equal(got.confirmCode, undefined);
  assert.equal(got.browserKeyId, pairing.browserKeyId);
  assert.deepEqual(got.browserPublicKey, {
    kty: "EC", crv: "P-256", x: pairing.browserJwk.x, y: pairing.browserJwk.y,
  });
  assert.equal(got.expiresAt, pairing.expiresAt);
  // The app checks this against the `deployment` in the deep link before it shows anything (D8).
  assert.equal(got.deploymentOrigin, ORIGIN);
  assert.equal(got.orgId, ORG_A);
  // RLY-4-11 (D3): the owner is named, not addressed. The real `userId` — which in this product is
  // the e-mail — is on the authenticated collection step instead.
  assert.equal(got.userId, undefined);
  assert.equal(got.userName, "Alice");
  assert.equal(got.userEmail, "al***@example.test");
});

// ── Ids that name nothing ──────────────────────────────────────────────────────────────────────────

test("an id that names no pairing is 404, and so is one that is not an id at all", async () => {
  asUser(USER_A);
  const unknown = await call("GET", `/devices/pairings/pair_${crypto.randomBytes(16).toString("base64url")}`);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error.code, "PAIRING_NOT_FOUND");

  // RLY-4-10: the same answer for a malformed id, checked before the store is asked. A guess learns
  // nothing from the difference between "wrong shape" and "no such ticket".
  const malformed = await call("GET", "/devices/pairings/not-a-pairing-id");
  assert.equal(malformed.status, 404);
  assert.equal(malformed.json.error.code, "PAIRING_NOT_FOUND");
});

// ── Spent tickets ──────────────────────────────────────────────────────────────────────────────

test("an expired pairing is 410 rather than a code that can no longer be used", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  // Aged rather than slept for: expiry is a comparison, never inferred from a deleter.
  fakeDeviceRepo._pairings.get(pairing.pairingId).expiresAt = new Date(Date.now() - 1000).toISOString();

  const res = await call("GET", `/devices/pairings/${pairing.pairingId}`);
  assert.equal(res.status, 410);
  assert.equal(res.json.error.code, "PAIRING_EXPIRED");
});

test("a consumed pairing is 409, so a second app cannot be walked through the same approval", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();
  const device = keypair();
  const signature = crypto
    .sign("sha256", enrollSignaturePayload({
      deploymentOrigin: ORIGIN,
      pairingId: pairing.pairingId,
      confirmCode: sasCode({
        deploymentOrigin: ORIGIN,
        pairingId: pairing.pairingId,
        browserPublicKey: pairing.browserJwk,
        devicePublicKey: device.jwk,
      }),
      browserKeyId: pairing.browserKeyId,
      browserPublicKey: pairing.browserJwk,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");

  const proposed = await call("POST", `/devices/pairings/${pairing.pairingId}/proposals`, {
    devicePublicKey: device.jwk,
    deviceName: "Alice MacBook",
    loopbackPort: 27411,
    protocolVersions: [1],
    deviceSignature: signature,
  });
  assert.equal(proposed.status, 202, JSON.stringify(proposed.json));
  // A proposal settles nothing — the ticket is still live and readable.
  assert.equal((await call("GET", `/devices/pairings/${pairing.pairingId}`)).status, 200);

  const finalized = await call("POST", `/devices/pairings/${pairing.pairingId}/finalize`, {
    deviceKeyId: deviceKeyIdFor(device.jwk),
  });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.json));

  const res = await call("GET", `/devices/pairings/${pairing.pairingId}`);
  assert.equal(res.status, 409);
  assert.equal(res.json.error.code, "PAIRING_CONSUMED");
});

// ── The flag ───────────────────────────────────────────────────────────────────────────────────

test("with the relay disabled the route does not exist", async () => {
  asUser(USER_A);
  const pairing = await startEnrolment();

  process.env.RELAY_AGENT_ENABLED = "false";
  try {
    const res = await call("GET", `/devices/pairings/${pairing.pairingId}`);
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, "RELAY_DISABLED");
  } finally {
    process.env.RELAY_AGENT_ENABLED = "true";
  }
});
