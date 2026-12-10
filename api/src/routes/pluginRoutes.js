// Org plugins (IST-60) — mounted at /api/plugins. docs/design-org-plugins.md §7.
//
//   GET    /                                   my runnable plugins (sidebar menu)
//   GET    /manage                             admin list
//   POST   /                                   install            (admin; API token → pending install)
//   PATCH  /:id                                settings, on/off   (admin)
//   PUT    /:id/bundle                         new version        (admin; API token → pending)
//   POST   /:id/approve                        approve pending    (admin, people only)
//   DELETE /:id                                uninstall          (admin)
//   GET    /:id/context                        runtime context    (audience)
//   GET    /:id/pages/:pageKey                 page HTML string   (audience)
//   GET|PUT /:id/issue-data/:projectId/:issueId  per-issue plugin data (audience + project access)
const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const rateLimit = require("../middleware/rateLimitMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const { assertProjectAccess, assertProjectInActiveOrg } = require("../middleware/roleMiddleware");
const pluginSvc = require("../services/pluginService");
const auditSvc = require("../services/auditService");

const router = express.Router();
// The larger JSON body limit for bundle uploads is registered in app.js, ahead of the global parser.
router.use(authMiddleware);
router.use(softOrgContext);
router.use(rateLimit);

function appError(message, statusCode, errorCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

function orgOf(req) {
  if (!req.activeOrgId) throw appError("errors.org.no_active_org_context", 400, "NO_ACTIVE_ORG");
  return req.activeOrgId;
}

const user = (req) => req.currentUser || {};
const fromToken = (req) => req.user?.authType === "api_token";

function adminOrg(req) {
  const orgId = orgOf(req);
  if (!pluginSvc.isOrgAdmin(user(req), orgId)) throw appError("errors.org.settings_owner_only", 403, "FORBIDDEN");
  return orgId;
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((data) => res.json({ success: true, data })).catch(next);

router.get("/", wrap((req) => pluginSvc.listForMe(orgOf(req), user(req))));
// Static path, before the "/:id" routes. Any member — see pluginService.listBadgeRules.
router.get("/badges", wrap((req) => pluginSvc.listBadgeRules(orgOf(req))));

// The dedicated opening prompt of a plugin build session (the relay agent conversation started from
// the plugin screen). Admin only, like everything that leads to an install.
router.get("/builder-prompt", wrap(async (req) => {
  adminOrg(req);
  const { pluginId, name, installedVersion, draftVersion, request } = req.query;
  const { buildPluginBuilderPrompt } = require("../mcp/pluginAuthoringGuide");
  return { prompt: buildPluginBuilderPrompt({ pluginId, name, installedVersion, draftVersion, request }) };
}));

// Drafts — static "/drafts" paths, registered before the "/:id" routes.
router.get("/drafts", wrap((req) => pluginSvc.listDrafts(orgOf(req), user(req))));
router.put("/drafts/:id", wrap((req) => {
  const { manifest, pages, issueCode } = req.body || {};
  return pluginSvc.saveDraft(orgOf(req), req.params.id, { manifest, pages, issueCode }, user(req));
}));
router.get("/drafts/:id/pages/:pageKey", wrap((req) => pluginSvc.getDraftPage(orgOf(req), req.params.id, req.params.pageKey, user(req))));
router.post("/drafts/:id/install", wrap(async (req) => {
  const orgId = orgOf(req);
  const out = await pluginSvc.installDraft(orgId, req.params.id, { settings: (req.body || {}).settings }, user(req));
  auditSvc.recordFromReq(req, "plugin.installed", { orgId, meta: { pluginId: out.id, version: out.version, status: out.status, fromDraft: true } });
  return out;
}));
router.delete("/drafts/:id", wrap((req) => pluginSvc.deleteDraft(orgOf(req), req.params.id, user(req))));
router.get("/:id/source", wrap((req) => pluginSvc.getSource(orgOf(req), req.params.id, user(req), { draft: req.query.draft === "1" })));
router.get("/manage", wrap((req) => pluginSvc.listManage(adminOrg(req))));

router.post("/", wrap(async (req) => {
  const orgId = adminOrg(req);
  const out = await pluginSvc.install(orgId, req.body || {}, req.actor, { fromToken: fromToken(req) });
  auditSvc.recordFromReq(req, "plugin.installed", { orgId, meta: { pluginId: out.id, version: out.version, status: out.status, permissions: out.manifest.permissions } });
  return out;
}));

router.patch("/:id", wrap(async (req) => {
  const orgId = adminOrg(req);
  const { enabled, settings } = req.body || {};
  const out = await pluginSvc.updateSettings(orgId, req.params.id, { enabled, settings });
  auditSvc.recordFromReq(req, "plugin.updated", { orgId, meta: { pluginId: out.id, enabled: out.enabled, settings: out.settings } });
  return out;
}));

router.put("/:id/bundle", wrap(async (req) => {
  const orgId = adminOrg(req);
  const out = await pluginSvc.replaceBundle(orgId, req.params.id, req.body || {}, { fromToken: fromToken(req) });
  auditSvc.recordFromReq(req, "plugin.updated", { orgId, meta: { pluginId: out.id, version: out.version, status: out.status } });
  return out;
}));

router.post("/:id/approve", wrap(async (req) => {
  const orgId = adminOrg(req);
  const out = await pluginSvc.approve(orgId, req.params.id, (req.body || {}).bundleId);
  auditSvc.recordFromReq(req, "plugin.approved", { orgId, meta: { pluginId: out.id, version: out.version, permissions: out.approvedPermissions } });
  return out;
}));

router.delete("/:id", wrap(async (req) => {
  const orgId = adminOrg(req);
  const out = await pluginSvc.remove(orgId, req.params.id);
  auditSvc.recordFromReq(req, "plugin.removed", { orgId, meta: { pluginId: out.id } });
  return { id: out.id };
}));

router.get("/:id/context", wrap((req) => pluginSvc.getContext(orgOf(req), req.params.id, user(req))));
router.get("/:id/calendar", wrap((req) => pluginSvc.calendarIssues(orgOf(req), req.params.id, user(req), { from: req.query.from, to: req.query.to })));
router.get("/:id/pages/:pageKey", wrap((req) => pluginSvc.getPage(orgOf(req), req.params.id, req.params.pageKey, user(req))));


async function issueDataGuard(req) {
  const orgId = orgOf(req);
  assertProjectAccess(req, req.params.projectId);
  await assertProjectInActiveOrg(req, req.params.projectId);
  return orgId;
}
router.get("/:id/issue-data/:projectId/:issueId", wrap(async (req) => {
  const orgId = await issueDataGuard(req);
  return pluginSvc.getIssueData(orgId, req.params.id, req.params.projectId, req.params.issueId, user(req));
}));
router.put("/:id/issue-data/:projectId/:issueId", wrap(async (req) => {
  const orgId = await issueDataGuard(req);
  return pluginSvc.setIssueData(orgId, req.params.id, req.params.projectId, req.params.issueId, (req.body || {}).data ?? null, user(req));
}));

module.exports = router;
