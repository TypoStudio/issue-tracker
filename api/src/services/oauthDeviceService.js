// Phase 10-1: OAuth 2.0 Device Authorization Grant (RFC 8628)
// Storage: oauthDeviceRepo (dynamo or postgres, depending on DB_BACKEND).
//   dynamo = the USERS table under PK=DEVICE#<hash> (ttl=600s); postgres = oauth_device_codes.
//
// The invariant this file exists to hold:
//
//   A token exists only after the authenticated user has seen a server-verified client identity,
//   selected a visible subset of that request's permitted scopes, and explicitly approved it. The
//   token carries exactly that subset and is returned once, to the device that owns the request.
//
// What that replaced: approval issued whatever scopes the *client* asked for (or a default) while
// the screen showed neither, minted the token immediately and parked the plaintext in the device
// record, and both the approve and the poll transitions were read-then-write, so concurrent calls
// could approve twice or hand the same token to two callers.

const crypto = require("crypto");
const authService = require("./authService");
const auditService = require("./auditService");
const { t } = require("../i18n");
const { getRepos } = require("../repositories");
const { ALL_SCOPES, PRIVILEGED_SCOPES } = require("../config/scopes");
const oauthClients = require("../config/oauthClients");

const repo = () => getRepos().oauthDeviceRepo;

const EXPIRES_SECONDS = 600;
const INTERVAL_SECONDS = 5;

// The consent payload's shape. A browser that submits an older shape is rejected rather than
// silently approved under different rules.
const CONSENT_VERSION = 1;

function genDeviceCode() {
  return crypto.randomBytes(24).toString("hex");
}

function genUserCode() {
  // 8-char ABCD-EFGH format (easy to read and type)
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 0/O/I/1 excluded
  const pick = () => alphabet[crypto.randomInt(0, alphabet.length)];
  const part = (n) => Array.from({ length: n }, pick).join("");
  return `${part(4)}-${part(4)}`;
}

// The device code is the bearer credential for the exchange, so only its digest is stored. Whoever
// can read the table can no longer complete a pending flow — which matters more now that the token
// is minted at exchange time rather than sitting in the record.
function codeKey(deviceCode) {
  return crypto.createHash("sha256").update(String(deviceCode)).digest("hex");
}

// Two live requests sharing a user code would let the wrong app be approved, so a collision is
// retried rather than accepted. The alphabet gives ~1e12 codes and only unexpired requests can
// collide, so this practically never loops.
async function genUniqueUserCode() {
  for (let i = 0; i < 5; i++) {
    const candidate = genUserCode();
    const taken = await repo().getByUserCode(candidate, { status: "pending" });
    if (!taken) return candidate;
  }
  throw fail(t("errors.oauth.user_code_unavailable"), 503, "temporarily_unavailable");
}

function nowSec() { return Math.floor(Date.now() / 1000); }

function fail(message, statusCode, errorCode) {
  const e = new Error(message);
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  return e;
}

