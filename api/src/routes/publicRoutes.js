// Anonymous, read-only public routes. They do not pass through authMiddleware or orgContext.
// Each handler checks project.isPublicReadable, and responses go through publicController's sanitizer.
// This lives in its own router to keep a clear security boundary from the authenticated paths
// (/api/manage, /api).
const router = require("express").Router();
const pub = require("../controllers/publicController");

// Per organization: exposes only that org's public projects (:slug is the org slug).
router.get("/orgs/:slug", pub.getOrgMeta);
router.get("/orgs/:slug/issues", pub.getOrgIssues);
router.get("/orgs/:slug/dashboard", pub.getOrgDashboard);
router.get("/orgs/:slug/releases", pub.getOrgReleases);
router.get("/orgs/:slug/docs", pub.getOrgDocs);
router.get("/orgs/:slug/docs/:spaceId/:docId", pub.getOrgDoc);

router.get("/projects/:prefix", pub.getProject);
router.get("/projects/:prefix/issues", pub.getIssues);
router.get("/projects/:prefix/dashboard", pub.getDashboard);
router.get("/projects/:prefix/releases", pub.getReleases);
router.get("/projects/:prefix/docs", pub.getProjectDocs);
router.get("/projects/:prefix/docs/:docId", pub.getProjectDoc);
router.get("/issues/:code", pub.getIssueByCode);
// Privacy policy / terms of service (kind = privacy | terms).
router.get("/policy/:kind", pub.getPolicy);
router.get("/issues/:code/attachments/:attachmentId/url", pub.getAttachmentUrl);
router.get("/issues/:code/comments/:commentId/attachments/:attachmentId/url", pub.getCommentAttachmentUrl);

module.exports = router;
