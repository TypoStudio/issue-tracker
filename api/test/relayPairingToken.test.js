// RLY-4-11 — a pairing id proposes; an authenticated human finalises; the proposer collects.
//
// This file replaces the one RLY-4-10 left behind, whose very first test asserted the attack as a
// 200 (검토 D5: "스위트가 D1 을 정답으로 단언한다"). Three claims are under test, and they are the
// three the reworked ticket rests on.
//
// **1. Holding the pairing id buys a proposal and nothing else.** The reviewer's proof-of-concept is
// the first test here: a caller with the id and no session reads the pairing, signs with a key it
// made up a moment ago, posts a proposal — and no device exists, no token is minted, and the result
// it is allowed to poll for never becomes anything but `pending` and then `declined`.
//
// **2. Only an authenticated owner can turn a proposal into a device.** `finalize` is behind the
// same stubbed `authMiddleware` as everything else under `/devices` — a stub that **refuses** a
// request carrying no credential, exactly as the real one does, so "this route needs a session" is a
// finding here rather than an artefact. A session belonging to somebody else is a 404.
//
// **3. The credential is narrow, bound, mortal and collected once.** It reaches the app only through
// `GET …/result`, authenticated by a fresh `Relay-Pairing` signature from the proposal's own key, so
// the party that collects is the party a human approved. It carries exactly
// `issues:read issues:write comments:write`; it records the device it was issued with; deleting that
// device destroys it; re-pairing the same computer replaces it **whoever owned the first one** (D4);
// and it cannot mint another token.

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
// Every case here pairs at least one computer for the same person in the same org, so the default
// cap of four live devices would be hit halfway through. The cap itself is relayQueue.test.js's.
process.env.RELAY_MAX_DEVICES = "50";

const ORIGIN = "https://issue.example-a.test";
const USER_A = "u_alice";
const USER_B = "u_bob";
const ORG_A = "org_a";

const CURRENT = { userId: USER_A, orgId: ORG_A };

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

// The point of this stub: **no header, no session**. A route that sits behind the auth middleware
// answers 401 here, which is what makes "finalisation needs a signed-in human" a finding rather than
// a stubbing artefact — and what makes "the proposal route needs nothing" one too.
stubModule("src/middleware/authMiddleware.js", (req, res, next) => {
  if (!req.headers.authorization) {
    const e = new Error("no credential");
    e.statusCode = 401;
    e.errorCode = "UNAUTHORIZED";
    return next(e);
  }
  req.user = { sub: CURRENT.userId };
  req.actor = { userId: CURRENT.userId, type: "human" };
  return next();
});
stubModule("src/middleware/orgContext.js", {
  softOrgContext: (req, _res, next) => { req.activeOrgId = CURRENT.orgId; next(); },
});

const fakeDeviceRepo = require("./helpers/fakeDeviceRepo").create();
const fakeUserRepo = require("./helpers/fakeUserTokenRepo").create([
  { userId: USER_A, name: "Alice", email: "alice@example.test", approved: true, tokenVersion: 0, memberships: [{ orgId: ORG_A }] },
  { userId: USER_B, name: "Bob", email: "bob@example.test", approved: true, tokenVersion: 0, memberships: [{ orgId: ORG_A }] },
]);
// D8: the audit line enrolment and revocation now leave. In memory, because what is asserted is that
// one is written at all and what it names — not how either backend stores it.
const auditLog = [];
const fakeAuditRepo = { async record(entry) { auditLog.push(entry); } };
const reposModule = require("../src/repositories");
reposModule.getRepos = () => ({ deviceRepo: fakeDeviceRepo, userRepo: fakeUserRepo, auditRepo: fakeAuditRepo });

const agentRoutes = require("../src/routes/agentRoutes");
const errorHandler = require("../src/middleware/errorHandler");
const relayDeviceAuth = require("../src/middleware/relayDeviceAuth");
const svc = require("../src/services/relayDeviceService");
const { requiredScopesFor, DENY } = require("../src/config/scopePolicy");

const app = express();
app.use(express.json({ verify: relayDeviceAuth.captureRawBody }));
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

// `headers` defaults to nothing at all — half of this file is about calls with no credential.
async function call(method, urlPath, body, headers = {}) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

const SESSION = { authorization: "Bearer a-browser-session" };

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) };
}

// The browser's half: authenticated, as it always was.
async function startEnrolment(deviceName = "Alice MacBook") {
  const browser = keypair();
  const browserKeyId = `brw_${crypto.randomBytes(16).toString("base64url")}`;
  const res = await call("POST", "/devices/enroll", {
    browserPublicKey: browser.jwk,
    browserKeyId,
    deviceName,
  }, SESSION);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return { ...res.json.data, browserKeyId, browserJwk: browser.jwk };
}

