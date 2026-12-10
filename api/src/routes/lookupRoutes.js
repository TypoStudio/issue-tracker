const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const { softOrgContext } = require("../middleware/orgContext");
const issueCtrl = require("../controllers/issueController");
const projectCtrl = require("../controllers/projectController");

router.use(authMiddleware);
// Active org context (req.activeOrgId), from the X-Org-Id header. Resolves prefixes and codes
// within that org's scope.
router.use(softOrgContext);

// look up by project prefix  e.g. GET /api/projects/FON
router.get("/projects/:prefix", projectCtrl.getProjectByPrefix);

// look up by issue code  e.g. GET /api/issues/FON-123
router.get("/issues/:code", issueCtrl.getIssueByCode);

// `[[FON-123]]` back-references — places that mention this issue
router.get("/issues/:code/mentions", issueCtrl.getIssueMentions);

module.exports = router;
