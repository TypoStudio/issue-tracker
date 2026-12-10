const svc = require("../services/gitIntegrationService");
const { assertProjectAccess, assertProjectInActiveOrg } = require("../middleware/roleMiddleware");
const { t, resolveRequestLocale } = require("../i18n");

// POST /api/git/:provider/webhook?integrationId=<id> — global and unauthenticated. Signature is
// verified against the raw body (Buffer).
exports.handleWebhook = async (req, res, next) => {
  try {
    const { provider } = req.params;
    const result = await svc.handleWebhook(provider, req.query?.integrationId, req.headers, req.body);
    return res.status(200).json({ success: true, data: result });
  } catch (e) { next(e); }
};

// projectId/issueId arrive as query parameters, so access is checked here rather than by the
// route middleware (which works off req.params).
async function assertQueryProjectAccess(req, projectId) {
  if (!projectId) {
    const e = new Error(t("errors.link.projectId_required", resolveRequestLocale(req))); e.statusCode = 400; throw e;
  }
  assertProjectAccess(req, projectId);
  await assertProjectInActiveOrg(req, projectId);
}

// GET /api/git/refs?projectId=&issueId=
exports.listRefs = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.query;
    await assertQueryProjectAccess(req, projectId);
    if (!issueId) { const e = new Error("issueId is required"); e.statusCode = 400; e.errorCode = "ISSUE_ID_REQUIRED"; throw e; }
    const items = await svc.listGitRefs(projectId, issueId);
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

// DELETE /api/git/refs/:refId?projectId=&issueId=
exports.deleteRef = async (req, res, next) => {
  try {
    const { refId } = req.params;
    const { projectId, issueId } = req.query;
    await assertQueryProjectAccess(req, projectId);
    if (!issueId) { const e = new Error("issueId is required"); e.statusCode = 400; e.errorCode = "ISSUE_ID_REQUIRED"; throw e; }
    await svc.deleteGitRef(projectId, issueId, refId);
    return res.json({ success: true, message: t("messages.git.ref_deleted", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};

// GET /api/git/integrations — the active org's org-level git integrations.
exports.listIntegrations = async (req, res, next) => {
  try {
    const items = await svc.listIntegrations(req.activeOrgId);
    return res.json({ success: true, data: { integrations: items } });
  } catch (e) { next(e); }
};

// POST /api/git/integrations — create an org-level git integration.
exports.createIntegration = async (req, res, next) => {
  try {
    const created = await svc.createIntegration(req.activeOrgId, req.body || {});
    return res.status(201).json({ success: true, message: t("messages.git.integration_created", resolveRequestLocale(req)), data: created });
  } catch (e) { next(e); }
};

// PATCH /api/git/integrations/:id — partial update.
exports.updateIntegration = async (req, res, next) => {
  try {
    const updated = await svc.updateIntegration(req.activeOrgId, req.params.id, req.body || {});
    return res.json({ success: true, message: t("messages.git.integration_updated", resolveRequestLocale(req)), data: updated });
  } catch (e) { next(e); }
};

// POST /api/git/integrations/:id/branch — manual branch creation (master + webhooks:admin, token required).
exports.createBranch = async (req, res, next) => {
  try {
    const { issueCode, base } = req.body || {};
    if (!issueCode) { const e = new Error("issueCode is required"); e.statusCode = 400; e.errorCode = "ISSUE_CODE_REQUIRED"; throw e; }
    const data = await svc.createBranchForIssue(req.activeOrgId, req.params.id, issueCode, base);
    return res.json({ success: true, message: t("messages.git.branch_created", resolveRequestLocale(req)), data });
  } catch (e) { next(e); }
};

// GET /api/git/integrations/:id/branch-name?issueCode= — returns just the naming convention
// (no token needed; meant for copy-paste).
exports.getBranchName = async (req, res, next) => {
  try {
    const { issueCode } = req.query;
    if (!issueCode) { const e = new Error("issueCode is required"); e.statusCode = 400; e.errorCode = "ISSUE_CODE_REQUIRED"; throw e; }
    const name = await svc.previewBranchName(req.activeOrgId, req.params.id, issueCode);
    return res.json({ success: true, data: { name } });
  } catch (e) { next(e); }
};

// DELETE /api/git/integrations/:id
exports.deleteIntegration = async (req, res, next) => {
  try {
    await svc.deleteIntegration(req.activeOrgId, req.params.id);
    return res.json({ success: true, message: t("messages.git.integration_deleted", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};