// What the app posts to `…/proposals`: the key it is registering and a signature over the SAS both
// screens will show. Everything in it is derivable by anyone holding the pairing id — which is the
// point of the first test.
function proposalBody(device, pairing, deviceName = "Alice MacBook", overrides = {}) {
  const confirmCode = svc.sasCode({
    deploymentOrigin: ORIGIN,
    pairingId: overrides.signedPairingId || pairing.pairingId,
    browserPublicKey: pairing.browserJwk,
    devicePublicKey: device.jwk,
  });
  const signature = crypto
    .sign("sha256", svc.enrollSignaturePayload({
      deploymentOrigin: ORIGIN,
      pairingId: overrides.signedPairingId || pairing.pairingId,
      confirmCode,
      browserKeyId: pairing.browserKeyId,
      browserPublicKey: pairing.browserJwk,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
  return {
    devicePublicKey: device.jwk,
    deviceName,
    loopbackPort: 27411,
    protocolVersions: [1],
    deviceSignature: signature,
  };
}

const propose = (pairing, device, deviceName, overrides) =>
  call("POST", `/devices/pairings/${pairing.pairingId}/proposals`, proposalBody(device, pairing, deviceName, overrides));

const finalize = (pairing, deviceKeyId, headers = SESSION) =>
  call("POST", `/devices/pairings/${pairing.pairingId}/finalize`, { deviceKeyId }, headers);

// The app's own credential for `GET …/result`: a *fresh* signature by the proposed key over the
// pairing id, the method and the path. Nothing from the proposal body is reusable here.
async function collect(pairing, device, { tsMs = Date.now() } = {}) {
  const deviceKeyId = svc.deviceKeyIdFor(device.jwk);
  const path = `/api/agent/devices/pairings/${pairing.pairingId}/result`;
  const signature = crypto
    .sign("sha256", svc.pairingPollPayload({
      deploymentOrigin: ORIGIN,
      pairingId: pairing.pairingId,
      deviceKeyId,
      tsMs,
      method: "GET",
      path,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
  return call("GET", `/devices/pairings/${pairing.pairingId}/result`, undefined, {
    authorization: `Relay-Pairing ${deviceKeyId}.${tsMs}.${signature}`,
  });
}

// The whole honest flow, for the tests whose subject is what happens *after* a registration.
async function pairOneComputer(device, deviceName = "Alice MacBook") {
  const pairing = await startEnrolment(deviceName);
  const proposed = await propose(pairing, device, deviceName);
  assert.equal(proposed.status, 202, JSON.stringify(proposed.json));
  const finalized = await finalize(pairing, proposed.json.data.deviceKeyId);
  assert.equal(finalized.status, 200, JSON.stringify(finalized.json));
  const collected = await collect(pairing, device);
  assert.equal(collected.status, 200, JSON.stringify(collected.json));
  assert.equal(collected.json.data.status, "approved");
  return { pairing, device: finalized.json.data, agentToken: collected.json.data.agentToken };
}

function tokenRecordFor(raw) {
  const tokenId = raw.slice("itk_".length).split("_")[0];
  return fakeUserRepo._tokens.get(tokenId);
}

// ── 1. what a stolen pairing id can and cannot do ──────────────────────────────────────────────

test("a ticket that reaches a caller who never saw a native window registers nothing", async () => {
  // 검토 D1's proof-of-concept, as a test. The caller holds one thing: the pairing id.
  const pairing = await startEnrolment();
  const devicesBefore = fakeDeviceRepo._devices.size;
  const tokensBefore = fakeUserRepo._tokens.size;

  // It reads the pairing with no credential, as the design intends, and derives the SAS itself from
  // what it is told plus the key it just generated. All of that still works — and buys nothing.
  const read = await call("GET", `/devices/pairings/${pairing.pairingId}`);
  assert.equal(read.status, 200, JSON.stringify(read.json));

  const attacker = keypair();
  const proposed = await propose(pairing, attacker);
  // Accepted, and deliberately so: a proposal is a statement about a key, not a permission.
  assert.equal(proposed.status, 202, JSON.stringify(proposed.json));

  // The entire point of RLY-4-11: nothing was created.
  assert.equal(fakeDeviceRepo._devices.size, devicesBefore);
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);
  assert.equal(proposed.json.data.agentToken, undefined);
  assert.equal(proposed.json.data.deviceId, undefined);

  // And it cannot finish the job on its own: finalisation is the authenticated step.
  const noSession = await finalize(pairing, proposed.json.data.deviceKeyId, {});
  assert.equal(noSession.status, 401);

  // Polling for its own result answers "pending" and never anything else, because no human confirmed.
  const pending = await collect(pairing, attacker);
  assert.equal(pending.status, 200, JSON.stringify(pending.json));
  assert.deepEqual(pending.json.data, { status: "pending" });
  assert.equal(fakeDeviceRepo._devices.size, devicesBefore);
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);
});

test("a proposal the human did not choose is told so and gets nothing", async () => {
  const pairing = await startEnrolment();
  const honest = keypair();
  const attacker = keypair();
  const honestProposal = await propose(pairing, honest);
  const attackerProposal = await propose(pairing, attacker);
  assert.equal(honestProposal.status, 202);
  assert.equal(attackerProposal.status, 202);

  // The browser shows the user the SAS it derives from each proposal's key; the app's native window
  // shows the one it derived from its own. The user confirms the one that matches, and that is the
  // key id the browser names here.
  const tokensBefore = fakeUserRepo._tokens.size;
  const done = await finalize(pairing, honestProposal.json.data.deviceKeyId);
  assert.equal(done.status, 200, JSON.stringify(done.json));
  // Nothing minted yet: RLY-4-12 (N2) moved the minting to the collection, so what finalisation
  // leaves behind is the decision and a device, never a secret.
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);

  const refused = await collect(pairing, attacker);
  assert.equal(refused.status, 200, JSON.stringify(refused.json));
  assert.deepEqual(refused.json.data, { status: "declined" });
  // The loser's poll did not mint one either.
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);

  const collected = await collect(pairing, honest);
  assert.equal(collected.json.data.status, "approved");
  assert.ok(collected.json.data.agentToken.startsWith("itk_"));
  assert.equal(fakeUserRepo._tokens.size, tokensBefore + 1);
});

test("finalisation by somebody who is not the ticket's owner is refused", async () => {
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);
  const tokensBefore = fakeUserRepo._tokens.size;

  CURRENT.userId = USER_B;
  try {
    const res = await finalize(pairing, proposed.json.data.deviceKeyId);
    // 404, not 403: somebody else's enrolment is not a fact this caller gets to learn.
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, "PAIRING_NOT_FOUND");
  } finally {
    CURRENT.userId = USER_A;
  }
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);

  // The ticket is not burned by the refusal — the owner can still finish.
  const ok = await finalize(pairing, proposed.json.data.deviceKeyId);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
});

