// RLY-2-3 — relay device enrolment (design-browser-desktop-agent.md §6 steps 1–3, §7 API table).
//
// Three parties and one short-lived ticket. The browser starts an enrolment and gets back a
// pairing id and the deployment origin; the desktop relay app learns the pairing id from the
// `sitk://` deep link, derives the confirmation code and shows it natively, and signs it with
// its long-lived identity key; the browser — the one authenticated party — confirms the same code
// and finalises. What the signature buys is the thing the design asks for in §7.2: the device key is
// not trusted because the server relayed it, but because whoever holds it proved they saw *this*
// pairing on *this* deployment with *this* browser key, and a human accepted that key on both
// screens.
//
// RLY-4-4 (condition C3) took the confirmation code away from this server. It used to be six random
// digits handed to both ends, which meant a deployment that substituted the browser's public key on
// the way to the app could still show the user two matching codes — the comparison looked like a
// check and was not one (RLY-4-1 결함 3). The code is now derived by both ends from the two public
// keys (`sasCode`), this server stores none, and the proposal/finalisation pair recomputes it only
// to verify the signature. The enrolment payload moved to v2 in the same change.
//
// The pairing is consumed exactly once (repo-level atomic), expires in five minutes, and is bound
// to the user and org that created it. The consume/expire shape follows oauthDeviceService, but no
// code is shared: that flow mints a credential for a third-party client, this one registers a key
// the server never gets to use.
//
// RLY-2-11 adds the second credential kind and the lease. Enrolment and listing stay the owning
// human's calls; `POST /devices/:deviceId/heartbeat` is the device's own, authenticated by a
// signature over the request rather than by a bearer token — see `authenticateDevice` and
// middleware/relayDeviceAuth.js.
//
// ── RLY-4-11: the pairing id proposes, an authenticated human finalises ─────────────────────────
//
// RLY-4-10 made the pairing id the *authorisation* for `POST /devices/:pairingId/approve`, and that
// was wrong. The signature that route demanded was by the key being registered, over a SAS whose
// every input the unauthenticated `GET /devices/pairings/:id` hands out — so it proved possession of
// a freshly generated key and never authorisation. Anyone holding the pairing id, which travels in a
// `sitk://` deep link (shell history, and whatever handler the OS decides owns the scheme),
// registered their own device and was handed the agent token. The honest browser detected the swap
// afterwards and revoked nothing. The RFC 8628 analogy used to justify it is inverted: there the
// `device_code` is minted by the device and never travels; here the credential itself travelled, and
// the canonical treatment of *that* shape is RFC 8252, which makes PKCE mandatory precisely because
// whoever intercepts a scheme handler must not be able to spend what they intercepted.
//
// So approval is split in two, and **only an authenticated party may create a device or mint a
// token**:
//
//   1. [`proposeDevice`] — `POST /devices/pairings/:pairingId/proposals`, no credential, rate
//      limited. It takes the device key, the loopback port and the `SITKRELAY-ENROLL-v2` signature
//      and writes **a proposal and nothing else**: no device, no token, no quota spend. Several may
//      exist at once; each is filed under its own key id and keeps its own SAS inputs. What it
//      proves is exactly what the signature can prove — this caller holds the private half of the
//      key it is proposing, and saw this pairing on this deployment with this browser key.
//   2. [`finalizePairing`] — `POST /devices/pairings/:pairingId/finalize`, **authenticated browser**
//      (`authMiddleware` + `requireHumanActor`), and the caller has to be the pairing's own owner.
//      It names one proposal by its `deviceKeyId`; an absent one is a 404 rather than a guess. Only
//      here is the pairing consumed, the device created, the token minted and the audit line
//      written. This is the step the human's comparison gates: the browser shows the SAS and the key
//      fingerprint of the proposal it is about to finalise, the app's native window shows the SAS it
//      derived, and the user confirms in **both** — the app's window because design §7.2 keeps
//      approval at the target machine, the browser's because at a first pairing the browser is the
//      only authenticated party and so it is the only one whose "yes" can carry authority.
//   3. [`collectPairingResult`] — `GET /devices/pairings/:pairingId/result`, authenticated by a
//      **fresh** `Relay-Pairing` signature from the proposal's own key over the pairing id, so only
//      the party that made that proposal can collect what the human approved. Until finalisation it
//      answers `pending`; a proposal that was not the finalised one is told `declined` and gets
//      nothing.
//
// RLY-4-10's actual goal survives: there is still no second sign-in in the app. What removes it is
// not "the ticket is a credential" but "the party that confirms is the browser session the user
// already has".
//
// [`authorizePairing`] is the guard for the unauthenticated pairing-time routes, and it is the only
// place the three refusals live.

const crypto = require("crypto");
const { t } = require("../i18n");
const { getRepos } = require("../repositories");
const { hasActiveMembership } = require("../utils/authz");
const { maskEmail } = require("./privacyMask");
const { recordAudit, extractCtxFromReq } = require("./auditService");
const { RELAY_PROTOCOL_VERSIONS, relayDeploymentOrigin, relayLimits } = require("../config/relay");

const repo = () => getRepos().deviceRepo;

const PAIRING_TTL_MS = 5 * 60 * 1000;
const HEARTBEAT_LEASE_MS = 60 * 1000;
// How often the app is told to come back. Four renewals per lease, so three may be lost — to a
// suspend, a flaky link, a slow reply — before the lease actually runs out (design §8).
const LEASE_RENEW_EVERY_MS = 15 * 1000;
// How far the device's own clock may be from ours on a signed request. Wide enough for an
// unsynchronised laptop, narrow enough that a captured header stops working within the minute.
const DEVICE_AUTH_SKEW_MS = 60 * 1000;
const MAX_NAME_LENGTH = 100;

// "SITKRELAY-ENROLL-v2" ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(confirmCode) ‖ lp(browserKeyId)
//                       ‖ lp(browserPub SEC1)
// v2 (RLY-4-1 결함 3 / 조건 C3): the browser **public key** was added and the label bumped with it.
// v1 covered the browser key *id* only, so this server could have handed the app a different public
// key under the same id and the app's signature would still have verified — exactly the
// substitution design §7.2 forbids ("서버가 보내 준 공개 키만으로 새 상대를 자동 신뢰하거나 키
// 변경을 자동 수락하지 않는다"). There is nothing to negotiate: the app and the deployment are
// released together.
const ENROLL_LABEL = "SITKRELAY-ENROLL-v2";
// "SITKRELAY-SAS-v1" ‖ lp(deploymentId) ‖ lp(pairingId) ‖ lp(browserPub SEC1) ‖ lp(devicePub SEC1)
// The confirmation code, derived rather than drawn — see `sasCode`.
const SAS_LABEL = "SITKRELAY-SAS-v1";
// Six digits, which is what a user will read off one screen and compare with another.
const SAS_DIGITS = 6;
// "SITKRELAY-DEVAUTH-v2" ‖ lp(deploymentOrigin) ‖ lp(deviceId) ‖ lp(tsMs) ‖ lp(method) ‖ lp(path)
//                        ‖ lp(sha256(body))
// v2 (RLY-4-1 결함 5): the body hash was added and the label bumped with it, so a v1 header — which
// covered the request line but not what it carried — can no longer verify anywhere.
const DEVAUTH_LABEL = "SITKRELAY-DEVAUTH-v2";
// "SITKRELAY-PAIRPOLL-v1" ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(deviceKeyId) ‖ lp(tsMs)
//                         ‖ lp(method) ‖ lp(path)
// RLY-4-11. What a proposer signs to collect the result of its own proposal. Same shape as
// DEVAUTH's, because the reasoning is the same one — the origin keeps a header signed for one
// deployment from working on another, the timestamp keeps it from working for long, the method and
// path keep it from being replayed as something else — with `deviceKeyId` where `deviceId` would be,
// since at this point the server has not issued a device id and the key is all either end has. Its
// own label, so an enrolment signature can never be presented as a collection one and vice versa.
const PAIRPOLL_LABEL = "SITKRELAY-PAIRPOLL-v1";
// How many proposals one pairing may hold (RLY-4-11). The proposal route is unauthenticated, so the
// row it appends to has to have a ceiling; five is well above the honest case (one app, retrying)
// and low enough that a pairing record stays small. A sixth is refused rather than evicting one —
// evicting would let a stranger push the honest app's proposal out of the list the human picks from.
const MAX_PROPOSALS = 5;

