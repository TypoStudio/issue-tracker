// OAuth 2.1 Authorization Code routes (for remote MCP connectors).
//   POST /api/oauth/register  — Dynamic Client Registration (no authentication)
//   POST /api/oauth/authorize — a signed-in user submits consent → authorization code (authMiddleware)
//   POST /api/oauth/token     — code → access token (no authentication, public client + PKCE)
//
// The browser-facing authorization endpoint (the consent screen) is the frontend SPA route
// /oauth/authorize; the POST /authorize here is the confirm-consent API that screen calls.
// The device flow (/api/oauth/device/*) is a separate router (oauthDeviceRoutes) mounted earlier.

const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const ctrl = require("../controllers/oauthController");

const router = express.Router();

router.post("/register", ctrl.register);
router.post("/authorize", authMiddleware, ctrl.authorizeConsent);
router.post("/token", ctrl.token);

module.exports = router;
