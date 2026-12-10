// Document routes — mounted at /api/documents in app.js (path kept for compatibility).
// Middleware order mirrors issueManagerRoutes: auth → org context → rate limit.
const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const rateLimit = require("../middleware/rateLimitMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const docCtrl = require("../controllers/documentController");

router.use(authMiddleware);
router.use(softOrgContext);
router.use(rateLimit);

// Static paths before parameterized ones.
router.get("/docs", docCtrl.listDocs); // ?spaceId=org|<projectId>
router.get("/docs/search", docCtrl.searchDocs); // ?keyword=&limit=
router.get("/docs/by-user/:userId", docCtrl.listDocsByUser);
router.get("/tags", docCtrl.listTags);
router.get("/stats", docCtrl.spaceCounts); // per-space doc counts (sidebar)
router.get("/code/:code", docCtrl.getDocByCode); // share-link lookup, e.g. DEV-1
router.post("/docs", docCtrl.createDoc);
router.post("/docs/reorder", docCtrl.reorderDocs);
router.get("/docs/:spaceId/:docId", docCtrl.getDoc);
router.patch("/docs/:spaceId/:docId", docCtrl.updateDoc);
router.delete("/docs/:spaceId/:docId", docCtrl.deleteDoc);
router.post("/docs/:spaceId/:docId/move", docCtrl.moveDoc); // { targetSpaceId }
router.get("/docs/:spaceId/:docId/versions", docCtrl.listVersions);
router.get("/docs/:spaceId/:docId/versions/:ts", docCtrl.getVersion);
router.post("/docs/:spaceId/:docId/restore", docCtrl.restoreVersion);
router.get("/docs/:spaceId/:docId/backlinks", docCtrl.listBacklinks);
router.post("/docs/:spaceId/:docId/attachments/upload-urls", docCtrl.addDocAttachments);
router.get("/docs/:spaceId/:docId/attachments/:attachmentId/url", docCtrl.getDocAttachmentUrl);
router.delete("/docs/:spaceId/:docId/attachments/:attachmentId", docCtrl.removeDocAttachment);
router.post("/docs/:spaceId/:docId/comments/upload-urls", docCtrl.getCommentUploadUrls);
router.get("/docs/:spaceId/:docId/comments/:commentId/attachments/:attachmentId/url", docCtrl.getCommentAttachmentUrl);
router.get("/docs/:spaceId/:docId/comments", docCtrl.listComments);
router.post("/docs/:spaceId/:docId/comments", docCtrl.addComment);
router.patch("/docs/:spaceId/:docId/comments/:commentId", docCtrl.updateComment);
router.delete("/docs/:spaceId/:docId/comments/:commentId", docCtrl.deleteComment);
router.get("/docs/:spaceId/:docId/reactions", docCtrl.getReactions);
router.put("/docs/:spaceId/:docId/reaction", docCtrl.setReaction); // { value: 'like'|'dislike'|null }

module.exports = router;