// `<prefix>_` + 22 base64url chars = 128 random bits (the v1 protocol README (removed in IST-122) §1).
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
// A P-256 coordinate is 32 bytes, i.e. 43 unpadded base64url chars.
const JWK_COORD_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(16).toString("base64url")}`;
}

function isId(value, prefix) {
  const s = String(value || "");
  return s.startsWith(`${prefix}_`) && ID_PATTERN.test(s.slice(prefix.length + 1));
}

function fail(messageKey, statusCode, errorCode) {
  const e = new Error(messageKey);
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  return e;
}

// The deployment origin is the namespace every relay id lives under (D8). Without it a device
// would be registered against nothing and the handshake transcript could not be built, so this is
// a configuration fault rather than a bad request. Only enrolment needs it: listing and revoking
// must keep working on a misconfigured deployment, because cutting a device off is exactly what an
// owner would be trying to do.
function requireDeploymentOrigin() {
  const origin = relayDeploymentOrigin();
  if (!origin) {
    throw fail(t("errors.relay.deployment_origin_missing"), 500, "RELAY_DEPLOYMENT_ORIGIN_MISSING");
  }
  return origin;
}

function requireOrg(orgId) {
  if (!orgId) throw fail(t("errors.org.no_active_org_context"), 400, "NO_ACTIVE_ORG");
  return orgId;
}

// A P-256 public JWK and nothing else. `d` is refused rather than ignored: a client that sent its
// private key would otherwise have it stored and mirrored back by GET /devices.
function normalizePublicJwk(jwk, errorCode) {
  const bad = () => fail(t("errors.relay.invalid_public_key"), 400, errorCode);
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) throw bad();
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") throw bad();
  if (typeof jwk.x !== "string" || typeof jwk.y !== "string") throw bad();
  if (!JWK_COORD_PATTERN.test(jwk.x) || !JWK_COORD_PATTERN.test(jwk.y)) throw bad();
  if (jwk.d !== undefined) throw bad();
  const out = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
  try {
    crypto.createPublicKey({ key: out, format: "jwk" });
  } catch {
    throw bad();
  }
  return out;
}

function normalizeName(name) {
  const s = String(name == null ? "" : name).trim();
  return s ? s.slice(0, MAX_NAME_LENGTH) : null;
}

function normalizeLoopbackPort(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw fail(t("errors.relay.invalid_loopback_port"), 400, "RELAY_INVALID_LOOPBACK_PORT");
  }
  return n;
}

// The device announces which wire versions it speaks; at least one has to be one we speak too,
// otherwise the registration could never carry a session (docs/relay-crypto-decision.md).
function normalizeProtocolVersions(versions) {
  const list = Array.isArray(versions) ? versions.map(Number).filter(Number.isInteger) : [];
  const shared = list.filter(v => RELAY_PROTOCOL_VERSIONS.includes(v));
  if (!shared.length) {
    throw fail(
      t("errors.relay.protocol_unsupported", undefined, { versions: RELAY_PROTOCOL_VERSIONS.join(", ") }),
      400,
      "RELAY_PROTOCOL_UNSUPPORTED"
    );
  }
  return [...new Set(list)];
}

// Length-prefixed binary, the same encoding as the handshake transcript in
// docs/relay-crypto-decision.md: u16 big-endian length ‖ UTF-8 bytes. JSON is not usable here —
// two languages do not agree on key order or whitespace, and the app signs bytes it built itself.
function lp(value) {
  const bytes = Buffer.from(String(value), "utf8");
  if (bytes.length > 0xffff) throw fail(t("errors.relay.invalid_public_key"), 400, "RELAY_INVALID_PUBLIC_KEY");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
}

// The same length prefix over raw bytes. `lp` stringifies, which is right for every field that is
// text and wrong for a digest.
function lpBytes(buf) {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}

// Uncompressed SEC1: 0x04 ‖ x ‖ y, 65 bytes. The form the handshake transcript, the SAS and the
// enrolment payload all use, because it is one canonical encoding of a point where JWK is a JSON
// object whose field order nobody guarantees across languages.
function publicSec1(jwk) {
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  if (x.length !== 32 || y.length !== 32) {
    throw fail(t("errors.relay.invalid_public_key"), 400, "RELAY_INVALID_PUBLIC_KEY");
  }
  return Buffer.concat([Buffer.from([0x04]), x, y]);
}

// The short authentication string the user compares between the relay app's native window and the
// browser (RLY-4-4, condition C3).
//
// **This server does not draw the code any more.** Until RLY-4-4 it was six random digits handed to
// both ends, which meant a deployment that substituted the browser's public key on the way to the app
// could still show the user two codes that matched (RLY-4-1 결함 3) — the comparison looked like a
// check and was not one. The code is now a function of **both** public keys and the pairing, so the
// number on the app's window depends on the key it is about to trust and the number in the browser
// depends on the key the browser actually holds. They agree only if nothing was swapped.
//
// It is computed here purely to *verify* the app's signature. Nothing returns it: a code this server
// could hand out is a code this server could choose.
//
// Truncation is the first four bytes of the digest as a big-endian u32 modulo 10^6. The resulting
// bias towards low codes is under 2.3e-7 and irrelevant — the SAS is not a secret to guess, it is a
// value both ends derive from the same inputs. What the six digits buy is that forging a *matching*
// code needs a second browser key whose SAS collides, i.e. about 10^6 offline P-256 keygens inside a
// five-minute, single-use pairing.
function sasCode({ deploymentOrigin, pairingId, browserPublicKey, devicePublicKey }) {
  const payload = Buffer.concat([
    Buffer.from(SAS_LABEL, "ascii"),
    lp(deploymentOrigin),
    lp(pairingId),
    lpBytes(publicSec1(browserPublicKey)),
    lpBytes(publicSec1(devicePublicKey)),
  ]);
  const digest = crypto.createHash("sha256").update(payload).digest();
  const head = digest.readUInt32BE(0);
  return String(head % 10 ** SAS_DIGITS).padStart(SAS_DIGITS, "0");
}

function enrollSignaturePayload({ deploymentOrigin, pairingId, confirmCode, browserKeyId, browserPublicKey }) {
  return Buffer.concat([
    Buffer.from(ENROLL_LABEL, "ascii"),
    lp(deploymentOrigin),
    lp(pairingId),
    lp(confirmCode),
    lp(browserKeyId),
    lpBytes(publicSec1(browserPublicKey)),
  ]);
}

// "SITKRELAY-DEVAUTH-v2" ‖ lp(deploymentOrigin) ‖ lp(deviceId) ‖ lp(tsMs) ‖ lp(method) ‖ lp(path)
//                        ‖ lp(sha256(body))
//
// The bytes a device signs to authenticate one request (RLY-2-11). Every field it binds answers a
// way the header could otherwise be lifted: the origin keeps a header signed for one deployment
// from working on another (D8), the timestamp keeps it from working for long, and the method and
// path keep a captured heartbeat from being replayed as a revocation.
//
// `path` is the request path as the server sees it — `/api/agent/devices/<id>/heartbeat` — with no
// query string. The label differs from ENROLL_LABEL so an enrolment signature can never be
// presented as an authentication one.
//
// `body` is the **raw request bytes**, never a re-serialisation of the parsed object: two JSON
// writers do not agree on spacing or on which characters to escape, so a hash over `JSON.stringify`
// would refuse honest requests. A request with no body hashes the empty string, which is why this
// takes a default rather than making the field optional in the layout — the payload always has six
// length-prefixed fields (RLY-4-1 결함 5).
//
// Without it, a captured header was good for any body on the same method and path for 60 seconds,
// and `PATCH /api/manage/triggers/me/jobs/:id` carries one that decides a job's outcome.
function deviceAuthPayload({ deploymentOrigin, deviceId, tsMs, method, path, body = Buffer.alloc(0) }) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  return Buffer.concat([
    Buffer.from(DEVAUTH_LABEL, "ascii"),
    lp(deploymentOrigin),
    lp(deviceId),
    lp(tsMs),
    lp(method),
    lp(path),
    lpBytes(crypto.createHash("sha256").update(raw).digest()),
  ]);
}

// "SITKRELAY-PAIRPOLL-v1" ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(deviceKeyId) ‖ lp(tsMs)
//                         ‖ lp(method) ‖ lp(path)
//
// The bytes a proposer signs to collect its own result (RLY-4-11). No body hash: the route is a GET
// and carries none, and a field that is always `sha256("")` is a field that says nothing.
function pairingPollPayload({ deploymentOrigin, pairingId, deviceKeyId, tsMs, method, path }) {
  return Buffer.concat([
    Buffer.from(PAIRPOLL_LABEL, "ascii"),
    lp(deploymentOrigin),
    lp(pairingId),
    lp(deviceKeyId),
    lp(tsMs),
    lp(method),
    lp(path),
  ]);
}

// A stable name for one public key, and the handle a proposal is filed and named under (RLY-4-11).
//
// `dk_` ‖ base64url(SHA-256(SEC1)) — the full digest, because this is an identifier the browser
// sends back to say *which* proposal the human approved, and a truncated one is a name two keys
// could share. The first eight characters after the prefix are exactly the fingerprint both screens
// already show (`key_fingerprint` in the app, `keyFingerprint` in the browser), so the value the
// user compares and the value the protocol carries are the same string in two lengths.
function deviceKeyIdFor(jwk) {
  const digest = crypto.createHash("sha256").update(publicSec1(jwk)).digest();
  return `dk_${digest.toString("base64url")}`;
}

// ECDSA P-256 / SHA-256 over the payload, 64-byte r‖s (never DER — the browser and the Rust app
// both produce the raw form, and accepting DER as well would mean two encodings of one signature).
function verifyDeviceSignature({ devicePublicKey, signature, payload }) {
  let sig;
  try {
    sig = Buffer.from(String(signature || ""), "base64");
  } catch {
    return false;
  }
  if (sig.length !== 64) return false;
  try {
    const key = crypto.createPublicKey({ key: devicePublicKey, format: "jwk" });
    return crypto.verify("sha256", payload, { key, dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

// What a caller is allowed to see about their own device. The browsers' public keys are left out:
// the list screen only needs to say which browsers are approved and when, and a key nobody reads is
// a key nobody can misuse.
function maskDevice(device) {
  if (!device) return null;
  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName || null,
    orgIds: device.orgIds || [],
    devicePublicKey: device.devicePublicKey,
    protocolVersions: device.protocolVersions || [],
    loopbackPort: device.loopbackPort == null ? null : device.loopbackPort,
    lastSeenAt: device.lastSeenAt || null,
    revokedAt: device.revokedAt || null,
    browsers: (device.browsers || []).map(b => ({
      browserKeyId: b.browserKeyId,
      approvedAt: b.approvedAt || null,
    })),
  };
}

// ── 1. the browser starts an enrolment ──────────────────────────────────────────────────────────

async function enroll({ orgId, userId, browserPublicKey, browserKeyId, deviceName }) {
  requireOrg(orgId);
  const deploymentOrigin = requireDeploymentOrigin();

  if (!isId(browserKeyId, "brw")) {
    throw fail(t("errors.relay.invalid_browser_key_id"), 400, "RELAY_INVALID_KEY_ID");
  }
  const jwk = normalizePublicJwk(browserPublicKey, "RELAY_INVALID_PUBLIC_KEY");

  const now = Date.now();
  const pairing = {
    pairingId: newId("pair"),
    orgId,
    userId,
    // Deliberately empty since RLY-4-4 (condition C3). The confirmation code is derived by both ends
    // from the two public keys (`sasCode`), so there is nothing for this server to draw and nothing
    // for it to store. The field stays because the repository contract and the postgres column are
    // RLY-4-2's and both are `NOT NULL`; writing "" is the honest value for "no code was issued".
    confirmCode: "",
    deploymentOrigin,
    browserPublicKey: jwk,
    browserKeyId,
    deviceName: normalizeName(deviceName),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PAIRING_TTL_MS).toISOString(),
  };
  await repo().createPairing(pairing);

  return {
    pairingId: pairing.pairingId,
    // No `confirmCode` (RLY-4-4, C3). The browser derives it once it knows the device's public key;
    // handing one out here would be this server choosing the number both ends compare.
    expiresAt: pairing.expiresAt,
    deploymentOrigin,
  };
}

// ── 1b. the app reads the pairing the deep link named ───────────────────────────────────────────

// The one guard the two pairing-time routes share (RLY-4-10). See the module header for why holding
// the pairing id is the authorisation, and note what it is *not*: it names the org and the user, so
// neither route reads either of them off the request.
//
// The three refusals are kept apart on purpose — the app tells "start again" (expired) from
// "somebody already approved this" (consumed) from "that is not a pairing" (not found), and an
// unknown id and a malformed one are the same answer so that guessing learns nothing.
async function authorizePairing(pairingId) {
  const id = String(pairingId || "");
  const pairing = isId(id, "pair") ? await repo().findPairing(id) : null;
  if (!pairing) {
    throw fail(t("errors.relay.pairing_not_found"), 404, "PAIRING_NOT_FOUND");
  }
  if (pairing.consumedAt) {
    throw fail(t("errors.relay.pairing_consumed"), 409, "PAIRING_CONSUMED");
  }
  if (new Date(pairing.expiresAt).getTime() <= Date.now()) {
    throw fail(t("errors.relay.pairing_expired"), 410, "PAIRING_EXPIRED");
  }
  return pairing;
}

// The `sitk://pair` link carries the pairing id and nothing else (design §6 step 2: "등록
// 식별자만 담은 … 장기 토큰, 명령, 로컬 경로는 URL에 넣지 않는다"), so the app has to ask the
// server for the browser key it must sign over and for who this pairing belongs to.
//
// **The minimum the native window needs, and the account is named without its address** (RLY-4-11,
// D3). The browser public key is public by construction and there is no confirm code to leak — since
// RLY-4-4 the server draws none — but the owner is another matter: in this product `userId` **is the
// e-mail** (`authService.js`: "UserID = email (same as Google)"), and `publicController` says in as
// many words that the real userId must never leak, which is why every other unauthenticated route
// substitutes a pseudonymous id. This one used to send the address twice, in the clear, to anyone
// holding a ticket.
//
// So the window is given a display name and a `maskEmail`-ed address — enough to answer "which
// account am I attaching this computer to" — and the real `userId` moves to the *authenticated*
// collection step, which is where the app reads it for `Enrollment.account_user_id`. `orgId` stays:
// it is an opaque `org_…` handle rather than a person, and the window names the organisation.
//
// The stored `confirmCode` column is written as "" by `enroll` and is deliberately not read here.
async function getPairing(pairing) {
  const owner = await getRepos().userRepo.getById(pairing.userId).catch(() => null);
  return {
    pairingId: pairing.pairingId,
    browserKeyId: pairing.browserKeyId,
    browserPublicKey: pairing.browserPublicKey,
    expiresAt: pairing.expiresAt,
    // The app compares this with the `deployment` it read from the deep link before it shows
    // anything: a link that names one server for a pairing issued by another is refused (D8).
    deploymentOrigin: pairing.deploymentOrigin,
    orgId: pairing.orgId,
    userName: (owner && owner.name) || null,
    userEmail: maskEmail((owner && owner.email) || "") || null,
    deviceName: pairing.deviceName || null,
    // IST-122 R: the app refuses a link whose pairing is older than a minute when the link arrives —
    // the browser opens the link the moment it starts the pairing, so an older one was replayed.
    createdAt: pairing.createdAt || null,
  };
}

