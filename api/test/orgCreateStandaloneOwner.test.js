// Who joins an org at creation (POST /api/orgs).
//
// On a server, a platform_admin creates orgs without joining them: the org starts with no members
// and the platform_admins stand in as its master until one is appointed. Standalone is the
// exception — the person who installed it runs every org on it, so an org they create is theirs
// and they join it as owner and master. What this file pins down —
//
//   - on Standalone, a create without ownerUserId makes the caller the owner;
//   - everywhere else it still makes a memberless org;
//   - an explicit ownerUserId wins on both;
//   - the sample project is written by the owner, or by the caller when the org has none.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const CURRENT = { UserID: "u_pa", name: "PA", platformRole: "platform_admin" };
function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  req.currentUser = { ...CURRENT };
  next();
});

const orgService = require("../src/services/orgService");
const auditSvc = require("../src/services/auditService");
const seedFirstUserService = require("../src/services/seedFirstUserService");
const orgRoutes = require("../src/routes/orgRoutes");
const errorHandler = require("../src/middleware/errorHandler");

// Starts the router with createOrg and the sample seeding recorded instead of run.
async function setup(t, { stage } = {}) {
  const prevStage = process.env.STAGE;
  if (stage) process.env.STAGE = stage; else delete process.env.STAGE;
  t.after(() => { if (prevStage === undefined) delete process.env.STAGE; else process.env.STAGE = prevStage; });

  const calls = { create: [], seed: [] };
  t.mock.method(orgService, "createOrg", async (args) => {
    calls.create.push(args);
    return { id: "org_new", slug: args.slug, name: args.name };
  });
  t.mock.method(seedFirstUserService, "seedSampleProject", async (args) => { calls.seed.push(args); });
  t.mock.method(auditSvc, "recordFromReq", () => {});

  const app = express();
  app.use(express.json());
  app.use("/api/orgs", orgRoutes);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/orgs`;
  const create = (body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { calls, create };
}

test("on Standalone the platform_admin who creates an org becomes its owner", async (t) => {
  const { calls, create } = await setup(t, { stage: "standalone" });
  const res = await create({ slug: "fresh", name: "Fresh" });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(calls.create.length, 1);
  assert.strictEqual(calls.create[0].ownerUserId, "u_pa");
});

test("on Standalone the sample project is seeded for the creator", async (t) => {
  const { calls, create } = await setup(t, { stage: "standalone" });
  await create({ slug: "fresh", name: "Fresh", seedSample: true });
  assert.strictEqual(calls.seed.length, 1);
  assert.strictEqual(calls.seed[0].orgId, "org_new");
  assert.strictEqual(calls.seed[0].userId, "u_pa");
});

test("on a server the org is still created with no members", async (t) => {
  const { calls, create } = await setup(t, { stage: "prod" });
  const res = await create({ slug: "fresh", name: "Fresh", seedSample: true });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(calls.create[0].ownerUserId, null);
  // The sample is still written — by the platform_admin, who reaches the org without joining it.
  assert.strictEqual(calls.seed.length, 1);
  assert.strictEqual(calls.seed[0].userId, "u_pa");
});

test("an explicit ownerUserId wins on both", async (t) => {
  for (const stage of ["standalone", "prod"]) {
    const { calls, create } = await setup(t, { stage });
    await create({ slug: "fresh", name: "Fresh", ownerUserId: "u_other", seedSample: true });
    assert.strictEqual(calls.create[0].ownerUserId, "u_other", stage);
    assert.strictEqual(calls.seed[0].userId, "u_other", stage);
  }
});

test("only a platform_admin may create an org, Standalone included", async (t) => {
  const { calls, create } = await setup(t, { stage: "standalone" });
  CURRENT.platformRole = "platform_user";
  t.after(() => { CURRENT.platformRole = "platform_admin"; });
  const res = await create({ slug: "fresh", name: "Fresh" });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(calls.create.length, 0);
});
