// RLY-4-2 — thin handlers for the server relay. All policy lives in relayService.
//
// Two halves with two different credentials, which is the reason they are two sets of handlers
// rather than one:
//
//   device half  — `/api/agent/devices/:deviceId/{commands,events,key-envelopes}`, authenticated by
//                  the device's own signature (relayDeviceAuth). `req.relayDevice` is the enrolled
//                  record; there is no `req.user`, and nothing here may assume one.
//   browser half — `/api/agent/relay/conversations/:id/…`, authenticated as the signed-in human.
//                  `req.user.sub` is the owner and `req.activeOrgId` the org.
//
// The flag guard and the human-actor guard are relayDeviceController's — same rules, same error
// codes, stated once (D6: with RELAY_AGENT_ENABLED off the surface does not exist at all).
const { t } = require("../i18n");
const svc = require("../services/relayService");
const attachments = require("../services/relayAttachmentService");
const { requireRelayEnabled, requireHumanActor } = require("./relayDeviceController");
const { getRepos } = require("../repositories");

function clientError(messageKey, statusCode, errorCode) {
  const e = new Error(messageKey);
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  return e;
}

// One wrapper for every handler below, because every one of them has the same two lines to get right:
// the envelope this API always answers in, and `Retry-After` on the quota refusals. A 429 the client
// cannot time its retry against is a 429 that turns into a hot loop.
function handle(fn) {
  return async (req, res, next) => {
    try {
      return res.json({ success: true, data: await fn(req) });
    } catch (err) {
      if (err && err.retryAfterSeconds) res.set("Retry-After", String(err.retryAfterSeconds));
      return next(err);
    }
  };
}

const who = (req) => ({ orgId: req.activeOrgId, userId: req.user && req.user.sub });

// ── device half ────────────────────────────────────────────────────────────────────────────────

// The device the signature belongs to has to be the device in the URL. Without this a valid
// credential would be a credential for *every* device the same owner enrolled, and "기기 ID 는 인증
// 수단이 아니다" (design §7) would hold in the middleware and be lost in the route.
function requireSelf(req, res, next) {
  const device = req.relayDevice;
  if (!device || device.deviceId !== req.params.deviceId) {
    return next(clientError(t("errors.relay.device_not_found"), 404, "DEVICE_NOT_FOUND"));
  }
  return next();
}

const listCommands = handle((req) => svc.listCommandsForDevice({
  orgId: req.activeOrgId,
  device: req.relayDevice,
  afterCursor: req.query.after,
  wait: req.query.wait,
  limit: req.query.limit,
}));

const ack = handle((req) => svc.ackCommand({
  orgId: req.activeOrgId,
  device: req.relayDevice,
  commandId: req.params.commandId,
  state: (req.body || {}).state,
  resultEnvelope: (req.body || {}).resultEnvelope,
}));

const appendEvents = handle((req) => svc.appendEvents({
  orgId: req.activeOrgId, device: req.relayDevice, body: req.body,
}));

const putKeyEnvelopes = handle((req) => svc.putKeyEnvelopes({
  orgId: req.activeOrgId, device: req.relayDevice, body: req.body,
}));

// RLY-4-6. The app's presign, for a stored attachment it is sealing into a shared conversation and
// for the refusal path (`direction: "delete"`) after it decrypts a remote upload and re-runs the
// checks. Destructured field by field rather than spread: the body must not be able to introduce a
// field the service did not ask for, and a file name is exactly the field that must not arrive.
const presignAttachmentForDevice = handle((req) => {
  const { conversationId, attachmentId, direction, sizeBytes, sha256OfCiphertext } = req.body || {};
  return attachments.presignForDevice({
    orgId: req.activeOrgId,
    device: req.relayDevice,
    conversationId,
    attachmentId,
    direction,
    sizeBytes,
    sha256OfCiphertext,
  });
});

// ── browser half ───────────────────────────────────────────────────────────────────────────────

const enqueueCommand = handle((req) => {
  const { deviceId, commandId, browserKeyId, envelope, expiresAtMs } = req.body || {};
  return svc.enqueueCommand({
    ...who(req),
    conversationId: req.params.conversationId,
    deviceId,
    commandId,
    browserKeyId,
    envelope,
    expiresAtMs,
  });
});

const listEvents = handle((req) => svc.listEventsForBrowser({
  ...who(req),
  conversationId: req.params.conversationId,
  afterSeq: req.query.after,
  generation: req.query.generation,
  kind: req.query.kind,
  wait: req.query.wait,
  limit: req.query.limit,
}));

// The answer to one command, for the cases that have no event stream by design: control commands
// (conversationId `-`) and commands on conversations that were never shared.
const getCommandResult = handle((req) => svc.getCommandResult({
  ...who(req),
  conversationId: req.params.conversationId,
  commandId: req.params.commandId,
  deviceId: req.query.deviceId,
  wait: req.query.wait,
}));

const listKeyEnvelopes = handle((req) => svc.listKeyEnvelopesForBrowser({
  ...who(req),
  conversationId: req.params.conversationId,
  browserKeyId: req.query.browserKeyId,
}));

const deleteConversation = handle((req) => svc.deleteConversation({
  ...who(req), conversationId: req.params.conversationId,
}));

// RLY-4-6. The browser's presign: `put` to upload a file it sealed for a remote target, `get` to
// download one for a preview it renders locally. Same field-by-field destructuring as the device
// twin, and for the same reason.
const presignAttachment = handle((req) => {
  const { attachmentId, direction, sizeBytes, sha256OfCiphertext } = req.body || {};
  return attachments.presignForBrowser({
    ...who(req),
    conversationId: req.params.conversationId,
    attachmentId,
    direction,
    sizeBytes,
    sha256OfCiphertext,
  });
});

const getUsage = handle((req) => svc.usage(who(req)));

// ── retention, by hand ─────────────────────────────────────────────────────────────────────────

// The same job a cron would run, exposed for the deployment that has no cron and for verifying it by
// hand. Platform admin only: it deletes rows across every org and owner, so it is not an owner-scoped
// action and must not be reachable by the org roles that can otherwise manage a relay. No membership
// check on top — a platform_admin is global by design (see orgContext), and the sweep is not scoped
// to one org in the first place.
async function requirePlatformAdmin(req, res, next) {
  try {
    const userId = req.user && req.user.sub;
    const user = userId ? await getRepos().userRepo.getById(userId) : null;
    const isPlatformAdmin = !!user && (user.platformRole === "platform_admin" || user.userRole === "platform_admin");
    if (!isPlatformAdmin) {
      return next(clientError(t("errors.relay.purge_forbidden"), 403, "RELAY_PURGE_FORBIDDEN"));
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

const purge = handle(() => svc.purgeExpired({}));

module.exports = {
  requireRelayEnabled,
  requireHumanActor,
  requireSelf,
  requirePlatformAdmin,
  listCommands,
  ack,
  appendEvents,
  putKeyEnvelopes,
  presignAttachmentForDevice,
  enqueueCommand,
  getCommandResult,
  listEvents,
  listKeyEnvelopes,
  presignAttachment,
  deleteConversation,
  getUsage,
  purge,
};
