// Trigger REST controller — org-scoped multi-project triggers.
// Auth: master/admin only (`triggers:admin` scope) — guarded in routes.
// The org scope is injected as req.activeOrgId (softOrgContext, X-Org-Id header).

const svc = require("../services/triggerService");
const { t, resolveRequestLocale } = require("../i18n");

exports.listSupportedEvents = async (_req, res) => {
  return res.json({
    success: true,
    data: {
      events: svc.SUPPORTED_EVENTS,
      formats: svc.SUPPORTED_FORMATS,
      kinds: svc.SUPPORTED_KINDS,
      // Shown as placeholders on the settings screen — the adapter owns the actual defaults.
      emailDefaults: svc.EMAIL_DEFAULTS,
    },
  });
};

exports.listTriggers = async (req, res, next) => {
  try {
    const items = await svc.listTriggers(req.activeOrgId);
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.getTrigger = async (req, res, next) => {
  try {
    const it = await svc.getTrigger(req.activeOrgId, req.params.id);
    if (!it) return res.status(404).json({ success: false, error: { code: "NOT_FOUND" } });
    return res.json({ success: true, data: it });
  } catch (e) { next(e); }
};

exports.createTrigger = async (req, res, next) => {
  try {
    const created = await svc.createTrigger(req.activeOrgId, req.body || {}, req.actor?.userId || req.user?.sub);
    return res.status(201).json({
      success: true,
      message: t("messages.trigger.created", resolveRequestLocale(req)),
      data: created,
    });
  } catch (e) { next(e); }
};

exports.getSecret = async (req, res, next) => {
  try {
    const secret = await svc.getTriggerSecret(req.activeOrgId, req.params.id);
    return res.json({ success: true, data: { secret } });
  } catch (e) { next(e); }
};

exports.updateTrigger = async (req, res, next) => {
  try {
    const updated = await svc.updateTrigger(req.activeOrgId, req.params.id, req.body || {});
    return res.json({ success: true, message: t("messages.trigger.updated", resolveRequestLocale(req)), data: updated });
  } catch (e) { next(e); }
};

exports.deleteTrigger = async (req, res, next) => {
  try {
    await svc.deleteTrigger(req.activeOrgId, req.params.id);
    return res.json({ success: true, message: t("messages.trigger.deleted", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};

exports.listDeliveries = async (req, res, next) => {
  try {
    const items = await svc.listOrgDeliveries(req.activeOrgId, req.params.id, {
      limit: req.query.limit ? Number(req.query.limit) : 20,
    });
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.testFire = async (req, res, next) => {
  try {
    const { projectId, eventType, sampleData } = req.body || {};
    const result = await svc.testFire(req.activeOrgId, req.params.id, { projectId, eventType, sampleData });
    return res.json({ success: true, message: t("messages.trigger.test_sent", resolveRequestLocale(req)), data: result });
  } catch (e) { next(e); }
};

// ── Personal triggers and their job queue (docs/design-personal-triggers.md §§1, 3, 6) ──
//
// Every handler below resolves the owner from the authenticated session rather than from the URL.
// There is no "act on behalf of" here: a personal trigger is reachable only by the person who owns
// it, and the service answers 404 — not 403 — for anyone else, so existence stays private too.

const jobs = require("../services/agentJobService");

function ownerOf(req) {
  return req.actor?.userId || req.user?.sub || null;
}

// Org scope is not optional for these routes: the queue partition is keyed by it, and a job written
// without one could never be found again.
function requireContext(req) {
  const orgId = req.activeOrgId;
  const ownerUserId = ownerOf(req);
  if (!orgId || !ownerUserId) {
    const e = new Error(t("errors.role.forbidden_default", resolveRequestLocale(req)));
    e.statusCode = 400;
    e.errorCode = "ORG_CONTEXT_REQUIRED";
    throw e;
  }
  return { orgId, ownerUserId };
}

exports.listMyTriggers = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    return res.json({ success: true, data: await svc.listMyTriggers(orgId, ownerUserId) });
  } catch (e) { next(e); }
};

exports.getMyTrigger = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    return res.json({ success: true, data: await svc.getMyTrigger(orgId, ownerUserId, req.params.id) });
  } catch (e) { next(e); }
};

exports.createMyTrigger = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const created = await svc.createMyTrigger(orgId, ownerUserId, req.body || {});
    return res.status(201).json({
      success: true,
      message: t("messages.trigger.created", resolveRequestLocale(req)),
      data: created,
    });
  } catch (e) { next(e); }
};

exports.updateMyTrigger = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const updated = await svc.updateMyTrigger(orgId, ownerUserId, req.params.id, req.body || {});
    return res.json({ success: true, message: t("messages.trigger.updated", resolveRequestLocale(req)), data: updated });
  } catch (e) { next(e); }
};

