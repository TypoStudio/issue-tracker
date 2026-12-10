const authService = require("../services/authService");
const auditSvc = require("../services/auditService");
const { effectiveRole } = require("../middleware/roleMiddleware");
const { notifyPersonalWebhooks } = require("../services/googleChatService");
const { t, resolveRequestLocale } = require("../i18n");

// Audit log helper — auto-extracts IP/UA from req; only eventType + extra info needed.
// fire-and-forget: does not block the response.
function audit(req, eventType, args = {}) {
  const targetUserId = args.userId || req.user?.sub;
  if (!targetUserId) return;
  const ctx = auditSvc.extractCtxFromReq(req);
  auditSvc.recordAudit(targetUserId, {
    eventType,
    actorUserId: req.user?.sub || targetUserId,
    actorName: req.user?.name || null,
    // The org the action happened in, taken from the header. Events with no org context, such as login, are null (global).
    orgId: args.orgId || req.headers["x-org-id"] || null,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    before: args.before,
    after: args.after,
    meta: args.meta,
  }).catch(() => { /* already logged inside the service */ });
}

// The reduced view of another member: what a directory needs, and nothing that belongs to them.
// Withdrawn members stay in the list — the issue screens resolve assignee names through it — but the
// frontend hides them from pickers via active/withdrawn.
function publicDirectoryEntry(u) {
  return {
    userId: u.userId,
    name: u.name || null,
    email: null,
    phoneNumber: null,
    approved: u.approved,
    userRole: u.userRole || "user",
    teamId: u.teamId || "",
    projectIds: u.projectIds || [],
    color: u.color || null,
    photoKey: u.photoKey || null,
    photoUrl: u.photoUrl || null,
    actorType: u.actorType || "human",
    disabled: u.disabled === true,
    withdrawn: u.withdrawn === true,
    withdrawnAt: u.withdrawnAt || null,
    agentMeta: u.agentMeta || null,
    createdAt: u.createdAt,
    lastSeenAt: u.lastSeenAt || null,
  };
}

function createValidationError(message, errorCode = "VALIDATION_ERROR") {
  const error = new Error(message);
  error.statusCode = 400;
  error.errorCode = errorCode;
  return error;
}

// Public auth bodies reach DynamoDB key lookups and bcrypt, so every field must be a string of
// bounded length. Before this check, objects and arrays got that far and surfaced as 500s (IST-121).
function checkString(value, field, max) {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || value.length > max) {
    const error = createValidationError("errors.auth.invalid_field");
    error.messageVars = { field, max };
    throw error;
  }
  return value;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateSignupBody(body = {}) {
  const userId = checkString(body.userId, "userId", 254);
  const password = checkString(body.password, "password", 256);
  const name = checkString(body.name, "name", 100);
  const email = checkString(body.email, "email", 254);
  const phoneNumber = checkString(body.phoneNumber, "phoneNumber", 32);
  const orgName = checkString(body.orgName, "orgName", 100);
  const orgSlug = checkString(body.orgSlug, "orgSlug", 64);
  const inviteToken = checkString(body.inviteToken, "inviteToken", 512);

  if (!userId || !password) {
    throw createValidationError("errors.auth.userid_password_required");
  }
  // Accounts without a name or email cannot be told apart by the approver (IST-121).
  if (!name || !name.trim() || !email || !email.trim()) {
    throw createValidationError("errors.auth.name_email_required");
  }
  if (!EMAIL_RE.test(email.trim())) {
    throw createValidationError("errors.auth.invalid_email");
  }

  // First (installation) signup uses orgName/orgSlug to create the org. Every later
  // signup requires a valid inviteToken (or single/default-org open mode); the joining
  // org is derived from the invite/policy, not from a client-supplied slug.
  return { userId, password, name, email, phoneNumber, orgName, orgSlug, inviteToken };
}

function validateLoginBody(body = {}) {
  const userId = checkString(body.userId, "userId", 254);
  const password = checkString(body.password, "password", 256);

  if (!userId || !password) {
    throw createValidationError("errors.auth.userid_password_required");
  }

  return { userId, password };
}

function validateUpdateProfileBody(body) {
  const { name, email, phoneNumber, locale, timezone, webhookUrl, themeId, themeMode, iconId, issueViewMode, slackNotifyEnabled, emailNotify, notifyEvents, chattoServerUrl, chattoToken, chattoRoomId, chattoNotifyEnabled, workWeekdays, workDayOverrides } = body;

  if (
    name === undefined &&
    email === undefined &&
    phoneNumber === undefined &&
    locale === undefined &&
    timezone === undefined &&
    webhookUrl === undefined &&
    themeId === undefined &&
    themeMode === undefined &&
    iconId === undefined &&
    issueViewMode === undefined &&
    slackNotifyEnabled === undefined &&
    emailNotify === undefined &&
    notifyEvents === undefined &&
    chattoServerUrl === undefined &&
    chattoToken === undefined &&
    chattoRoomId === undefined &&
    chattoNotifyEnabled === undefined &&
    workWeekdays === undefined &&
    workDayOverrides === undefined
  ) {
    throw createValidationError("errors.auth.profile_field_required");
  }

  return { name, email, phoneNumber, locale, timezone, webhookUrl, themeId, themeMode, iconId, issueViewMode, slackNotifyEnabled, emailNotify, notifyEvents, chattoServerUrl, chattoToken, chattoRoomId, chattoNotifyEnabled, workWeekdays, workDayOverrides };
}