// ── 2. the app proposes, the authenticated browser finalises, the app collects (RLY-4-11) ───────

// Step 2a — `POST /devices/pairings/:pairingId/proposals`, no credential.
//
// Writes **a proposal and nothing else**. No device is created, no token is minted and no device
// quota is spent, because none of that may happen on the word of a caller who holds nothing but the
// pairing id. What the signature buys is the one thing a signature can buy here: whoever sent this
// holds the private half of the key in it, and derived the SAS from *this* pairing on *this*
// deployment with *this* browser key. That is a statement about a key, not a permission, so it is
// filed as a statement and left for a human to accept.
//
// Several proposals may coexist and all are kept. Dropping the older one on a second arrival would
// hand a stranger a way to push the honest app out of the list the human chooses from; refusing the
// sixth keeps the record bounded without that.
async function proposeDevice({ pairing, devicePublicKey, deviceName, loopbackPort, protocolVersions, deviceSignature }) {
  const deploymentOrigin = requireDeploymentOrigin();
  const origin = pairing.deploymentOrigin || deploymentOrigin;

  const deviceJwk = normalizePublicJwk(devicePublicKey, "RELAY_INVALID_PUBLIC_KEY");
  const port = normalizeLoopbackPort(loopbackPort);
  const versions = normalizeProtocolVersions(protocolVersions);

  // The code the app showed, recomputed from the two keys rather than looked up (C3). This server
  // stores no code, so there is nothing here to substitute: if the browser key the app derived its
  // code from is not the one on this pairing, the payload differs and the signature fails.
  const confirmCode = sasCode({
    deploymentOrigin: origin,
    pairingId: pairing.pairingId,
    browserPublicKey: pairing.browserPublicKey,
    devicePublicKey: deviceJwk,
  });
  const ok = verifyDeviceSignature({
    devicePublicKey: deviceJwk,
    signature: deviceSignature,
    payload: enrollSignaturePayload({
      deploymentOrigin: origin,
      pairingId: pairing.pairingId,
      confirmCode,
      browserKeyId: pairing.browserKeyId,
      browserPublicKey: pairing.browserPublicKey,
    }),
  });
  if (!ok) {
    throw fail(t("errors.relay.enroll_signature_invalid"), 400, "ENROLL_SIGNATURE_INVALID");
  }

  const proposal = {
    deviceKeyId: deviceKeyIdFor(deviceJwk),
    devicePublicKey: deviceJwk,
    deviceName: normalizeName(deviceName),
    loopbackPort: port,
    protocolVersions: versions,
    deviceSignature: String(deviceSignature),
    proposedAt: new Date().toISOString(),
  };

  // Same key proposing twice replaces its own row rather than adding a second — a retry after a
  // dropped response is the honest case, and two rows for one key would be two names for one thing.
  const stored = await repo().putPairingProposal(pairing.pairingId, {
    orgId: pairing.orgId,
    proposal,
    maxProposals: MAX_PROPOSALS,
  });
  if (!stored) {
    throw fail(t("errors.relay.proposal_limit", undefined, { max: MAX_PROPOSALS }), 429, "RELAY_PROPOSAL_LIMIT");
  }

  return {
    pairingId: pairing.pairingId,
    deviceKeyId: proposal.deviceKeyId,
    expiresAt: pairing.expiresAt,
  };
}

