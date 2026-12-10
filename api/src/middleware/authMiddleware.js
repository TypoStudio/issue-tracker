const jwt = require("jsonwebtoken");
const authService = require("../services/authService");
const { t, resolveRequestLocale } = require("../i18n");
const { assertAccountUsable } = require("../utils/authz");
const { requiredScopesFor, DENY, ANY } = require("../config/scopePolicy");

// Rollout control for the central scope policy (SEC-05).
//   deny (default) — enforce. warn — log what would have been refused and let it through.
//   off — skip entirely.
// A deployment with long-lived integration tokens can ship one release on `warn`, watch the log go
// quiet, and switch back. It is not a permanent mode: `warn` grants every token every scope.
const SCOPE_ENFORCE = (process.env.SCOPE_ENFORCE || "deny").toLowerCase();

// API tokens are checked against the route table right after the token is recognised, so a surface
// that nobody remembered to annotate is refused instead of silently allowed.
function enforceTokenScopePolicy(req) {
  if (SCOPE_ENFORCE === "off") return null;

  const path = (req.originalUrl || req.url || "").split("?")[0];
  const required = requiredScopesFor(req.method, path);
  const granted = req.tokenScopes || [];

  let refusal = null;
  // The one surface that needs no scope: a token revoking itself (see ANY in scopePolicy).
  if (required === ANY) {
    return null;
  }
  if (required === DENY) {
    refusal = { message: "errors.role.scope_not_allowed", code: "SCOPE_NOT_ALLOWED", scopes: [] };
  } else if (required === null) {
    refusal = { message: "errors.role.scope_unclassified", code: "SCOPE_UNCLASSIFIED", scopes: [] };
  } else if (!required.some(sc => granted.includes(sc))) {
    refusal = { message: "errors.role.insufficient_scope", code: "INSUFFICIENT_SCOPE", scopes: required };
  }
  if (!refusal) return null;

  // An unclassified path means the table and the running routes disagree — a new endpoint nobody
  // classified, or a deployment that prefixes paths (an API Gateway stage, say). It is refused
  // either way, but it is a configuration signal rather than a caller's mistake, so it is logged
  // even in deny mode. Otherwise the first symptom is an integration failing with no explanation.
  if (refusal.code === "SCOPE_UNCLASSIFIED") {
    console.warn(`[scope-policy] unclassified path ${req.method} ${path} — no rule matched; refusing`);
  }

  if (SCOPE_ENFORCE === "warn") {
    console.warn(`[scope-policy] would refuse ${req.method} ${path} — token has [${granted.join(",")}], needs ${refusal.code === "INSUFFICIENT_SCOPE" ? `[${refusal.scopes.join(",")}]` : refusal.code}`);
    return null;
  }
  const error = new Error(t(refusal.message, resolveRequestLocale(req), { scopes: refusal.scopes.join(",") }));
  error.statusCode = 403;
  error.errorCode = refusal.code;
  error.requiredScopes = refusal.scopes;
  return error;
}

// A token minted for one agent job (docs/design-personal-triggers.md §2) carries that job's
// identity on the record itself. Two things follow from reading it here rather than trusting a
// header: the MCP hop cannot strip it, and a request whose job has ended, been cancelled or let its
// lease lapse is refused at the door instead of being treated as its owner acting by hand.
//
// Without this, an agent's writes are indistinguishable from its owner's, and neither the chain
// depth limit nor the "unattended shell only when the owner fired it" rule can be enforced at all.
async function applyAgentJobIdentity(req, tokenRecord) {
  const jobId = tokenRecord && tokenRecord.agentJobId;
  if (!jobId) return null;

  const reject = (code) => {
    const error = new Error(t("errors.auth.invalid_api_token", resolveRequestLocale(req)));
    error.statusCode = 401;
    error.errorCode = code;
    return error;
  };

  const orgId = tokenRecord.agentJobOrgId;
  if (!orgId) return reject("AGENT_JOB_TOKEN_INVALID");
  // The token belongs to one job in one organisation. Presenting it against a different org — even
  // one its owner legitimately belongs to — would attribute the write to the wrong chain.
  const headerOrgId = req.headers["x-org-id"];
  if (headerOrgId && headerOrgId !== orgId) return reject("AGENT_JOB_TOKEN_ORG_MISMATCH");

  const jobActor = await require("../services/agentJobService")
    .resolveJobActor(orgId, tokenRecord.userId, jobId);
  // null covers every refusal the job service knows about — missing job, closed, cancelled, lease
  // lapsed, past its expiry, or a lookup that failed. All of them mean "not a live job".
  if (!jobActor) return reject("AGENT_JOB_TOKEN_EXPIRED");

  req.actor = {
    ...req.actor,
    type: "agent_job",
    jobId: jobActor.jobId,
    triggerId: jobActor.triggerId,
    chainDepth: jobActor.chainDepth,
    subjectId: jobActor.subjectId,
  };
  req.agentJobOrgId = orgId;
  return null;
}

