// OAuth 2.1 Authorization Code + PKCE + Dynamic Client Registration (RFC 7591/8414/9728/7636).
//
// The browser OAuth flow that lets remote MCP connectors (Claude Desktop and friends) attach
// to /api/mcp. To avoid storing state, the authorization code and the client_id are issued as
// stateless tokens signed with JWT_SECRET — no extra DynamoDB/Postgres table or migration.
//   - client_id  : signed { t:"occ", ru:[redirect_uris], cn:client_name } (never expires)
//   - auth code  : signed { t:"oac", uid, cid:sha256(client_id), ru:redirect_uri, cc, ccm, scope } (exp 60s)
// The final access_token reuses the existing personal API token (itk_) as-is
// (authService.createApiToken). authMiddleware already validates itk_ tokens, so the /api/mcp
// self-loop passes through unchanged.

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const authService = require("./authService");
const { getRepos } = require("../repositories");

// Scopes granted to MCP connectors. Must match scopes_supported in the metadata document.
const MCP_SCOPES = ["issues:read", "issues:write", "comments:write"];
const CODE_TTL_SECONDS = 60;

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET is not configured");
  return s;
}

function sha256hex(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex");
}

function oauthError(status, code, description) {
  const e = new Error(description || code);
  e.statusCode = status;
  e.oauthError = code;
  return e;
}

// Private-use URI schemes a native client may register (RFC 8252). An allowlist, because dynamic
// client registration is open to anyone: "anything that is not http(s)" treated every scheme the
// browser knows as legitimate, including the ones that execute code.
// `sitk` is the desktop app's deep link (brand.json `deepLinkScheme`).
//
// Deliberately a constant rather than an environment variable. The consent screen enforces the same
// list before it navigates — and it has to, because the deny path redirects without ever consulting
// the server. A knob that widened only this half would let a scheme register successfully and then
// dead-end at the last step of the flow. Adding a scheme means editing this list and the matching
// one in web/src/views/OAuthAuthorizeView.vue, together.
const ALLOWED_PRIVATE_SCHEMES = new Set(["sitk"]);

// Schemes that are never a redirect target, listed by name so the refusal is unambiguous even if the
// allowlist above is widened by configuration. These are the ones that run script or read local
// files when the browser navigates to them.
const FORBIDDEN_SCHEMES = new Set(["javascript", "data", "file", "blob", "vbscript", "about"]);

// The authorization response is delivered by navigating the user's browser to this URI, so anything
// registered here is something the app will later hand the user's browser. `javascript:` registered
// successfully and the consent screen then executed it — on the app's own origin, with the
// authorization code in hand — whether the user clicked approve or deny (SEC-15).
function assertSafeRedirectUri(uri) {
  let u;
  try { u = new URL(uri); } catch { throw oauthError(400, "invalid_redirect_uri", `Malformed redirect_uri: ${uri}`); }
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();

  if (FORBIDDEN_SCHEMES.has(scheme)) {
    throw oauthError(400, "invalid_redirect_uri", `Unsafe redirect_uri scheme: ${scheme}`);
  }
  if (scheme === "https") return;
  // Loopback HTTP is how a native app receives the response on a local port (RFC 8252 §7.3).
  if (scheme === "http") {
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") return;
    throw oauthError(400, "invalid_redirect_uri", `Plain HTTP is allowed only on loopback: ${uri}`);
  }
  if (ALLOWED_PRIVATE_SCHEMES.has(scheme)) return;
  throw oauthError(400, "invalid_redirect_uri", `Unregistered redirect_uri scheme: ${scheme}`);
}

