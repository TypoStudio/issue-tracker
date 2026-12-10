// RLY-5-4 — `DELETE /api/auth/me/tokens/self`: a token revoking itself.
//
// The whole `/api/auth/me/tokens` surface is DENY for API tokens, because a credential that can mint
// credentials makes revocation meaningless. That left one honest gap: the relay app signs in with the
// device-code flow and is handed an `itk_` token, so its 로그아웃 could clear the local copy and
// nothing else — a working token stayed on the server with no name anyone could find it by.
//
// This route is the narrowest opening that closes it, and the three properties below are exactly what
// keeps it narrow:
//   1. an API token may call it and is dead afterwards,
//   2. it cannot be pointed at a *different* token (there is no id to point with, and the `:tokenId`
//      route is still refused),
//   3. a browser JWT — which has no token to destroy — is refused rather than silently given the
//      `:tokenId` behaviour.
//
// Everything but the user/token store is the real thing: the real router, the real `authMiddleware`
// (so the scope policy is under test too), the real controller and the real service check that a
// token belongs to its caller.

const test = require("node:test");
const assert = require("node:assert");
const express = require("express");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";
process.env.AI_PROVIDER = "mock";

const jwt = require("jsonwebtoken");
const authService = require("../src/services/authService");
const auditSvc = require("../src/services/auditService");
const { requiredScopesFor, DENY, ANY } = require("../src/config/scopePolicy");

const USER = "u_alice";
const OTHER_USER = "u_bob";

// ── the store the route actually changes ────────────────────────────────────────────────────────
//
// Keyed by token id, holding the owner. `verifyApiToken` and `deleteApiToken` are patched onto the
// service so that "the token is dead afterwards" is a real consequence of the call rather than an
// assertion about a mock having been invoked.
const tokens = new Map();
const audits = [];

const originals = {
  verifyApiToken: authService.verifyApiToken,
  deleteApiToken: authService.deleteApiToken,
  findUserById: authService.findUserById,
  recordAudit: auditSvc.recordAudit,
};

function user(userId) {
  return { UserID: userId, approved: true, disabled: false, tokenVersion: 0, name: userId };
}

test.before(() => {
  authService.verifyApiToken = async (raw) => {
    const id = String(raw).replace(/^itk_/, "").replace(/_secret$/, "");
    const record = tokens.get(id);
    if (!record) return null;
    return { user: user(record.userId), tokenRecord: { tokenId: id, scopes: record.scopes } };
  };
  authService.deleteApiToken = async (userId, tokenId) => {
    const record = tokens.get(tokenId);
    if (!record) {
      const e = new Error("token not found");
      e.statusCode = 404;
      e.errorCode = "TOKEN_NOT_FOUND";
      throw e;
    }
    if (record.userId !== userId) {
      const e = new Error("forbidden");
      e.statusCode = 403;
      e.errorCode = "TOKEN_FORBIDDEN";
      throw e;
    }
    tokens.delete(tokenId);
  };
  authService.findUserById = async (userId) => user(userId);
  // The controller fires and forgets with `.catch`, so this has to answer a promise.
  auditSvc.recordAudit = (targetUserId, entry) => {
    audits.push({ targetUserId, ...entry });
    return Promise.resolve();
  };
});

test.after(() => {
  Object.assign(authService, {
    verifyApiToken: originals.verifyApiToken,
    deleteApiToken: originals.deleteApiToken,
    findUserById: originals.findUserById,
  });
  auditSvc.recordAudit = originals.recordAudit;
});

// Required after the stubs, because `authMiddleware` captures `authService` at load time.
const authRoutes = require("../src/routes/authRoutes");
const errorHandler = require("../src/middleware/errorHandler");

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);
app.use(errorHandler);

let server;
let base;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server && server.close());

function mint(id, userId, scopes = ["issues:read", "issues:write", "comments:write"]) {
  tokens.set(id, { userId, scopes });
  return `itk_${id}_secret`;
}

async function call(method, path, authorization) {
  const res = await fetch(`${base}${path}`, { method, headers: { authorization } });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* empty body is fine */
  }
  return { status: res.status, body };
}

