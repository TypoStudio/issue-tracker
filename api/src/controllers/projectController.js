const svc = require("../services/issueManagerService");
const { seedSampleProject, SAMPLE_PROJECT } = require("../services/seedFirstUserService");
const auditSvc = require("../services/auditService");
const { getUserScope } = require("../middleware/roleMiddleware");
const { t, resolveRequestLocale } = require("../i18n");
const { SYSTEM_MAX_UPLOAD_MB } = require("../services/fileService");

const SINGLE_TENANT_MODE = process.env.SINGLE_TENANT_MODE === "true";

// Assert the target project belongs to the active org (or is legacy-global);
// remaining part of #3, guarding bare-id mutations. Blocks a per-org master from
// updating / archiving / purging a project owned by another org.
async function assertProjectInActiveOrg(req, id) {
  if (SINGLE_TENANT_MODE || !req.activeOrgId) return;
  const p = await svc.getProject(id);
  if (p && !svc.projectVisibleInOrg(p, req.activeOrgId)) {
    const e = new Error(t("errors.role.forbidden_default", resolveRequestLocale(req)));
    e.statusCode = 403; e.errorCode = "FORBIDDEN"; throw e;
  }
}

// Record a project audit event on the actor's user history (USER#<id>). Fire-and-forget.
function auditProject(req, eventType, meta) {
  const actorId = req.currentUser?.userId || req.user?.sub;
  if (!actorId) return;
  const ctx = auditSvc.extractCtxFromReq(req);
  auditSvc.recordAudit(actorId, {
    eventType,
    actorUserId: actorId,
    actorName: req.currentUser?.name || req.user?.name || null,
    orgId: req.activeOrgId || req.headers["x-org-id"] || null,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    meta,
  }).catch(() => { /* ignore audit write failures */ });
}

// Empty (undefined) falls back to the default (3MB). Otherwise an integer between
// 1 and the system cap (MAX_UPLOAD_MB, default 50) MB.
function normalizeMaxFileSizeMb(value, req) {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > SYSTEM_MAX_UPLOAD_MB) {
    const e = new Error(t("errors.project.invalid_file_size", resolveRequestLocale(req))); e.statusCode = 400; throw e;
  }
  return n;
}

exports.getProjects = async (req, res, next) => {
  try {
    const scope = getUserScope(req);
    // First pass: filter by active-org visibility (member orgs + legacy global).
    let projects = await svc.getProjects(req.activeOrgId);
    if (!scope.unrestricted) {
      const allow = new Set(scope.projectIds || []);
      projects = projects.filter(p => allow.has(p.id));
    }
    res.json({ success: true, data: projects });
  } catch (e) { next(e); }
};