test("finalising a key nobody proposed is a 404, not a guess at the newest one", async () => {
  const pairing = await startEnrolment();
  await propose(pairing, keypair());
  const tokensBefore = fakeUserRepo._tokens.size;

  const res = await finalize(pairing, svc.deviceKeyIdFor(keypair().jwk));
  assert.equal(res.status, 404);
  assert.equal(res.json.error.code, "RELAY_PROPOSAL_NOT_FOUND");
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);
});

test("the honest app collects only after the browser finalises, and only once", async () => {
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);

  const before = await collect(pairing, device);
  assert.deepEqual(before.json.data, { status: "pending" });

  const finalized = await finalize(pairing, proposed.json.data.deviceKeyId);
  assert.equal(finalized.status, 200, JSON.stringify(finalized.json));
  // The browser is not handed the credential: it has no use for one, and a token that passes through
  // a screen is a token in one more place.
  assert.equal(finalized.json.data.agentToken, undefined);

  const first = await collect(pairing, device);
  assert.equal(first.json.data.status, "approved");
  assert.ok(first.json.data.agentToken.startsWith("itk_"));
  assert.equal(first.json.data.deviceId, finalized.json.data.deviceId);
  // The real address, on the authenticated half of the flow (D3) — this is what the app files as
  // `Enrollment.account_user_id`.
  assert.equal(first.json.data.userId, USER_A);
  assert.equal(first.json.data.userEmail, "alice@example.test");

  const second = await collect(pairing, device);
  assert.equal(second.json.data.status, "collected");
  assert.equal(second.json.data.agentToken, null);
});

test("no raw token is ever written to the pairing row", async () => {
  // RLY-4-12 (N2). Every other credential in this product is stored as `sha256(secret)` and returned
  // once; the pairing row was the exception — between finalisation and collection it held a live
  // `itk_` in the clear, and a ticket nobody collected held it until the ttl got to it (on dynamo,
  // up to a couple of days late). The minting moved to the collection, so the value now comes into
  // existence in the response that hands it over.
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);
  const row = () => JSON.stringify(fakeDeviceRepo._pairings.get(pairing.pairingId));

  const finalized = await finalize(pairing, proposed.json.data.deviceKeyId);
  assert.equal(finalized.status, 200, JSON.stringify(finalized.json));
  const filed = fakeDeviceRepo._pairings.get(pairing.pairingId).result;
  // The decision is filed — which proposal won, which device it made — and nothing secret.
  assert.equal(filed.deviceKeyId, proposed.json.data.deviceKeyId);
  assert.equal(filed.deviceId, finalized.json.data.deviceId);
  assert.equal(filed.agentToken, undefined);
  assert.ok(!row().includes("itk_"), row());

  const collected = await collect(pairing, device);
  assert.equal(collected.json.data.status, "approved");
  assert.ok(collected.json.data.agentToken.startsWith("itk_"));
  // Still nothing in the row after the hand-over: what the claim leaves is a `collectedAt` mark.
  assert.ok(!row().includes("itk_"), row());
  assert.ok(fakeDeviceRepo._pairings.get(pairing.pairingId).result.collectedAt);
  // The one copy kept anywhere is the hash, as for every other token.
  const record = tokenRecordFor(collected.json.data.agentToken);
  assert.ok(record);
  assert.ok(!JSON.stringify(record).includes(collected.json.data.agentToken), JSON.stringify(record));
});

test("a device revoked before its credential is collected mints nothing", async () => {
  // The other half of moving the mint (RLY-4-12, N2): the device is created at finalisation, so by
  // collection time it may already have been revoked by its owner or superseded by a second pairing
  // of the same computer (D4). Minting onto it then would leave a working credential that
  // `revokeDeviceAndToken` has already walked past.
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);
  const finalized = await finalize(pairing, proposed.json.data.deviceKeyId);
  const tokensBefore = fakeUserRepo._tokens.size;
  assert.equal((await call("DELETE", `/devices/${finalized.json.data.deviceId}`, undefined, SESSION)).status, 200);

  const res = await collect(pairing, device);
  assert.equal(res.status, 410);
  assert.equal(res.json.error.code, "DEVICE_REVOKED");
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);
});

test("a withdrawn owner cannot be handed a credential at collection either", async () => {
  // D9 at the moment that now issues the credential. The check was on the finalisation because that
  // was where the minting was; it is on both because finalisation still creates a device.
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);
  assert.equal((await finalize(pairing, proposed.json.data.deviceKeyId)).status, 200);

  const owner = fakeUserRepo._users.get(USER_A);
  const memberships = owner.memberships;
  const tokensBefore = fakeUserRepo._tokens.size;
  owner.memberships = [];
  try {
    const res = await collect(pairing, device);
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "ORG_ACCESS_LOST");
  } finally {
    owner.memberships = memberships;
  }
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);
  // The refusal does not spend the ticket — a restored member still collects what they approved.
  const ok = await collect(pairing, device);
  assert.equal(ok.json.data.status, "approved");
  assert.equal(fakeUserRepo._tokens.size, tokensBefore + 1);
});

