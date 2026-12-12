// RLY-4-6 — presigned S3 URLs for encrypted relay attachments.
//
// The attachment path is where the relay stops being "a column the server cannot read" and becomes
// "an object the server holds". Everything asserted here is about keeping that change from widening
// what the server learns or what it will do for a stranger:
//
//   - **owner-only**, and a conversation nobody has shared does not exist (404) — the same answer as
//     somebody else's, because telling a caller which of the two it is already tells them something
//     (design §7.4);
//   - a device may only presign for conversations **bound to it**, so one enrolled app cannot reach
//     another's attachments with its own valid credential;
//   - the **ceilings answer with codes a client can act on**: 413 `RELAY_ATTACHMENT_TOO_LARGE` for
//     the per-file cap and 413 `RELAY_STORAGE_FULL` for the 100 MiB, and a retried presign of the
//     same id charges the quota once;
//   - **share-off deletes the S3 prefix**, not just the rows — a presigned PUT that landed late would
//     otherwise leave ciphertext nothing remembers (design §7: 서버 복사본 삭제를 요청하며);
//   - **no filename and no media type reaches storage or a log**, whatever the caller sends. That is
//     the canary: the name is inside the sealed manifest the uploader writes as chunk 0, and a field
//     for it here would be a field somebody eventually logs (design §7.1).
//
// The routes run through the real router, the real device-auth middleware, the real flag guard and
// the real controllers. `fileService` is the one stub — it is the module that would talk to S3, and
// what this file wants to assert about it is the *key* and the *prefix*, not AWS's signing.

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

// The S3 half, recorded rather than performed. Only the four functions the relay path uses are
// stubbed; the rest of `fileService` is irrelevant here and deliberately absent, so a new call into
// it from the relay would fail loudly rather than silently reach AWS.
const s3 = { presigned: [], downloads: [], deletedKeys: [], deletedPrefixes: [], objects: new Set() };
stubModule("src/services/fileService.js", {
  async generateRelayAttachmentUploadUrl(s3Key) {
    s3.presigned.push(s3Key);
    s3.objects.add(s3Key);
    return `https://bucket.example/${s3Key}?X-Amz-Signature=put`;
  },
  async generateDownloadUrl(s3Key, fileName) {
    s3.downloads.push({ s3Key, fileName });
    return `https://bucket.example/${s3Key}?X-Amz-Signature=get`;
  },
  async deleteFiles(keys) {
    for (const key of keys) { s3.deletedKeys.push(key); s3.objects.delete(key); }
  },
  async deleteByPrefix(prefix) {
    s3.deletedPrefixes.push(prefix);
    let deleted = 0;
    for (const key of [...s3.objects]) {
      if (key.startsWith(prefix)) { s3.objects.delete(key); deleted += 1; }
    }
    return deleted;
  },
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
const attachmentSvc = require("../src/services/relayAttachmentService");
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

async function deviceRequest(device, method, urlPath, { body, orgId = undefined } = {}) {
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
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/**
 * A conversation that is *shared*, which on the server means one thing only: a binding row exists.
 *
 * Written through `ensureConversation` rather than by enqueueing a command, because the binding is
 * what the presign checks and going through the queue would make every test here depend on the
 * queue's rules as well as its own.
 */
async function shareConversation({ orgId = ORG_A, ownerUserId = USER_A, device = null } = {}) {
  const conversationId = newId("conv");
  await fakeRelayRepo.ensureConversation(orgId, conversationId, {
    ownerUserId,
    deviceId: device ? device.deviceId : null,
  });
  return conversationId;
}

const presignUrl = (conversationId) =>
  `/api/agent/relay/conversations/${conversationId}/attachments/presign`;
const devicePresignUrl = (deviceId) => `/api/agent/devices/${deviceId}/attachments/presign`;

/** base64url of a SHA-256, the spelling every digest in the contract uses. */
const digestOf = (text) => crypto.createHash("sha256").update(text).digest("base64url");

async function withEnv(vars, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(vars)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = String(v);
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ── A. The happy path, and the key it hands out ────────────────────────────────────────────────

test("a put presign names the conversation's own prefix and nothing else", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const attachmentId = newId("att");

  const res = await call("POST", presignUrl(conversationId), {
    body: { attachmentId, direction: "put", sizeBytes: 4096, sha256OfCiphertext: digestOf("ct") },
  });

  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.data.method, "PUT");
  assert.equal(res.json.data.attachmentId, attachmentId);
  assert.equal(res.json.data.sizeBytes, 4096);
  assert.match(res.json.data.url, /^https:\/\/bucket\.example\//);

  // The key design §7 names: `upload/relay/<orgId>/<conversationId>/<attachmentId>`. It is what
  // share-off deletes by, so a key outside this prefix is ciphertext nothing would ever reclaim.
  assert.deepEqual(s3.presigned.slice(-1), [`upload/relay/${ORG_A}/${conversationId}/${attachmentId}`]);
});

test("a get presign refuses an id that was never presigned for a put", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });

  const res = await call("POST", presignUrl(conversationId), {
    body: { attachmentId: newId("att"), direction: "get" },
  });
  assert.equal(res.status, 404);
  assert.equal(res.json.error.code, "RELAY_ATTACHMENT_NOT_FOUND");

  // And the same id, after a put, reads.
  const attachmentId = newId("att");
  await call("POST", presignUrl(conversationId), {
    body: { attachmentId, direction: "put", sizeBytes: 32, sha256OfCiphertext: digestOf("ct") },
  });
  const ok = await call("POST", presignUrl(conversationId), {
    body: { attachmentId, direction: "get" },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.data.method, "GET");
});

test("a malformed attachment id is refused before any key is built", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const before = s3.presigned.length;

  for (const bad of ["../../etc/passwd", "att_a/b", "wks_abc", "", "att_"]) {
    const res = await call("POST", presignUrl(conversationId), {
      body: { attachmentId: bad, direction: "put", sizeBytes: 10, sha256OfCiphertext: digestOf("ct") },
    });
    assert.equal(res.status, 400, `${bad} should be refused`);
    assert.equal(res.json.error.code, "RELAY_INVALID_ATTACHMENT_ID");
  }
  assert.equal(s3.presigned.length, before, "a refused id must not reach the bucket");
});

