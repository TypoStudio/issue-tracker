// RLY-3-7 — a relay app running a server-made job (design-browser-desktop-agent.md §7.3).
//
// A personal trigger is not a command the browser signed: the server decided it should run, and the
// app is being asked to start an agent on somebody's computer because of it. §7.3 answers that with
// a pre-approval — the app grants execution to one trigger id at one definition version, and a
// change to the definition has to be approved again. So the assertions that matter here are the
// refusals, and each is the moment a rule is enforced rather than described:
//
//   - a claim quoting a version that is no longer current is refused, and leaves nothing behind:
//     the job stays queued, the owner's lock stays free, no token is minted. An approval that has
//     gone stale must cost nothing, because the app will come back with a fresh one;
//   - the owner's one-at-a-time lock is the same lock however many devices are enrolled;
//   - a device belonging to somebody else reaches its own (empty) queue and nothing else.
//
// The whole request path is real — the router with its device dispatcher, the device-auth
// middleware, softOrgContext, the rate limiter, the scope guard, the controller, the trigger and
// job services. Only the repositories and the collaborators that would talk to DynamoDB, mail and
// chat are in memory. That is deliberate: the point of mounting the real /api/manage table is that
// "these three routes and no others admit a device signature" is a claim about the route table.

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

const ORIGIN = "https://issue.example-a.test";
const ORG = "org_a";
const OWNER = "u_alice";
const OTHER = "u_bob";
const PROJECT = "p_1";

// ── Stubs installed before the router is required ──────────────────────────────────────────────

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

// Nothing in this file authenticates as a person, so the human path is stubbed to a refusal: a
// route that quietly fell through to it would otherwise look like a pass.
let humanAuthCalls = 0;
stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  humanAuthCalls += 1;
  const e = new Error("no session");
  e.statusCode = 401;
  e.errorCode = "UNAUTHENTICATED";
  next(e);
});

const fakeDeviceRepo = require("./helpers/fakeDeviceRepo").create();
const fakeJobRepo = require("./helpers/fakeAgentJobRepo").create();

const triggerStore = new Map();
const fakeTriggerRepo = {
  async list() { return [...triggerStore.values()]; },
  async get(_orgId, id) { return triggerStore.get(id) || null; },
  async create(_orgId, trigger) { triggerStore.set(trigger.id, trigger); return { ...trigger }; },
  async update(_orgId, id, patch) {
    const next = { ...triggerStore.get(id), ...patch };
    triggerStore.set(id, next);
    return { ...next };
  },
  async delete(_orgId, id) { triggerStore.delete(id); },
  async listDeliveries() { return []; },
  async recordDelivery() {},
};

// The rate limiter counts against this; a real counter is another ticket's subject.
const fakeUserRepo = {
  async incrementRateCounter() { return 1; },
  async incrementMeterCounter() { return 1; },
};

require("../src/repositories").getRepos = () => ({
  agentJobRepo: fakeJobRepo,
  deviceRepo: fakeDeviceRepo,
  triggerRepo: fakeTriggerRepo,
  userRepo: fakeUserRepo,
});

// The queue's collaborators, as personalTriggers.test.js stubs them: reached by require(), so they
// are patched in place.
const ASSIGNED = {
  id: "i1", code: "FON-1", title: "제목", status: "in_progress", description: "본문",
  projectId: PROJECT, assigneeIds: [OWNER], reporterId: OWNER,
};
const mintedTokens = [];

const authService = require("../src/services/authService");
const issueSvc = require("../src/services/issueManagerService");
const notifySvc = require("../src/services/notificationService");
const chatSvc = require("../src/services/googleChatService");

authService.findUserById = async (id) => (id === OWNER
  ? { UserID: OWNER, userId: OWNER, approved: true, memberships: [{ orgId: ORG, userRole: "user", orgRole: "member", projectIds: [PROJECT] }] }
  : null);
