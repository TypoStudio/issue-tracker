const express = require("express");
const authController = require("../controllers/authController");
const authMiddleware = require("../middleware/authMiddleware");
const { requireRole, requireTargetUserInActiveOrg, requirePlatformAdmin } = require("../middleware/roleMiddleware");
const ipRateLimit = require("../middleware/ipRateLimitMiddleware");
const { softOrgContext } = require("../middleware/orgContext");

const router = express.Router();

// IP rate limits on the unauthenticated auth endpoints — stops unlimited password guessing,
// account enumeration and reset-mail flooding (#10).
// Fail-closed when the counter itself fails, so brute force cannot bypass the limiter by
// deliberately triggering errors (#10).
const authLimiter = ipRateLimit({ max: 20, bucket: "auth", failClosed: true });
const resetLimiter = ipRateLimit({ max: 5, bucket: "auth-reset", failClosed: true });

// Public auth endpoints
// The DynamoDB probe reports the table name, the AWS region and the kind of failure. That is
// infrastructure reconnaissance for an anonymous caller, so in production it is a platform-admin
// tool rather than a public one (SEC-14). /api/health remains the unauthenticated liveness check.
if (process.env.STAGE === "prod" || process.env.NODE_ENV === "production") {
  router.get("/debug/dynamodb", authMiddleware, requirePlatformAdmin, authController.checkDynamoDb);
} else {
  router.get("/debug/dynamodb", authController.checkDynamoDb);
}
router.get("/setup-status", authController.setupStatus);
router.get("/invite/:token", authController.validateInvite);
router.post("/signup", authLimiter, authController.signup);
router.post("/login", authLimiter, authController.login);
router.get("/oauth/desktop-config", authController.desktopOAuthConfig);
router.post("/google", authLimiter, authController.googleLogin);
router.post("/google/code", authLimiter, authController.googleCodeLogin);
router.post("/slack", authLimiter, authController.slackLogin);
router.post("/password-reset/request", resetLimiter, authController.requestPasswordReset);
router.post("/password-reset/confirm", resetLimiter, authController.resetPassword);

// Protected endpoints for the currently logged-in user
router.get("/me", authMiddleware, authController.me);
router.patch("/me", authMiddleware, authController.updateMe);
router.delete("/me", authMiddleware, authController.deleteMe);
router.patch("/me/password", authMiddleware, authController.changePassword);
// Self-service password reset link (consumed by MCP / authenticated clients)
router.get("/me/password-reset-link", authMiddleware, authController.getMyResetLink);
// Org invitation email (quick sign-up link) — org managers of the active org only.
// softOrgContext resolves which org the caller is acting in; the target org can no longer be chosen
// freely through the request body (SEC-02).
router.post("/invite", authMiddleware, softOrgContext, authController.sendInvite);
// Create a shareable multi-use invite link (token included) without sending email — org managers only.
router.post("/invite-link", authMiddleware, softOrgContext, authController.createInviteLink);
router.post("/logout", authMiddleware, authController.logout);
router.post("/logout-all", authMiddleware, authController.logoutAll);

// API tokens for the current user
router.get("/me/tokens", authMiddleware, authController.listMyApiTokens);
router.post("/me/tokens", authMiddleware, authController.createMyApiToken);
router.patch("/me/tokens/:tokenId", authMiddleware, authController.updateMyApiTokenScopes);
// Before the `:tokenId` route, which would otherwise swallow "self". The only token surface an API
// token may reach, and it destroys the credential the call authenticated with (RLY-5-4).
router.delete("/me/tokens/self", authMiddleware, authController.deleteMyApiTokenSelf);
router.post("/me/tokens/bulk-delete", authMiddleware, authController.bulkDeleteMyApiTokens);
router.delete("/me/tokens/:tokenId", authMiddleware, authController.deleteMyApiToken);

// Profile photo for the current user
router.post("/me/photo/upload-url", authMiddleware, authController.getMyPhotoUploadUrl);
router.patch("/me/photo", authMiddleware, authController.setMyPhoto);
router.delete("/me/photo", authMiddleware, authController.deleteMyPhoto);

// my audit log (login history / profile changes / token issue·delete / admin actions etc.)
router.get("/me/audit", authMiddleware, authController.listMyAudit);

// Admin endpoints
//
// Every route here carries softOrgContext (SEC-04). Without it requireRole fell back to the global
// userRole, so a master migrated from the single-tenant era passed the gate in *every* org — and
// could reset the password of a user, or a platform admin, they had no relationship with.
// requireTargetUserInActiveOrg then pins the target to the caller's own org.
//
// read allowed for all authenticated users (sensitive fields sanitized in controller)
router.get("/users", authMiddleware, softOrgContext, authController.getAllUsers);
// Server-side user search (for adding members across orgs). Master only. Must be registered
// before /users/:userId.
router.get("/users/search", authMiddleware, softOrgContext, requireRole("master"), authController.searchUsers);
router.post("/users", authMiddleware, softOrgContext, requireRole("master"), authController.createUserByAdmin);
// writes are master-only. updateUser also allows self-edit (additional check in controller)
router.post("/users/:userId/approve", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.approveUser);
router.patch("/users/:userId", authMiddleware, softOrgContext, requireTargetUserInActiveOrg, authController.updateUser);
router.patch("/users/:userId/deactivate", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.deactivateUser);
router.patch("/users/:userId/role", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.changeUserRole);
// Change the platform role (platform_admin) — the controller allows only a platform_admin
// caller, never a master. Platform-wide by definition, so no org scoping applies.
router.patch("/users/:userId/platform-role", authMiddleware, authController.changePlatformRole);
router.patch("/users/:userId/reset-password", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.adminResetPassword);
// Option 1: an admin sends a reset link and the user resets it themselves.
router.post("/users/:userId/reset-link", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.adminSendResetLink);
router.delete("/users/:userId", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.deleteUser);

// admin: all-user audit log + specific user audit log
router.get("/users/audit", authMiddleware, softOrgContext, requireRole("master"), authController.listAllAudit);
router.get("/users/:userId/audit", authMiddleware, softOrgContext, requireRole("master"), requireTargetUserInActiveOrg, authController.listUserAudit);

// Agents (bot users) — master only.
// softOrgContext injects the caller's (token owner's) active org — the agent belongs to that org,
// and listing and deactivation are scoped to it as well.
router.post("/agents", authMiddleware, softOrgContext, requireRole("master"), authController.createAgent);
router.get("/agents", authMiddleware, softOrgContext, requireRole("master"), authController.listAgents);
router.delete("/agents/:userId", authMiddleware, softOrgContext, requireRole("master"), authController.disableAgent);

// Agent tokens — an agent cannot log in, so a master issues and revokes them on its behalf.
router.get("/agents/:userId/tokens", authMiddleware, softOrgContext, requireRole("master"), authController.listAgentTokens);
router.post("/agents/:userId/tokens", authMiddleware, softOrgContext, requireRole("master"), authController.createAgentToken);
router.delete("/agents/:userId/tokens/:tokenId", authMiddleware, softOrgContext, requireRole("master"), authController.deleteAgentToken);

module.exports = router;
