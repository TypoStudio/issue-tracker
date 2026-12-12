// System org membership is managed only through the platform role: the member withdraw, restore and
// purge routes refuse it with 403 SYSTEM_ORG, even for a platform admin.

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
  req.currentUser = { UserID: "admin", platformRole: "platform_admin", memberships: [] };
  next();
});

const { getRepos } = require("../src/repositories");
const orgRoutes = require("../src/routes/orgRoutes");
const errorHandler = require("../src/middleware/errorHandler");

const SYS = { id: "org_sys", slug: "_", name: "Issue Tracker", system: true };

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

test("withdraw, restore and purge of a system org member are refused", async (t) => {
  t.mock.method(getRepos().orgRepo, "getOrg", async (id) => (id === SYS.id ? { ...SYS } : null));
  // Reaching the user lookup would mean the guard did not fire; it would answer 404, not 403.
  const lookups = t.mock.method(getRepos().userRepo, "getById", async () => null);
  const update = t.mock.method(getRepos().userRepo, "update", async () => {});

  for (const [method, suffix] of [["DELETE", ""], ["POST", "/restore"], ["DELETE", "/purge"]]) {
    const res = await fetch(`${base}/${SYS.id}/members/someone${suffix}`, { method });
    const json = await res.json();
    assert.strictEqual(res.status, 403, `${method} ${suffix}`);
    assert.strictEqual(json.error && json.error.code, "SYSTEM_ORG", `${method} ${suffix}`);
  }
  assert.strictEqual(lookups.mock.callCount(), 0);
  assert.strictEqual(update.mock.callCount(), 0);
});