// The Standalone server's one account, as the Ari Base app names it in the tokens it signs itself:
// `{ sub: "local", aud: "web" | "mcp" }`, 15 minutes, under the per-run STANDALONE_JWT_SECRET that
// server/start.js passes in as JWT_SECRET (docs/public/standalone-run-contract.md §6). The old app
// signs the admin's real claims instead and does not come through here.
const STANDALONE_LOCAL_SUB = "local";

// Who `sub: "local"` is: the admin start.js created, named by start.js once it exists. Read per
// request, and only on the Standalone server — on every other deployment there is no local account,
// so such a token is looked up like any other `sub` and finds nobody.
function standaloneLocalUserId() {
  if (process.env.STAGE !== "standalone") return null;
  return process.env.STANDALONE_ADMIN_USER_ID || null;
}

// The audience a local token needs here: `mcp` where the MCP route marks the request
// (rpcHandler's authenticateMcp sets req.requiredAudience), `web` everywhere else. Taken from the
// route that matched rather than the URL, because Express matches `/API/MCP` and `/api/mcp/` too.
// Each audience is refused at the other's routes. This separates the two callers; it is not a
// privilege boundary: an `mcp` token still acts as the admin through the MCP tools, whose self-calls
// reach the REST routes under a `web` token (rpcHandler selfLoopToken), as the old app's admin
// token did.
function localAudienceFor(req) {
  return req.requiredAudience === "mcp" ? "mcp" : "web";
}

// What the app signs is 15 minutes; a little more is allowed for clock skew.
const LOCAL_TOKEN_MAX_LIFETIME_SEC = 15 * 60 + 60;

