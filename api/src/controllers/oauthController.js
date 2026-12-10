// OAuth 2.1 Authorization Code endpoints (register / authorize-consent / token).
// register and token are called directly by the OAuth client (Claude Desktop), so they return
// plain standard OAuth JSON — spec fields on success, { error, error_description } on failure —
// and deliberately skip the app response envelope.
// Only authorize (consent) is called by a signed-in site user, so it uses authMiddleware and the envelope.

const svc = require("../services/oauthService");

function sendOAuthError(res, e) {
  const status = e.statusCode || 500;
  return res.status(status).json({
    error: e.oauthError || "server_error",
    error_description: e.message || "internal error",
  });
}

// POST /api/oauth/register — Dynamic Client Registration (RFC 7591). No authentication.
exports.register = async (req, res) => {
  try {
    const { redirect_uris, client_name } = req.body || {};
    const out = svc.registerClient({ redirect_uris, client_name });
    return res.status(201).json(out);
  } catch (e) {
    return sendOAuthError(res, e);
  }
};

// POST /api/oauth/authorize — a signed-in user submits consent → an authorization code is issued.
// authMiddleware supplies req.user.sub. The response uses the app envelope ({ data: { redirect_to } }).
exports.authorizeConsent = async (req, res, next) => {
  try {
    const userId = req.user && req.user.sub;
    if (!userId) { const e = new Error("errors.oauth.login_required"); e.statusCode = 401; throw e; }
    const {
      client_id, redirect_uri, code_challenge,
      code_challenge_method, scope, state,
    } = req.body || {};
    if (!client_id || !redirect_uri) { const e = new Error("errors.oauth.client_id_redirect_required"); e.statusCode = 400; e.errorCode = "INVALID_REQUEST"; throw e; }

    const { code } = svc.issueAuthCode({
      userId,
      clientId: client_id,
      redirectUri: redirect_uri,
      codeChallenge: code_challenge,
      codeChallengeMethod: code_challenge_method,
      scope,
    });

    const url = new URL(redirect_uri);
    url.searchParams.set("code", code);
    if (state) url.searchParams.set("state", state);

    return res.json({ success: true, data: { redirect_to: url.toString() } });
  } catch (e) {
    // Service errors (oauthError) carry a statusCode, so hand them to next() for errorHandler.
    if (e.oauthError && !e.errorCode) e.errorCode = e.oauthError.toUpperCase();
    next(e);
  }
};

// POST /api/oauth/token — authorization_code grant → itk_ access token. No authentication
// (public client + PKCE).
exports.token = async (req, res) => {
  try {
    const { grant_type, code, redirect_uri, client_id, code_verifier } = req.body || {};
    if (grant_type !== "authorization_code") {
      return res.status(400).json({ error: "unsupported_grant_type" });
    }
    if (!code) {
      return res.status(400).json({ error: "invalid_request", error_description: "code is required" });
    }
    // Required, not optional: the code is bound to the client and redirect target at issue time, and
    // omitting them used to skip that binding entirely (SEC-12).
    if (!client_id) {
      return res.status(400).json({ error: "invalid_request", error_description: "client_id is required" });
    }
    if (!redirect_uri) {
      return res.status(400).json({ error: "invalid_request", error_description: "redirect_uri is required" });
    }
    const out = await svc.redeemAuthCode({
      code,
      codeVerifier: code_verifier,
      clientId: client_id,
      redirectUri: redirect_uri,
    });
    return res.json(out);
  } catch (e) {
    return sendOAuthError(res, e);
  }
};