test("collecting needs a fresh signature by the proposed key", async () => {
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);
  await finalize(pairing, proposed.json.data.deviceKeyId);

  // No credential at all.
  const bare = await call("GET", `/devices/pairings/${pairing.pairingId}/result`);
  assert.equal(bare.status, 401);
  assert.equal(bare.json.error.code, "DEVICE_AUTH_REQUIRED");

  // A browser session is not this credential either — the scheme is the wrong one.
  const session = await call("GET", `/devices/pairings/${pairing.pairingId}/result`, undefined, SESSION);
  assert.equal(session.status, 401);

  // Somebody else's key, correctly signed for itself: the key id names no proposal, so the answer is
  // the same one a bad signature gets.
  const stranger = await collect(pairing, keypair());
  assert.equal(stranger.status, 401);
  assert.equal(stranger.json.error.code, "DEVICE_AUTH_INVALID");

  // The right key, an hour ago. Replaying a captured header past its window collects nothing.
  const stale = await collect(pairing, device, { tsMs: Date.now() - 60 * 60 * 1000 });
  assert.equal(stale.status, 401);
  assert.equal(stale.json.error.code, "DEVICE_AUTH_SKEW");

  // And the honest one still works afterwards.
  assert.equal((await collect(pairing, device)).json.data.status, "approved");
});

test("the unauthenticated read names the account without handing over its address", async () => {
  const pairing = await startEnrolment();
  const read = await call("GET", `/devices/pairings/${pairing.pairingId}`);
  assert.equal(read.status, 200, JSON.stringify(read.json));

  const got = read.json.data;
  // D3. `userId` in this product *is* the e-mail, and this was the one unauthenticated route in the
  // API that handed it over — twice, in the clear, to anyone holding a ticket.
  assert.equal(got.userId, undefined);
  assert.equal(got.userName, "Alice");
  assert.equal(got.userEmail, "al***@example.test");
  assert.ok(!String(JSON.stringify(got)).includes("alice@example.test"), JSON.stringify(got));
  // Still there, because the native window names the organisation and an `org_…` handle is not a
  // person.
  assert.equal(got.orgId, ORG_A);
  assert.equal(got.confirmCode, undefined);
  // IST-122 R: when the pairing started, so the app can refuse a replayed link.
  assert.ok(Date.now() - Date.parse(got.createdAt) < 60_000, got.createdAt);
});

test("enrolment still needs a signed-in human, so the stub is refusing what it should", async () => {
  const res = await call("POST", "/devices/enroll", {
    browserPublicKey: keypair().jwk,
    browserKeyId: `brw_${crypto.randomBytes(16).toString("base64url")}`,
  });
  assert.equal(res.status, 401);
});

test("an expired, a consumed and an unknown ticket propose nothing and mint nothing", async () => {
  const before = fakeUserRepo._tokens.size;

  const expired = await startEnrolment();
  fakeDeviceRepo._pairings.get(expired.pairingId).expiresAt = new Date(Date.now() - 1000).toISOString();
  const onExpired = await propose(expired, keypair());
  assert.equal(onExpired.status, 410);
  assert.equal(onExpired.json.error.code, "PAIRING_EXPIRED");

  const spent = await startEnrolment();
  const spentProposal = await propose(spent, keypair());
  assert.equal((await finalize(spent, spentProposal.json.data.deviceKeyId)).status, 200);
  const again = await propose(spent, keypair());
  assert.equal(again.status, 409);
  assert.equal(again.json.error.code, "PAIRING_CONSUMED");
  const finalizedTwice = await finalize(spent, spentProposal.json.data.deviceKeyId);
  assert.equal(finalizedTwice.status, 409);

  const unknown = await call(
    "POST",
    `/devices/pairings/pair_${crypto.randomBytes(16).toString("base64url")}/proposals`,
    proposalBody(keypair(), spent),
  );
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error.code, "PAIRING_NOT_FOUND");

  // No token at all: the one finalisation that succeeded was never collected, and since RLY-4-12
  // (N2) minting happens at the collection. The device it made is on the owner's list with no
  // credential, which is the state the app re-pairs out of.
  assert.equal(fakeUserRepo._tokens.size, before);
});

test("a signature made for another ticket proposes nothing", async () => {
  // The honest shape of the negative case. The old test swapped `devicePublicKey` under a valid
  // signature, which nobody would do — a caller with a key of their own signs consistently with it.
  // What must not verify is a signature lifted from *another pairing*: the payload binds the ticket,
  // so a captured approval cannot be replayed onto a different one.
  const before = fakeUserRepo._tokens.size;
  const target = await startEnrolment();
  const elsewhere = await startEnrolment();
  const device = keypair();

  const res = await call(
    "POST",
    `/devices/pairings/${target.pairingId}/proposals`,
    proposalBody(device, target, "Alice MacBook", { signedPairingId: elsewhere.pairingId }),
  );
  assert.equal(res.status, 400);
  assert.equal(res.json.error.code, "ENROLL_SIGNATURE_INVALID");
  assert.equal((await fakeDeviceRepo.findPairing(target.pairingId)).proposals.length, 0);
  assert.equal(fakeUserRepo._tokens.size, before);
});

test("one ticket holds a bounded number of proposals", async () => {
  const pairing = await startEnrolment();
  for (let i = 0; i < svc.MAX_PROPOSALS; i += 1) {
    assert.equal((await propose(pairing, keypair())).status, 202);
  }
  const overflow = await propose(pairing, keypair());
  assert.equal(overflow.status, 429);
  assert.equal(overflow.json.error.code, "RELAY_PROPOSAL_LIMIT");

  // A proposer that retries is not a sixth: its own entry is replaced.
  const again = keypair();
  const first = await propose(pairing, again);
  assert.equal(first.status, 429, "the list is full, so even a fresh key is refused");
  const list = (await fakeDeviceRepo.findPairing(pairing.pairingId)).proposals;
  assert.equal(list.length, svc.MAX_PROPOSALS);
});