// What the owning browser is shown so a human can pick one (RLY-4-11).
//
// No SAS is sent, deliberately, and for the same reason RLY-4-4 took the confirm code away from this
// server: a code this server could hand out is a code this server could choose. The browser derives
// it from `devicePublicKey` here and **its own** signing key, so a substituted device key produces a
// number that does not match the app's window and the human is the one who notices.
//
// The signature is not sent either. It is verified here at proposal time and again at finalisation;
// echoing it back would only be a value for a screen to ignore.
function maskProposal(proposal) {
  return {
    deviceKeyId: proposal.deviceKeyId,
    devicePublicKey: proposal.devicePublicKey,
    deviceName: proposal.deviceName || null,
    loopbackPort: proposal.loopbackPort,
    protocolVersions: proposal.protocolVersions || [],
    proposedAt: proposal.proposedAt || null,
    // When the human on that machine approved it (RLY-5-23). The browser finalises on this rather
    // than asking for a second click on the same comparison.
    confirmedAt: proposal.confirmedAt || null,
  };
}

// Step 2b — `GET /devices/pairings/:pairingId/proposals`, the owning browser's poll.
//
// Owner-scoped like everything else the browser calls: a pairing that is not this caller's is "not
// found", never "forbidden", so a ticket holder with a session of their own learns nothing about
// somebody else's enrolment.
async function listProposals({ pairing, orgId, userId }) {
  assertPairingOwner(pairing, orgId, userId);
  return {
    pairingId: pairing.pairingId,
    expiresAt: pairing.expiresAt,
    browserKeyId: pairing.browserKeyId,
    proposals: (pairing.proposals || []).map(maskProposal),
  };
}

// The owner check the two authenticated pairing routes share. 404 rather than 403 for the reason
// `getOwnedDevice` gives: the existence of somebody else's pairing is not this caller's business.
function assertPairingOwner(pairing, orgId, userId) {
  if (!pairing || pairing.userId !== userId || pairing.orgId !== orgId) {
    throw fail(t("errors.relay.pairing_not_found"), 404, "PAIRING_NOT_FOUND");
  }
  return pairing;
}

