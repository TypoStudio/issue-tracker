const svc = require("../services/oauthDeviceService");
const auditService = require("../services/auditService");
const { t, resolveRequestLocale } = require("../i18n");

// Where the consent screen lives. It is a page in the web app, not an API route, so deriving it from
// the request host only works when one origin serves both — true behind CloudFront or Caddy, false
// for a split deployment such as the docker-compose stack (api :4000, web :5173). There the device
// flow sent users to the API, which answers /oauth/device with the fallback stub: no app identity,
// no scope checkboxes, nothing to approve. FRONT_URL is the same setting the notification links
// already use; the request host stays the fallback for single-origin deployments.
function webAppOrigin(req) {
  const configured = process.env.FRONT_URL;
  if (configured && /^https?:\/\//.test(configured)) return configured.replace(/\/$/, "");
  const host = req.get("host") || "localhost:4000";
  const proto = req.get("x-forwarded-proto") || (req.secure ? "https" : "http");
  return `${proto}://${host}`;
}

exports.authorize = async (req, res, next) => {
  try {
    const { client_id, client_secret, scope } = req.body || {};
    if (!client_id) {
      return res.status(400).json({ error: "invalid_request", error_description: "client_id is required" });
    }
    const { deviceCode, userCode, expiresAt, scopes } = await svc.createDeviceCode({
      client_id, client_secret, scope,
      ip: req.ip || null,
      userAgent: req.headers?.["user-agent"] || null,
    });
    const verification_uri = `${webAppOrigin(req)}/oauth/device`;
    return res.json({
      device_code: deviceCode,
      user_code: userCode,
      verification_uri,
      verification_uri_complete: `${verification_uri}?user_code=${userCode}`,
      expires_in: svc.EXPIRES_SECONDS,
      interval: svc.INTERVAL_SECONDS,
      // The scopes recorded for this request — the client's own default when it sent none. This is
      // the ceiling, not the grant: the user still approves a subset of it on the consent screen.
      scope: scopes.join(" "),
    });
  } catch (e) {
    return res.status(e.statusCode || 500).json({ error: e.errorCode || "server_error", error_description: e.message });
  }
};

exports.token = async (req, res, next) => {
  try {
    const { grant_type, device_code, client_id, client_secret } = req.body || {};
    if (grant_type !== "urn:ietf:params:oauth:grant-type:device_code") {
      return res.status(400).json({ error: "unsupported_grant_type" });
    }
    if (!device_code || !client_id) {
      return res.status(400).json({ error: "invalid_request" });
    }
    const result = await svc.pollDeviceToken({ device_code, client_id, client_secret });
    return res.json(result);
  } catch (e) {
    return res.status(e.statusCode || 500).json({ error: e.errorCode || "server_error", error_description: e.message });
  }
};

// The consent screen's only source of truth. Everything it renders about the requesting app comes
// from here — the browser cannot pass a name, a publisher or a scope list of its own choosing.
exports.consentRequest = async (req, res, next) => {
  try {
    const userCode = req.params.user_code;
    if (!userCode) { const e = new Error(t("errors.oauth.user_code_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const data = await svc.getConsentRequest(userCode);
    auditService.recordFromReq(req, "oauth.device_consent_viewed", {
      meta: { clientId: data.client?.clientId, scopes: data.scopes.map(s => s.scope) },
    });
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.approve = async (req, res, next) => {
  try {
    const { user_code, approved_scopes, consent_version } = req.body || {};
    if (!user_code) { const e = new Error(t("errors.oauth.user_code_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const userId = req.user?.sub;
    if (!userId) { const e = new Error(t("errors.oauth.login_required", resolveRequestLocale(req))); e.statusCode = 401; throw e; }
    // Only the scopes the user ticked. `scopes` used to be accepted here and passed to the token
    // untouched, so the body — not the consent screen — decided what was granted.
    const result = await svc.approveByUserCode({
      user_code, userId,
      approvedScopes: approved_scopes,
      consentVersion: consent_version,
      req,
    });
    return res.json({ success: true, message: t("messages.oauth.device_approved", resolveRequestLocale(req)), data: result });
  } catch (e) { next(e); }
};

exports.deny = async (req, res, next) => {
  try {
    const { user_code } = req.body || {};
    if (!user_code) { const e = new Error(t("errors.oauth.user_code_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const result = await svc.denyByUserCode(user_code, { userId: req.user?.sub, req });
    return res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// Escapes a value for interpolation into an HTML body or a text node.
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// genUserCode() emits exactly ABCD-EFGH from a fixed alphabet, so anything else came from
// somewhere other than this server and is not echoed back at all (SEC-07).
const USER_CODE_RE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;

// Fallback approval page for deployments that serve the API without the web app. The real consent
// screen is the SPA route of the same path, which is what verification_uri points at.
exports.devicePage = async (req, res) => {
  const raw = String(req.query.user_code || "").toUpperCase();
  // Reflected XSS (SEC-07): the query value was interpolated raw into three places. toUpperCase()
  // is not a sanitizer — it leaves tags, event attributes and numeric character references intact.
  const code = USER_CODE_RE.test(raw) ? raw : "";
  const shown = escapeHtml(code || "(없음)");
  const inJson = escapeHtml(code);
  const consentUrl = `${webAppOrigin(req)}/oauth/device${code ? `?user_code=${code}` : ""}`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>에이전트 연결 — Issue Tracker</title>
<style>body{font-family:-apple-system,sans-serif;max-width:480px;margin:60px auto;padding:24px}h1{font-size:18px}code{background:#f0f0f0;padding:2px 6px;border-radius:4px;font-size:16px}.note{color:#666;font-size:13px;margin-top:24px}</style>
</head><body>
<h1>에이전트 연결 승인</h1>
<p>입력하신 코드: <code>${shown}</code></p>
<p>승인 화면은 웹 앱에 있습니다. 로그인한 브라우저에서 <a href="${escapeHtml(consentUrl)}">${escapeHtml(consentUrl)}</a>
로 접속하면 요청한 앱·게시자·요청 권한을 확인하고 허용할 권한을 골라 승인할 수 있습니다.</p>
<p>이 페이지는 웹 앱이 없는 배포를 위한 대체 안내입니다. API 로 직접 승인하려면 먼저
<code>GET /api/oauth/device/requests/${inJson}</code> 로 요청 내용을 확인한 뒤, 그 중 허용할 스코프만 보냅니다:</p>
<pre><code>POST /api/oauth/device/approve
Content-Type: application/json
Authorization: Bearer &lt;your-jwt&gt;

{"user_code": "${inJson}", "approved_scopes": ["issues:read"]}</code></pre>
<p class="note">요청하지 않은 스코프나 앱에 허용되지 않은 스코프는 서버가 거부합니다.</p>
</body></html>`;
  // Defense in depth for this inline-styled stub: no scripts, no external loads, no framing.
  res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.set("X-Content-Type-Options", "nosniff");
  res.type("text/html").send(html);
};