function validateChangePasswordBody(body) {
  const { currentPassword, newPassword } = body;

  if (!currentPassword || !newPassword) {
    throw createValidationError("errors.auth.current_new_password_required");
  }

  return { currentPassword, newPassword };
}

function validateDeleteAccountBody(body) {
  const { currentPassword } = body;

  if (!currentPassword) {
    throw createValidationError("errors.auth.current_password_required");
  }

  return { currentPassword };
}

function validateRequestResetBody(body = {}) {
  const userId = checkString(body.userId, "userId", 254);
  const email = checkString(body.email, "email", 254);

  if (!userId) {
    throw createValidationError("errors.auth.userid_required");
  }

  return { userId, email };
}

function validateResetPasswordBody(body = {}) {
  const userId = checkString(body.userId, "userId", 254);
  const token = checkString(body.token, "token", 512);
  const newPassword = checkString(body.newPassword, "newPassword", 256);

  if (!userId || !token || !newPassword) {
    throw createValidationError("errors.auth.reset_params_required");
  }

  return { userId, token, newPassword };
}

// Public: tells the signup UI whether this is a fresh install (no accounts yet),
// in which case the first registrant must provide organization info.
async function setupStatus(req, res, next) {
  try {
    // Returns needsSetup (is this the first user), openSignup (show the public signup link only for a single or default org)
    // and defaultOrg (which org a public signup joins).
    const policy = await authService.getSignupPolicy();
    // The Standalone server (IST-86-5) sets STAGE itself; the web hides what needs a real server.
    const standalone = process.env.STAGE === "standalone" ? { standalone: true } : {};
    return res.status(200).json({ success: true, data: { ...policy, ...standalone } });
  } catch (error) {
    return next(error);
  }
}

// Public: validates the invite token and returns prefill data for the signup form — org name, slug and the bound email.
async function validateInvite(req, res, next) {
  try {
    const { token } = req.params;
    const info = await authService.describeInvite(token);
    return res.status(200).json({ success: true, data: info });
  } catch (error) {
    return next(error);
  }
}

async function signup(req, res, next) {
  try {
    const payload = validateSignupBody(req.body);
    const { user, invite } = await authService.signup(payload);
    audit(req, "user.signup", { userId: user?.userId, meta: { email: user?.email || null, name: user?.name || null, invitedBy: invite?.invitedBy || null, invitedVia: invite?.inviteId || null } });

    return res.status(201).json({
      success: true,
      message: t("messages.auth.signup_complete", resolveRequestLocale(req)),
      data: { user },
    });
  } catch (error) {
    return next(error);
  }
}

// Admin-only user creation (master). userId is always the email, the account is active immediately, and it joins the current org as a member.
async function createUserByAdmin(req, res, next) {
  try {
    const { name, email, phoneNumber, password, orgSlug, color } = req.body;
    if (!email) {
      throw createValidationError("errors.auth.email_required");
    }
    const user = await authService.adminCreateUser({ name, email, phoneNumber, password, orgSlug, color });
    audit(req, "user.admin_created", { userId: user?.userId, meta: { email: user?.email || null, by: req.user?.sub || null } });
    return res.status(201).json({
      success: true,
      message: t("messages.auth.user_added", resolveRequestLocale(req)),
      data: { user },
    });
  } catch (error) {
    return next(error);
  }
}

