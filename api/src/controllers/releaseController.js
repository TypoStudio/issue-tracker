const svc = require("../services/issueManagerService");
const { getUserScope } = require("../middleware/roleMiddleware");
const { t, resolveRequestLocale } = require("../i18n");

exports.getAllReleases = async (req, res, next) => {
  try {
    const scope = getUserScope(req);
    let releases = await svc.getAllReleases(req.activeOrgId);
    if (!scope.unrestricted) {
      const allow = new Set(scope.projectIds || []);
      releases = releases.filter(r => allow.has(r.projectId));
    }
    res.json({ success: true, data: releases });
  } catch (e) { next(e); }
};

exports.getReleasesByProject = async (req, res, next) => {
  try {
    const releases = await svc.getReleasesByProject(req.params.projectId);
    res.json({ success: true, data: releases });
  } catch (e) { next(e); }
};

// Fetch a single release including its history — for the history modal, avoiding a full list refetch.
exports.getRelease = async (req, res, next) => {
  try {
    const release = await svc.getRelease(req.params.projectId, req.params.releaseId);
    if (!release) return res.status(404).json({ success: false, error: { code: "NOT_FOUND" } });
    res.json({ success: true, data: release });
  } catch (e) { next(e); }
};

exports.createRelease = async (req, res, next) => {
  try {
    const { projectId, code, title, scheduledDate, isPublic } = req.body;
    if (!projectId || !code || !title || !scheduledDate) {
      const e = new Error(t("errors.release.required_fields", resolveRequestLocale(req))); e.statusCode = 400; throw e;
    }
    const userName = req.currentUser?.name || req.user?.name || "";
    const release = await svc.createRelease(projectId, { code, title, scheduledDate, isPublic: isPublic === true || isPublic === "true" }, { ...(req.actor || { type: "human" }), name: userName });
    res.status(201).json({ success: true, data: release });
  } catch (e) { next(e); }
};

exports.updateRelease = async (req, res, next) => {
  try {
    const userName = req.currentUser?.name || req.user?.name || "";
    if ("isPublic" in req.body) req.body.isPublic = req.body.isPublic === true || req.body.isPublic === "true";
    const release = await svc.updateRelease(req.params.projectId, req.params.releaseId, req.body, { ...(req.actor || { type: "human" }), name: userName });
    res.json({ success: true, data: release });
  } catch (e) { next(e); }
};

// planned → in_progress. Separate from updateRelease so the screen has one verb per transition
// and the history reads as "started" rather than as an anonymous field edit.
exports.startRelease = async (req, res, next) => {
  try {
    const { projectId, releaseId } = req.params;
    const userName = req.currentUser?.name || req.user?.name || "";
    await svc.startRelease(projectId, releaseId, { ...(req.actor || { type: "human" }), name: userName });
    res.json({ success: true, data: null, message: t("messages.release.started", resolveRequestLocale(req)) });
  } catch (e) { next(e); }
};

exports.completeRelease = async (req, res, next) => {
  try {
    const { projectId, releaseId } = req.params;
    // fetch release info first
    const releases = await svc.getReleasesByProject(projectId);
    const release = releases.find(r => r.id === releaseId);
    const userName = req.currentUser?.name || req.user?.name || "";
    await svc.completeRelease(projectId, releaseId, { ...(req.actor || { type: "human" }), name: userName });
    res.json({ success: true, data: null, message: t("messages.release.completed", resolveRequestLocale(req)) });
  } catch (e) { next(e); }
};

exports.deleteRelease = async (req, res, next) => {
  try {
    const { projectId, releaseId } = req.params;
    const userName = req.currentUser?.name || req.user?.name || "";
    await svc.deleteRelease(projectId, releaseId, { ...(req.actor || { type: "human" }), name: userName });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};