// Step 2c — `POST /devices/pairings/:pairingId/finalize`, **authenticated browser**.
//
// The whole of RLY-4-11 is this function being the only one that creates a device or mints a token,
// and its caller being a signed-in human who owns the ticket. Everything a stolen pairing id can
// reach stops one step short of here.
//
// One proposal is named and it has to exist: ambiguity is refused rather than guessed, because
// "whichever one is newest" would be the server choosing which computer the user just approved.
async function finalizePairing({ pairing, orgId, userId, deviceKeyId, req = null }) {
  requireOrg(orgId);
  assertPairingOwner(pairing, orgId, userId);
  const deploymentOrigin = requireDeploymentOrigin();
  const origin = pairing.deploymentOrigin || deploymentOrigin;

  const proposal = (pairing.proposals || []).find(p => p.deviceKeyId === String(deviceKeyId || ""));
  if (!proposal) {
    throw fail(t("errors.relay.proposal_not_found"), 404, "RELAY_PROPOSAL_NOT_FOUND");
  }

  // Checked again rather than trusted from the row. `proposeDevice` already verified it, but this is
  // the call that issues a credential, and a verification that happened in another request against a
  // record that has been to the database and back is not a verification this one performed.
  const deviceJwk = normalizePublicJwk(proposal.devicePublicKey, "RELAY_INVALID_PUBLIC_KEY");
  const confirmCode = sasCode({
    deploymentOrigin: origin,
    pairingId: pairing.pairingId,
    browserPublicKey: pairing.browserPublicKey,
    devicePublicKey: deviceJwk,
  });
  const ok = verifyDeviceSignature({
    devicePublicKey: deviceJwk,
    signature: proposal.deviceSignature,
    payload: enrollSignaturePayload({
      deploymentOrigin: origin,
      pairingId: pairing.pairingId,
      confirmCode,
      browserKeyId: pairing.browserKeyId,
      browserPublicKey: pairing.browserPublicKey,
    }),
  });
  if (!ok) {
    throw fail(t("errors.relay.enroll_signature_invalid"), 400, "ENROLL_SIGNATURE_INVALID");
  }

  // D9. The ticket may be five minutes old and a withdrawal may have happened inside that window.
  // A path that issues an unexpiring credential asks at the moment it issues one, not only later on
  // the lease. Before the pairing is consumed, so a refusal does not burn the ticket.
  await assertOwnerStillEntitled({ ownerUserId: userId, orgIds: [orgId] });

  // IST-75: this owner's previous registration of this computer, in any org.
  //
  // The app keeps one registration per (deployment, account), so a second account pairing the same
  // computer is a second connection that lives beside the first — superseding it would take the
  // first account's trigger jobs away. The same account pairing again (in this org or another) is
  // a replacement on the app side, so its earlier rows and their unexpiring tokens go here; the
  // search has to cover every org the owner belongs to, or a re-pairing under another org leaves
  // the previous device and token live with nothing on the app pointing at them. Matched on the
  // device key id or, for rows written before `deviceKeyId` existed, the public key — so a second
  // *computer* of the same person is still a separate registration.
  const ownerRecord = await getRepos().userRepo.getById(userId);
  const ownerOrgIds = [orgId, ...((ownerRecord && ownerRecord.memberships) || []).map(m => m && m.orgId)]
    .filter((id, i, all) => id && all.indexOf(id) === i);
  const ownedByOrg = await Promise.all(ownerOrgIds.map(async (id) =>
    ((await repo().listDevicesByOwner(id, userId)) || [])
      .filter(d => !d.revokedAt)
      .map(d => ({ device: d, orgId: id }))));
  const supersededEntries = ownedByOrg.flat()
    .filter(({ device: d }) =>
      (proposal.deviceKeyId && d.deviceKeyId === proposal.deviceKeyId) || samePublicKey(d.devicePublicKey, deviceJwk))
    .filter((e, i, all) => all.findIndex(x => x.device.deviceId === e.device.deviceId) === i);
  const superseded = supersededEntries.map(e => e.device);
  const owned = (ownedByOrg[0] || []).map(e => e.device);

  // RLY-4-2 quota: how many computers one person may have connected at once (design §7.4). Counted
  // over this owner's live devices in this org, minus the ones this pairing replaces.
  const limits = relayLimits();
  const live = owned.filter(d => !superseded.some(s => s.deviceId === d.deviceId));
  if (live.length >= limits.maxDevices) {
    throw fail(
      t("errors.relay.device_limit", undefined, { max: limits.maxDevices }),
      429,
      "RELAY_DEVICE_LIMIT"
    );
  }

  // Claim first, write the device second. Two finalisations arriving together both saw an unconsumed
  // pairing above; only the one whose conditional write lands gets to register a device.
  const claimed = await repo().consumePairing(pairing.pairingId, { userId, orgId });
  if (!claimed) {
    throw fail(t("errors.relay.pairing_consumed"), 409, "PAIRING_CONSUMED");
  }

  const nowIso = new Date().toISOString();
  // IST-122 R: the browsers the app approved for the registration this one replaces (same computer,
  // same owner, this org) stay approved — the app keeps their approvals across a re-pairing, and the
  // relay checks membership of this list before it queues a command or a key envelope for one. Without
  // this, pairing a second browser cut the first off the relayed path while the app still trusted it.
  // Revoked rows are not carried; the newly paired browser is always first.
  const carried = supersededEntries
    .filter(e => e.orgId === orgId)
    .flatMap(e => e.device.browsers || [])
    .filter(b => b && b.browserKeyId && !b.revokedAt && b.browserKeyId !== claimed.browserKeyId)
    .filter((b, i, all) => all.findIndex(x => x.browserKeyId === b.browserKeyId) === i)
    .map(b => ({ browserKeyId: b.browserKeyId, browserPublicKey: b.browserPublicKey, approvedAt: b.approvedAt || nowIso }));
  const device = {
    deviceId: newId("dev"),
    ownerUserId: userId,
    // One org per registration: `deviceId` is issued by this deployment for this org, and the same
    // physical computer enrols again elsewhere rather than widening this record (D8).
    orgIds: [orgId],
    deploymentOrigin: claimed.deploymentOrigin || deploymentOrigin,
    devicePublicKey: deviceJwk,
    deviceKeyId: proposal.deviceKeyId,
    deviceName: proposal.deviceName || normalizeName(claimed.deviceName),
    protocolVersions: proposal.protocolVersions || [],
    browsers: [{
      browserKeyId: claimed.browserKeyId,
      browserPublicKey: claimed.browserPublicKey,
      approvedAt: nowIso,
    }, ...carried],
    loopbackPort: proposal.loopbackPort,
    createdAt: nowIso,
    lastSeenAt: nowIso,
    revokedAt: null,
  };
  await repo().createDevice(device);

  // The decision, filed for the proposer to collect with a signature of its own (step 2d): which
  // proposal the human chose and which device it made. **Not the credential** — RLY-4-12 (N2) moved
  // the minting to the collection, so that no raw `itk_` is ever written to a database. Everything
  // else in this product stores `sha256(secret)` and returns the original once; a token sitting in
  // a pairing row until someone collects it (or until the ttl gets to it, which on dynamo can be
  // hours late) was the one exception.
  //
  // It is not returned to the browser either: the browser is not the party that needs it, and a
  // credential that passes through a screen it has no use for is a credential in one more place.
  await repo().recordPairingResult(pairing.pairingId, {
    orgId,
    result: {
      deviceKeyId: proposal.deviceKeyId,
      deviceId: device.deviceId,
      finalizedAt: nowIso,
    },
  });

  // D8 — the audit line. This product records a CRM reveal; a path that registers a computer and
  // issues an unexpiring organisation-scoped credential had better record that too, or an admin
  // asking "when was this device enrolled and who confirmed it" has nowhere to look.
  recordRelayAudit(req, "relay.device_enrolled", userId, orgId, {
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    deviceKeyId: proposal.deviceKeyId,
    pairingId: pairing.pairingId,
    browserKeyId: claimed.browserKeyId,
    supersededDeviceIds: superseded.map(d => d.deviceId),
  });

  // The registrations this one replaced, and their credentials, after the new pair exists — so a
  // failure in between leaves the user with two working registrations rather than none.
  for (const { device: old, orgId: oldOrgId } of supersededEntries) {
    await revokeDeviceAndToken(oldOrgId, old.deviceId, old.ownerUserId);
    recordRelayAudit(req, "relay.device_revoked", old.ownerUserId, oldOrgId, {
      deviceId: old.deviceId,
      reason: "superseded",
      bySupersedingDeviceId: device.deviceId,
    });
  }

  return {
    deviceId: device.deviceId,
    devicePublicKey: device.devicePublicKey,
    deviceKeyId: proposal.deviceKeyId,
    loopbackPort: device.loopbackPort,
    deviceName: device.deviceName,
    protocolVersions: device.protocolVersions,
    // Echoed so the browser can check that what was bound is what it derived a code for (C3).
    browserKeyId: claimed.browserKeyId,
    supersededDeviceIds: superseded.map(d => d.deviceId),
  };
}