// ── Dynamic Client Registration (RFC 7591) ──
// Only redirect_uris is required. These are public clients (PKCE), so no client_secret is issued.
function registerClient({ redirect_uris, client_name }) {
  if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) {
    throw oauthError(400, "invalid_redirect_uri", "redirect_uris is required");
  }
  for (const uri of redirect_uris) {
    assertSafeRedirectUri(uri);
  }
  const client_id = jwt.sign(
    { t: "occ", ru: redirect_uris, cn: client_name || null },
    secret(),
    { noTimestamp: false }
  );
  return {
    client_id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris,
    client_name: client_name || null,
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

// Verify the client_id (a JWT) and recover the registered redirect_uris from it.
function verifyClient(client_id) {
  let decoded;
  try { decoded = jwt.verify(client_id, secret()); } catch { throw oauthError(400, "invalid_client", "client_id is not valid"); }
  if (decoded.t !== "occ" || !Array.isArray(decoded.ru)) throw oauthError(400, "invalid_client", "client_id is not valid");
  return { redirectUris: decoded.ru, clientName: decoded.cn || null };
}

// ── Authorization endpoint(consent) ──
// Once the signed-in user consents, issue an authorization code (JWT, exp 60s).
function issueAuthCode({ userId, clientId, redirectUri, codeChallenge, codeChallengeMethod, scope }) {
  const { redirectUris } = verifyClient(clientId);
  if (!redirectUris.includes(redirectUri)) {
    throw oauthError(400, "invalid_request", "redirect_uri does not match a registered value");
  }
  // Re-checked at issue time, not only at registration. client_id is a signed JWT with no expiry, so
  // a client registered before the scheme allowlist existed still verifies and still carries whatever
  // redirect_uris it was granted then (SEC-15).
  assertSafeRedirectUri(redirectUri);
  if (codeChallengeMethod !== "S256" || !codeChallenge) {
    throw oauthError(400, "invalid_request", "A PKCE S256 code_challenge is required");
  }
  const grantedScopes = normalizeScopes(scope);
  const code = jwt.sign(
    {
      t: "oac",
      // Identifies this specific code so redemption can be recorded and refused a second time.
      jti: crypto.randomBytes(16).toString("hex"),
      uid: userId,
      cid: sha256hex(clientId),
      ru: redirectUri,
      cc: codeChallenge,
      ccm: "S256",
      scope: grantedScopes.join(" "),
    },
    secret(),
    { expiresIn: CODE_TTL_SECONDS }
  );
  return { code, grantedScopes };
}

// The consent screen now submits the scopes the user actually ticked, so an empty result can no
// longer be read as "the caller did not care". It used to fall back to the whole MCP set either way,
// which meant deselecting everything granted everything — the opposite of what the screen showed.
function normalizeScopes(scope) {
  const requested = scope ? String(scope).split(/[\s+]+/).filter(Boolean) : [];
  // Absent entirely: the client left the choice to the server, and the default is the full set.
  if (!requested.length) return MCP_SCOPES;
  const filtered = requested.filter(s => MCP_SCOPES.includes(s));
  // Asked for something, none of it grantable through this flow. Refuse rather than substitute.
  if (!filtered.length) {
    throw oauthError(400, "invalid_scope", `No requested scope can be granted here. Available: ${MCP_SCOPES.join(" ")}`);
  }
  return filtered;
}

// ── Token endpoint (grant_type=authorization_code) ──
// Verify the code (JWT) plus the PKCE code_verifier, then issue an itk_ access token.
async function redeemAuthCode({ code, codeVerifier, clientId, redirectUri }) {
  let decoded;
  try { decoded = jwt.verify(code, secret()); }
  catch (e) {
    const expired = e && e.name === "TokenExpiredError";
    throw oauthError(400, "invalid_grant", expired ? "The authorization code has expired" : "The authorization code is not valid");
  }
  if (decoded.t !== "oac") throw oauthError(400, "invalid_grant", "The authorization code is not valid");
  // client_id and redirect_uri are mandatory, not "compared when supplied" (SEC-12). Optional binding
  // meant a leaked code could be redeemed by any client, from any redirect target, simply by omitting
  // the fields — the binding was enforced only against callers that volunteered it.
  if (!clientId) throw oauthError(400, "invalid_request", "client_id is required");
  if (!redirectUri) throw oauthError(400, "invalid_request", "redirect_uri is required");
  if (decoded.cid !== sha256hex(clientId)) throw oauthError(400, "invalid_grant", "client_id mismatch");
  if (decoded.ru !== redirectUri) throw oauthError(400, "invalid_grant", "redirect_uri mismatch");

  // PKCE check: base64url(sha256(code_verifier)) === code_challenge
  if (!codeVerifier) throw oauthError(400, "invalid_request", "code_verifier is required");
  const computed = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const a = Buffer.from(computed);
  const b = Buffer.from(String(decoded.cc || ""));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw oauthError(400, "invalid_grant", "PKCE verification failed");
  }

  // Single use, decided by the database. A stateless code carries no record of having been spent, so
  // the same code and verifier could be exchanged for as many long-lived access tokens as the caller
  // liked inside the 60-second window. Claimed after PKCE passes, so a failed verifier does not burn
  // a legitimate user's code.
  if (!decoded.jti) throw oauthError(400, "invalid_grant", "The authorization code is not valid");
  const claimed = await getRepos().userRepo.claimOnce(
    `OAUTHCODE#${decoded.jti}`,
    (decoded.exp || Math.floor(Date.now() / 1000)) + 60
  );
  if (!claimed) throw oauthError(400, "invalid_grant", "The authorization code has already been used");

  const scopes = decoded.scope ? decoded.scope.split(" ").filter(Boolean) : MCP_SCOPES;
  const { clientName } = (() => { try { return verifyClient(clientId); } catch { return { clientName: null }; } })();
  const tokenRes = await authService.createApiToken(decoded.uid, {
    name: `${clientName || "MCP client"} (MCP)`,
    expiresAt: null,
    scopes,
  });

  return {
    access_token: tokenRes.token,
    token_type: "Bearer",
    scope: scopes.join(" "),
  };
}

module.exports = {
  MCP_SCOPES,
  assertSafeRedirectUri,
  registerClient,
  verifyClient,
  issueAuthCode,
  redeemAuthCode,
};