authService.getAllUsers = async () => [{ userId: OWNER }];
authService.createAgentJobToken = async (_u, { jobId }) => {
  mintedTokens.push(jobId);
  return { token: `itk_tok_${jobId}`, info: { id: `tok_${jobId}` } };
};
authService.revokeApiTokenById = async () => {};
issueSvc.getIssue = async (_p, id) => (id === ASSIGNED.id ? ASSIGNED : null);
issueSvc.getProject = async () => ({ id: PROJECT, prefix: "FON" });
issueSvc.getIssuesByProject = async () => [ASSIGNED];
issueSvc.confidentialProjectIdSet = async () => new Set();
notifySvc.createOrgNotification = async () => null;
chatSvc.notifyPersonalCard = async () => null;

const issueManagerRoutes = require("../src/routes/issueManagerRoutes");
const errorHandler = require("../src/middleware/errorHandler");
const relaySvc = require("../src/services/relayDeviceService");
const triggerSvc = require("../src/services/triggerService");
const jobSvc = require("../src/services/agentJobService");

// ── Harness ────────────────────────────────────────────────────────────────────────────────────

const app = express();
// The same parser app.js installs: a device credential signs `sha256(body)`, so the raw bytes have
// to survive JSON parsing (결함 5).
app.use(express.json({ verify: require("../src/middleware/relayDeviceAuth").captureRawBody }));
app.use("/api/manage", issueManagerRoutes);
app.use(errorHandler);

let server;
let base;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

// `raw` sends bytes the caller already serialised, for the device-signed calls whose signature
// covers `sha256(body)` (결함 5).
async function call(method, urlPath, { body, raw, headers } = {}) {
  const payload = raw !== undefined ? raw : body ? JSON.stringify(body) : undefined;
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: { ...(payload !== undefined ? { "content-type": "application/json" } : {}), ...(headers || {}) },
    body: payload,
  });
  return { status: res.status, json: await res.json() };
}

// A device that is already enrolled. Enrolment itself is relayDevice.test.js's subject; what this
// file needs is the key pair the server will check a signature against.
function enrolDevice(ownerUserId) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const deviceId = `dev_${crypto.randomBytes(16).toString("base64url")}`;
  fakeDeviceRepo._devices.set(deviceId, {
    deviceId,
    ownerUserId,
    orgIds: [ORG],
    deploymentOrigin: ORIGIN,
    devicePublicKey: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
    deviceName: ownerUserId,
    protocolVersions: [1],
    browsers: [],
    loopbackPort: 27411,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    revokedAt: null,
  });
  return { deviceId, privateKey, ownerUserId };
}