test("the owning browser reads the proposals, and nobody else does", async () => {
  const pairing = await startEnrolment();
  const device = keypair();
  const proposed = await propose(pairing, device);

  const mine = await call("GET", `/devices/pairings/${pairing.pairingId}/proposals`, undefined, SESSION);
  assert.equal(mine.status, 200, JSON.stringify(mine.json));
  assert.equal(mine.json.data.proposals.length, 1);
  const only = mine.json.data.proposals[0];
  assert.equal(only.deviceKeyId, proposed.json.data.deviceKeyId);
  assert.deepEqual(only.devicePublicKey, { kty: "EC", crv: "P-256", x: device.jwk.x, y: device.jwk.y });
  assert.equal(only.loopbackPort, 27411);
  // No SAS from the server: the browser derives it from this key and its own, which is the whole of
  // RLY-4-4's condition C3. A code the server could hand out is a code the server could choose.
  assert.equal(only.sasCode, undefined);
  assert.equal(only.confirmCode, undefined);
  // And not the signature either — it is verified here, twice, and is nothing for a screen to read.
  assert.equal(only.deviceSignature, undefined);

  const anonymous = await call("GET", `/devices/pairings/${pairing.pairingId}/proposals`);
  assert.equal(anonymous.status, 401);

  CURRENT.userId = USER_B;
  try {
    const stranger = await call("GET", `/devices/pairings/${pairing.pairingId}/proposals`, undefined, SESSION);
    assert.equal(stranger.status, 404);
  } finally {
    CURRENT.userId = USER_A;
  }
});

test("with the relay disabled none of the pairing routes exists", async () => {
  const pairing = await startEnrolment();
  process.env.RELAY_AGENT_ENABLED = "false";
  try {
    for (const [method, url, body] of [
      ["GET", `/devices/pairings/${pairing.pairingId}`, undefined],
      ["POST", `/devices/pairings/${pairing.pairingId}/proposals`, proposalBody(keypair(), pairing)],
      ["GET", `/devices/pairings/${pairing.pairingId}/result`, undefined],
    ]) {
      const res = await call(method, url, body, { authorization: "Relay-Pairing dk_x.1.sig" });
      assert.equal(res.status, 404, `${method} ${url}`);
      assert.equal(res.json.error.code, "RELAY_DISABLED");
    }

    const finalized = await finalize(pairing, "dk_whatever");
    assert.equal(finalized.status, 404);
    assert.equal(finalized.json.error.code, "RELAY_DISABLED");

    const list = await call("GET", "/devices", undefined, SESSION);
    assert.equal(list.status, 404);
    assert.equal(list.json.error.code, "RELAY_DISABLED");
  } finally {
    process.env.RELAY_AGENT_ENABLED = "true";
  }
});

// ── 2. the credential ──────────────────────────────────────────────────────────────────────────

test("the collected token carries exactly the three agent scopes and no more", async () => {
  const { device, agentToken } = await pairOneComputer(keypair());

  assert.ok(agentToken.startsWith("itk_"), agentToken);
  const record = tokenRecordFor(agentToken);
  assert.deepEqual([...record.scopes].sort(), ["comments:write", "issues:read", "issues:write"]);
  assert.deepEqual(svc.AGENT_TOKEN_SCOPES, ["issues:read", "issues:write", "comments:write"]);
  assert.equal(record.userId, USER_A);
  // Named after the computer, so the owner can find it on 프로필 → API 토큰.
  assert.ok(record.name.startsWith(svc.AGENT_TOKEN_NAME_PREFIX), record.name);
  assert.ok(record.name.includes("Alice MacBook"), record.name);
  // Bound to the device it was issued with — this is what `DELETE /devices/:id` looks it up by.
  assert.equal(record.relayDeviceId, device.deviceId);
  assert.equal(record.relayDeploymentOrigin, ORIGIN);
});

test("deleting the device destroys its token", async () => {
  const { device, agentToken } = await pairOneComputer(keypair());
  assert.ok(tokenRecordFor(agentToken));

  const del = await call("DELETE", `/devices/${device.deviceId}`, undefined, SESSION);
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.equal(del.json.data.tokensRevoked, 1);

  // Gone from the store, so the next request presenting it is a 401 — `verifyApiToken` looks the
  // record up by id and answers null when there is none.
  assert.equal(tokenRecordFor(agentToken), undefined);
  const authService = require("../src/services/authService");
  assert.equal(await authService.verifyApiToken(agentToken), null);
});

test("re-pairing the same computer replaces its device and its token", async () => {
  const device = keypair();
  const one = await pairOneComputer(device);
  const two = await pairOneComputer(device);
  assert.notEqual(two.device.deviceId, one.device.deviceId);

  assert.equal(tokenRecordFor(one.agentToken), undefined);
  assert.ok(tokenRecordFor(two.agentToken));
  assert.ok(fakeDeviceRepo._devices.get(one.device.deviceId).revokedAt);
  assert.equal(fakeDeviceRepo._devices.get(two.device.deviceId).revokedAt, null);
});

test("re-pairing the same computer keeps the browsers its earlier registration approved", async () => {
  // IST-122 R. A second browser pairing the computer replaces the account's device; the first browser
  // is still approved by the app, so the relay must keep it on the device's list — otherwise its
  // relayed commands and key envelopes are refused as BROWSER_NOT_APPROVED.
  const device = keypair();
  const one = await pairOneComputer(device);
  const two = await pairOneComputer(device);
  const listed = fakeDeviceRepo._devices.get(two.device.deviceId).browsers.map(b => b.browserKeyId);
  assert.deepEqual(listed, [two.pairing.browserKeyId, one.pairing.browserKeyId]);

  // Another person's registration of the same computer carries nothing over.
  CURRENT.userId = USER_B;
  try {
    const bob = await pairOneComputer(device, "Bob MacBook");
    assert.deepEqual(fakeDeviceRepo._devices.get(bob.device.deviceId).browsers.map(b => b.browserKeyId), [bob.pairing.browserKeyId]);
  } finally {
    CURRENT.userId = USER_A;
  }
});