// Step 2d — `GET /devices/pairings/:pairingId/result`, authenticated by the proposal's own key.
//
// Four answers and no fifth. `pending` until a human finalises; `declined` for a proposal that was
// not the one chosen, which is what a stolen pairing id ends up being told; the result once, to the
// proposer that the human actually approved; and `collected` to that same proposer afterwards,
// which is how an app whose answer was lost in flight learns that the credential was issued rather
// than being left to time out (RLY-4-12, N1 — `auth/pairing.rs` ends on it).
//
// The credential is a **fresh** signature — `PAIRPOLL` over the pairing id with a timestamp inside
// the sixty-second window — so replaying the proposal body collects nothing, and only the holder of
// the proposed private key can collect what that proposal was approved for.
// Step 2c — `POST /devices/pairings/:pairingId/confirm`, the app saying a human approved on that
// machine (RLY-5-23).
//
// Same credential as the result poll: a fresh `Relay-Pairing` signature by the proposal's own key,
// so a proposal can only be confirmed by whoever made it. It records one timestamp and nothing
// else — no device, no token, no quota — and the browser's `finalize` is still the only call that
// creates anything.
//
// What it changes is *who clicks*. Both screens show the same code from the moment the proposal is
// filed, and the person compares them once, on the machine. Asking them to click a second time in
// the browser adds no check: the browser has nothing to compare that the app did not already put in
// front of them. So the browser follows this flag instead of asking again.
async function confirmProposal({ pairingId, deviceKeyId, tsMs, signature, method, path, nowMs = Date.now() }) {
  const deploymentOrigin = requireDeploymentOrigin();

  const id = String(pairingId || "");
  const pairing = isId(id, "pair") ? await repo().findPairing(id) : null;
  if (!pairing) {
    throw fail(t("errors.relay.pairing_not_found"), 404, "PAIRING_NOT_FOUND");
  }
  const proposal = (pairing.proposals || []).find(p => p.deviceKeyId === String(deviceKeyId || ""));

  if (!Number.isInteger(tsMs) || Math.abs(nowMs - tsMs) > DEVICE_AUTH_SKEW_MS) {
    throw fail(t("errors.relay.device_auth_skew"), 401, "DEVICE_AUTH_SKEW");
  }
  const ok = proposal && verifyDeviceSignature({
    devicePublicKey: proposal.devicePublicKey,
    signature,
    payload: pairingPollPayload({
      deploymentOrigin: pairing.deploymentOrigin || deploymentOrigin,
      pairingId: pairing.pairingId,
      deviceKeyId: proposal.deviceKeyId,
      tsMs,
      method,
      path,
    }),
  });
  if (!ok) {
    throw fail(t("errors.relay.device_auth_invalid"), 401, "DEVICE_AUTH_INVALID");
  }
  if (new Date(pairing.expiresAt).getTime() <= nowMs) {
    throw fail(t("errors.relay.pairing_expired"), 410, "PAIRING_EXPIRED");
  }

  // Idempotent: the first confirmation is the one that counts, and a retry after a lost response
  // must not look like a second person agreeing.
  if (proposal.confirmedAt) {
    return { confirmedAt: proposal.confirmedAt };
  }

  // The same call `proposeDevice` makes, and for the same reason: a proposal for a key that already
  // has a row replaces that row. Mutating the object in hand is not enough — it is a copy of what
  // the store holds, and the store is what the browser's poll reads.
  const confirmedAt = new Date(nowMs).toISOString();
  const stored = await repo().putPairingProposal(pairing.pairingId, {
    orgId: pairing.orgId,
    proposal: { ...proposal, confirmedAt },
    maxProposals: MAX_PROPOSALS,
  });
  if (!stored) {
    // The ticket went away between the read above and this write — consumed, or expired.
    throw fail(t("errors.relay.pairing_expired"), 410, "PAIRING_EXPIRED");
  }
  return { confirmedAt };
}

async function collectPairingResult({ pairingId, deviceKeyId, tsMs, signature, method, path, nowMs = Date.now() }) {
  const deploymentOrigin = requireDeploymentOrigin();

  const id = String(pairingId || "");
  const pairing = isId(id, "pair") ? await repo().findPairing(id) : null;
  if (!pairing) {
    throw fail(t("errors.relay.pairing_not_found"), 404, "PAIRING_NOT_FOUND");
  }
  const proposal = (pairing.proposals || []).find(p => p.deviceKeyId === String(deviceKeyId || ""));

  if (!Number.isInteger(tsMs) || Math.abs(nowMs - tsMs) > DEVICE_AUTH_SKEW_MS) {
    throw fail(t("errors.relay.device_auth_skew"), 401, "DEVICE_AUTH_SKEW");
  }
  // Same ordering as `authenticateDevice`: the signature decides before anything else does, so the
  // difference between "no such proposal" and "bad signature" cannot be used to ask whether a key is
  // on a pairing.
  const ok = proposal && verifyDeviceSignature({
    devicePublicKey: proposal.devicePublicKey,
    signature,
    payload: pairingPollPayload({
      deploymentOrigin: pairing.deploymentOrigin || deploymentOrigin,
      pairingId: pairing.pairingId,
      deviceKeyId: proposal.deviceKeyId,
      tsMs,
      method,
      path,
    }),
  });
  if (!ok) {
    throw fail(t("errors.relay.device_auth_invalid"), 401, "DEVICE_AUTH_INVALID");
  }

  const result = pairing.result || null;
  if (!result) {
    // An expired ticket nobody finalised is finished, and saying so is how the app stops polling.
    if (new Date(pairing.expiresAt).getTime() <= nowMs) {
      throw fail(t("errors.relay.pairing_expired"), 410, "PAIRING_EXPIRED");
    }
    return { status: "pending" };
  }
  if (result.deviceKeyId !== proposal.deviceKeyId) {
    // The human approved a different computer. Told plainly rather than left to time out, because
    // "somebody else was approved on this ticket" is exactly what a user of *this* app should see.
    return { status: "declined" };
  }

  // RLY-4-12 (N2). This is where the credential is minted, and the reason is that a token minted at
  // finalisation has to be stored somewhere until somebody comes for it. Nothing about the authority
  // changes: a human already approved this proposal, and the caller has just proved it holds the key
  // that was approved.
  //
  // D9, and now at the moment that matters. `finalizePairing` asks the same question because it
  // creates a device; this asks it because it issues an unexpiring credential, and the ticket may
  // have outlived the membership by the five minutes it is allowed to live. Before the claim, so a
  // refusal does not spend the ticket.
  await assertOwnerStillEntitled({ ownerUserId: pairing.userId, orgIds: [pairing.orgId] });

  // The device the token binds to has to still be live. Between finalisation and collection the
  // owner may have revoked it, or a second pairing of the same computer may have superseded it (D4).
  // Minting onto a revoked row would leave a working credential that `revokeDeviceAndToken` has
  // already been past — the one thing binding a token to a device exists to prevent.
  const device = await repo().getDevice(pairing.orgId, result.deviceId);
  if (!device || device.revokedAt) {
    throw fail(t("errors.relay.device_revoked"), 410, "DEVICE_REVOKED");
  }

  // One-time, like every other `itk_` token — except that what is claimed here is the *right to
  // mint* rather than a stored secret. `claimPairingResult` marks the row collected under the same
  // atomic condition the token used to be cleared under (dynamo: conditional write + ALL_OLD;
  // postgres: FOR UPDATE), so two pollers arriving together cannot both mint.
  //
  // If the mint throws after the claim, the ticket is spent and the next poll is told `collected` —
  // the same state, and the same sentence to the user, as a response lost in flight.
  const claimed = await repo().claimPairingResult(pairing.pairingId, {
    orgId: pairing.orgId,
    deviceKeyId: proposal.deviceKeyId,
  });
  const agentToken = claimed
    ? await mintAgentToken({
      userId: pairing.userId,
      device,
      deploymentOrigin: pairing.deploymentOrigin || deploymentOrigin,
    })
    : null;
  const owner = await getRepos().userRepo.getById(pairing.userId).catch(() => null);
  return {
    status: agentToken ? "approved" : "collected",
    deviceId: result.deviceId,
    orgId: pairing.orgId,
    // The real address, on the authenticated half of the flow (D3). This is the value the app files
    // as `Enrollment.account_user_id`, and it is handed to the one party that proved it holds the
    // key a human just approved.
    userId: pairing.userId,
    userName: (owner && owner.name) || null,
    userEmail: (owner && owner.email) || null,
    agentToken,
  };
}

// Fire-and-forget audit line for the relay device paths (D8). `recordAudit` swallows its own
// failures; this adds the request context when there is a request to take it from, because the
// signed/unauthenticated paths have no `req.currentUser` for `recordFromReq` to read.
function recordRelayAudit(req, eventType, subjectUserId, orgId, meta) {
  if (!subjectUserId) return;
  const ctx = extractCtxFromReq(req);
  recordAudit(subjectUserId, {
    eventType,
    actorUserId: subjectUserId,
    orgId: orgId || null,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    meta,
  }).catch(() => { /* auditing must not fail the call it is recording */ });
}


