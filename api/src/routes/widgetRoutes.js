const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const idempotency = require("../middleware/idempotencyMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const { findActiveMembership } = require("../utils/authz");
const widgetCtrl = require("../controllers/widgetController");
const fileSvc = require("../services/fileService");
const { t, resolveRequestLocale } = require("../i18n");

// Owner or admin of the active org — the same rule orgRoutes applies to its own settings surface
// (`ensureOrgAdmin` there is a route-local helper taking an explicit orgId, so it cannot be mounted
// as middleware). Kept in step with that function deliberately: both gate org-level configuration.
function requireOrgAdmin(req, res, next) {
  const user = req.currentUser;
  const membership = user && findActiveMembership(user, req.activeOrgId);
  const allowed = user?.platformRole === "platform_admin"
    || (membership && (membership.orgRole === "owner" || membership.orgRole === "admin"));
  if (!allowed) {
    const e = new Error(t("errors.org.settings_owner_only", resolveRequestLocale(req)));
    e.statusCode = 403;
    e.errorCode = "FORBIDDEN";
    return next(e);
  }
  return next();
}

// Attachments for one report — screenshots the widget took and files the reporter picked, on one
// field. The controller enforces its own per-file cap; the count matches what the attachment
// handler allows on an issue.
const multer = require("multer");
const MAX_WIDGET_FILES = 5;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_WIDGET_FILES, fileSize: fileSvc.SYSTEM_MAX_UPLOAD_MB * 1024 * 1024 },
});

// Unauthenticated: the panel loads before there is a session and needs to know which organisation
// and project it belongs to. IP rate-limited in app.js, like the other public surface.
router.get("/config", widgetCtrl.getConfig);

// The consent popup runs on the tracker origin with a browser session and mints the panel's token.
router.post("/session", authMiddleware, widgetCtrl.createSession);

// Signing out. Not under /session: that path is closed to API tokens because minting a credential
// with one is credential escalation. Revoking the very token you are holding is not.
router.post("/signout", authMiddleware, widgetCtrl.endSession);

// The panel's working surface. The org is pinned from the integration record inside the controller,
// so softOrgContext is here only to pick up an X-Org-Id when one is sent.
router.get("/page-issues", authMiddleware, softOrgContext, widgetCtrl.pageIssues);
router.post("/issues", authMiddleware, softOrgContext, idempotency, upload.array("file", MAX_WIDGET_FILES), widgetCtrl.createIssue);
router.post("/editor/image-upload", authMiddleware, softOrgContext, widgetCtrl.editorImage);
router.get("/issues/:code", authMiddleware, softOrgContext, widgetCtrl.getIssue);
router.get("/issues/:code/comments", authMiddleware, softOrgContext, widgetCtrl.listComments);
router.post("/issues/:code/comments", authMiddleware, softOrgContext, idempotency, widgetCtrl.addComment);

// Integration administration, from the org settings screen. Owner or admin, matching the other
// org-level integration surfaces.
router.get("/integrations", authMiddleware, softOrgContext, requireOrgAdmin, widgetCtrl.listIntegrations);
router.post("/integrations", authMiddleware, softOrgContext, requireOrgAdmin, widgetCtrl.createIntegration);
router.patch("/integrations/:id", authMiddleware, softOrgContext, requireOrgAdmin, widgetCtrl.updateIntegration);
router.post("/integrations/:id/rotate-key", authMiddleware, softOrgContext, requireOrgAdmin, widgetCtrl.rotateKey);
router.delete("/integrations/:id", authMiddleware, softOrgContext, requireOrgAdmin, widgetCtrl.deleteIntegration);

module.exports = router;
