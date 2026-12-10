const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const { requireRole, requireScope } = require("../middleware/roleMiddleware");
const gitCtrl = require("../controllers/gitController");

// Global, unauthenticated webhook receiver (GitHub/GitLab/Gitea). Signatures are verified with
// the integration's secret.
// app.js applies the raw body parser (express.raw) to this path only, ahead of express.json().
// The integration is identified by ?integrationId=<id> — each integration gets its own webhook URL.
router.post("/:provider/webhook", gitCtrl.handleWebhook);

// Org-level, multi-project git integrations. Authenticated and org-scoped; writes need the same
// permissions as triggers (master + scope).
const masterOnly = requireRole("master");
router.get("/integrations", authMiddleware, softOrgContext, gitCtrl.listIntegrations);
router.post("/integrations", authMiddleware, softOrgContext, masterOnly, requireScope("webhooks:admin"), gitCtrl.createIntegration);
router.patch("/integrations/:id", authMiddleware, softOrgContext, masterOnly, requireScope("webhooks:admin"), gitCtrl.updateIntegration);
router.delete("/integrations/:id", authMiddleware, softOrgContext, masterOnly, requireScope("webhooks:admin"), gitCtrl.deleteIntegration);

// Manual branch creation needs write permission; previewing the naming convention (for copying)
// needs only read permission.
router.post("/integrations/:id/branch", authMiddleware, softOrgContext, masterOnly, requireScope("webhooks:admin"), gitCtrl.createBranch);
router.get("/integrations/:id/branch-name", authMiddleware, softOrgContext, gitCtrl.getBranchName);

// GITREF read/delete — authentication required. Project access is checked in the controller
// against the projectId query parameter.
router.get("/refs", authMiddleware, softOrgContext, gitCtrl.listRefs);
router.delete("/refs/:refId", authMiddleware, softOrgContext, gitCtrl.deleteRef);

module.exports = router;