// A local token is accepted only in the exact shape the app signs: HS256, one string audience that
// matches the route, and numeric iat/exp at most 15 minutes apart, issued no later than now (plus
// skew). jwt.verify already refused a past exp.
function isValidLocalToken(header, decoded, req) {
  if (header.alg !== "HS256") return false;
  if (typeof decoded.aud !== "string" || decoded.aud !== localAudienceFor(req)) return false;
  if (typeof decoded.iat !== "number" || typeof decoded.exp !== "number") return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (decoded.iat > nowSec + 60) return false;
  return decoded.exp - decoded.iat <= LOCAL_TOKEN_MAX_LIFETIME_SEC;
}

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    const error = new Error(t("errors.auth.missing_header", resolveRequestLocale(req)));
    error.statusCode = 401;
    error.errorCode = "AUTH_HEADER_REQUIRED";
    return next(error);
  }

  const [scheme, token] = authHeader.split(" ");

  if (scheme !== "Bearer" || !token) {
    const error = new Error(t("errors.auth.invalid_bearer_format", resolveRequestLocale(req)));
    error.statusCode = 401;
    error.errorCode = "INVALID_AUTH_HEADER";
    return next(error);
  }

  // API token (itk_...) takes priority
  if (token.startsWith(authService.TOKEN_PREFIX)) {
    try {
      const verified = await authService.verifyApiToken(token);
      if (!verified) {
        const error = new Error(t("errors.auth.invalid_api_token", resolveRequestLocale(req)));
        error.statusCode = 401;
        error.errorCode = "INVALID_API_TOKEN";
        return next(error);
      }
      req.currentUser = verified.user;
      req.user = {
        sub: verified.user.UserID,
        name: verified.user.name || null,
        email: verified.user.email || null,
        tokenVersion: verified.user.tokenVersion || 0,
        authType: "api_token",
        tokenId: verified.tokenRecord.tokenId,
      };
      req.actor = {
        userId: verified.user.UserID,
        name: verified.user.name || null,
        type: verified.user.actorType || "human",
        tokenId: verified.tokenRecord.tokenId,
      };
      req.tokenScopes = Array.isArray(verified.tokenRecord.scopes) && verified.tokenRecord.scopes.length
        ? verified.tokenRecord.scopes
        : ["issues:read", "issues:write", "comments:write"];
      const jobError = await applyAgentJobIdentity(req, verified.tokenRecord);
      if (jobError) return next(jobError);
      const scopeError = enforceTokenScopePolicy(req);
      if (scopeError) return next(scopeError);
      return next();
    } catch (err) {
      return next(err);
    }
  }

  try {
    // Verify the signature first.
    const { header, payload: decoded } = jwt.verify(token, process.env.JWT_SECRET, { complete: true });

    const localUserId = decoded.sub === STANDALONE_LOCAL_SUB ? standaloneLocalUserId() : null;
    if (localUserId && !isValidLocalToken(header, decoded, req)) {
      const error = new Error(t("errors.auth.invalid_token", resolveRequestLocale(req)));
      error.statusCode = 401;
      error.errorCode = "INVALID_TOKEN";
      return next(error);
    }

    // Then verify the user still exists and tokenVersion is current.
    const user = await authService.findUserById(localUserId || decoded.sub);

    if (!user) {
      const error = new Error(t("errors.auth.user_not_found", resolveRequestLocale(req)));
      error.statusCode = 401;
      error.errorCode = "USER_NOT_FOUND";
      return next(error);
    }

    // A local token carries no tokenVersion: it dies with the run whose secret signed it, and lives
    // minutes inside one.
    if (!localUserId && (user.tokenVersion || 0) !== (decoded.tokenVersion || 0)) {
      const error = new Error(t("errors.auth.logged_out_or_expired", resolveRequestLocale(req)));
      error.statusCode = 401;
      error.errorCode = "TOKEN_REVOKED";
      return next(error);
    }

    // Account state, checked on every request rather than only at login (SEC-09). A token issued
    // before the account was disabled stays cryptographically valid for up to 30 days, so signature
    // and tokenVersion alone are not enough to say the holder is still entitled to use the API.
    // (The api-token path already applies the equivalent check inside verifyApiToken.)
    try {
      assertAccountUsable(user);
    } catch (stateError) {
      stateError.message = t("errors.auth.account_unavailable", resolveRequestLocale(req));
      return next(stateError);
    }

    // Controllers read the account from req.user.sub, so a local token is shown to them as the
    // admin's own claims.
    req.user = localUserId
      ? {
          sub: user.UserID,
          name: user.name || null,
          email: user.email || null,
          tokenVersion: user.tokenVersion || 0,
          aud: decoded.aud,
          iat: decoded.iat,
          exp: decoded.exp,
          authType: "standalone_local",
        }
      : decoded;
    req.currentUser = user;
    req.actor = {
      userId: user.UserID,
      name: user.name || null,
      type: user.actorType || "human",
      tokenId: null,
    };

    // Sliding refresh: issue a new token and deliver via response header if less than 50% of validity remains.
    // Not for a local token: the app signs those, and a page renews one on a 401 instead
    // (standalone_renew_login) — a 30-day token here would outlive the minutes the app gave it.
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      if (!localUserId && decoded.iat && decoded.exp) {
        const total = decoded.exp - decoded.iat;
        const remaining = decoded.exp - nowSec;
        if (total > 0 && remaining > 0 && remaining < total / 2) {
          const fresh = authService.signAccessToken(user);
          res.setHeader("X-New-Token", fresh);
        }
      }
    } catch { /* continue processing request even on failure */ }

    return next();
  } catch (jwtError) {
    const error = new Error(t("errors.auth.invalid_token", resolveRequestLocale(req)));
    error.statusCode = 401;
    error.errorCode = "INVALID_TOKEN";
    return next(error);
  }
}

module.exports = authMiddleware;