// The signature covers the method, the path and — since DEVAUTH-v2 (결함 5) — the body, but not the
// query string, which is why the query has to name the device as well on the list route.
//
// `signBody` overrides what the signature is made over while leaving what is *sent* alone, which is
// the only way to express "a header captured from another request".
function signed(device, method, urlPath, body, { signBody } = {}) {
  const tsMs = Date.now();
  const payload = body === undefined ? "" : JSON.stringify(body);
  const signature = crypto
    .sign("sha256", relaySvc.deviceAuthPayload({
      deploymentOrigin: ORIGIN,
      deviceId: device.deviceId,
      tsMs,
      method,
      path: urlPath.split("?")[0],
      body: signBody === undefined ? payload : signBody,
    }), { key: device.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64");
  return call(method, urlPath, {
    raw: body === undefined ? undefined : payload,
    headers: {
      Authorization: `Relay-Device ${device.deviceId}.${tsMs}.${signature}`,
      "X-Org-Id": ORG,
    },
  });
}

let triggerSeq = 0;
async function createTrigger(over = {}) {
  triggerSeq += 1;
  const created = await triggerSvc.createMyTrigger(ORG, OWNER, {
    name: `작업 ${triggerSeq}`,
    projectIds: [PROJECT],
    events: ["issue.updated"],
    delivery: {
      kind: "agent",
      agent: { prompt: "Fix {{issue.code}}", runnerId: "claude", permissionMode: "acceptEdits", ...over },
    },
  });
  triggerSvc.invalidate();
  return triggerStore.get(created.id);
}

async function enqueueJob(trigger) {
  const res = await jobSvc.enqueue(ORG, trigger, "issue.updated", {
    type: "issue.updated",
    projectId: PROJECT,
    data: { issueId: ASSIGNED.id, issue: ASSIGNED, changes: { status: { from: "planned", to: "in_progress" } } },
  }, { userId: OWNER });
  assert.equal(res.status, "ok", `enqueue failed: ${res.reason}`);
  return res.jobId;
}

function reset() {
  fakeJobRepo._jobs.clear();
  fakeJobRepo._cooldowns.clear();
  triggerStore.clear();
  triggerSvc.invalidate();
  mintedTokens.length = 0;
}

// ── The approval (§7.3) ────────────────────────────────────────────────────────────────────────

test("a claim quoting a definition the owner has since edited is refused, and costs nothing", async () => {
  reset();
  const device = enrolDevice(OWNER);
  const trigger = await createTrigger();
  const jobId = await enqueueJob(trigger);
  const approved = trigger.definitionVersion;

  // The owner rewrites the prompt after the app was approved for the old one. The queued job still
  // carries the old text, which is exactly what nobody approved.
  await triggerSvc.updateMyTrigger(ORG, OWNER, trigger.id, {
    delivery: { kind: "agent", agent: { prompt: "Ship {{issue.code}}", runnerId: "claude", permissionMode: "bypassPermissions" } },
  });
  assert.notEqual(triggerStore.get(trigger.id).definitionVersion, approved);

  const res = await signed(device, "POST", `/api/manage/triggers/me/jobs/${jobId}/claim`, {
    claimedBy: device.deviceId,
    approvedDefinitionVersion: approved,
  });
  assert.equal(res.status, 409, JSON.stringify(res.json));
  assert.equal(res.json.error.code, "TRIGGER_APPROVAL_STALE");

  // Nothing taken: the app will come back with a fresh approval, and a refusal that claimed the
  // job or burned a token would make that retry worse than the first attempt.
  assert.equal(fakeJobRepo._jobs.get(jobId).status, "queued");
  assert.deepEqual(mintedTokens, []);
});

test("a claim quoting the current definition gets the prompt, the token and the lease", async () => {
  reset();
  const device = enrolDevice(OWNER);
  const trigger = await createTrigger();
  const jobId = await enqueueJob(trigger);

  const res = await signed(device, "POST", `/api/manage/triggers/me/jobs/${jobId}/claim`, {
    claimedBy: device.deviceId,
    approvedDefinitionVersion: trigger.definitionVersion,
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.match(res.json.data.job.prompt, /FON-1/);
  assert.equal(res.json.data.jobToken, `itk_tok_${jobId}`);
  assert.ok(res.json.data.leaseUntil > res.json.data.serverNow);
  assert.equal(fakeJobRepo._jobs.get(jobId).claimedBy, device.deviceId);
});

// RLY-4-1 결함 5. A claim is a device-signed request that carries a body, and that body names the
// definition version this computer approved. Before v2 the signature covered only the request line,
// so a header captured off an honest claim was good for sixty seconds of claims quoting anything.
test("a claim whose body was not the one signed for is refused", async () => {
  reset();
  const device = enrolDevice(OWNER);
  const trigger = await createTrigger();
  const jobId = await enqueueJob(trigger);

  const swapped = await signed(
    device,
    "POST",
    `/api/manage/triggers/me/jobs/${jobId}/claim`,
    { claimedBy: device.deviceId, approvedDefinitionVersion: "v_somethingelse" },
    // Signed for the honest body; sent with another one.
    { signBody: JSON.stringify({ claimedBy: device.deviceId, approvedDefinitionVersion: trigger.definitionVersion }) },
  );
  assert.equal(swapped.status, 401, JSON.stringify(swapped.json));
  assert.equal(swapped.json.error.code, "DEVICE_AUTH_INVALID");
  assert.equal(fakeJobRepo._jobs.get(jobId).status, "queued");
});

test("a claim that quotes no approval at all is refused before the queue is touched", async () => {
  reset();
  const device = enrolDevice(OWNER);
  const jobId = await enqueueJob(await createTrigger());

  const res = await signed(device, "POST", `/api/manage/triggers/me/jobs/${jobId}/claim`, {
    claimedBy: device.deviceId,
  });
  assert.equal(res.status, 400, JSON.stringify(res.json));
  assert.equal(res.json.error.code, "TRIGGER_APPROVAL_VERSION_REQUIRED");
  assert.equal(fakeJobRepo._jobs.get(jobId).status, "queued");
});

// ── Several at once, and whose queue this is ───────────────────────────────────────────────────

test("an owner's devices each take a different job at once, and never the same one", async () => {
  reset();
  const mac = enrolDevice(OWNER);
  const win = enrolDevice(OWNER);
  const first = await createTrigger();
  const second = await createTrigger();
  const jobA = await enqueueJob(first);
  const jobB = await enqueueJob(second);

  const taken = await signed(mac, "POST", `/api/manage/triggers/me/jobs/${jobA}/claim`, {
    claimedBy: mac.deviceId,
    approvedDefinitionVersion: first.definitionVersion,
  });
  assert.equal(taken.status, 200, JSON.stringify(taken.json));

  // IST-29: no per-owner lock. A second job on another machine runs alongside; how many run at
  // once on one computer is that relay app's setting.
  const alongside = await signed(win, "POST", `/api/manage/triggers/me/jobs/${jobB}/claim`, {
    claimedBy: win.deviceId,
    approvedDefinitionVersion: second.definitionVersion,
  });
  assert.equal(alongside.status, 200, JSON.stringify(alongside.json));
  assert.equal(fakeJobRepo._jobs.get(jobB).claimedBy, win.deviceId);

  // The job already taken is not taken twice.
  const again = await signed(win, "POST", `/api/manage/triggers/me/jobs/${jobA}/claim`, {
    claimedBy: win.deviceId,
    approvedDefinitionVersion: first.definitionVersion,
  });
  assert.equal(again.status, 409, JSON.stringify(again.json));
  assert.equal(again.json.error.code, "AGENT_JOB_NOT_QUEUED");
  assert.equal(fakeJobRepo._jobs.get(jobA).claimedBy, mac.deviceId);
});

test("another user's device holds a valid credential and still cannot reach this queue", async () => {
  reset();
  const stranger = enrolDevice(OTHER);
  const trigger = await createTrigger();
  const jobId = await enqueueJob(trigger);

  // The signature verifies — it is simply a signature for somebody else. The owner comes from the
  // credential, never from the URL, so the job is looked for in Bob's queue and is not there.
  const res = await signed(stranger, "POST", `/api/manage/triggers/me/jobs/${jobId}/claim`, {
    claimedBy: stranger.deviceId,
    approvedDefinitionVersion: trigger.definitionVersion,
  });
  assert.equal(res.status, 404, JSON.stringify(res.json));
  assert.equal(res.json.error.code, "AGENT_JOB_NOT_FOUND");
  assert.equal(fakeJobRepo._jobs.get(jobId).status, "queued");

  const listed = await signed(stranger, "GET", `/api/manage/triggers/me/jobs?device=${stranger.deviceId}`);
  assert.equal(listed.status, 200, JSON.stringify(listed.json));
  assert.deepEqual(listed.json.data.jobs, []);
});

test("a device claiming as a machine it is not is refused", async () => {
  reset();
  const mac = enrolDevice(OWNER);
  const trigger = await createTrigger();
  const jobId = await enqueueJob(trigger);

  // `claimedBy` is what every later progress report is checked against, so naming another machine
  // would hand the job to one that never signed for it.
  const res = await signed(mac, "POST", `/api/manage/triggers/me/jobs/${jobId}/claim`, {
    claimedBy: "some-other-laptop",
    approvedDefinitionVersion: trigger.definitionVersion,
  });
  assert.equal(res.status, 403, JSON.stringify(res.json));
  assert.equal(res.json.error.code, "DEVICE_MISMATCH");
  assert.equal(fakeJobRepo._jobs.get(jobId).status, "queued");
});

// ── What the list tells the app ────────────────────────────────────────────────────────────────

test("the queue carries the approval summary, and the version follows the definition", async () => {
  reset();
  const device = enrolDevice(OWNER);
  const trigger = await createTrigger();
  const jobId = await enqueueJob(trigger);

  const first = await signed(device, "GET", `/api/manage/triggers/me/jobs?device=${device.deviceId}`);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const row = first.json.data.jobs.find(j => j.id === jobId);
  assert.equal(row.definitionVersion, trigger.definitionVersion);
  assert.deepEqual(row.projectIds, [PROJECT]);
  assert.equal(row.runnerHint, "claude");
  assert.equal(row.permissionCeiling, "acceptEdits");
  assert.equal(row.triggerName, trigger.name);

  // A rename is not a change to what will run, so an app that approved this rule stays approved.
  await triggerSvc.updateMyTrigger(ORG, OWNER, trigger.id, { name: "다른 이름" });
  const renamed = await signed(device, "GET", `/api/manage/triggers/me/jobs?device=${device.deviceId}`);
  assert.equal(renamed.json.data.jobs.find(j => j.id === jobId).definitionVersion, trigger.definitionVersion);

  // Editing the definition is. The list reports the trigger's current version rather than the one
  // the job was made with, because the app approves what it was shown.
  await triggerSvc.updateMyTrigger(ORG, OWNER, trigger.id, {
    delivery: { kind: "agent", agent: { prompt: "다른 프롬프트", runnerId: "claude", permissionMode: "acceptEdits" } },
  });
  const edited = await signed(device, "GET", `/api/manage/triggers/me/jobs?device=${device.deviceId}`);
  const after = edited.json.data.jobs.find(j => j.id === jobId).definitionVersion;
  assert.notEqual(after, trigger.definitionVersion);
  assert.equal(after, triggerStore.get(trigger.id).definitionVersion);
});

test("a device polling the queue has to name itself, and has to name itself correctly", async () => {
  reset();
  const device = enrolDevice(OWNER);
  await enqueueJob(await createTrigger());

  const unnamed = await signed(device, "GET", "/api/manage/triggers/me/jobs");
  assert.equal(unnamed.status, 400, JSON.stringify(unnamed.json));
  assert.equal(unnamed.json.error.code, "DEVICE_QUERY_REQUIRED");

  const wrong = await signed(device, "GET", "/api/manage/triggers/me/jobs?device=dev_somebodyelse");
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json.error.code, "DEVICE_MISMATCH");
});

// ── The dispatcher admits three routes and no more ─────────────────────────────────────────────

test("a device signature outside the three job routes is not a credential at all", async () => {
  reset();
  const device = enrolDevice(OWNER);
  const before = humanAuthCalls;

  // Same scheme, same key, a neighbouring personal route: it falls through to the human guard and
  // is refused there, exactly as it was before the dispatcher existed.
  const res = await signed(device, "GET", "/api/manage/triggers/me");
  assert.equal(res.status, 401, JSON.stringify(res.json));
  assert.equal(res.json.error.code, "UNAUTHENTICATED");
  assert.equal(humanAuthCalls, before + 1);
});