exports.getProjectByPrefix = async (req, res, next) => {
  try {
    const project = await svc.getProjectByPrefix(req.params.prefix, req.activeOrgId);
    if (!project) { const e = new Error(t("errors.project.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    res.json({ success: true, data: project });
  } catch (e) { next(e); }
};

exports.createProject = async (req, res, next) => {
  try {
    const { name, prefix, color, teamId, webhookUrl, template } = req.body;
    if (!name || !prefix) { const e = new Error(t("errors.project.name_and_prefix_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const maxFileSizeMb = normalizeMaxFileSizeMb(req.body.maxFileSizeMb, req);
    const isPublicReadable = req.body.isPublicReadable === true || req.body.isPublicReadable === "true";
    // Confidential project: when on, only the author, the team leader and admins can
    // read its issues (row-level visibility enforced server-side).
    const confidential = req.body.confidential === true || req.body.confidential === "true";
    const prefixTaken = () => { const e = new Error(t("errors.project.prefix_duplicate", resolveRequestLocale(req))); e.statusCode = 409; return e; };
    const releasePrefix = await svc.reserveProjectPrefix(req.activeOrgId, prefix, prefixTaken);
    let project;
    try {
      // Duplicate check is scoped to the active org (member + legacy global), so the
      // same name/prefix may be reused across orgs.
      const existing = await svc.getProjects(req.activeOrgId);
      if (existing.find(p => p.name === name)) { const e = new Error(t("errors.project.name_duplicate", resolveRequestLocale(req))); e.statusCode = 409; throw e; }
      if (existing.find(p => p.prefix === prefix.toUpperCase())) throw prefixTaken();
      // Auto-assigned to the active org (orgId). Unknown org → empty array = legacy global.
      project = await svc.createProject({
        name, prefix: prefix.toUpperCase(), color: color || "#336dfc", teamId, webhookUrl, maxFileSizeMb, isPublicReadable, confidential, template, orgId: req.activeOrgId,
        createdBy: req.currentUser?.userId || req.user?.sub || null,
        createdByName: req.currentUser?.name || req.user?.name || null,
      });
    } catch (e) { await releasePrefix(); throw e; }
    auditProject(req, "project.created", { projectId: project.id, name: project.name, prefix: project.prefix });
    res.status(201).json({ success: true, data: project });
  } catch (e) { next(e); }
};

// Create the "getting started" sample project (GUIDE) plus a sample release and the
// onboarding guide issues in the active org. Same content that is auto-seeded on first
// sign-up, exposed as a button so an existing org can recreate it.
exports.createSampleProject = async (req, res, next) => {
  try {
    const existing = await svc.getProjects(req.activeOrgId);
    if (existing.find(p => p.prefix === SAMPLE_PROJECT.prefix || p.name === SAMPLE_PROJECT.name)) {
      const e = new Error(t("errors.project.sample_exists", resolveRequestLocale(req))); e.statusCode = 409; throw e;
    }
    const userId = req.currentUser?.userId || req.user?.sub || null;
    const displayName = req.currentUser?.name || req.user?.name || null;
    const project = await seedSampleProject({ orgId: req.activeOrgId, userId, displayName });
    if (!project) { const e = new Error(t("errors.project.sample_failed", resolveRequestLocale(req))); e.statusCode = 500; throw e; }
    auditProject(req, "project.created", { projectId: project.id, name: project.name, prefix: project.prefix, sample: true });
    res.status(201).json({ success: true, data: project });
  } catch (e) { next(e); }
};

exports.updateProject = async (req, res, next) => {
  let releasePrefix = async () => {};
  try {
    const id = req.params.id;
    await assertProjectInActiveOrg(req, id);
    // The settings form always sends the prefix, so only an actual change is a claim on one.
    const current = req.body.prefix ? await svc.getProject(id) : null;
    if (current && String(current.prefix || "").toUpperCase() !== req.body.prefix.toUpperCase()) {
      releasePrefix = await svc.reserveProjectPrefix(req.activeOrgId, req.body.prefix, () => { const e = new Error(t("errors.project.prefix_duplicate", resolveRequestLocale(req))); e.statusCode = 409; return e; }, id);
    }
    const existing = await svc.getProjects(req.activeOrgId);
    if (req.body.name) {
      const dup = existing.find(p => p.name === req.body.name && p.id !== id);
      if (dup) { const e = new Error(t("errors.project.name_duplicate", resolveRequestLocale(req))); e.statusCode = 409; throw e; }
    }
    if (req.body.prefix) {
      const dup = existing.find(p => p.prefix === req.body.prefix.toUpperCase() && p.id !== id);
      if (dup) { const e = new Error(t("errors.project.prefix_duplicate", resolveRequestLocale(req))); e.statusCode = 409; throw e; }
    }
    if ("maxFileSizeMb" in req.body) req.body.maxFileSizeMb = normalizeMaxFileSizeMb(req.body.maxFileSizeMb, req) ?? require("../services/fileService").DEFAULT_MAX_FILE_MB;
    // Normalize the anonymous-public toggles to booleans.
    if ("isPublicReadable" in req.body) req.body.isPublicReadable = req.body.isPublicReadable === true || req.body.isPublicReadable === "true";
    // Issues of a running import are not finished, and a public project shows them to anyone.
    if (req.body.isPublicReadable) {
      await require("../services/projectTransferService").assertNotImporting(req.activeOrgId, id).catch((e) => { e.message = t(`errors.itk.${e.errorCode}`, resolveRequestLocale(req)); throw e; });
    }
    if ("confidential" in req.body) req.body.confidential = req.body.confidential === true || req.body.confidential === "true";
    // orgIds is never taken from the client — the server derives it from teamId
    // (falling back to the active org).
    delete req.body.orgIds;
    // Record who changed it and when (for auditing).
    req.body.updatedBy = req.currentUser?.userId || req.user?.sub || null;
    req.body.updatedByName = req.currentUser?.name || req.user?.name || null;
    req.body.updatedAt = new Date().toISOString();
    const project = await svc.updateProject(id, req.body, req.activeOrgId);
    auditProject(req, "project.updated", { projectId: id, name: project?.name, fields: Object.keys(req.body || {}) });
    res.json({ success: true, data: project });
  } catch (e) { await releasePrefix(); next(e); }
};

exports.reorderProjects = async (req, res, next) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders)) { const e = new Error(t("errors.project.orders_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    for (const { id, order } of orders) {
      await svc.updateProject(id, { order });
    }
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// Archived project list — used only by the separate section of the project admin screen. Master only.
exports.getArchivedProjects = async (req, res, next) => {
  try {
    const projects = await svc.getArchivedProjects(req.activeOrgId);
    res.json({ success: true, data: projects });
  } catch (e) { next(e); }
};

// Project "delete" → archive (soft, reversible). body: { archived?: boolean }, defaults to true (= archive).
exports.archiveProject = async (req, res, next) => {
  try {
    await assertProjectInActiveOrg(req, req.params.id);
    const { archived } = req.body || {};
    const isArchive = archived === undefined ? true : archived;
    const project = await svc.archiveProject(req.params.id, isArchive);
    if (!project) { const e = new Error(t("errors.project.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    auditProject(req, isArchive ? "project.archived" : "project.restored", { projectId: req.params.id, name: project.name });
    res.json({ success: true, data: project });
  } catch (e) { next(e); }
};

// Preview how many records a purge would delete. Archived projects only.
exports.getPurgePreview = async (req, res, next) => {
  try {
    await assertProjectInActiveOrg(req, req.params.id);
    const project = await svc.getProject(req.params.id);
    if (!project) { const e = new Error(t("errors.project.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    if (project.archived !== true) { const e = new Error(t("errors.project.not_archived", resolveRequestLocale(req))); e.statusCode = 400; e.errorCode = "PROJECT_NOT_ARCHIVED"; throw e; }
    const preview = await svc.getProjectPurgePreview(req.params.id);
    res.json({ success: true, data: preview });
  } catch (e) { next(e); }
};

// One purge batch. Archived projects only. body: { cursor?: object }.
// Returns { deleted, total, done, cursor }; the frontend loops until done and shows progress (%).
exports.purgeProject = async (req, res, next) => {
  try {
    await assertProjectInActiveOrg(req, req.params.id);
    const project = await svc.getProject(req.params.id);
    if (!project) { const e = new Error(t("errors.project.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    if (project.archived !== true) { const e = new Error(t("errors.project.not_archived", resolveRequestLocale(req))); e.statusCode = 400; e.errorCode = "PROJECT_NOT_ARCHIVED"; throw e; }
    const cursor = req.body && req.body.cursor ? req.body.cursor : null;
    const result = await svc.purgeProjectBatch(req.params.id, cursor);
    // Record a single audit entry once the purge finishes.
    if (result && result.done) auditProject(req, "project.purged", { projectId: req.params.id, name: project.name });
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};