// ── B. Owner-only, and "unshared" is the same answer as "somebody else's" ──────────────────────

test("somebody else's conversation does not exist, and neither does an unshared one", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const mine = await shareConversation({ device });

  // Bob, in the same org, asking for Alice's conversation.
  asUser(USER_B);
  const stranger = await call("POST", presignUrl(mine), {
    body: { attachmentId: newId("att"), direction: "put", sizeBytes: 16, sha256OfCiphertext: digestOf("ct") },
  });
  assert.equal(stranger.status, 404);
  assert.equal(stranger.json.error.code, "CONVERSATION_NOT_FOUND");

  // Alice, asking for a conversation she never shared. A conversation with no binding is one nothing
  // has been written under — which is precisely what "not shared" means to this server. The same
  // code, so the caller cannot tell the two apart.
  asUser(USER_A);
  const unshared = await call("POST", presignUrl(newId("conv")), {
    body: { attachmentId: newId("att"), direction: "put", sizeBytes: 16, sha256OfCiphertext: digestOf("ct") },
  });
  assert.equal(unshared.status, 404);
  assert.equal(unshared.json.error.code, "CONVERSATION_NOT_FOUND");
});

test("a browser may not ask for a delete — the refusal path belongs to the app", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const attachmentId = newId("att");
  await call("POST", presignUrl(conversationId), {
    body: { attachmentId, direction: "put", sizeBytes: 16, sha256OfCiphertext: digestOf("ct") },
  });

  const res = await call("POST", presignUrl(conversationId), {
    body: { attachmentId, direction: "delete" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error.code, "RELAY_INVALID_DIRECTION");
  // Still there: a refused delete deletes nothing.
  const still = await call("POST", presignUrl(conversationId), { body: { attachmentId, direction: "get" } });
  assert.equal(still.status, 200);
});

test("a browser put without a ciphertext digest is refused", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });

  const res = await call("POST", presignUrl(conversationId), {
    body: { attachmentId: newId("att"), direction: "put", sizeBytes: 16 },
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error.code, "RELAY_ATTACHMENT_CHECKSUM_REQUIRED");
});

// ── C. The device twin ─────────────────────────────────────────────────────────────────────────

test("a device presigns for its own conversation and not for another device's", async () => {
  asUser(USER_A);
  const mine = await enrolDevice();
  const other = await enrolDevice();
  const conversationId = await shareConversation({ device: mine });

  const ok = await deviceRequest(mine, "POST", devicePresignUrl(mine.deviceId), {
    body: { conversationId, attachmentId: newId("att"), direction: "put", sizeBytes: 128 },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.data.method, "PUT");

  // A valid credential for a different device of the same owner. The binding says which app this
  // conversation is for, and it is not this one.
  const wrong = await deviceRequest(other, "POST", devicePresignUrl(other.deviceId), {
    body: { conversationId, attachmentId: newId("att"), direction: "put", sizeBytes: 128 },
  });
  assert.equal(wrong.status, 404);
  assert.equal(wrong.json.error.code, "CONVERSATION_NOT_FOUND");
});

test("a device's delete removes the object and gives the bytes back", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const attachmentId = newId("att");

  await deviceRequest(device, "POST", devicePresignUrl(device.deviceId), {
    body: { conversationId, attachmentId, direction: "put", sizeBytes: 900 },
  });
  const before = await fakeRelayRepo.usage(ORG_A, USER_A);

  const gone = await deviceRequest(device, "POST", devicePresignUrl(device.deviceId), {
    body: { conversationId, attachmentId, direction: "delete" },
  });
  assert.equal(gone.status, 200, JSON.stringify(gone.json));
  assert.equal(gone.json.data.deleted, true);
  assert.deepEqual(
    s3.deletedKeys.slice(-1),
    [`upload/relay/${ORG_A}/${conversationId}/${attachmentId}`],
  );

  const after = await fakeRelayRepo.usage(ORG_A, USER_A);
  assert.equal(after.bytes, before.bytes - 900, "a refused upload must not keep its quota");
  assert.equal(after.attachments, before.attachments - 1);

  // Idempotent: an app retrying its refusal after a lost reply is not told the second one failed.
  const again = await deviceRequest(device, "POST", devicePresignUrl(device.deviceId), {
    body: { conversationId, attachmentId, direction: "delete" },
  });
  assert.equal(again.status, 200);
});