// Two P-256 public JWKs naming the same point. Compared on the coordinates rather than by
// serialising: both have already been through `normalizePublicJwk`, so the only fields that exist
// are the four this reads.
function samePublicKey(a, b) {
  return !!a && !!b && a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

// ── 3. the owner's own list, revocation and liveness ────────────────────────────────────────────

async function listDevices({ orgId, userId }) {
  requireOrg(orgId);
  const devices = await repo().listDevicesByOwner(orgId, userId);
  return (devices || []).map(maskDevice);
}

// Somebody else's device is "not found", in this org or any other. The owner check is what stands
// between a colleague and the ability to cut off a running agent.
async function getOwnedDevice(orgId, userId, deviceId) {
  const device = await repo().getDevice(orgId, deviceId);
  if (!device || device.ownerUserId !== userId) {
    throw fail(t("errors.relay.device_not_found"), 404, "DEVICE_NOT_FOUND");
  }
  return device;
}

// Idempotent: revoking an already-revoked device answers the same way, because the caller's intent
// is already true. The agent token minted with the device goes with it (RLY-4-10) — a device that
// has been cut off must not leave behind a bearer credential that still reads and writes issues,
// and the token records which device it belongs to precisely so this can find it.
async function revoke({ orgId, userId, deviceId, req = null }) {
  requireOrg(orgId);
  const device = await getOwnedDevice(orgId, userId, deviceId);
  const { revokedAt, tokensRevoked } = await revokeDeviceAndToken(orgId, deviceId, device.ownerUserId, device.revokedAt);
  // D8. Revocation is the other half of the enrolment line: an admin reconstructing what happened to
  // a credential needs both ends of its life, and this is the one the user themselves performed.
  recordRelayAudit(req, "relay.device_revoked", device.ownerUserId, orgId, {
    deviceId, tokensRevoked, by: "owner",
  });
  return { deviceId, revokedAt, tokensRevoked };
}

// The device's own "이 서버 연결 해제" (RLY-4-10). Authenticated by the device signature rather than
// by its owner's session — see middleware/relayDeviceAuth — because with the second login gone the
// app holds no human credential to sign out with, and the surface it may reach with the agent token
// does not include this one (`scopePolicy` denies `/api/agent/devices` to every API token).
//
// A device may only revoke itself: the id comes from the authenticated record, never from the URL,
// for the same reason `heartbeat` does not re-read it.
async function revokeSelf({ orgId, device, req = null }) {
  requireOrg(orgId);
  const { revokedAt, tokensRevoked } = await revokeDeviceAndToken(orgId, device.deviceId, device.ownerUserId, device.revokedAt);
  recordRelayAudit(req, "relay.device_revoked", device.ownerUserId, orgId, {
    deviceId: device.deviceId, tokensRevoked, by: "device",
  });
  return { deviceId: device.deviceId, revokedAt, tokensRevoked };
}

// How many times a browser revoke re-reads the list after losing a write to a concurrent one.
const BROWSER_WRITE_ATTEMPTS = 5;

// IST-122 R — the app revoked one of the browsers it approved for this registration. The record the
// signature authenticated is the one changed, never the URL's. The browser stays on the list with
// `revokedAt`: the relay stops queueing for it (`relayService`'s membership check), and a re-pairing of
// the same computer does not carry it over (`finalizePairing`). Idempotent; an unknown key is a 404 so
// the app can tell "already gone" from "never there".
//
// The list is replaced whole, so the write is conditional on the list it was computed from: two
// revokes of two browsers at once would otherwise each write back the other's browser unrevoked. The
// loser re-reads and tries again.
async function revokeBrowserSelf({ orgId, device, browserKeyId, req = null }) {
  requireOrg(orgId);
  const keyId = String(browserKeyId || "");
  let current = device;
  for (let attempt = 0; attempt < BROWSER_WRITE_ATTEMPTS; attempt++) {
    if (!current || current.revokedAt) {
      throw fail(t("errors.relay.device_revoked"), 410, "DEVICE_REVOKED");
    }
    const browsers = current.browsers || [];
    const found = browsers.find(b => b && b.browserKeyId === keyId);
    if (!isId(keyId, "brw") || !found) {
      throw fail(t("errors.relay.browser_not_found"), 404, "BROWSER_NOT_FOUND");
    }
    if (found.revokedAt) {
      return { deviceId: device.deviceId, browserKeyId: keyId, revokedAt: found.revokedAt };
    }
    const revokedAt = new Date().toISOString();
    const written = await repo().setDeviceBrowsers(orgId, device.deviceId, browsers.map(b =>
      (b && b.browserKeyId === keyId ? { ...b, revokedAt } : b)), { expected: browsers });
    if (written) {
      recordRelayAudit(req, "relay.browser_revoked", device.ownerUserId, orgId, {
        deviceId: device.deviceId, browserKeyId: keyId, by: "device",
      });
      return { deviceId: device.deviceId, browserKeyId: keyId, revokedAt };
    }
    current = await repo().getDevice(orgId, device.deviceId);
  }
  throw fail(t("errors.relay.browsers_conflict"), 409, "BROWSERS_CONFLICT");
}

// IST-62 — the device asking for a new agent token because the one it holds stopped working.
//
// The agent token is the only credential the app hands to an agent (through its MCP proxy), and the
// device has no human credential to get another with. Without this, a token deleted on the token
// screen, or lost to a revocation that swept too much, left the app "connected" — its device
// signature still works — while every agent tool answered 401 until the person paired again.
//
// Authority is the same as for every other device route: a fresh signature by the enrolled key, on
// a device that is not revoked, whose owner is still a member (asked now, as at collection). The
// device's previous tokens go first, so one device never holds more than one.
async function reissueAgentToken({ orgId, device, req = null }) {
  requireOrg(orgId);
  if (device.revokedAt) {
    throw fail(t("errors.relay.device_revoked"), 410, "DEVICE_REVOKED");
  }
  await assertOwnerStillEntitled(device);
  const tokensRevoked = await revokeAgentTokensFor(device.ownerUserId, device.deviceId, orgId);
  const agentToken = await mintAgentToken({
    userId: device.ownerUserId,
    device,
    deploymentOrigin: device.deploymentOrigin || requireDeploymentOrigin(),
  });
  recordRelayAudit(req, "relay.agent_token_reissued", device.ownerUserId, orgId, {
    deviceId: device.deviceId, tokensRevoked,
  });
  return { deviceId: device.deviceId, agentToken };
}

// Revoke the row, then destroy every token bound to it. In that order: a token outliving its device
// by a moment is refused by nothing, while a device outliving its token would keep a lease.
async function revokeDeviceAndToken(orgId, deviceId, ownerUserId, alreadyRevokedAt = null) {
  const revokedAt = alreadyRevokedAt
    || (await repo().revokeDevice(orgId, deviceId, { revokedAt: new Date().toISOString() }) || {}).revokedAt
    || new Date().toISOString();
  const tokensRevoked = await revokeAgentTokensFor(ownerUserId, deviceId, orgId);
  return { revokedAt, tokensRevoked };
}

// ── 4. the device's own credential, and the lease it renews (RLY-2-11) ──────────────────────────

// Authenticates a request made by the device itself rather than by its owner.
//
// The credential is a signature over [`deviceAuthPayload`], checked against the public key the
// enrolment recorded. Nothing is stored and nothing expires server-side, so there is no session to
// steal and no token to leak — what limits a captured header is the timestamp window and the fact
// that the method and path are inside the signature.
//
// `orgId` is a lookup hint, not part of the credential: `deviceId` is only unique under its org's
// partition (D8), and the device knows which org it enrolled for. Naming the wrong one finds no
// device, which is the same answer a stranger gets.
//
// Deliberate ordering: the signature is checked before revocation, so somebody who does not hold
// the key cannot use the difference between 401 and 410 to ask whether a device id is live.
async function authenticateDevice({ orgId, deviceId, tsMs, signature, method, path, body, nowMs = Date.now() }) {
  requireOrg(orgId);
  const deploymentOrigin = requireDeploymentOrigin();

  if (!isId(deviceId, "dev")) {
    throw fail(t("errors.relay.device_auth_invalid"), 401, "DEVICE_AUTH_INVALID");
  }
  if (!Number.isInteger(tsMs) || Math.abs(nowMs - tsMs) > DEVICE_AUTH_SKEW_MS) {
    throw fail(t("errors.relay.device_auth_skew"), 401, "DEVICE_AUTH_SKEW");
  }

  const device = await repo().getDevice(orgId, deviceId);
  const ok = device && verifyDeviceSignature({
    devicePublicKey: device.devicePublicKey,
    signature,
    payload: deviceAuthPayload({ deploymentOrigin, deviceId, tsMs, method, path, body }),
  });
  if (!ok) {
    throw fail(t("errors.relay.device_auth_invalid"), 401, "DEVICE_AUTH_INVALID");
  }
  if (device.revokedAt) {
    throw fail(t("errors.relay.device_revoked"), 410, "DEVICE_REVOKED");
  }
  return device;
}

// The owner has to still be entitled to every org this device was enrolled for.
//
// This is the whole point of making the lease short. 회원 탈퇴·기기 회수·조직 접근 상실 have no way
// to reach a running app — it is behind a home router, holding processes open — so the app is made
// to ask, and the answer is what stops it. Within one lease window (60s) a withdrawn member's
// agent refuses new work, and the app interrupts what is running before the lease runs out.
async function assertOwnerStillEntitled(device) {
  const user = await getRepos().userRepo.getById(device.ownerUserId);
  const entitled =
    user &&
    user.withdrawn !== true &&
    (device.orgIds || []).length > 0 &&
    (device.orgIds || []).every(id => hasActiveMembership(user, id));
  if (!entitled) {
    throw fail(t("errors.relay.org_access_lost"), 403, "ORG_ACCESS_LOST");
  }
}

// The device reports in and gets its lease back.
//
// `leaseUntil` and `serverNowMs` are both epoch milliseconds from this one reply, so the app can
// subtract them and stop caring how far its own clock has drifted. It compares the lease against a
// **wall** clock — a monotonic one stops while the machine is suspended, which is exactly when an
// agent would otherwise come back holding a lease that expired hours ago (the same reasoning as
// `jobguard`'s deadline).
async function heartbeat({ orgId, device, protocolVersions, runningConversations, deviceName }) {
  requireOrg(orgId);
  if (device.revokedAt) {
    throw fail(t("errors.relay.device_revoked"), 410, "DEVICE_REVOKED");
  }
  // A device whose build no longer shares a wire version with us has nothing it could usefully do
  // with a lease, and saying so here is how it learns before it accepts work.
  normalizeProtocolVersions(protocolVersions);
  normalizeRunningConversations(runningConversations);
  await assertOwnerStillEntitled(device);

  const now = Date.now();
  // The name travels with the heartbeat so renaming the computer in the app reaches the picker
  // (RLY-5-72). It used to be sent once, at enrolment, which meant a name set afterwards was only
  // ever true on that machine: the browser reads this row. Written only when it actually changed —
  // a heartbeat every fifteen seconds is not a reason to write the same string forever.
  const renamed = normalizeName(deviceName);
  const patch = { lastSeenAt: new Date(now).toISOString() };
  if (renamed && renamed !== device.deviceName) patch.deviceName = renamed;
  await repo().touchDevice(orgId, device.deviceId, patch);
  return {
    leaseUntil: now + HEARTBEAT_LEASE_MS,
    renewEveryMs: LEASE_RENEW_EVERY_MS,
    serverNowMs: now,
    revoked: false,
    orgIds: device.orgIds || [],
  };
}

// ── 5. the app's own credential (RLY-4-10) ──────────────────────────────────────────────────────

// Exactly what an agent working on issues needs, and nothing else.
//
// The same three scopes the app names (`tracker::server::enroll::AGENT_TOKEN_SCOPES`, whose test reads
// this line; the v1 desktop app's `runtime::mcp::TOKEN_SCOPES`), because this token is what the app
// keeps as the account's MCP credential — the lists have to agree. Deliberately **not** `triggers:me` or `agents:jobs:update`: a personal
// trigger authenticates with the signed device credential and a per-job token, never with this one,
// so granting them here would widen a bearer token for a surface that does not use it.
const AGENT_TOKEN_SCOPES = ["issues:read", "issues:write", "comments:write"];

// What the user sees on 프로필 → API 토큰. Named after the computer so that revoking the right one
// is a reading exercise rather than a guess.
const AGENT_TOKEN_NAME_PREFIX = "Simple Issue Tracker";

// Mints the credential the collection hands back (RLY-4-12, N2 — it used to be minted one call
// earlier, at finalisation, which meant storing the raw value until someone came for it).
//
// No expiry, and that is the deliberate choice: the thing that ends this token is the device being
// revoked, not a clock. A 90-day expiry would silently take an agent's tools away on a machine
// nobody is watching, and re-minting would mean pairing again — which is the friction this ticket
// exists to remove. What bounds it instead is that it dies with `DELETE /devices/:deviceId`, that
// re-pairing the same computer replaces it, and that it can mint nothing further (`scopePolicy`
// denies `/api/auth/me/tokens` to every API token, this one included).
async function mintAgentToken({ userId, device, deploymentOrigin }) {
  const authService = require("./authService");
  const minted = await authService.createApiToken(userId, {
    name: `${AGENT_TOKEN_NAME_PREFIX} · ${device.deviceName || device.deviceId}`,
    expiresAt: null,
    scopes: AGENT_TOKEN_SCOPES,
    // Stored on the record rather than derived, because `revoke` has to find this token from the
    // device and there is nothing in a token's own shape that would say which one issued it.
    extra: { relayDeviceId: device.deviceId, relayDeploymentOrigin: deploymentOrigin },
  });
  return minted.token;
}

// Destroys every token bound to one device. Answers how many, so a caller can report it.
//
// With `orgId`, also sweeps the owner's tokens bound to any *other* device that is already revoked
// in that org. Those are leftovers of a revocation that did not finish — a delete that failed, or a
// token list that stopped at the first Scan page (fixed in IST-61) — and nothing else would ever
// find them again: the device is gone from every screen and the app no longer knows the token.
// A device id this org does not know is left alone, because it may live in another org's partition.
async function revokeAgentTokensFor(ownerUserId, deviceId, orgId = null) {
  if (!ownerUserId || !deviceId) return 0;
  const userRepo = getRepos().userRepo;
  const tokens = await userRepo.listTokensByUser(ownerUserId).catch(() => []);
  const mine = [];
  for (const token of tokens || []) {
    if (!token.relayDeviceId) continue;
    if (token.relayDeviceId === deviceId) {
      mine.push(token);
    } else if (orgId) {
      const other = await repo().getDevice(orgId, token.relayDeviceId).catch(() => null);
      if (other && other.revokedAt) mine.push(token);
    }
  }
  for (const token of mine) {
    // Best effort per token: one that will not delete must not stop the others, and a token whose
    // device is revoked is already refused everywhere the device is the thing being checked.
    try {
      await userRepo.deleteToken(token.tokenId);
    } catch (err) {
      console.error("relay agent token 폐기 실패(무시):", err?.message || err);
    }
  }
  return mine.length;
}

function normalizeRunningConversations(value) {
  const n = Number(value == null ? 0 : value);
  if (!Number.isInteger(n) || n < 0) {
    throw fail(t("errors.relay.invalid_running_conversations"), 400, "RELAY_INVALID_RUNNING_COUNT");
  }
  return n;
}

module.exports = {
  PAIRING_TTL_MS,
  HEARTBEAT_LEASE_MS,
  LEASE_RENEW_EVERY_MS,
  DEVICE_AUTH_SKEW_MS,
  ENROLL_LABEL,
  DEVAUTH_LABEL,
  PAIRPOLL_LABEL,
  SAS_LABEL,
  SAS_DIGITS,
  MAX_PROPOSALS,
  AGENT_TOKEN_SCOPES,
  AGENT_TOKEN_NAME_PREFIX,
  enroll,
  authorizePairing,
  getPairing,
  proposeDevice,
  listProposals,
  finalizePairing,
  confirmProposal,
  collectPairingResult,
  listDevices,
  revoke,
  revokeSelf,
  revokeBrowserSelf,
  reissueAgentToken,
  authenticateDevice,
  heartbeat,
  // exported for the tests and for the relay app's own fixture generation
  enrollSignaturePayload,
  sasCode,
  deviceAuthPayload,
  pairingPollPayload,
  deviceKeyIdFor,
  maskDevice,
};