async function checkDynamoDb(req, res, next) {
  try {
    const result = await authService.checkDynamoDbConnection();

    return res.status(200).json({
      success: true,
      message: "DynamoDB connection check success",
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

async function login(req, res, next) {
  try {
    const payload = validateLoginBody(req.body);
    const result = await authService.login(payload);
    audit(req, "user.login", { userId: result?.user?.userId, meta: { method: "password" } });

    return res.status(200).json({
      success: true,
      message: t("messages.auth.login_success", resolveRequestLocale(req)),
      data: result,
    });
  } catch (error) {
    // also audit failed login attempts (for security forensics)
    // Only a string id — an object here would fail the audit write's key lookup.
    const attemptedId = typeof req.body?.userId === "string" && req.body.userId.length <= 254 ? req.body.userId : null;
    if (attemptedId) audit(req, "user.login_failed", { userId: attemptedId, meta: { method: "password", reason: error?.message || "unknown" } });
    return next(error);
  }
}

async function me(req, res, next) {
  try {
    const user = await authService.getMyProfile(req.user.sub);

    return res.status(200).json({
      success: true,
      message: t("messages.auth.me_success", resolveRequestLocale(req)),
      data: { user },
    });
  } catch (error) {
    return next(error);
  }
}

async function updateMe(req, res, next) {
  try {
    const payload = validateUpdateProfileBody(req.body);
    // capture the before value to record in audit before/after
    let beforeSnap = null;
    try {
      const cur = await authService.getMyProfile(req.user.sub);
      beforeSnap = {};
      for (const k of Object.keys(payload)) if (payload[k] !== undefined) beforeSnap[k] = cur?.[k] ?? null;
    } catch { /* ignore */ }
    const user = await authService.updateMyProfile(req.user.sub, payload);
    const afterSnap = {};
    for (const k of Object.keys(payload)) if (payload[k] !== undefined) afterSnap[k] = user?.[k] ?? null;
    audit(req, "user.profile_update", { before: beforeSnap, after: afterSnap });

    // if webhookUrl is newly set, send a test notification (await to prevent Lambda freeze).
    if (payload.webhookUrl !== undefined && payload.webhookUrl) {
      const { sendGoogleChat } = require("../services/googleChatService");
      const { t } = require("../i18n");
      const text = t("webhook.test", user.locale, { name: user.name || user.userId });
      try {
        await sendGoogleChat(payload.webhookUrl, { text });
      } catch (err) {
        console.error("personal webhook test failed:", err);
      }
    }

    // When the Chatto connection changes and the configuration is complete, a test message is sent. The token is only ever read server-side.
    if (payload.chattoServerUrl !== undefined || payload.chattoToken !== undefined || payload.chattoRoomId !== undefined) {
      try {
        const cfg = await authService.getUserChattoConfig(req.user.sub);
        if (cfg && cfg.serverUrl && cfg.token && cfg.roomId) {
          const { sendChattoMessage } = require("../services/chattoService");
          const { t } = require("../i18n");
          const text = t("webhook.test", user.locale, { name: user.name || user.userId });
          await sendChattoMessage({ serverUrl: cfg.serverUrl, token: cfg.token, roomId: cfg.roomId, text });
        }
      } catch (err) {
        console.error("personal chatto test failed:", err);
      }
    }

    return res.status(200).json({
      success: true,
      message: t("messages.auth.profile_updated", resolveRequestLocale(req)),
      data: { user },
    });
  } catch (error) {
    return next(error);
  }
}

async function changePassword(req, res, next) {
  try {
    const payload = validateChangePasswordBody(req.body);
    await authService.changeMyPassword(req.user.sub, payload);
    audit(req, "user.password_change");

    return res.status(200).json({
      success: true,
      message: t("messages.auth.password_changed", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

async function requestPasswordReset(req, res, next) {
  try {
    const payload = validateRequestResetBody(req.body);
    const reset = await authService.requestPasswordReset(payload);
    audit(req, "user.password_reset_requested", { userId: payload.userId });

    // Response is identical whether or not the account exists (enumeration guard).
    return res.status(200).json({
      success: true,
      message: t("messages.auth.reset_link_sent", resolveRequestLocale(req)),
      data: reset,
    });
  } catch (error) {
    return next(error);
  }
}

async function resetPassword(req, res, next) {
  try {
    const payload = validateResetPasswordBody(req.body);
    await authService.resetPassword(payload);
    audit(req, "user.password_reset", { userId: payload.userId });

    return res.status(200).json({
      success: true,
      message: t("messages.auth.password_reset", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

// The org an invite targets is the caller's active org. A slug in the body is accepted only as a
// restatement of it — never as a way to point the invite somewhere else (SEC-02).
async function resolveInviteOrgSlug(req, bodySlug) {
  const orgService = require("../services/orgService");
  const activeOrgId = req.activeOrgId;
  if (!activeOrgId) {
    const e = new Error(t("errors.org.no_active_org_context", resolveRequestLocale(req)));
    e.statusCode = 400; e.errorCode = "NO_ACTIVE_ORG";
    throw e;
  }
  const org = await orgService.getOrgById(activeOrgId);
  if (!org) {
    const e = new Error(t("errors.auth.org_not_found", resolveRequestLocale(req)));
    e.statusCode = 404; e.errorCode = "ORG_NOT_FOUND";
    throw e;
  }
  const requested = (bodySlug || "").trim().toLowerCase();
  if (requested && requested !== String(org.slug || "").toLowerCase()) {
    const e = new Error(t("errors.auth.invite_forbidden", resolveRequestLocale(req)));
    e.statusCode = 403; e.errorCode = "ORG_MISMATCH";
    throw e;
  }
  return org.slug;
}

async function sendInvite(req, res, next) {
  try {
    const { email, orgSlug } = req.body || {};
    if (!email) {
      throw createValidationError("errors.auth.email_required");
    }
    const inviterName = req.user?.name || req.user?.sub;
    const targetSlug = await resolveInviteOrgSlug(req, orgSlug);
    const result = await authService.sendOrgInvite({ email, orgSlug: targetSlug, inviterName, inviterUserId: req.user?.sub });
    audit(req, "org.invite_sent", { meta: { email, orgSlug } });

    return res.status(200).json({
      success: true,
      message: t(result && result.delivered ? "messages.auth.invite_mail_sent" : "messages.auth.invite_link_created", resolveRequestLocale(req)),
      // deliveryReason and deliveryError let the UI show exactly why the mail did not go out.
      data: result && result.link
        ? {
          link: result.link,
          delivered: !!result.delivered,
          deliveryReason: result.deliveryReason || null,
          deliveryError: result.deliveryError || null,
        }
        : null,
    });
  } catch (error) {
    return next(error);
  }
}

// Creates a shareable invite link with its token but no email binding. Nothing is sent; only the link is returned.
async function createInviteLink(req, res, next) {
  try {
    const { orgSlug } = req.body || {};
    const targetSlug = await resolveInviteOrgSlug(req, orgSlug);
    const result = await authService.createInviteLink({ orgSlug: targetSlug, inviterUserId: req.user?.sub });
    audit(req, "org.invite_link_created", { meta: { orgSlug } });
    return res.status(200).json({
      success: true,
      message: t("messages.auth.invite_link_created", resolveRequestLocale(req)),
      data: { link: result.link, expiresAt: result.expiresAt },
    });
  } catch (error) {
    return next(error);
  }
}

async function logout(req, res, next) {
  try {
    // This endpoint is mainly for API consistency.
    // In stateless JWT auth, the client must remove the stored token.
    await authService.logoutCurrentToken();
    audit(req, "user.logout");

    return res.status(200).json({
      success: true,
      message: t("messages.auth.logout", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

async function logoutAll(req, res, next) {
  try {
    await authService.logoutAllDevices(req.user.sub);
    audit(req, "user.logout_all");

    return res.status(200).json({
      success: true,
      message: t("messages.auth.logout_all", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteMe(req, res, next) {
  try {
    const payload = validateDeleteAccountBody(req.body);
    await authService.deleteMyAccount(req.user.sub, payload);
    audit(req, "user.account_delete");

    return res.status(200).json({
      success: true,
      message: t("messages.auth.account_withdrawn", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

async function listMyApiTokens(req, res, next) {
  try {
    const tokens = await authService.listApiTokens(req.user.sub);
    return res.status(200).json({
      success: true,
      message: t("messages.auth.token_list_success", resolveRequestLocale(req)),
      data: { tokens },
    });
  } catch (error) {
    return next(error);
  }
}

async function createMyApiToken(req, res, next) {
  try {
    if (req.user?.authType === "api_token") {
      throw createValidationError("errors.auth.token_origin_forbidden", "TOKEN_ORIGIN_FORBIDDEN");
    }
    const { name, expiresAt, scopes } = req.body || {};
    if (!name || !String(name).trim()) {
      throw createValidationError("errors.auth.agent_name_required");
    }
    const { token, info } = await authService.createApiToken(req.user.sub, {
      name: String(name).trim(),
      expiresAt: expiresAt === undefined ? null : expiresAt,
      scopes,
    });
    audit(req, "user.token_create", { meta: { tokenId: info?.id, name: info?.name, expiresAt: info?.expiresAt || null, scopes: info?.scopes || null } });
    return res.status(201).json({
      success: true,
      message: t("messages.auth.token_created", resolveRequestLocale(req)),
      data: { token, info },
    });
  } catch (error) {
    return next(error);
  }
}

// Changes an existing token's permissions without reissuing it. The audit entry keeps both sides,
// so a narrowing and a widening are told apart after the fact.
async function updateMyApiTokenScopes(req, res, next) {
  try {
    if (req.user?.authType === "api_token") {
      throw createValidationError("errors.auth.token_origin_forbidden", "TOKEN_ORIGIN_FORBIDDEN");
    }
    const before = (await authService.listApiTokens(req.user.sub)).find(tk => tk.id === req.params.tokenId);
    const { scopes } = req.body || {};
    const info = await authService.updateApiTokenScopes(req.user.sub, req.params.tokenId, scopes);
    audit(req, "user.token_scope_change", {
      meta: { tokenId: info.id, name: info.name, clientId: info.clientId || null },
      before: { scopes: before?.scopes || null },
      after: { scopes: info.scopes },
    });
    return res.status(200).json({
      success: true,
      message: t("messages.auth.token_scopes_updated", resolveRequestLocale(req)),
      data: { info },
    });
  } catch (error) {
    return next(error);
  }
}

// Destroys the token the call was made with, and only that one (RLY-5-4).
//
// The whole /me/tokens surface is closed to API tokens (scopePolicy: minting credentials with a
// credential would make revocation meaningless), which left one honest gap: an app whose only
// credential is an `itk_` token could clear its local copy on sign-out but never revoke the
// credential — a working token stayed on the server with nothing in the product naming it well
// enough to be found by hand.
//
// **The relay app no longer depends on this** (RLY-4-10). Its credential is minted by pairing and
// bound to the device, so `DELETE /api/agent/devices/:deviceId` destroys the two together and that
// is what 이 서버 연결 해제 calls. The route stays because the capability is a legitimate one for any
// `itk_` holder — a token that cannot revoke itself is the problem, not the safeguard — and because
// removing it would take the only self-service revocation an API token has.
//
// This is the narrowest possible opening. There is no token id in the path or the body: the id comes
// from the authenticated request, so the route cannot be pointed at another token even by its owner.
// A browser JWT has no token to destroy and is refused rather than being quietly given the
// `:tokenId` behaviour.
async function deleteMyApiTokenSelf(req, res, next) {
  try {
    const tokenId = req.user?.authType === "api_token" ? req.user.tokenId : null;
    if (!tokenId) {
      throw createValidationError("errors.auth.token_self_requires_token", "TOKEN_SELF_ONLY");
    }
    await authService.deleteApiToken(req.user.sub, tokenId);
    // Same event type as a delete from the token screen: it is the same fact about the same record,
    // and splitting it would hide self-revocations from whoever reads the audit log for deletions.
    audit(req, "user.token_delete", { meta: { tokenId, self: true } });
    return res.status(200).json({
      success: true,
      message: t("messages.auth.token_deleted", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteMyApiToken(req, res, next) {
  try {
    await authService.deleteApiToken(req.user.sub, req.params.tokenId);
    audit(req, "user.token_delete", { meta: { tokenId: req.params.tokenId } });
    return res.status(200).json({
      success: true,
      message: t("messages.auth.token_deleted", resolveRequestLocale(req)),
      data: null,
    });
  } catch (error) {
    return next(error);
  }
}

const BULK_DELETE_MAX = 500;

async function bulkDeleteMyApiTokens(req, res, next) {
  try {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > BULK_DELETE_MAX || ids.some(id => typeof id !== "string" || !id)) {
      throw createValidationError("errors.auth.token_ids_required", "TOKEN_IDS_REQUIRED");
    }
    const tokenIds = await authService.deleteApiTokens(req.user.sub, [...new Set(ids)]);
    // One entry per token, matching the single-delete event, so a search by tokenId still finds it.
    for (const tokenId of tokenIds) audit(req, "user.token_delete", { meta: { tokenId, bulk: true } });
    return res.status(200).json({
      success: true,
      message: t("messages.auth.tokens_deleted", resolveRequestLocale(req), { count: tokenIds.length }),
      data: { deleted: tokenIds },
    });
  } catch (error) {
    return next(error);
  }
}

const googleLogin = async (req, res, next) => {
  try {
    const { idToken, mode, inviteToken } = req.body || {};
    checkString(idToken, "idToken", 8192); checkString(mode, "mode", 16); checkString(inviteToken, "inviteToken", 512);
    if (!idToken) {
      throw createValidationError("errors.auth.id_token_required");
    }
    // ctx: a social signup throws NOT_APPROVED inside the service and never reaches the audit call below,
    // so the service records user.signup itself and needs the request context (ip and user agent) passed in.
    const result = await authService.googleLogin(idToken, { mode, inviteToken, ctx: auditSvc.extractCtxFromReq(req) });
    audit(req, "user.login", { userId: result?.user?.userId, meta: { method: "google" } });
    return res.json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
};

// Desktop shell: the authorization code comes back through the system browser (loopback + PKCE),
// so the token exchange happens here rather than in the client.
const googleCodeLogin = async (req, res, next) => {
  try {
    const { code, codeVerifier, redirectUri, mode, inviteToken } = req.body || {};
    checkString(code, "code", 2048); checkString(codeVerifier, "codeVerifier", 256); checkString(redirectUri, "redirectUri", 2048);
    checkString(mode, "mode", 16); checkString(inviteToken, "inviteToken", 512);
    if (!code || !codeVerifier || !redirectUri) {
      throw createValidationError("errors.auth.google_params_required");
    }
    const result = await authService.googleCodeLogin({
      code, codeVerifier, redirectUri, mode, inviteToken, ctx: auditSvc.extractCtxFromReq(req),
    });
    audit(req, "user.login", { userId: result?.user?.userId, meta: { method: "google", client: "desktop" } });
    return res.json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
};

// Public: OAuth client ids the desktop shell needs to start a system-browser sign-in.
// Client ids are not secrets; the matching secrets stay on the server. The client secret has to be
// configured too — without it the code exchange would fail — so it gates whether the button shows.
const desktopOAuthConfig = async (req, res, next) => {
  try {
    const googleReady = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
    return res.json({
      success: true,
      data: { google: googleReady ? { clientId: process.env.GOOGLE_CLIENT_ID } : null },
    });
  } catch (error) {
    return next(error);
  }
};

const slackLogin = async (req, res, next) => {
  try {
    const { code, redirectUri, mode, inviteToken } = req.body || {};
    checkString(code, "code", 2048); checkString(redirectUri, "redirectUri", 2048);
    checkString(mode, "mode", 16); checkString(inviteToken, "inviteToken", 512);
    if (!code || !redirectUri) {
      throw createValidationError("errors.auth.slack_params_required");
    }
    const result = await authService.slackLogin({ code, redirectUri, mode, inviteToken, ctx: auditSvc.extractCtxFromReq(req) });
    audit(req, "user.login", { userId: result?.user?.userId, meta: { method: "slack" } });
    return res.json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
};

async function getMyPhotoUploadUrl(req, res, next) {
  try {
    const { fileName, contentType, fileSize } = req.body || {};
    const result = await authService.generateAvatarUploadUrl(req.user.sub, {
      fileName, contentType, fileSize,
    });
    return res.json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
}

async function setMyPhoto(req, res, next) {
  try {
    const { photoKey } = req.body || {};
    const user = await authService.setMyPhoto(req.user.sub, photoKey);
    audit(req, "user.photo_set", { meta: { photoKey } });
    return res.json({ success: true, message: t("messages.auth.photo_updated", resolveRequestLocale(req)), data: { user } });
  } catch (error) {
    return next(error);
  }
}

async function deleteMyPhoto(req, res, next) {
  try {
    const user = await authService.deleteMyPhoto(req.user.sub);
    audit(req, "user.photo_delete");
    return res.json({ success: true, message: t("messages.auth.photo_deleted", resolveRequestLocale(req)), data: { user } });
  } catch (error) {
    return next(error);
  }
}

// ── my audit log ──
async function listMyAudit(req, res, next) {
  try {
    const { limit, cursor } = req.query || {};
    const result = await auditSvc.listAuditByUser(req.user.sub, {
      limit: limit ? parseInt(limit, 10) : 50,
      cursor: cursor || undefined,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
}

// ── admin: all users audit log ──
async function listAllAudit(req, res, next) {
  try {
    const { limit, cursor } = req.query || {};
    // With an active org — from the X-Org-Id header or ?orgId — only that org's users' history is exposed.
    const orgId = req.headers["x-org-id"] || req.query.orgId || null;
    let allowedUserIds;
    if (orgId) {
      const members = await authService.getAllUsers(orgId);
      allowedUserIds = (members || []).map((u) => u.userId);
    }
    const result = await auditSvc.listAllAudit({
      limit: limit ? parseInt(limit, 10) : 100,
      cursor: cursor || undefined,
      allowedUserIds,
      orgId: orgId || undefined,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
}

// ── admin: specific user audit log ──
async function listUserAudit(req, res, next) {
  try {
    const { userId } = req.params;
    const { limit, cursor } = req.query || {};
    const result = await auditSvc.listAuditByUser(userId, {
      limit: limit ? parseInt(limit, 10) : 100,
      cursor: cursor || undefined,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  checkDynamoDb,
  setupStatus,
  validateInvite,
  signup,
  createUserByAdmin,
  login,
  googleLogin,
  googleCodeLogin,
  desktopOAuthConfig,
  slackLogin,
  me,
  updateMe,
  changePassword,
  requestPasswordReset,
  resetPassword,
  sendInvite,
  createInviteLink,
  logout,
  logoutAll,
  deleteMe,
  listMyApiTokens,
  createMyApiToken,
  updateMyApiTokenScopes,
  deleteMyApiToken,
  bulkDeleteMyApiTokens,
  deleteMyApiTokenSelf,
  getMyPhotoUploadUrl,
  setMyPhoto,
  deleteMyPhoto,
  listMyAudit,
  listAllAudit,
  listUserAudit,
  getAllUsers: async (req, res, next) => {
    try {
      // The org is decided here, not by the caller. ?orgId used to be passed straight through, so any
      // authenticated user could enumerate the members of any org — or omit it and read the whole
      // directory across every tenant (SEC-11). A platform_admin is global by design.
      const isPlatformAdmin = req.currentUser?.platformRole === "platform_admin";
      const requestedOrgId = req.query.orgId;
      if (requestedOrgId && !isPlatformAdmin && requestedOrgId !== req.activeOrgId) {
        const e = new Error(t("errors.issue.forbidden", resolveRequestLocale(req)));
        e.statusCode = 403; e.errorCode = "ORG_MISMATCH";
        throw e;
      }
      const scopeOrgId = isPlatformAdmin ? (requestedOrgId || req.activeOrgId) : req.activeOrgId;
      const users = await authService.getAllUsers(scopeOrgId);
      const isMaster = effectiveRole(req) === "master";
      const selfId = req.currentUser?.userId || req.user?.sub;
      // Everyone but a master sees other members reduced to what the issue screens actually render:
      // a name, an avatar and enough state to grey out inactive people. Contact details and the
      // personal integration settings (webhook, Slack, Chatto, notification prefs) are the account
      // owner's business and were previously readable by every authenticated user.
      const masked = isMaster
        ? users
        : users.map(u => (u.userId === selfId ? u : publicDirectoryEntry(u)));

      // Without page/pageSize the response stays a plain array, for backward compatibility with loadMeta and friends.
      const { page, pageSize, keyword, actorType, teamId, projectId, leaderTeamId, selfOnly, excludeWithdrawn, userRole, inactiveOnly } = req.query || {};
      // The non-paged form includes withdrawn members, because the issue screens need them to resolve assignee names.
      if (!page && !pageSize) return res.json({ success: true, data: masked });

      // The same server-side filtering and sorting as the user-management table.
      const isAgent = (u) => u.actorType === "agent" || u.actorType === "device" || (typeof u.userId === "string" && u.userId.startsWith("DEVICE#"));
      let list = masked.slice();
      // The user-management list excludes withdrawn members; they are managed under Org settings > Members > Archived.
      if (excludeWithdrawn === "true" || excludeWithdrawn === "1") list = list.filter(u => !u.withdrawn);
      if (actorType === "human") list = list.filter(u => !isAgent(u));
      else if (actorType === "agent") list = list.filter(u => isAgent(u));
      // Leader scope, sent only when the client is a leader: their own team plus team-less users, or just themselves when they have no team.
      if (selfOnly) list = list.filter(u => u.userId === selfOnly);
      else if (leaderTeamId) list = list.filter(u => (u.teamId || "") === leaderTeamId || !u.teamId);
      if (teamId) list = list.filter(u => (u.teamId || "") === teamId);
      if (projectId) list = list.filter(u => Array.isArray(u.projectIds) && u.projectIds.includes(projectId));
      if (keyword) {
        const q = String(keyword).toLowerCase();
        list = list.filter(u => (u.name || "").toLowerCase().includes(q) || (u.userId || "").toLowerCase().includes(q));
      }
      list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))); // newest signups first

      // The card header summary counts against the set *before* the rank and inactive filters apply, so that after
      // clicking through to masters the other ranks still show their counts and the filter can be undone.
      // inactive uses the same test as the frontend's mapUser: active means approved !== false.
      const counts = {
        total: list.length,
        master: list.filter(u => u.userRole === "master").length,
        leader: list.filter(u => u.userRole === "leader").length,
        user: list.filter(u => (u.userRole || "user") === "user").length,
        inactive: list.filter(u => u.approved === false).length,
      };

      // The header-chip filters for rank and inactive. Supplying both ANDs them.
      if (userRole) list = list.filter(u => (u.userRole || "user") === userRole);
      if (inactiveOnly === "true" || inactiveOnly === "1") list = list.filter(u => u.approved === false);

      const ps = Math.max(1, Math.min(200, parseInt(pageSize, 10) || 20));
      const p = Math.max(1, parseInt(page, 10) || 1);
      const total = list.length;
      const totalPages = Math.max(1, Math.ceil(total / ps));
      // orgCount is the number of active (non-archived) memberships; the frontend uses it to label deletion as "remove from org" or "delete account".
      // Read off the unmasked records, since the reduced directory entry deliberately drops memberships.
      const orgCountById = new Map(users.map(u => [
        u.userId,
        Array.isArray(u.memberships) ? u.memberships.filter(m => m && m.withdrawn !== true).length : 0,
      ]));
      const items = list.slice((p - 1) * ps, (p - 1) * ps + ps).map(u => ({
        ...u,
        orgCount: orgCountById.get(u.userId) || 0,
      }));
      return res.json({ success: true, data: { items, page: p, pageSize: ps, total, totalPages, counts } });
    } catch (error) { return next(error); }
  },
  // Server-side user search returning only the few matches, so the whole directory never reaches the client. Master only.
  searchUsers: async (req, res, next) => {
    try {
      const q = req.query.q || req.query.search || "";
      // The active org is resolved server-side and used only to mark who is already a member — the
      // search itself stays global, which is its purpose.
      const users = await authService.searchUsers(q, { limit: 10, orgId: req.activeOrgId || null });
      return res.json({ success: true, data: users });
    } catch (error) { return next(error); }
  },
  approveUser: async (req, res, next) => {
    try {
      await authService.approveUser(req.params.userId);
      audit(req, "user.approved_by_admin", { userId: req.params.userId });
      return res.json({ success: true, message: t("messages.auth.approved", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  updateUser: async (req, res, next) => {
    try {
      const { userId } = req.params;
      const isMaster = effectiveRole(req) === "master";
      const selfId = req.currentUser?.userId || req.user?.sub;
      // only self or master allowed
      if (!isMaster && userId !== selfId) {
        const e = new Error(t("errors.issue.forbidden", resolveRequestLocale(req)));
        e.statusCode = 403; e.errorCode = "FORBIDDEN";
        throw e;
      }

      // Self-edit goes through the profile allowlist, never the admin path (SEC-01). Stripping a few
      // known-dangerous keys from an otherwise open body left platformRole and memberships writable,
      // which was a one-request path from ordinary user to platform admin.
      if (!isMaster) {
        const payload = validateUpdateProfileBody(req.body || {});
        await authService.updateMyProfile(selfId, payload);
        audit(req, "user.profile_update", { userId: selfId, meta: { fields: Object.keys(payload).filter(k => payload[k] !== undefined) } });
        return res.json({ success: true, message: t("messages.auth.updated", resolveRequestLocale(req)), data: null });
      }
      const body = req.body || {};

      // fetch user info before update (to detect project changes)
      const allUsers = await authService.getAllUsers();
      const oldUser = allUsers.find(u => u.userId === userId);
      const oldProjectIds = oldUser?.projectIds || [];

      await authService.updateUser(userId, body);
      audit(req, "user.profile_update_by_admin", { userId, meta: { fields: Object.keys(body || {}) } });

      // detect project change → personal notification to the affected member (only master can change)
      if (body.projectIds) {
        const newProjectIds = body.projectIds;
        const updatedBy = req.currentUser?.name || req.user?.name || "";
        const added = newProjectIds.filter(id => !oldProjectIds.includes(id));
        const removed = oldProjectIds.filter(id => !newProjectIds.includes(id));
        const orgId = req.activeOrgId;
        if (added.length || removed.length) {
          const svc = require("../services/issueManagerService");
          const projects = await svc.getProjects(orgId).catch(() => []);
          const pname = (pid) => projects.find(p => p.id === pid)?.name || pid;
          for (const pid of added) {
            notifyPersonalWebhooks(allUsers, [userId], `✅ ${pname(pid)} 프로젝트에 참여되었습니다 · ${updatedBy}`).catch(err => console.error("개인 webhook 실패:", err));
          }
          for (const pid of removed) {
            notifyPersonalWebhooks(allUsers, [userId], `👋 ${pname(pid)} 프로젝트에서 제외되었습니다 · ${updatedBy}`).catch(err => console.error("개인 webhook 실패:", err));
          }
        }
      }

      return res.json({ success: true, message: t("messages.auth.updated", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  deactivateUser: async (req, res, next) => {
    try {
      await authService.deactivateUser(req.params.userId);
      audit(req, "user.deactivated_by_admin", { userId: req.params.userId });
      return res.json({ success: true, message: t("messages.auth.deactivated", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  changeUserRole: async (req, res, next) => {
    try {
      const { userRole } = req.body;
      if (!userRole) { const e = new Error(t("errors.role.userRole_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
      await authService.changeUserRole(req.params.userId, userRole);
      audit(req, "user.role_change_by_admin", { userId: req.params.userId, after: { userRole } });
      return res.json({ success: true, message: t("messages.auth.role_changed", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  // Changing the platform role (platform_admin) is reserved for platform_admins; a master cannot.
  changePlatformRole: async (req, res, next) => {
    try {
      if (req.currentUser?.platformRole !== "platform_admin") {
        const e = new Error(t("errors.auth.platform_role_admin_only", resolveRequestLocale(req))); e.statusCode = 403; e.errorCode = "FORBIDDEN"; throw e;
      }
      const { platformRole } = req.body || {};
      await authService.setPlatformRole(req.params.userId, platformRole);
      audit(req, "user.platform_role_change_by_admin", { userId: req.params.userId, after: { platformRole } });
      return res.json({ success: true, message: t("messages.auth.platform_role_changed", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  // master-only force reset (separate from the self-service token flow above).
  // Renamed from `resetPassword` to fix a key collision that previously shadowed
  // the self-service confirm handler in this exports object.
  adminResetPassword: async (req, res, next) => {
    try {
      const { userId } = req.params;
      const { newPassword } = req.body;
      const result = await authService.adminResetPassword(userId, newPassword);
      audit(req, "user.password_reset_by_admin", { userId });
      return res.json({ success: true, message: t("messages.auth.password_admin_reset", resolveRequestLocale(req)), data: result });
    } catch (error) { return next(error); }
  },
  // Mode 1: the admin sends the user a reset link and the user resets it themselves.
  adminSendResetLink: async (req, res, next) => {
    try {
      const { userId } = req.params;
      const result = await authService.adminSendResetLink(userId);
      audit(req, "user.password_reset_link_sent_by_admin", { userId });
      return res.json({
        success: true,
        message: t(result.delivered ? "messages.auth.reset_link_delivered" : "messages.auth.mail_not_delivered", resolveRequestLocale(req)),
        data: result,
      });
    } catch (error) { return next(error); }
  },
  // Issue a self-service reset link for the authenticated user (used by the MCP tool).
  getMyResetLink: async (req, res, next) => {
    try {
      const userId = req.currentUser?.userId || req.user?.sub;
      const { link, expiresAt } = await authService.generatePasswordResetLink(userId);
      audit(req, "user.password_reset_link_issued", { userId });
      return res.json({ success: true, data: { link, expiresAt } });
    } catch (error) { return next(error); }
  },
  deleteUser: async (req, res, next) => {
    try {
      await authService.deleteUser(req.params.userId);
      audit(req, "user.deleted_by_admin", { userId: req.params.userId });
      return res.json({ success: true, message: t("messages.auth.user_deleted", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  // ─── Agents (bot users) ───
  createAgent: async (req, res, next) => {
    try {
      const { name, ownerUserId, vendor, model, projectIds, allProjects, scopes, expiresAt } = req.body || {};
      // The org follows the requester's (the token owner's) active org; the client cannot choose it.
      const result = await authService.createAgent({
        name, vendor, model, projectIds, allProjects, scopes, expiresAt,
        ownerUserId: ownerUserId || req.currentUser?.UserID || req.user?.sub || null,
        orgId: req.activeOrgId || null,
      });
      audit(req, "agent.created", {
        meta: { agentUserId: result?.agent?.userId, name: result?.agent?.name, scopes: result?.tokenInfo?.scopes || null, allProjects: allProjects === true },
      });
      return res.status(201).json({
        success: true,
        message: t("messages.auth.agent_created", resolveRequestLocale(req)),
        data: result,
      });
    } catch (error) { return next(error); }
  },
  listAgents: async (req, res, next) => {
    try {
      const agents = await authService.listAgents(req.activeOrgId || null);
      // The scope catalog rides along so the management screen offers exactly what this server
      // accepts, instead of keeping its own copy that drifts.
      return res.json({
        success: true,
        data: { agents, scopes: authService.ALL_SCOPES, defaultScopes: authService.DEFAULT_SCOPES },
      });
    } catch (error) { return next(error); }
  },
  disableAgent: async (req, res, next) => {
    try {
      await authService.disableAgent(req.params.userId, req.activeOrgId || null);
      audit(req, "agent.disabled", { meta: { agentUserId: req.params.userId } });
      return res.json({ success: true, message: t("messages.auth.agent_deactivated", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
  listAgentTokens: async (req, res, next) => {
    try {
      const tokens = await authService.listAgentTokens(req.params.userId, req.activeOrgId || null);
      return res.json({
        success: true,
        message: t("messages.auth.token_list_success", resolveRequestLocale(req)),
        data: { tokens, scopes: authService.ALL_SCOPES, defaultScopes: authService.DEFAULT_SCOPES },
      });
    } catch (error) { return next(error); }
  },
  createAgentToken: async (req, res, next) => {
    try {
      // Same rule as a personal token: a token may not mint another token. Otherwise any leaked
      // agent token belonging to a master would be a permanent key-cutting machine.
      if (req.user?.authType === "api_token") {
        throw createValidationError("errors.auth.token_origin_forbidden", "TOKEN_ORIGIN_FORBIDDEN");
      }
      const { name, expiresAt, scopes } = req.body || {};
      if (!name || !String(name).trim()) {
        throw createValidationError("errors.auth.agent_name_required");
      }
      const { token, info } = await authService.createAgentToken(req.params.userId, req.activeOrgId || null, {
        name: String(name).trim(),
        expiresAt: expiresAt === undefined ? null : expiresAt,
        scopes,
      });
      audit(req, "agent.token_create", {
        meta: { agentUserId: req.params.userId, tokenId: info?.id, name: info?.name, expiresAt: info?.expiresAt || null, scopes: info?.scopes || null },
      });
      return res.status(201).json({
        success: true,
        message: t("messages.auth.token_created", resolveRequestLocale(req)),
        data: { token, info },
      });
    } catch (error) { return next(error); }
  },
  deleteAgentToken: async (req, res, next) => {
    try {
      await authService.deleteAgentToken(req.params.userId, req.activeOrgId || null, req.params.tokenId);
      audit(req, "agent.token_delete", { meta: { agentUserId: req.params.userId, tokenId: req.params.tokenId } });
      return res.json({ success: true, message: t("messages.auth.token_deleted", resolveRequestLocale(req)), data: null });
    } catch (error) { return next(error); }
  },
};
