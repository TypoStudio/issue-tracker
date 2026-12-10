const router = require("express").Router();
const authMiddleware = require("../middleware/authMiddleware");
const ctrl = require("../controllers/oauthDeviceController");

// Phase 10-1: OAuth 2.0 Device Authorization Grant
// /api/oauth/device/authorize, /token require no auth (RFC 8628)
router.post("/authorize", ctrl.authorize);
router.post("/token", ctrl.token);
// The consent screen reads the request it is about to approve. Logged-in browser users only —
// scopePolicy denies API tokens, since a token that could read and approve a pending request could
// mint its own successor.
router.get("/requests/:user_code", authMiddleware, ctrl.consentRequest);
// approve/deny are performed by a logged-in site user
router.post("/approve", authMiddleware, ctrl.approve);
router.post("/deny", authMiddleware, ctrl.deny);

module.exports = router;
