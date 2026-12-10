// RLY-2-3 — thin handlers for /api/agent/devices/*. All policy lives in relayDeviceService.
//
// Three guards, and which routes they sit on is the authorization story of this surface:
//   requireRelayEnabled — with RELAY_AGENT_ENABLED off the surface does not exist at all (D6). A
//     404 rather than a 403: a disabled deployment should not confirm that the endpoint is there.
//     On every route here, including the ones below that take no session.
//   requireHumanActor   — enrolling a device registers a long-lived key on the owner's behalf, the
//     same class of action as minting an API token. scopePolicy already denies API tokens this
//     prefix; this catches the other non-human actor (an agent job token presented as a JWT-less
//     identity) and keeps the rule stated where it is read.
//   requirePairing      — RLY-4-10/RLY-4-11. The pairing-time routes name a ticket in the URL, and
//     this resolves it and refuses the three ways it can be spent. On `proposals` it is the *only*
//     guard, and what that route may do with it is correspondingly small — it files a proposal and
//     creates nothing. On `finalize` and the owner's proposal list it sits *under* the human guard,
//     and the service additionally checks that the caller is the ticket's owner.
const { t } = require("../i18n");
const svc = require("../services/relayDeviceService");
const {
  isRelayEnabled,
  RELAY_PROTOCOL_VERSIONS,
  relayDeploymentOrigin,
} = require("../config/relay");

function clientError(messageKey, statusCode, errorCode) {
  const e = new Error(messageKey);
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  return e;
}

function requireRelayEnabled(req, res, next) {
  if (!isRelayEnabled()) {
    return next(clientError(t("errors.relay.disabled"), 404, "RELAY_DISABLED"));
  }
  return next();
}

function requireHumanActor(req, res, next) {
  const type = (req.actor && req.actor.type) || "human";
  if (type !== "human") {
    return next(clientError(t("errors.relay.human_required"), 403, "RELAY_HUMAN_REQUIRED"));
  }
  return next();
}

// Resolves the pairing the URL names and refuses the three ways it can be spent (RLY-4-10).
//
// Everything downstream reads the org and the user off `req.relayPairing`, never off the request:
// the unauthenticated routes have no session at all, and on the authenticated ones taking the org
// from a header the caller controls would turn "holding this ticket" into "naming any org". What the
// authenticated routes add on top is the owner comparison, in the service.
async function requirePairing(req, res, next) {
  try {
    req.relayPairing = await svc.authorizePairing(req.params.pairingId);
    return next();
  } catch (err) {
    return next(err);
  }
}

// RLY-4-11 — the credential `GET /devices/pairings/:pairingId/result` is collected with.
//
//     Authorization: Relay-Pairing <deviceKeyId>.<tsMs>.<sig>
//
// Deliberately the same shape as `Relay-Device` (relayDeviceAuth) and deliberately a different
// scheme name: the two are checked against different payloads and one must never be presented as the
// other. `deviceKeyId` stands where `deviceId` does there because at collection time this server has
// issued no device id to the caller — the key is the only name both ends share.
//
// Parsed here and verified in the service, because the record the signature has to be checked
// against is a proposal on the pairing rather than a row this middleware could look up on its own.
const PAIRING_SCHEME = "Relay-Pairing";

function requirePairingCredential(req, res, next) {
  const header = String(req.headers.authorization || "");
  const sep = header.indexOf(" ");
  if ((sep === -1 ? header : header.slice(0, sep)) !== PAIRING_SCHEME) {
    return next(clientError(t("errors.relay.device_auth_required"), 401, "DEVICE_AUTH_REQUIRED"));
  }
  const raw = header.slice(sep + 1).trim();
  // Split from the left twice rather than on every `.`, so a base64 signature containing one is not
  // mistaken for a malformed header.
  const first = raw.indexOf(".");
  const second = first > 0 ? raw.indexOf(".", first + 1) : -1;
  if (first <= 0 || second <= first + 1 || second === raw.length - 1) {
    return next(clientError(t("errors.relay.device_auth_invalid"), 401, "DEVICE_AUTH_INVALID"));
  }
  req.relayPairingCredential = {
    deviceKeyId: raw.slice(0, first),
    tsMs: Number(raw.slice(first + 1, second)),
    signature: raw.slice(second + 1),
  };
  return next();
}

// The device-signed copy of a route that also exists for humans. `relayDeviceAuth` refuses anything
// that is not a `Relay-Device` credential, so without this a browser's DELETE would be answered 401
// by the device guard instead of falling through to the owner's route below it.
function deviceCredentialOnly(req, res, next) {
  return String(req.headers.authorization || "").startsWith("Relay-Device ")
    ? next()
    : next("route");
}

const who = (req) => ({ orgId: req.activeOrgId, userId: req.user && req.user.sub });

