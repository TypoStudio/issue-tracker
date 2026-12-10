const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const relayDeviceAuth = require("../middleware/relayDeviceAuth");
const idempotency = require("../middleware/idempotencyMiddleware");
const fieldsMw = require("../middleware/fieldsMiddleware");
const rateLimit = require("../middleware/rateLimitMiddleware");
const { requireRole, requireOrgOwner, requirePlatformAdmin, requireProjectAccess, requireProjectInActiveOrg, requireScope } = require("../middleware/roleMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const teamCtrl = require("../controllers/teamController");
const projectCtrl = require("../controllers/projectController");
const issueCtrl = require("../controllers/issueController");
const releaseCtrl = require("../controllers/releaseController");
const configCtrl = require("../controllers/configController");
const notiCtrl = require("../controllers/notificationController");
const webhookCtrl = require("../controllers/webhookController");
const triggerCtrl = require("../controllers/triggerController");
const suggestionCtrl = require("../controllers/suggestionController");
const linkCtrl = require("../controllers/issueLinkController");
const accountCtrl = require("../controllers/accountController");
const privacyCtrl = require("../controllers/privacyController");
const transferCtrl = require("../controllers/issueTransferController");
const projectTransferCtrl = require("../controllers/projectTransferController");
const fileSvc = require("../services/fileService");

// In-memory multipart parsing for direct attachment uploads (form-data → S3).
// Per-file size policy is enforced in the controller (resolveMaxFileSize); here we
// only cap the file count to match the presigned path.
const multer = require("multer");
const upload = multer({ storage: multer.memoryStorage(), limits: { files: fileSvc.MAX_FILES, fileSize: fileSvc.SYSTEM_MAX_UPLOAD_MB * 1024 * 1024 } });

// RLY-3-7: the relay app's own credential, on the three job routes and nowhere else.
//
// `authMiddleware` reads bearer credentials only, so `Authorization: Relay-Device …` is refused
// there before any route is reached — which is why this has to sit in front of the router-wide
// guard rather than beside the routes it covers. It dispatches on the scheme *and* on the exact
// method and path: every other path carrying that scheme falls through untouched and is refused by
// `authMiddleware` exactly as before.
const DEVICE_JOB_ROUTES = [
  { method: "GET", path: /^\/triggers\/me\/jobs\/?$/ },
  { method: "POST", path: /^\/triggers\/me\/jobs\/[^/]+\/claim\/?$/ },
  { method: "PATCH", path: /^\/triggers\/me\/jobs\/[^/]+\/?$/ },
];
router.use((req, res, next) => {
  const header = req.headers.authorization || "";
  const sep = header.indexOf(" ");
  if ((sep === -1 ? header : header.slice(0, sep)) !== "Relay-Device") return next();
  if (!DEVICE_JOB_ROUTES.some(r => r.method === req.method && r.path.test(req.path))) return next();
  return relayDeviceAuth(req, res, next);
});

// all issue management APIs require authentication
router.use((req, res, next) => (req.relayDevice ? next() : authMiddleware(req, res, next)));
// Active org context (req.activeOrgId) — soft-injected from the X-Org-Id header and membership.
// Skipped when the org is unknown (legacy global).
router.use(softOrgContext);
// IST-60: the plugin host sends X-Plugin-Id on calls it makes for a sandboxed plugin page. It is a
// label for the activity history ("via plugin X"), not a credential — the call already runs with
// the user's own session and permissions (docs/design-org-plugins.md §3).
router.use((req, res, next) => {
  const pluginId = req.header("X-Plugin-Id");
  if (pluginId && req.actor && /^[a-z0-9][a-z0-9-]{1,63}$/.test(pluginId)) req.actor.pluginId = pluginId;
  next();
});
// Phase 7-2: rate limit on all routes (based on req.actor)
router.use(rateLimit);
// Phase 6-2: ?fields=... response projection
router.use(fieldsMw);

const masterOnly = requireRole("master");
// Shared guard for project-scoped routes: membership (requireProjectAccess) plus active-org
// ownership (requireProjectInActiveOrg). Without the latter, a master of org A could send
// X-Org-Id:A and operate on a projectId belonging to org B — a cross-tenant IDOR (#5, #6).
const projectGuard = [requireProjectAccess, requireProjectInActiveOrg];
// IST-72: writes that change an issue itself also need edit rights on it (assignee, reporter,
// project-team leader or org manager). Comments, sub-issues, reactions and suggestions stay open.
const { requireIssueEdit, requireIssueDelete } = require("../services/issueVisibility");
const issueEditGuard = [...projectGuard, requireIssueEdit];
const issueDeleteGuard = [...projectGuard, requireIssueDelete];

// Teams (writes are master-only)
router.get("/teams", teamCtrl.getTeams);
router.post("/teams", masterOnly, teamCtrl.createTeam);
router.patch("/teams/:id", masterOnly, teamCtrl.updateTeam);
router.post("/teams/reorder", masterOnly, teamCtrl.reorderTeams);
router.delete("/teams/:id", masterOnly, teamCtrl.deleteTeam);

// Projects (writes are master-only)
router.get("/projects", projectCtrl.getProjects);
router.get("/projects/archived", masterOnly, projectCtrl.getArchivedProjects);
router.post("/projects", masterOnly, projectCtrl.createProject);
router.post("/projects/sample", masterOnly, projectCtrl.createSampleProject);
router.patch("/projects/:id", masterOnly, projectCtrl.updateProject);
router.post("/projects/reorder", masterOnly, projectCtrl.reorderProjects);
// Archive (soft, reversible). The "delete" action maps to this route.
router.patch("/projects/:id/archive", masterOnly, projectCtrl.archiveProject);
// Purge (hard, irreversible) — archived projects only. preview = counts, purge = batch delete
// with progress.
router.get("/projects/:id/purge-preview", masterOnly, projectCtrl.getPurgePreview);
router.post("/projects/:id/purge", masterOnly, projectCtrl.purgeProject);

// Issues (read: all / writes: project membership required)
router.get("/issues", issueCtrl.getAllIssues);
router.get("/issues/search", issueCtrl.searchIssues);
router.get("/issues/export", issueCtrl.exportIssues);
router.get("/issues/blocked", linkCtrl.listBlocked);
router.get("/issues/deferred", issueCtrl.listDeferred);
router.get("/triage", issueCtrl.listTriage);
router.get("/issues/project/:projectId", ...projectGuard, issueCtrl.getIssuesByProject);
router.get("/issues/assignee/:assigneeId", issueCtrl.getIssuesByAssignee);
router.get("/issues/:projectId/:issueId/export", ...projectGuard, transferCtrl.exportIssue);
router.get("/issues/:projectId/:issueId", ...projectGuard, issueCtrl.getIssue);

// Stats
router.get("/stats/dashboard", issueCtrl.getDashboardStats);
router.get("/stats/my-due-soon", issueCtrl.getMyDueSoon);
router.get("/stats/workload", issueCtrl.getWorkload);
router.post("/workload/plan", issueCtrl.planWorkload);
router.post("/workload/apply", issueCtrl.applyWorkload);
router.get("/stats/sidebar", issueCtrl.getSidebarStats);
router.get("/stats/crm", issueCtrl.getCrmStats);
router.get("/tags", issueCtrl.getAllTags);
router.get("/tags/summary", issueCtrl.getTagsWithCount);
router.delete("/tags/:name", issueCtrl.deleteTag);

// CRM Accounts (companies) / Contacts — read, create and update are open to members; delete is
// master only and returns 409 when issues still reference the record.
// Contact details are personal data: list responses come back masked, and both the unmask
// (GET /accounts/:id?reveal=1&reason=) and the export need a reason that lands in the audit log.
router.get("/accounts", accountCtrl.listAccounts);
router.post("/accounts", accountCtrl.createAccount);
// Declared before /accounts/:id so "export" is not swallowed as an account id.
router.post("/accounts/export", accountCtrl.exportAccounts);
router.get("/accounts/:id", accountCtrl.getAccount);
router.put("/accounts/:id", accountCtrl.updateAccount);
router.delete("/accounts/:id", masterOnly, accountCtrl.deleteAccount);
router.get("/accounts/:id/contacts/:cid", accountCtrl.getContact);
router.post("/accounts/:id/contacts", accountCtrl.createContact);
router.put("/accounts/:id/contacts/:cid", accountCtrl.updateContact);
router.delete("/accounts/:id/contacts/:cid", accountCtrl.deleteContact);
// Reverse lookup (phone number / contact name / e-mail) across the org — the intake form's company
// box. Not under /accounts/:id because it searches before the company is known.
router.get("/contacts/lookup", accountCtrl.lookupContacts);

// Audit trail for downloads the browser assembles itself (the activity/audit CSVs).
router.post("/privacy/export-log", privacyCtrl.logExport);

// IST-89-1: `.itk` import. The target project comes from the body, which projectGuard also reads.
// IST-89-2: a whole project moves at a time, so these are for project leads and up.
const projectTransfer = requireRole("master", "leader");
router.get("/transfer/projects/:projectId/export", projectTransfer, ...projectGuard, projectTransferCtrl.exportPage);
router.post("/transfer/projects/context", projectTransfer, projectTransferCtrl.context);
router.post("/transfer/projects/begin", projectTransfer, projectTransferCtrl.begin);
router.post("/transfer/projects/resume", projectTransfer, projectTransferCtrl.resume);
router.post("/transfer/projects/prepare", projectTransfer, projectTransferCtrl.prepare);
router.post("/transfer/projects/chunk", projectTransfer, projectTransferCtrl.chunk);
router.post("/transfer/projects/finish", projectTransfer, projectTransferCtrl.finish);
router.post("/transfer/projects/abort", projectTransfer, projectTransferCtrl.abort);
router.get("/transfer/docs/export", projectTransfer, projectTransferCtrl.exportDocsPage);
router.post("/transfer/docs/context", projectTransfer, projectTransferCtrl.docsContext);
router.post("/transfer/docs/begin", projectTransfer, projectTransferCtrl.docsBegin);
// IST-89-5: a whole org — a master who is also the org's owner or an admin (checked in the service).
const orgTransfer = requireRole("master");
router.get("/transfer/org/export", orgTransfer, projectTransferCtrl.exportOrg);
router.post("/transfer/org/context", orgTransfer, projectTransferCtrl.orgContext);
router.post("/transfer/org/begin", orgTransfer, projectTransferCtrl.orgBegin);
router.post("/transfer/org/part", orgTransfer, projectTransferCtrl.orgPart);
router.post("/transfer/org/project", orgTransfer, projectTransferCtrl.orgProject);
router.post("/transfer/org/finish", orgTransfer, projectTransferCtrl.orgFinish);
router.post("/transfer/org/abort", orgTransfer, projectTransferCtrl.orgAbort);
router.post("/transfer/issues/context", ...projectGuard, transferCtrl.importContext);
router.post("/transfer/issues/preview", ...projectGuard, transferCtrl.previewImport);
router.post("/transfer/issues/prepare", ...projectGuard, transferCtrl.prepareUploads);
router.post("/transfer/issues/commit", ...projectGuard, transferCtrl.commitImport);

// Issue mutations — project membership required
router.post("/issues/bulk", idempotency, issueCtrl.bulkIssues);
router.post("/issues", ...projectGuard, idempotency, issueCtrl.createIssue);
router.patch("/issues/:projectId/:issueId", ...projectGuard, issueCtrl.updateIssue);
router.post("/issues/:projectId/:issueId/comments", ...projectGuard, idempotency, issueCtrl.addComment);
router.patch("/issues/:projectId/:issueId/comments/:commentId", ...projectGuard, issueCtrl.updateComment);
router.delete("/issues/:projectId/:issueId/comments/:commentId", ...projectGuard, issueCtrl.deleteComment);
router.post("/editor/image-upload", requireScope("issues:write"), require("../controllers/fileController").getEditorImageUrl);
router.post("/issues/:projectId/:issueId/attachments/upload-urls", ...issueEditGuard, require("../controllers/fileController").getUploadUrls);
router.post("/issues/:projectId/:issueId/attachments", ...issueEditGuard, upload.array("files", fileSvc.MAX_FILES), require("../controllers/fileController").uploadAttachments);
router.get("/issues/:projectId/:issueId/attachments/:attachmentId/url", ...projectGuard, require("../controllers/fileController").getDownloadUrl);
router.delete("/issues/:projectId/:issueId/attachments/:attachmentId", ...issueEditGuard, require("../controllers/fileController").deleteAttachment);
router.post("/issues/:projectId/:issueId/comments/upload-urls", ...projectGuard, require("../controllers/fileController").getCommentUploadUrls);
router.get("/issues/:projectId/:issueId/comments/:commentId/attachments/:attachmentId/url", ...projectGuard, require("../controllers/fileController").getCommentDownloadUrl);
// CRM ticket → development issue (IST-11). The target project is guarded inside the controller,
// since it arrives in the body rather than the path.
router.post("/issues/:projectId/:issueId/escalate", ...projectGuard, idempotency, issueCtrl.escalateIssue);
router.put("/issues/:projectId/:issueId/raw", ...issueEditGuard, issueCtrl.updateIssueRaw);
router.delete("/issues/:projectId/:issueId", ...issueDeleteGuard, requireScope("issues:delete"), issueCtrl.deleteIssue);

// Comments (Phase 4-1) — comment threads + reactions. Project membership required.
router.get("/issues/:projectId/:issueId/comments", ...projectGuard, issueCtrl.getComments);
router.post("/issues/:projectId/:issueId/comments/:commentId/reactions", ...projectGuard, issueCtrl.toggleReaction);

// Activity Log (Phase 2-2) — authenticated user, project membership required
router.get("/issues/:projectId/:issueId/activity", ...projectGuard, issueCtrl.getIssueActivity);
router.post("/issues/:projectId/:issueId/agent-events", ...projectGuard, issueCtrl.recordAgentEvent);
router.get("/projects/:projectId/activity", ...projectGuard, issueCtrl.getProjectActivity);

// Issue history + point-in-time revert — project membership required
router.get("/issues/:projectId/:issueId/history", ...projectGuard, issueCtrl.getIssueHistory);
router.post("/issues/:projectId/:issueId/revert", ...issueEditGuard, issueCtrl.revertIssue);

// Webhooks (Phase 3-1) — project membership required. POST checks body.projectId.
router.get("/webhooks/events", webhookCtrl.listSupportedEvents);
router.post("/webhooks", ...projectGuard, requireScope("webhooks:admin"), webhookCtrl.createWebhook);
router.get("/webhooks/:projectId", ...projectGuard, webhookCtrl.listWebhooks);
router.delete("/webhooks/:projectId/:id", ...projectGuard, requireScope("webhooks:admin"), webhookCtrl.deleteWebhook);

// Git integration moved to the org level (multi-project) → /api/git/integrations (gitRoutes.js).
// The per-project git-config was removed.

// Triggers (global multi-project) — master only
router.get("/triggers/events", triggerCtrl.listSupportedEvents);

// Personal triggers (docs/design-personal-triggers.md §3). Registered before /triggers/:id, which
// would otherwise swallow every one of these as an id called "me".
//
// No masterOnly: these are every user's own. The guard is ownership, applied in the service, plus
// the `triggers:me` scope — a narrow API token must not be able to create a rule that runs a shell
// on its owner's laptop.
const personalTriggers = requireScope("triggers:me");
router.get("/triggers/me", personalTriggers, triggerCtrl.listMyTriggers);
router.post("/triggers/me", personalTriggers, triggerCtrl.createMyTrigger);
router.get("/triggers/me/jobs", personalTriggers, triggerCtrl.listMyJobs);
router.post("/triggers/me/jobs/:id/claim", personalTriggers, triggerCtrl.claimMyJob);
// The only route a job token reaches. Either scope passes the route guard; the central policy
// table (config/scopePolicy.js) is what pins `agents:jobs:update` to this path and method alone.
router.patch("/triggers/me/jobs/:id", requireScope("triggers:me", "agents:jobs:update"), triggerCtrl.patchMyJob);
router.post("/triggers/me/jobs/:id/cancel", personalTriggers, triggerCtrl.cancelMyJob);
router.get("/triggers/me/:id", personalTriggers, triggerCtrl.getMyTrigger);
router.patch("/triggers/me/:id", personalTriggers, triggerCtrl.updateMyTrigger);
router.delete("/triggers/me/:id", personalTriggers, triggerCtrl.deleteMyTrigger);
router.get("/triggers/me/:id/deliveries", personalTriggers, triggerCtrl.listMyDeliveries);
// Owner-only, and it renders rather than fires — the org test path actually delivers, which for an
// agent trigger would mean a session starting on a laptop because somebody pressed "test".
router.post("/triggers/me/:id/test", personalTriggers, triggerCtrl.testMyTrigger);

router.get("/triggers", masterOnly, triggerCtrl.listTriggers);
router.post("/triggers", masterOnly, requireScope("triggers:admin"), triggerCtrl.createTrigger);
router.get("/triggers/:id", masterOnly, triggerCtrl.getTrigger);
router.get("/triggers/:id/secret", masterOnly, requireScope("triggers:admin"), triggerCtrl.getSecret);
router.patch("/triggers/:id", masterOnly, requireScope("triggers:admin"), triggerCtrl.updateTrigger);
router.delete("/triggers/:id", masterOnly, requireScope("triggers:admin"), triggerCtrl.deleteTrigger);
router.get("/triggers/:id/deliveries", masterOnly, triggerCtrl.listDeliveries);
router.post("/triggers/:id/test", masterOnly, requireScope("triggers:admin"), triggerCtrl.testFire);

// Suggestions (Phase 4-2) — project membership required
router.post("/issues/:projectId/:issueId/suggestions", ...projectGuard, requireScope("issues:write"), suggestionCtrl.createSuggestion);
router.get("/issues/:projectId/:issueId/suggestions", ...projectGuard, suggestionCtrl.listSuggestions);
router.post("/issues/:projectId/:issueId/suggestions/:sid/accept", ...issueEditGuard, suggestionCtrl.acceptSuggestion);
router.post("/issues/:projectId/:issueId/suggestions/:sid/reject", ...issueEditGuard, suggestionCtrl.rejectSuggestion);

// Issue Links (Phase 5-1) — project membership required
router.post("/issues/:projectId/:issueId/links", ...issueEditGuard, linkCtrl.createLink);
router.get("/issues/:projectId/:issueId/links", ...projectGuard, linkCtrl.listLinks);
router.delete("/issues/:projectId/:issueId/links/:linkId", ...issueEditGuard, linkCtrl.deleteLink);
router.post("/issues/:projectId/:issueId/links/:linkId/resolve", ...issueEditGuard, linkCtrl.resolveLink);

// Defer / Snooze (Phase 5-5) — project membership required
router.post("/issues/:projectId/:issueId/defer", ...issueEditGuard, issueCtrl.deferIssue);
router.post("/issues/:projectId/:issueId/resume", ...issueEditGuard, issueCtrl.resumeIssue);

// Releases (writes require project membership)
router.get("/releases", releaseCtrl.getAllReleases);
router.get("/releases/project/:projectId", ...projectGuard, releaseCtrl.getReleasesByProject);
router.get("/releases/:projectId/:releaseId", ...projectGuard, releaseCtrl.getRelease);
router.post("/releases", ...projectGuard, idempotency, releaseCtrl.createRelease);
router.patch("/releases/:projectId/:releaseId", ...projectGuard, releaseCtrl.updateRelease);
router.post("/releases/:projectId/:releaseId/start", ...projectGuard, releaseCtrl.startRelease);
router.post("/releases/:projectId/:releaseId/complete", ...projectGuard, releaseCtrl.completeRelease);
router.delete("/releases/:projectId/:releaseId", ...projectGuard, releaseCtrl.deleteRelease);

// Upload limit metadata (default and system cap) — readable by any authenticated user.
router.get("/config/upload-limit", configCtrl.getUploadLimit);

// Config (Status Options) — master only
router.get("/config/statuses", configCtrl.getStatuses);
router.put("/config/statuses", masterOnly, configCtrl.putStatus);
router.post("/config/statuses/reorder", masterOnly, configCtrl.reorderStatuses);
router.delete("/config/statuses/:key", masterOnly, configCtrl.deleteStatus);

// Config (Type Options) — master only
router.get("/config/types", configCtrl.getTypes);
router.put("/config/types", masterOnly, configCtrl.putType);
router.post("/config/types/reorder", masterOnly, configCtrl.reorderTypes);
router.delete("/config/types/:key", masterOnly, configCtrl.deleteType);

// resolution options (해결상태) — the "how did this end" axis, org-scoped like statuses/types
router.get("/config/resolutions", configCtrl.getResolutions);
router.put("/config/resolutions", masterOnly, configCtrl.putResolution);
router.post("/config/resolutions/reorder", masterOnly, configCtrl.reorderResolutions);
router.delete("/config/resolutions/:key", masterOnly, configCtrl.deleteResolution);
router.post("/config/seed-defaults", masterOnly, configCtrl.seedDefaults);

// CRM taxonomies — readable by members, mutable by master only.
router.get("/config/taxonomies", configCtrl.getTaxonomies);
router.put("/config/taxonomies", masterOnly, configCtrl.putTaxonomy);
router.delete("/config/taxonomies/:key", masterOnly, configCtrl.deleteTaxonomy);
router.post("/config/taxonomies/seed", masterOnly, configCtrl.seedCrmDefaults);

// Config (Custom Fields, Phase 5-2) — master only
router.get("/config/custom-fields", configCtrl.listCustomFields);
router.put("/config/custom-fields", masterOnly, configCtrl.putCustomField);
router.delete("/config/custom-fields/:key", masterOnly, configCtrl.deleteCustomField);

// Config (Email Templates) — only a platform admin or an org owner may touch these routes,
// reads included.
router.get("/config/email-templates", requireOrgOwner, configCtrl.getEmailTemplates);
router.post("/config/email-templates/preview", requireOrgOwner, configCtrl.previewEmailTemplate);
router.post("/config/email-templates/test", requireOrgOwner, configCtrl.sendTestEmail);
router.post("/config/email-templates/seed", requireOrgOwner, configCtrl.seedEmailTemplates);
// `:key/enabled` must be registered before `:key/:lang` so that "enabled" is not matched as a lang.
router.put("/config/email-templates/:key/enabled", requireOrgOwner, configCtrl.setEmailTemplateEnabled);
router.put("/config/email-templates/:key/:lang", requireOrgOwner, configCtrl.putEmailTemplate);
router.delete("/config/email-templates/:key/:lang", requireOrgOwner, configCtrl.deleteEmailTemplate);

// Global mail delivery settings (SES/SMTP) — a single org-independent setting, so platform admin only.
router.get("/config/mail-transport", requirePlatformAdmin, configCtrl.getMailTransport);
router.put("/config/mail-transport", requirePlatformAdmin, configCtrl.putMailTransport);

// Admin usage (Phase 7-3) — master only
router.get("/admin/usage", masterOnly, configCtrl.getUsage);

// Notifications — own notifications only (scoped by req.user.sub in controller)
router.get("/notifications", notiCtrl.getNotifications);
router.get("/notifications/unread-count", notiCtrl.getUnreadCount);
router.patch("/notifications/:notificationId/read", notiCtrl.markAsRead);
router.post("/notifications/read-all", notiCtrl.markAllAsRead);

module.exports = router;