// "issues:read issues:write" | ["issues:read"] → unique, ordered, non-empty tokens.
function normalizeScopes(scope) {
  const raw = Array.isArray(scope) ? scope : String(scope || "").split(/[\s,]+/);
  const out = [];
  for (const s of raw) {
    const v = String(s || "").trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

const isPrivileged = (scope) => PRIVILEGED_SCOPES.includes(scope);

function resolveClient(clientId, clientSecret) {
  const client = oauthClients.getClient(clientId);
  if (!client) {
    throw fail(t("errors.oauth.invalid_client", undefined, { clientId }), 400, "invalid_client");
  }
  if (!oauthClients.authenticateClient(client, clientSecret)) {
    throw fail(t("errors.oauth.client_auth_failed"), 401, "invalid_client");
  }
  return client;
}

// ── 1. the client starts a request ───────────────────────────────────────────────────────────────

async function createDeviceCode({ client_id, client_secret, scope, ip, userAgent }) {
  const client = resolveClient(client_id, client_secret);

  let requestedScopes = normalizeScopes(scope);
  if (!requestedScopes.length) requestedScopes = client.defaultScopes;

  const unknown = requestedScopes.filter((s) => !ALL_SCOPES.includes(s));
  if (unknown.length) {
    throw fail(t("errors.oauth.unknown_scope", undefined, { scopes: unknown.join(", ") }), 400, "invalid_scope");
  }
  // The ceiling is the client's, so an unverified client cannot ask for privileged access at all —
  // the user is never shown a checkbox it could tick by mistake.
  const disallowed = requestedScopes.filter((s) => !client.allowedScopes.includes(s));
  if (disallowed.length) {
    throw fail(t("errors.oauth.scope_not_allowed", undefined, { scopes: disallowed.join(", ") }), 400, "invalid_scope");
  }
  if (!requestedScopes.length) {
    throw fail(t("errors.oauth.scope_required"), 400, "invalid_scope");
  }

  const deviceCode = genDeviceCode();
  const userCode = await genUniqueUserCode();
  const expiresAt = nowSec() + EXPIRES_SECONDS;

  await repo().create({
    deviceCode: codeKey(deviceCode),
    userCode,
    clientId: client.clientId,
    // Snapshot what will be displayed, so the consent screen never depends on registry edits made
    // between the request and the approval.
    clientSnapshot: oauthClients.publicClient(client),
    requestedScopes,
    tokenLifetimeSeconds: client.tokenLifetimeSeconds,
    consentVersion: CONSENT_VERSION,
    status: "pending",
    createdAt: new Date().toISOString(),
    requesterIp: ip || null,
    requesterUserAgent: userAgent || null,
    ttl: expiresAt,
  });

  return { deviceCode, userCode, expiresAt, scopes: requestedScopes };
}

// ── 2. the browser shows what is being asked for ────────────────────────────────────────────────

// Everything the consent screen renders comes from here, i.e. from the stored request — never from
// the query string. A client cannot choose the name or the publisher the user reads.
async function getConsentRequest(user_code) {
  const item = await repo().getByUserCode(String(user_code || "").toUpperCase(), { status: "pending" });
  if (!item) throw fail(t("errors.oauth.user_code_not_found"), 404, "USER_CODE_NOT_FOUND");
  if (item.ttl && item.ttl < nowSec()) throw fail(t("errors.oauth.expired_code"), 410, "expired_token");

  const client = oauthClients.getClient(item.clientId);
  if (!client) throw fail(t("errors.oauth.invalid_client", undefined, { clientId: item.clientId }), 400, "invalid_client");

  const requestedScopes = item.requestedScopes || [];
  return {
    userCode: item.userCode,
    client: item.clientSnapshot || oauthClients.publicClient(client),
    scopes: requestedScopes.map((scope) => ({ scope, privileged: isPrivileged(scope) })),
    // Pre-ticked defaults are deliberately the non-privileged ones; anything privileged has to be
    // ticked by hand.
    defaultScopes: requestedScopes.filter((s) => !isPrivileged(s)),
    tokenLifetimeSeconds: item.tokenLifetimeSeconds || client.tokenLifetimeSeconds,
    consentVersion: item.consentVersion || CONSENT_VERSION,
    expiresAt: item.ttl ? new Date(item.ttl * 1000).toISOString() : null,
    requestedAt: item.createdAt || null,
  };
}

// ── 3. the user records consent (no token yet) ──────────────────────────────────────────────────

async function approveByUserCode({ user_code, userId, approvedScopes, consentVersion, req }) {
  const item = await repo().getByUserCode(String(user_code || "").toUpperCase(), { status: "pending" });
  if (!item) throw fail(t("errors.oauth.user_code_not_found"), 404, "USER_CODE_NOT_FOUND");
  if (item.ttl && item.ttl < nowSec()) throw fail(t("errors.oauth.expired_code"), 410, "expired_token");

  const client = oauthClients.getClient(item.clientId);
  if (!client) throw fail(t("errors.oauth.invalid_client", undefined, { clientId: item.clientId }), 400, "invalid_client");

  const stored = item.consentVersion || CONSENT_VERSION;
  if (consentVersion !== undefined && Number(consentVersion) !== stored) {
    throw fail(t("errors.oauth.consent_version_mismatch"), 409, "CONSENT_VERSION_MISMATCH");
  }

  // The selection is a subset of the stored request, never a substitute for it. `scopes` used to be
  // taken from the request body and handed straight to the token, so a caller could grant itself
  // anything the user never saw.
  const requested = item.requestedScopes || [];
  const selected = normalizeScopes(approvedScopes);
  if (!selected.length) throw fail(t("errors.oauth.scope_selection_required"), 400, "SCOPES_REQUIRED");
  const outside = selected.filter((s) => !requested.includes(s) || !client.allowedScopes.includes(s));
  if (outside.length) {
    throw fail(t("errors.oauth.scope_not_requested", undefined, { scopes: outside.join(", ") }), 400, "SCOPE_NOT_REQUESTED");
  }

  const approved = await repo().approvePending(item.deviceCode, {
    status: "approved",
    approvedScopes: selected,
    approvedBy: userId,
    approvedAt: new Date().toISOString(),
    approverIp: req?.ip || null,
    approverUserAgent: req?.headers?.["user-agent"] || null,
  });
  // Lost the race against another approval of the same code — one consent, one grant.
  if (!approved) throw fail(t("errors.oauth.already_handled"), 409, "ALREADY_HANDLED");

  auditService.recordFromReq(req, "oauth.device_approved", {
    targetUserId: userId,
    meta: { clientId: client.clientId, clientName: client.displayName, trustLevel: client.trustLevel, scopes: selected },
  });

  return {
    clientId: client.clientId,
    clientName: client.displayName,
    scopes: selected,
    tokenLifetimeSeconds: item.tokenLifetimeSeconds || client.tokenLifetimeSeconds,
  };
}

async function denyByUserCode(user_code, { userId, req } = {}) {
  const item = await repo().getByUserCode(String(user_code || "").toUpperCase(), { status: "pending" });
  if (!item) return null;
  const denied = await repo().denyPending(item.deviceCode, {
    status: "denied",
    deniedBy: userId || null,
    deniedAt: new Date().toISOString(),
  });
  if (!denied) return null;
  auditService.recordFromReq(req, "oauth.device_denied", {
    targetUserId: userId,
    meta: { clientId: item.clientId },
  });
  return { clientId: item.clientId };
}

// ── 4. the device exchanges the code, exactly once ──────────────────────────────────────────────

async function pollDeviceToken({ device_code, client_id, client_secret }) {
  const client = resolveClient(client_id, client_secret);

  const item = await repo().getByDeviceCode(codeKey(device_code));
  if (!item) throw fail("expired_token", 400, "expired_token");
  if (item.clientId !== client.clientId) throw fail("client_id mismatch", 400, "invalid_client");
  if (item.status === "denied") throw fail("access_denied", 400, "access_denied");
  if (item.ttl && item.ttl < nowSec()) throw fail("expired_token", 400, "expired_token");
  // Already exchanged. The second caller gets an error, never a second copy of the credential.
  if (item.status === "consumed") throw fail("invalid_grant", 400, "invalid_grant");
  if (item.status !== "approved") throw fail("authorization_pending", 400, "authorization_pending");

  // Claim the request first, mint second. Two polls arriving together both read "approved"; only the
  // one whose conditional write lands proceeds.
  const claimed = await repo().consumeApproved(item.deviceCode, {
    status: "consumed",
    consumedAt: new Date().toISOString(),
  });
  if (!claimed) throw fail("invalid_grant", 400, "invalid_grant");

  const scopes = claimed.approvedScopes || item.approvedScopes || [];
  // createApiToken falls back to DEFAULT_SCOPES for an empty list, which would hand out more than
  // was consented to. Approval cannot produce an empty selection, so an empty one here means the
  // record is not one this build wrote — refuse rather than mint on a default.
  if (!scopes.length) {
    await repo().update(item.deviceCode, { status: "approved", consumedAt: undefined }).catch(() => {});
    throw fail("invalid_grant", 400, "invalid_grant");
  }
  const lifetime = claimed.tokenLifetimeSeconds || client.tokenLifetimeSeconds;
  const expiresAt = new Date(Date.now() + lifetime * 1000).toISOString();

  let tokenRes;
  try {
    tokenRes = await authService.createApiToken(claimed.approvedBy || item.approvedBy, {
      name: `${client.displayName} (device)`,
      expiresAt,
      scopes,
      meta: {
        clientId: client.clientId,
        clientName: client.displayName,
        grantType: "device_code",
        consentedAt: claimed.approvedAt || item.approvedAt || null,
      },
    });
  } catch (err) {
    // Issuance failed after the claim. Put the request back so the device can retry rather than
    // leaving a consumed request that can never produce a token.
    await repo().update(item.deviceCode, { status: "approved", consumedAt: undefined }).catch(() => {});
    throw fail("temporarily_unavailable", 503, "temporarily_unavailable");
  }

  // Recorded only after the credential exists, and without the token itself.
  auditService.recordAudit(claimed.approvedBy || item.approvedBy, {
    eventType: "oauth.device_token_issued",
    actorUserId: claimed.approvedBy || item.approvedBy,
    meta: { clientId: client.clientId, scopes, tokenId: tokenRes.info.id, expiresAt },
  }).catch(() => {});

  await repo().update(item.deviceCode, { tokenId: tokenRes.info.id }).catch(() => {});

  return {
    access_token: tokenRes.token,
    token_type: "Bearer",
    expires_in: lifetime,
    scope: scopes.join(" "),
  };
}

module.exports = {
  EXPIRES_SECONDS,
  INTERVAL_SECONDS,
  CONSENT_VERSION,
  REGISTERED_CLIENTS: oauthClients.listClientIds(),
  createDeviceCode,
  getConsentRequest,
  pollDeviceToken,
  approveByUserCode,
  denyByUserCode,
};
