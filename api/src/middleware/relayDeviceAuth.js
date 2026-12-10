// RLY-2-11 — the third credential kind: a relay device authenticating as itself.
//
// `authMiddleware` knows two, both bearer tokens: an API token (`itk_…`) looked up by hash, and a
// JWT verified against JWT_SECRET. Both say "this human, or something acting for them". Neither
// fits a tray app that has to keep reporting in for days without a human at the keyboard: a bearer
// token that long-lived is a token worth stealing, and the enrolment already gave us something
// better — a P-256 key the server has the public half of and can never leak, because it never
// holds the private half at all (design §7.2).
//
//     Authorization: Relay-Device <deviceId>.<tsMs>.<sig>
//
// `sig` is ECDSA P-256/SHA-256, 64-byte r‖s, base64, over
// `"SITKRELAY-DEVAUTH-v2" ‖ lp(deploymentOrigin) ‖ lp(deviceId) ‖ lp(tsMs) ‖ lp(method) ‖ lp(path)
//  ‖ lp(sha256(body))`
// — see relayDeviceService.deviceAuthPayload for what each field buys.
//
// Stateless on purpose. There is no nonce store, so the same header replayed inside its 60-second
// window is accepted; what it can be replayed *as* is the one request it was signed for, on the one
// deployment it names — and since v2 (RLY-4-1 결함 5) that includes *with the one body it carried*.
// A nonce table would turn every heartbeat into a write, and the routes this guards are idempotent
// liveness reports where a duplicate means nothing.
//
// Mounted only on the device-only routes (agentRoutes), never as a fallback inside authMiddleware:
// a request that fails here must not fall through to the human path and be refused for the wrong
// reason, and a human route must not start accepting device signatures because somebody added a
// scheme to a shared parser.
const { t, resolveRequestLocale } = require("../i18n");
const svc = require("../services/relayDeviceService");

const SCHEME = "Relay-Device";

function authError(req, messageKey, statusCode, errorCode) {
  const e = new Error(t(messageKey, resolveRequestLocale(req)));
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  return e;
}

// `<deviceId>.<tsMs>.<sig>`. Split from the right twice rather than on every `.`, so a signature
// that happens to contain one is not mistaken for a malformed header.
function parseCredential(raw) {
  const first = raw.indexOf(".");
  if (first <= 0) return null;
  const second = raw.indexOf(".", first + 1);
  if (second <= first + 1 || second === raw.length - 1) return null;
  return {
    deviceId: raw.slice(0, first),
    tsMs: Number(raw.slice(first + 1, second)),
    signature: raw.slice(second + 1),
  };
}

async function relayDeviceAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const sep = header.indexOf(" ");
  const scheme = sep === -1 ? header : header.slice(0, sep);
  if (scheme !== SCHEME) {
    return next(authError(req, "errors.relay.device_auth_required", 401, "DEVICE_AUTH_REQUIRED"));
  }

  const credential = parseCredential(header.slice(sep + 1).trim());
  if (!credential) {
    return next(authError(req, "errors.relay.device_auth_invalid", 401, "DEVICE_AUTH_INVALID"));
  }

  // The org the device enrolled for. Not part of the signature — `deviceId` is only unique under
  // its org (D8) — so this is a lookup hint and naming the wrong one simply finds nothing.
  const orgId = req.headers["x-org-id"];
  if (!orgId) {
    return next(authError(req, "errors.org.no_active_org_context", 400, "NO_ACTIVE_ORG"));
  }

  // The path exactly as the signature covers it: mount prefix included, query string excluded.
  const path = (req.originalUrl || req.url || "").split("?")[0];

  // The body exactly as it arrived. `captureRawBody` below is what puts it here; a parsed object
  // re-serialised would hash to different bytes than the device signed (결함 5).
  const body = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.alloc(0);

  // C1 / R-2 (docs/relay-crypto-decision.md 재검토): a request that *declares* a body whose bytes we
  // did not capture is refused outright rather than hashed as empty.
  //
  // The hole this closes: `captureRawBody` is an `express.json({ verify })` hook, and body-parser
  // only runs `verify` when the content type is JSON. Send the same signed header with
  // `content-type: application/x-www-form-urlencoded` and `req.rawBody` is absent — so the payload
  // would be built over `sha256("")` — while `express.urlencoded` still fills `req.body` with the
  // attacker's values. Nothing was exploitable (the app always sends JSON, and no valid signature
  // over the empty hash exists for a route that carries data), but the defence would have been
  // hanging on a content-type header rather than on the signature, and RLY-4-2 puts `/events` and
  // `/commands/:id/ack` — both of which carry envelopes — behind this middleware.
  //
  // "Declares a body" is read the way HTTP defines it: a non-zero `content-length`, or a chunked
  // `transfer-encoding` where the length is unknown up front. A genuinely body-less request still
  // hashes the empty string, which is what the six-field payload layout expects.
  const declaresBody =
    Number(req.headers["content-length"] || 0) > 0 || !!req.headers["transfer-encoding"];
  if (declaresBody && !Buffer.isBuffer(req.rawBody)) {
    return next(authError(req, "errors.relay.device_auth_body_uncaptured", 400, "DEVICE_AUTH_BODY_UNCAPTURED"));
  }

  try {
    const device = await svc.authenticateDevice({
      orgId,
      deviceId: credential.deviceId,
      tsMs: credential.tsMs,
      signature: credential.signature,
      method: req.method,
      path,
      body,
    });
    req.relayDevice = device;
    // What the rest of the chain reads. `activeOrgId` is set here because softOrgContext runs off
    // `req.user` and never sees this request; `actor.type` is `device`, so a rule written for a
    // human ("only a signed-in user can do this") refuses rather than silently passing.
    req.activeOrgId = orgId;
    req.actor = { userId: device.ownerUserId, name: null, type: "device", tokenId: null };
    return next();
  } catch (err) {
    return next(err);
  }
}

// `express.json({ verify })` hook: keeps the raw bytes of a device-signed request so the signature
// can be checked against what actually arrived.
//
// Only for the `Relay-Device` scheme, so nothing else on the server starts holding a second copy of
// every request body. Installed in app.js, and in the tests that stand up their own express app —
// an app without it sees every signed request as body-less and refuses the ones that carry data.
relayDeviceAuth.captureRawBody = (req, _res, buf) => {
  if (String(req.headers.authorization || "").startsWith(`${SCHEME} `)) {
    req.rawBody = buf;
  }
};

module.exports = relayDeviceAuth;