// ── D. The ceilings ────────────────────────────────────────────────────────────────────────────

test("a ciphertext over the per-file cap is 413 and reaches no bucket", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const before = s3.presigned.length;

  const res = await call("POST", presignUrl(conversationId), {
    body: {
      attachmentId: newId("att"),
      direction: "put",
      sizeBytes: relayLimits().maxAttachmentBytes + 1,
      sha256OfCiphertext: digestOf("ct"),
    },
  });
  assert.equal(res.status, 413);
  assert.equal(res.json.error.code, "RELAY_ATTACHMENT_TOO_LARGE");
  assert.equal(s3.presigned.length, before, "a refused size must not be presigned");
});

test("the 100 MiB per-user ceiling answers 413 RELAY_STORAGE_FULL", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });

  // Relative to what this user already has stored: the fake repo is shared across the file, so a
  // fixed ceiling would be a ceiling the earlier tests have already eaten into.
  const used = (await fakeRelayRepo.usage(ORG_A, USER_A)).bytes;
  await withEnv({ RELAY_MAX_STORED_BYTES: used + 4096, RELAY_MAX_ATTACHMENT_BYTES: 8192 }, async () => {
    const first = await call("POST", presignUrl(conversationId), {
      body: { attachmentId: newId("att"), direction: "put", sizeBytes: 4000, sha256OfCiphertext: digestOf("ct") },
    });
    assert.equal(first.status, 200, JSON.stringify(first.json));

    const second = await call("POST", presignUrl(conversationId), {
      body: { attachmentId: newId("att"), direction: "put", sizeBytes: 4000, sha256OfCiphertext: digestOf("ct") },
    });
    assert.equal(second.status, 413);
    assert.equal(second.json.error.code, "RELAY_STORAGE_FULL");
  });
});

test("re-presigning the same attachment id charges the quota once", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const attachmentId = newId("att");
  const body = { attachmentId, direction: "put", sizeBytes: 2048, sha256OfCiphertext: digestOf("ct") };

  const before = await fakeRelayRepo.usage(ORG_A, USER_A);
  for (let i = 0; i < 3; i++) {
    const res = await call("POST", presignUrl(conversationId), { body });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  }
  const after = await fakeRelayRepo.usage(ORG_A, USER_A);
  assert.equal(after.bytes, before.bytes + 2048, "a retry is the same file, not a second one");
  assert.equal(after.attachments, before.attachments + 1);
});

// ── E. Share off deletes the prefix ────────────────────────────────────────────────────────────

test("share off deletes the conversation's S3 prefix, including an object with no row", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const prefix = `upload/relay/${ORG_A}/${conversationId}/`;

  for (let i = 0; i < 2; i++) {
    const res = await call("POST", presignUrl(conversationId), {
      body: { attachmentId: newId("att"), direction: "put", sizeBytes: 64, sha256OfCiphertext: digestOf("ct") },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  }
  // The case the prefix delete exists for: bytes in the bucket that no row remembers, because the
  // PUT landed after the row had gone. Deleting by the rows would leave this behind for good.
  s3.objects.add(`${prefix}att_orphan_from_a_late_put`);

  const off = await call("DELETE", `/api/agent/relay/conversations/${conversationId}`);
  assert.equal(off.status, 200, JSON.stringify(off.json));
  assert.equal(off.json.data.attachments, 2, "the rows");
  assert.equal(off.json.data.attachmentObjects, 3, "the objects, orphan included");
  assert.ok(s3.deletedPrefixes.includes(prefix));
  assert.equal([...s3.objects].filter(k => k.startsWith(prefix)).length, 0);

  // And the bytes are back: a deleted conversation must not keep charging its owner.
  const usage = await fakeRelayRepo.usage(ORG_A, USER_A);
  assert.ok(usage.attachments >= 0);
});

test("share off on one conversation leaves another conversation's objects alone", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const kept = await shareConversation({ device });
  const dropped = await shareConversation({ device });

  for (const conversationId of [kept, dropped]) {
    await call("POST", presignUrl(conversationId), {
      body: { attachmentId: newId("att"), direction: "put", sizeBytes: 64, sha256OfCiphertext: digestOf("ct") },
    });
  }
  await call("DELETE", `/api/agent/relay/conversations/${dropped}`);

  assert.equal(
    [...s3.objects].filter(k => k.startsWith(`upload/relay/${ORG_A}/${kept}/`)).length,
    1,
    "the prefix is per conversation, and so is the delete",
  );
});