test("another account pairing the same computer keeps both connections", async () => {
  // IST-75. The app keeps one registration per (deployment, account), so Bob pairing the computer
  // Alice already connected is a second connection beside hers — not a replacement of it.
  const device = keypair();
  const alice = await pairOneComputer(device);

  CURRENT.userId = USER_B;
  let bob;
  try {
    bob = await pairOneComputer(device, "Bob MacBook");
  } finally {
    CURRENT.userId = USER_A;
  }

  assert.equal(fakeDeviceRepo._devices.get(alice.device.deviceId).revokedAt, null, "alice's device stays");
  assert.ok(tokenRecordFor(alice.agentToken), "alice's token stays");
  assert.ok(tokenRecordFor(bob.agentToken), "bob's is live too");

  // Alice pairing the same machine again replaces only her own registration.
  const again = await pairOneComputer(device);
  assert.ok(fakeDeviceRepo._devices.get(alice.device.deviceId).revokedAt);
  assert.equal(tokenRecordFor(alice.agentToken), undefined);
  assert.ok(tokenRecordFor(again.agentToken));
  assert.equal(fakeDeviceRepo._devices.get(bob.device.deviceId).revokedAt, null);
  assert.ok(tokenRecordFor(bob.agentToken));
});

test("re-pairing the same computer under another org replaces the owner's earlier registration", async () => {
  // IST-75. The supersede search used to run inside the new org only, so pairing again under a
  // second org left the first org's device row and its unexpiring token live.
  const ORG_B = "org_b";
  const owner = fakeUserRepo._users.get(USER_A);
  const memberships = owner.memberships;
  owner.memberships = [...memberships, { orgId: ORG_B }];
  const device = keypair();
  try {
    const first = await pairOneComputer(device);
    CURRENT.orgId = ORG_B;
    let second;
    try {
      second = await pairOneComputer(device);
    } finally {
      CURRENT.orgId = ORG_A;
    }
    assert.ok(fakeDeviceRepo._devices.get(first.device.deviceId).revokedAt, "the org A device is revoked");
    assert.equal(tokenRecordFor(first.agentToken), undefined, "and its token destroyed");
    assert.equal(fakeDeviceRepo._devices.get(second.device.deviceId).revokedAt, null);
    assert.ok(tokenRecordFor(second.agentToken));
  } finally {
    owner.memberships = memberships;
  }
});

test("a token left behind by an unfinished revocation is swept by the next one", async () => {
  // A device row revoked while its token survived — a delete that failed, or a token list that
  // stopped at the first Scan page. Nothing on any screen names it any more.
  const orphan = await pairOneComputer(keypair(), "Old MacBook");
  await fakeDeviceRepo.revokeDevice(ORG_A, orphan.device.deviceId);
  assert.ok(tokenRecordFor(orphan.agentToken), "the leftover exists");

  const live = await pairOneComputer(keypair(), "Alice Desktop");
  const gone = await pairOneComputer(keypair(), "Alice Laptop");
  const del = await call("DELETE", `/devices/${gone.device.deviceId}`, undefined, SESSION);
  assert.equal(del.status, 200, JSON.stringify(del.json));

  assert.equal(tokenRecordFor(orphan.agentToken), undefined, "the leftover is swept");
  assert.equal(tokenRecordFor(gone.agentToken), undefined);
  assert.ok(tokenRecordFor(live.agentToken), "a live device keeps its token");
});

test("a second computer keeps its own token when another one pairs", async () => {
  const laptop = await pairOneComputer(keypair(), "Alice MacBook");
  const desktop = await pairOneComputer(keypair(), "Alice Desktop");

  // Matched on the device key, not on the deployment: one person may have two computers connected
  // and the second pairing must not take the first one's tools away.
  assert.ok(tokenRecordFor(laptop.agentToken));
  assert.ok(tokenRecordFor(desktop.agentToken));
});

test("a withdrawn owner cannot be handed a credential by a ticket issued before they left", async () => {
  // D9. `assertOwnerStillEntitled` was on the lease only, so a five-minute ticket outlived a
  // withdrawal and the approval still minted an unexpiring token.
  const pairing = await startEnrolment();
  const proposed = await propose(pairing, keypair());
  const owner = fakeUserRepo._users.get(USER_A);
  const memberships = owner.memberships;
  const tokensBefore = fakeUserRepo._tokens.size;
  owner.memberships = [];
  try {
    const res = await finalize(pairing, proposed.json.data.deviceKeyId);
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "ORG_ACCESS_LOST");
  } finally {
    owner.memberships = memberships;
  }
  assert.equal(fakeUserRepo._tokens.size, tokensBefore);
  // A refusal does not burn the ticket, so a restored member finishes the pairing they started.
  assert.equal((await finalize(pairing, proposed.json.data.deviceKeyId)).status, 200);
});

test("enrolling and revoking a device each leave an audit line", async () => {
  // D8. This product records a CRM reveal; a path that registers a computer and mints an unexpiring
  // organisation-scoped credential records one too, or "when was this enrolled, and by whom" has
  // nowhere to be asked.
  auditLog.length = 0;
  const { device } = await pairOneComputer(keypair(), "Audited MacBook");
  await new Promise((resolve) => setImmediate(resolve));

  const enrolled = auditLog.find((e) => e.eventType === "relay.device_enrolled");
  assert.ok(enrolled, JSON.stringify(auditLog.map((e) => e.eventType)));
  assert.equal(enrolled.userId, USER_A);
  assert.equal(enrolled.orgId, ORG_A);
  assert.equal(enrolled.meta.deviceId, device.deviceId);
  assert.equal(enrolled.meta.deviceName, "Audited MacBook");

  await call("DELETE", `/devices/${device.deviceId}`, undefined, SESSION);
  await new Promise((resolve) => setImmediate(resolve));
  const revoked = auditLog.find((e) => e.eventType === "relay.device_revoked" && e.meta.deviceId === device.deviceId);
  assert.ok(revoked, JSON.stringify(auditLog.map((e) => e.eventType)));
  assert.equal(revoked.meta.by, "owner");
  assert.equal(revoked.meta.tokensRevoked, 1);
});