exports.deleteMyTrigger = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    await svc.deleteMyTrigger(orgId, ownerUserId, req.params.id);
    return res.json({ success: true, message: t("messages.trigger.deleted", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};

exports.listMyDeliveries = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const items = await svc.listMyDeliveries(orgId, ownerUserId, req.params.id, {
      limit: req.query.limit ? Number(req.query.limit) : 20,
    });
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

// Renders the prompt and returns it. It does not enqueue — see triggerService.testMyTrigger.
exports.testMyTrigger = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const { projectId, issueId, releaseId } = req.body || {};
    const data = await svc.testMyTrigger(orgId, ownerUserId, req.params.id, { projectId, issueId, releaseId });
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

// ── The queue ──

// RLY-3-7: a relay app authenticated by its own signature rather than by its owner's session. The
// extra conditions below hold for that caller alone — a human on the same routes is unchanged, and
// so is the job token, which is how a running agent reports progress.
function signedDevice(req) {
  return req.relayDevice || null;
}

function deviceError(req, messageKey, statusCode, errorCode) {
  const e = new Error(t(messageKey, resolveRequestLocale(req)));
  e.statusCode = statusCode;
  e.errorCode = errorCode;
  return e;
}

exports.listMyJobs = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const device = signedDevice(req);
    if (device) {
      // The credential names the device and the query has to name the same one. The signature
      // covers the path but not the query string, so this is the one place a rewritten query could
      // otherwise change which machine the request claims to be without breaking the signature.
      if (!req.query.device) throw deviceError(req, "errors.agentjob.device_query_required", 400, "DEVICE_QUERY_REQUIRED");
      if (String(req.query.device) !== device.deviceId) {
        throw deviceError(req, "errors.agentjob.device_mismatch", 403, "DEVICE_MISMATCH");
      }
    }
    const data = await jobs.listJobs(orgId, ownerUserId, {
      limit: req.query.limit ? Number(req.query.limit) : 100,
    });
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.claimMyJob = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const { claimedBy, force, approvedDefinitionVersion } = req.body || {};
    if (!claimedBy) {
      const e = new Error(t("errors.agentjob.claimed_by_required", resolveRequestLocale(req)));
      e.statusCode = 400; e.errorCode = "AGENT_JOB_CLAIMED_BY_REQUIRED"; throw e;
    }
    const device = signedDevice(req);
    if (device) {
      // The claim is what puts the prompt on a machine, and `claimedBy` is what every later report
      // is checked against — so the machine it names has to be the one that signed.
      if (String(claimedBy) !== device.deviceId) {
        throw deviceError(req, "errors.agentjob.device_mismatch", 403, "DEVICE_MISMATCH");
      }
      // §7.3: an app quotes the definition version it listed (IST-23 — no pre-approval any more).
      // Not quoting one is refused rather than treated as the desktop case.
      if (!approvedDefinitionVersion) {
        throw deviceError(req, "errors.agentjob.approval_version_required", 400, "TRIGGER_APPROVAL_VERSION_REQUIRED");
      }
    }
    const data = await jobs.claimJob(orgId, ownerUserId, req.params.id, {
      claimedBy: String(claimedBy).slice(0, 200),
      force: force === true,
      approvedDefinitionVersion: approvedDefinitionVersion ? String(approvedDefinitionVersion).slice(0, 64) : undefined,
    });
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

// The one route a job token may reach. The token is bound to a single job, so a token presented
// against a different job id in the URL is refused here rather than deeper down.
exports.patchMyJob = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const viaJobToken = req.actor?.type === "agent_job";
    if (viaJobToken && req.actor.jobId !== req.params.id) {
      const e = new Error(t("errors.role.forbidden_default", resolveRequestLocale(req)));
      e.statusCode = 403; e.errorCode = "AGENT_JOB_TOKEN_MISMATCH"; throw e;
    }
    const { claimedBy } = req.body || {};
    if (!claimedBy) {
      const e = new Error(t("errors.agentjob.claimed_by_required", resolveRequestLocale(req)));
      e.statusCode = 400; e.errorCode = "AGENT_JOB_CLAIMED_BY_REQUIRED"; throw e;
    }
    const device = signedDevice(req);
    if (device && String(claimedBy) !== device.deviceId) {
      throw deviceError(req, "errors.agentjob.device_mismatch", 403, "DEVICE_MISMATCH");
    }
    const data = await jobs.patchJob(orgId, ownerUserId, req.params.id, req.body || {}, {
      claimedBy: String(claimedBy).slice(0, 200),
      viaJobToken,
    });
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.cancelMyJob = async (req, res, next) => {
  try {
    const { orgId, ownerUserId } = requireContext(req);
    const data = await jobs.cancelJob(orgId, ownerUserId, req.params.id);
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};