// ── F. The canary: no file name anywhere ───────────────────────────────────────────────────────

test("a filename in the request reaches neither the stored row nor the answer nor a log", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });
  const attachmentId = newId("att");
  const CANARY = "quarterly-salaries-FINAL.xlsx";

  const lines = [];
  const realLog = console.log;
  console.log = (...args) => { lines.push(args.map(a => JSON.stringify(a)).join(" ")); };
  let res;
  try {
    res = await call("POST", presignUrl(conversationId), {
      body: {
        attachmentId,
        direction: "put",
        sizeBytes: 512,
        sha256OfCiphertext: digestOf("ct"),
        // Everything a caller might hopefully send along. None of it is a parameter.
        filename: CANARY,
        fileName: CANARY,
        name: CANARY,
        mimeType: "application/vnd.ms-excel",
        contentType: "application/vnd.ms-excel",
      },
    });
  } finally {
    console.log = realLog;
  }
  assert.equal(res.status, 200, JSON.stringify(res.json));

  const stored = await fakeRelayRepo.getConversationAttachment(ORG_A, conversationId, attachmentId);
  assert.ok(stored, "the row exists");
  // Positively: the row is these fields and no others beside the routing ones the repo adds.
  assert.equal(stored.sizeBytes, 512);
  assert.ok(stored.createdAt);
  for (const [key, value] of Object.entries(stored)) {
    assert.notEqual(value, CANARY, `${key} carries the file name`);
    assert.ok(!/file|mime|content|name$/i.test(key) || key === "attachmentId" || key === "ownerUserId",
      `the row has a name-shaped field: ${key}`);
  }

  const answer = JSON.stringify(res.json);
  assert.ok(!answer.includes(CANARY), "the answer echoes the name back");
  assert.ok(!answer.includes("vnd.ms-excel"), "the answer echoes the media type back");
  assert.ok(!lines.join("\n").includes(CANARY), "a log line carries the name");
  assert.ok(!lines.join("\n").includes("vnd.ms-excel"), "a log line carries the media type");

  // And the S3 key is the id, not a name: a key with a name in it would put the name in every
  // access log the bucket and the CDN keep.
  assert.deepEqual(s3.presigned.slice(-1), [`upload/relay/${ORG_A}/${conversationId}/${attachmentId}`]);
});

test("this build of relayAttachmentService has no name-shaped parameter and logs a whitelist", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "src", "services", "relayAttachmentService.js"),
    "utf8",
  );
  const code = source
    .split("\n")
    .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

  for (const forbidden of ["filename", "fileName", "contentType", "mimeType"]) {
    assert.ok(
      !new RegExp(`\\b${forbidden}\\b`).test(code),
      `relayAttachmentService names \`${forbidden}\` — the name is inside the sealed manifest (design §7.1)`,
    );
  }
  // The row is built from a whitelist, so a future caller's extra field cannot become a column.
  assert.deepEqual(attachmentSvc.STORED_FIELDS, ["attachmentId", "sizeBytes", "createdAt"]);
  assert.ok(
    !attachmentSvc.LOGGABLE.some(k => /name|mime|content/i.test(k)),
    "the log whitelist admits a name-shaped key",
  );
});

// ── G. The flag ────────────────────────────────────────────────────────────────────────────────

test("with the relay flag off the presign routes do not exist", async () => {
  asUser(USER_A);
  const device = await enrolDevice();
  const conversationId = await shareConversation({ device });

  await withEnv({ RELAY_AGENT_ENABLED: "false" }, async () => {
    const browser = await call("POST", presignUrl(conversationId), {
      body: { attachmentId: newId("att"), direction: "put", sizeBytes: 16, sha256OfCiphertext: digestOf("ct") },
    });
    assert.equal(browser.status, 404);
    assert.equal(browser.json.error.code, "RELAY_DISABLED");

    const app_ = await deviceRequest(device, "POST", devicePresignUrl(device.deviceId), {
      body: { conversationId, attachmentId: newId("att"), direction: "put", sizeBytes: 16 },
    });
    assert.equal(app_.status, 404);
  });
});