test("the agent token can mint no further credential and cannot reach the device surface", () => {
  // Both of these are `scopePolicy`'s, and both apply to this token exactly as to any other: the
  // rule that makes revoking a token mean something is not weakened by handing one to the relay.
  assert.equal(requiredScopesFor("POST", "/api/auth/me/tokens"), DENY);
  assert.equal(requiredScopesFor("GET", "/api/auth/me/tokens"), DENY);
  assert.equal(requiredScopesFor("GET", "/api/agent/devices"), DENY);
  assert.equal(requiredScopesFor("DELETE", "/api/agent/devices/dev_x"), DENY);
  // What it *can* do is the three scopes it carries, and `DELETE /api/auth/me/tokens/self` — the
  // one path open to every token, because a token that cannot revoke itself is the problem.
  assert.deepEqual(requiredScopesFor("POST", "/api/manage/issues"), ["issues:write"]);
  assert.notEqual(requiredScopesFor("DELETE", "/api/auth/me/tokens/self"), DENY);
});

test("a token presented at a pairing-time route is ignored rather than refused", async () => {
  // D6. `scopePolicy` used to claim these routes "still refuse anyone who presents a token there".
  // They sit above `authMiddleware`, so `enforceTokenScopePolicy` never runs and the header is not
  // read at all. Not an escalation — the caller already holds the pairing id, which is what the
  // route is answered by — but the comment said something untrue, so this pins what is true.
  const pairing = await startEnrolment();
  const res = await call("GET", `/devices/pairings/${pairing.pairingId}`, undefined, {
    authorization: "Bearer itk_not_a_real_token",
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.data.pairingId, pairing.pairingId);
});

// ── The app reporting a human approved on that machine (RLY-5-23) ─────────────────────────────
//
// Both screens show the same code from the moment the proposal is filed, so the person compares
// them once. This is how the browser learns which side they said yes on, and it has to be worth no
// more than that: a timestamp, written only by the proposal's own key.

/** `POST …/confirm` with the same credential shape the result poll uses, signed for *this* call. */
async function confirmProposal(pairing, device, { tsMs = Date.now(), signAs = device } = {}) {
  const deviceKeyId = svc.deviceKeyIdFor(device.jwk);
  const path = `/api/agent/devices/pairings/${pairing.pairingId}/confirm`;
  const signature = crypto
    .sign("sha256", svc.pairingPollPayload({
      deploymentOrigin: ORIGIN,
      pairingId: pairing.pairingId,
      deviceKeyId,
      tsMs,
      method: "POST",
      path,
    }), { key: signAs.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
  return call("POST", `/devices/pairings/${pairing.pairingId}/confirm`, undefined, {
    authorization: `Relay-Pairing ${deviceKeyId}.${tsMs}.${signature}`,
  });
}

test("the app's confirmation is visible to the browser and creates nothing", async () => {
  const device = keypair();
  const pairing = await startEnrolment("Alice MacBook");
  const proposed = await propose(pairing, device, "Alice MacBook");
  assert.equal(proposed.status, 202);

  const before = await call("GET", `/devices/pairings/${pairing.pairingId}/proposals`, undefined, SESSION);
  assert.equal(before.json.data.proposals[0].confirmedAt, null, "nobody has said yes yet");
  const devicesBefore = (await svc.listDevices({ orgId: ORG_A, userId: USER_A })).length;

  const confirmed = await confirmProposal(pairing, device);
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));

  const after = await call("GET", `/devices/pairings/${pairing.pairingId}/proposals`, undefined, SESSION);
  assert.ok(after.json.data.proposals[0].confirmedAt, "the browser can see it");
  // A timestamp and nothing else: creating anything is still `finalize`'s alone.
  assert.equal(
    (await svc.listDevices({ orgId: ORG_A, userId: USER_A })).length,
    devicesBefore,
    "confirming registered nothing"
  );
});

test("only the key that made the proposal may confirm it", async () => {
  const device = keypair();
  const stranger = keypair();
  const pairing = await startEnrolment("Alice MacBook");
  await propose(pairing, device, "Alice MacBook");

  // The stranger names the honest proposal's key id but cannot sign for it.
  const forged = await confirmProposal(pairing, device, { signAs: stranger });

  assert.equal(forged.status, 401, JSON.stringify(forged.json));
  const after = await call("GET", `/devices/pairings/${pairing.pairingId}/proposals`, undefined, SESSION);
  assert.equal(after.json.data.proposals[0].confirmedAt, null, "still nobody has said yes");
});

// IST-62 — the app replacing an agent token the server stopped accepting.
function reissue(deviceId, privateKey, { tsMs = Date.now() } = {}) {
  const body = "{}";
  const path = `/api/agent/devices/${deviceId}/agent-token`;
  const sig = crypto
    .sign("sha256", svc.deviceAuthPayload({ deploymentOrigin: ORIGIN, deviceId, tsMs, method: "POST", path, body }),
      { key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return call("POST", `/devices/${deviceId}/agent-token`, {}, {
    authorization: `Relay-Device ${deviceId}.${tsMs}.${sig}`,
    "x-org-id": ORG_A,
  });
}

test("a device whose token was deleted gets a new one by signing for it", async () => {
  const key = keypair();
  const { device, agentToken } = await pairOneComputer(key);
  // What the token screen does.
  const authService = require("../src/services/authService");
  await authService.deleteApiToken(USER_A, tokenRecordFor(agentToken).tokenId);
  assert.equal(await authService.verifyApiToken(agentToken), null);

  const res = await reissue(device.deviceId, key.privateKey);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const fresh = res.json.data.agentToken;
  assert.ok(fresh.startsWith("itk_") && fresh !== agentToken);
  const record = tokenRecordFor(fresh);
  assert.equal(record.relayDeviceId, device.deviceId);
  assert.deepEqual([...record.scopes].sort(), ["comments:write", "issues:read", "issues:write"]);
  assert.ok(auditLog.some(e => e.eventType === "relay.agent_token_reissued"));

  // Asking again replaces it rather than accumulating: one device, one token.
  const again = await reissue(device.deviceId, key.privateKey);
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(tokenRecordFor(fresh), undefined);
  assert.ok(tokenRecordFor(again.json.data.agentToken));
});

test("a revoked device, a stranger's key or a browser session gets no agent token", async () => {
  const key = keypair();
  const { device } = await pairOneComputer(key);

  const forged = await reissue(device.deviceId, keypair().privateKey);
  assert.equal(forged.status, 401, JSON.stringify(forged.json));

  const browser = await call("POST", `/devices/${device.deviceId}/agent-token`, {}, { ...SESSION, "x-org-id": ORG_A });
  assert.notEqual(browser.status, 200, JSON.stringify(browser.json));

  const del = await call("DELETE", `/devices/${device.deviceId}`, undefined, SESSION);
  assert.equal(del.status, 200, JSON.stringify(del.json));
  const revoked = await reissue(device.deviceId, key.privateKey);
  assert.equal(revoked.status, 410, JSON.stringify(revoked.json));
});

// IST-122 R — the app revoking one of the browsers it approved for its registration.
function revokeBrowser(deviceId, browserKeyId, privateKey, { tsMs = Date.now() } = {}) {
  const body = "{}";
  const path = `/api/agent/devices/${deviceId}/browsers/${browserKeyId}/revoke`;
  const sig = crypto
    .sign("sha256", svc.deviceAuthPayload({ deploymentOrigin: ORIGIN, deviceId, tsMs, method: "POST", path, body }),
      { key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return call("POST", `/devices/${deviceId}/browsers/${browserKeyId}/revoke`, {}, {
    authorization: `Relay-Device ${deviceId}.${tsMs}.${sig}`,
    "x-org-id": ORG_A,
  });
}

test("a browser the app revoked is not carried over by the next pairing of the same computer", async () => {
  const device = keypair();
  const one = await pairOneComputer(device);
  const two = await pairOneComputer(device);
  const revoked = await revokeBrowser(two.device.deviceId, one.pairing.browserKeyId, device.privateKey);
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  assert.ok(revoked.json.data.revokedAt);
  const kept = fakeDeviceRepo._devices.get(two.device.deviceId).browsers.find(b => b.browserKeyId === one.pairing.browserKeyId);
  assert.ok(kept.revokedAt, "kept on the list, revoked");
  // Idempotent.
  const again = await revokeBrowser(two.device.deviceId, one.pairing.browserKeyId, device.privateKey);
  assert.equal(again.json.data.revokedAt, revoked.json.data.revokedAt);
  assert.ok(auditLog.some(e => e.eventType === "relay.browser_revoked"));

  const three = await pairOneComputer(device);
  const listed = fakeDeviceRepo._devices.get(three.device.deviceId).browsers.map(b => b.browserKeyId);
  assert.deepEqual(listed, [three.pairing.browserKeyId, two.pairing.browserKeyId]);
});

test("two browser revokes racing on one device both land: the list write is conditional", async () => {
  const device = keypair();
  const one = await pairOneComputer(device);
  const two = await pairOneComputer(device);
  const deviceId = two.device.deviceId;
  // Both calls start from the same read of the device, as two requests in flight would.
  const stale = await fakeDeviceRepo.getDevice(ORG_A, deviceId);
  assert.equal(stale.browsers.length, 2);
  const [a, b] = await Promise.all([
    svc.revokeBrowserSelf({ orgId: ORG_A, device: stale, browserKeyId: one.pairing.browserKeyId }),
    svc.revokeBrowserSelf({ orgId: ORG_A, device: stale, browserKeyId: two.pairing.browserKeyId }),
  ]);
  assert.ok(a.revokedAt && b.revokedAt);
  const stored = fakeDeviceRepo._devices.get(deviceId).browsers;
  assert.ok(stored.every(x => x.revokedAt), JSON.stringify(stored));

  // A write against a list that has moved on is refused, and the repo says so.
  const moved = await fakeDeviceRepo.setDeviceBrowsers(ORG_A, deviceId, [], { expected: stale.browsers });
  assert.equal(moved, null);
  assert.equal(fakeDeviceRepo._devices.get(deviceId).browsers.length, 2);
});

test("a browser revoke is the device's own, for a browser it approved", async () => {
  const device = keypair();
  const { device: registered, pairing } = await pairOneComputer(device);
  const unknown = await revokeBrowser(registered.deviceId, `brw_${crypto.randomBytes(16).toString("base64url")}`, device.privateKey);
  assert.equal(unknown.status, 404, JSON.stringify(unknown.json));
  assert.equal(unknown.json.error.code, "BROWSER_NOT_FOUND");
  // Signed by another key: refused before anything is read.
  const stranger = keypair();
  const forged = await revokeBrowser(registered.deviceId, pairing.browserKeyId, stranger.privateKey);
  assert.equal(forged.status, 401, JSON.stringify(forged.json));
  assert.ok(!fakeDeviceRepo._devices.get(registered.deviceId).browsers[0].revokedAt);
});
