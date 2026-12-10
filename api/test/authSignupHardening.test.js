// IST-121 — signup spam: public-signup switch, string-only auth inputs, name/email required at
// signup, and a per-account cap on password-reset mails.

const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";
delete process.env.AWS_LAMBDA_FUNCTION_NAME; // rate counters stay in memory

const authService = require("../src/services/authService");
const authController = require("../src/controllers/authController");
const orgService = require("../src/services/orgService");
const auditSvc = require("../src/services/auditService");
const { getRepos } = require("../src/repositories");

// Runs a controller handler and returns the error passed to next (or null).
async function run(handler, body) {
  let err = null;
  const res = { status() { return this; }, json() { return this; } };
  await handler({ body, headers: {}, socket: {} }, res, (e) => { err = e || null; });
  return err;
}

test("non-string auth inputs are rejected with 400 before reaching the service", async (t) => {
  t.mock.method(auditSvc, "recordAudit", async () => {});
  const called = [];
  for (const fn of ["signup", "login", "requestPasswordReset", "resetPassword"]) {
    t.mock.method(authService, fn, async () => { called.push(fn); return {}; });
  }
  const cases = [
    [authController.signup, { userId: { $ne: 1 }, password: "Passw0rd!x", name: "a", email: "a@b.co" }],
    [authController.signup, { userId: "a@b.co", password: ["x"], name: "a", email: "a@b.co" }],
    [authController.login, { userId: "dev", password: { a: 1 } }],
    [authController.login, { userId: "x".repeat(255), password: "pw" }],
    [authController.requestPasswordReset, { userId: ["admin"] }],
    [authController.resetPassword, { userId: "u", token: { t: 1 }, newPassword: "pw" }],
  ];
  for (const [handler, body] of cases) {
    const err = await run(handler, body);
    assert.strictEqual(err?.statusCode, 400, JSON.stringify(body));
  }
  assert.deepStrictEqual(called, []);
});

test("signup requires a name and a well-formed email", async (t) => {
  t.mock.method(authService, "signup", async () => ({ user: { userId: "a@b.co" } }));
  const base = { userId: "a@b.co", password: "Passw0rd!x" };
  assert.strictEqual((await run(authController.signup, { ...base, email: "a@b.co" }))?.message, "errors.auth.name_email_required");
  assert.strictEqual((await run(authController.signup, { ...base, name: "  ", email: "a@b.co" }))?.message, "errors.auth.name_email_required");
  assert.strictEqual((await run(authController.signup, { ...base, name: "A" }))?.message, "errors.auth.name_email_required");
  assert.strictEqual((await run(authController.signup, { ...base, name: "A", email: "nope" }))?.message, "errors.auth.invalid_email");
  assert.strictEqual(await run(authController.signup, { ...base, name: "A", email: "a@b.co" }), null);
});

test("PUBLIC_SIGNUP=false closes open signup to the sole org", async (t) => {
  t.mock.method(getRepos().userRepo, "hasPasswordUser", async () => true);
  t.mock.method(orgService, "listActiveOrgs", async () => [{ id: "org_1", slug: "acme", name: "Acme" }]);
  const prev = process.env.PUBLIC_SIGNUP;
  try {
    delete process.env.PUBLIC_SIGNUP;
    assert.strictEqual((await authService.getSignupPolicy()).openSignup, true);
    process.env.PUBLIC_SIGNUP = "false";
    assert.deepStrictEqual(await authService.getSignupPolicy(), { needsSetup: false, openSignup: false, defaultOrg: null });
  } finally {
    if (prev === undefined) delete process.env.PUBLIC_SIGNUP; else process.env.PUBLIC_SIGNUP = prev;
  }
});

test("password-reset requests are capped per target account", async (t) => {
  const lookups = t.mock.method(getRepos().userRepo, "getById", async () => null);
  const id = `victim-${Date.now()}@example.com`;
  for (let i = 0; i < 5; i++) {
    assert.deepStrictEqual(await authService.requestPasswordReset({ userId: i % 2 ? id.toUpperCase() : id }), { delivered: false });
  }
  // Three reach the account lookup; the rest are dropped before it.
  assert.strictEqual(lookups.mock.callCount(), 3);
});