// ── the policy table ───────────────────────────────────────────────────────────────────────────

test("the policy opens exactly one path, one method", () => {
  assert.equal(requiredScopesFor("DELETE", "/api/auth/me/tokens/self"), ANY);
  // Everything else about the token surface is untouched.
  assert.equal(requiredScopesFor("DELETE", "/api/auth/me/tokens/tk_other"), DENY);
  assert.equal(requiredScopesFor("POST", "/api/auth/me/tokens"), DENY);
  assert.equal(requiredScopesFor("GET", "/api/auth/me/tokens/self"), DENY);
  assert.equal(requiredScopesFor("PATCH", "/api/auth/me/tokens/self"), DENY);
});

test("the opening cannot be widened by rewriting the path", () => {
  // `normalizePath` resolves structure before the table is consulted, so a path that *ends up*
  // naming another token is classified as that other token — DENY — however it was spelled.
  for (const path of [
    "/api/auth/me/tokens/self/../tk_other",
    "/api/auth/me/tokens/self/tk_other",
    "/api/auth/me/tokens/%73elf/../tk_other",
  ]) {
    assert.equal(requiredScopesFor("DELETE", path), DENY, path);
  }
  // Case and a duplicated separator still land on the exemption: the router would reach the same
  // handler, so the table has to agree with it.
  assert.equal(requiredScopesFor("DELETE", "/api/auth/me/tokens/SELF"), ANY);
  assert.equal(requiredScopesFor("DELETE", "/api/auth/me//tokens/self"), ANY);
});

// ── the route ──────────────────────────────────────────────────────────────────────────────────

test("an API token deletes itself and is dead afterwards", async () => {
  const token = mint("tk_self", USER);
  audits.length = 0;

  const first = await call("DELETE", "/api/auth/me/tokens/self", `Bearer ${token}`);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.success, true);
  assert.equal(tokens.has("tk_self"), false, "the record is gone");

  // The credential itself no longer authenticates anything: the second call cannot even get past
  // the middleware.
  const second = await call("DELETE", "/api/auth/me/tokens/self", `Bearer ${token}`);
  assert.equal(second.status, 401);
  assert.equal(second.body.error.code, "INVALID_API_TOKEN");

  const entry = audits.find((a) => a.eventType === "user.token_delete");
  assert.ok(entry, "a self-revocation is audited like any other token delete");
  assert.equal(entry.targetUserId, USER);
  assert.equal(entry.meta.tokenId, "tk_self");
});

test("a token cannot delete a different token through this route", async () => {
  const mine = mint("tk_mine", USER);
  mint("tk_victim", OTHER_USER);

  // The `:tokenId` route is still closed to API tokens, whichever id is named — including one the
  // caller does not own.
  const other = await call("DELETE", "/api/auth/me/tokens/tk_victim", `Bearer ${mine}`);
  assert.equal(other.status, 403);
  assert.equal(other.body.error.code, "SCOPE_NOT_ALLOWED");
  assert.equal(tokens.has("tk_victim"), true, "somebody else's token is untouched");

  // And even the caller's own id has to go through /self, which takes no id at all.
  const own = await call("DELETE", "/api/auth/me/tokens/tk_mine", `Bearer ${mine}`);
  assert.equal(own.status, 403);
  assert.equal(tokens.has("tk_mine"), true);
});

test("a narrowly scoped token may still revoke itself", async () => {
  // Destroying a credential is revocation, not privilege: a read-only token that could not stop
  // working would be the strangest of the two answers.
  const token = mint("tk_read", USER, ["issues:read"]);
  const res = await call("DELETE", "/api/auth/me/tokens/self", `Bearer ${token}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(tokens.has("tk_read"), false);
});

test("a browser JWT is refused rather than given the :tokenId behaviour", async () => {
  const bearer = jwt.sign({ sub: USER, tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: "1h" });
  mint("tk_untouched", USER);

  const res = await call("DELETE", "/api/auth/me/tokens/self", `Bearer ${bearer}`);
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.equal(res.body.error.code, "TOKEN_SELF_ONLY");
  assert.equal(tokens.has("tk_untouched"), true, "nothing was deleted on a refusal");
});
