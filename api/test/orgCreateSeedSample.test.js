// POST /api/orgs with seedSample: the web form sends no ownerUserId, so the sample project has to
// be made for the calling platform_admin, in the language chosen on the form. It used to be made
// only when an owner was given, which the form never does.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  req.currentUser = { UserID: "admin", name: "Admin", platformRole: "platform_admin", memberships: [] };
  next();
});

const orgService = require("../src/services/orgService");
const auditSvc = require("../src/services/auditService");
const seed = require("../src/services/seedFirstUserService");
const orgRoutes = require("../src/routes/orgRoutes");
const errorHandler = require("../src/middleware/errorHandler");

const app = express();
app.use(express.json());
app.use("/api/orgs", orgRoutes);
app.use(errorHandler);

let server;
let base;
test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api/orgs`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

// Creates an org through the route and returns the arguments the sample seed was called with.
async function create(t, body) {
  const createOrg = t.mock.method(orgService, "createOrg", async (o) => ({ id: "org_new", slug: o.slug, name: o.name }));
  t.mock.method(auditSvc, "recordFromReq", () => {});
  const seeded = t.mock.method(seed, "seedSampleProject", async () => ({ id: "p1" }));
  const res = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.strictEqual(res.status, 201);
  return { seeded: seeded.mock.calls.map((c) => c.arguments[0]), createOrg: createOrg.mock.calls.map((c) => c.arguments[0]) };
}

test("the form's request (no owner) seeds the sample for the caller, in the chosen language", async (t) => {
  const r = await create(t, { slug: "acme", name: "Acme", seedSample: true, emailLang: "en" });
  assert.deepStrictEqual(r.seeded, [{ orgId: "org_new", userId: "admin", displayName: "Admin", lang: "en" }]);
  // The org itself still has no members.
  assert.strictEqual(r.createOrg[0].ownerUserId, null);
});

test("with an owner the sample is seeded for the owner", async (t) => {
  const r = await create(t, { slug: "acme", name: "Acme", seedSample: true, ownerUserId: "u7", emailLang: "ko" });
  assert.strictEqual(r.seeded.length, 1);
  assert.strictEqual(r.seeded[0].userId, "u7");
  assert.strictEqual(r.seeded[0].lang, "ko");
});

test("with the option off no sample is made", async (t) => {
  const r = await create(t, { slug: "acme", name: "Acme", seedSample: false, emailLang: "en" });
  assert.deepStrictEqual(r.seeded, []);
});

test("a failing seed does not fail the org creation", async (t) => {
  t.mock.method(orgService, "createOrg", async (o) => ({ id: "org_new", slug: o.slug, name: o.name }));
  t.mock.method(auditSvc, "recordFromReq", () => {});
  t.mock.method(seed, "seedSampleProject", async () => { throw new Error("db down"); });
  t.mock.method(console, "warn", () => {});
  const res = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "acme", name: "Acme", seedSample: true }) });
  assert.strictEqual(res.status, 201);
});