async function enroll(req, res, next) {
  try {
    const { browserPublicKey, browserKeyId, deviceName } = req.body || {};
    const data = await svc.enroll({ ...who(req), browserPublicKey, browserKeyId, deviceName });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-2-4: the relay app reads the pairing it was handed in the `sitk://pair` deep link.
// Since RLY-4-10 it does so with no `Authorization` header — `requirePairing` has already decided
// that the ticket is live, and public values are all this answers with.
async function getPairing(req, res, next) {
  try {
    const data = await svc.getPairing(req.relayPairing);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-4-11 step 1 — the app proposes. No credential, and nothing is created: see the service
// header for why possession of the pairing id may buy a proposal and may not buy a device.
async function propose(req, res, next) {
  try {
    const { devicePublicKey, deviceName, loopbackPort, protocolVersions, deviceSignature } = req.body || {};
    const data = await svc.proposeDevice({
      pairing: req.relayPairing,
      devicePublicKey,
      deviceName,
      loopbackPort,
      protocolVersions,
      deviceSignature,
    });
    // 202: accepted for a human to decide on, which is the honest status for a route whose whole
    // point is that it settles nothing.
    return res.status(202).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-4-11 step 2 — the owning browser reads what has been proposed, so a human can compare the SAS
// it derives from each proposal's key with the one the app's native window shows.
async function listProposals(req, res, next) {
  try {
    const data = await svc.listProposals({ pairing: req.relayPairing, ...who(req) });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-4-11 step 3 — the authenticated confirmation. The only route on this surface that creates a
// device or mints a token.
async function finalize(req, res, next) {
  try {
    const { deviceKeyId } = req.body || {};
    const data = await svc.finalizePairing({
      pairing: req.relayPairing,
      ...who(req),
      deviceKeyId,
      req,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-4-11 step 4 — the proposer collects. `relayPairingAuth` has already verified a fresh signature
// by the proposed key, so the service is handed the parsed credential rather than the header.
async function result(req, res, next) {
  try {
    const data = await svc.collectPairingResult({
      pairingId: req.params.pairingId,
      deviceKeyId: req.relayPairingCredential.deviceKeyId,
      tsMs: req.relayPairingCredential.tsMs,
      signature: req.relayPairingCredential.signature,
      method: req.method,
      path: (req.originalUrl || req.url || "").split("?")[0],
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

/// The app telling the server a human approved on that machine (RLY-5-23).
async function confirm(req, res, next) {
  try {
    const data = await svc.confirmProposal({
      pairingId: req.params.pairingId,
      deviceKeyId: req.relayPairingCredential.deviceKeyId,
      tsMs: req.relayPairingCredential.tsMs,
      signature: req.relayPairingCredential.signature,
      method: req.method,
      path: (req.originalUrl || req.url || "").split("?")[0],
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function list(req, res, next) {
  try {
    const data = await svc.listDevices(who(req));
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function revoke(req, res, next) {
  try {
    const data = await svc.revoke({ ...who(req), deviceId: req.params.deviceId, req });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-4-10 — the same revocation, asked for by the device itself (the app's 이 서버 연결 해제).
// `req.relayDevice` is the record the signature authenticated, so the id in the URL is not read for
// the same reason `heartbeat` does not read it.
async function revokeSelf(req, res, next) {
  try {
    const data = await svc.revokeSelf({ orgId: req.activeOrgId, device: req.relayDevice, req });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// IST-122 R — the device revoking one of its approved browsers. Same authority as `revokeSelf`.
async function revokeBrowserSelf(req, res, next) {
  try {
    const data = await svc.revokeBrowserSelf({
      orgId: req.activeOrgId,
      device: req.relayDevice,
      browserKeyId: req.params.browserKeyId,
      req,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// IST-62 — the device replacing its agent token after the server stopped accepting it. Same
// authority as `revokeSelf`: the record the signature authenticated, never the URL.
async function reissueAgentToken(req, res, next) {
  try {
    const data = await svc.reissueAgentToken({ orgId: req.activeOrgId, device: req.relayDevice, req });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// RLY-2-11. The one route here the device calls as itself: `relayDeviceAuth` has already verified
// the signature and put the record on `req.relayDevice`, so a user JWT no longer reaches this.
//
// `req.params.deviceId` is not re-read — it is the id the signature covers, and trusting the
// authenticated record instead means a mismatch between the two can never become a lookup.
async function heartbeat(req, res, next) {
  try {
    const { protocolVersions, runningConversations, deviceName } = req.body || {};
    const data = await svc.heartbeat({
      orgId: req.activeOrgId,
      device: req.relayDevice,
      protocolVersions,
      runningConversations,
      // A label and nothing more — no authority hangs off it, and the signature covering this body
      // is what says the device itself asked for the change (RLY-5-72).
      deviceName,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

/**
 * `GET /api/agent/relay/manifest` — the relay block of the manifest, without authentication.
 *
 * The same three fields `manifestService` puts under `relay`, and the app parses this and that one
 * with the same struct. It exists because the app has no credential for a server it has not paired
 * with yet, so it cannot read the authenticated `/manifest` it used to read here.
 */
function relayManifest(req, res) {
  res.json({
    success: true,
    data: {
      relay: {
        enabled: isRelayEnabled(),
        protocolVersions: RELAY_PROTOCOL_VERSIONS,
        deploymentOrigin: relayDeploymentOrigin(),
      },
    },
  });
}

module.exports = {
  relayManifest,
  requireRelayEnabled,
  requireHumanActor,
  requirePairing,
  requirePairingCredential,
  deviceCredentialOnly,
  enroll,
  getPairing,
  propose,
  listProposals,
  finalize,
  result,
  confirm,
  list,
  revoke,
  revokeSelf,
  revokeBrowserSelf,
  reissueAgentToken,
  heartbeat,
};
