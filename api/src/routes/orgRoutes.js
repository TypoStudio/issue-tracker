// Global org router (no active-org context required).
//
// Mounted as: app.use("/api/orgs", orgRoutes)
//
// Endpoint:
//   POST   /api/orgs                  — create an org (the authenticated user joins as owner)
//   GET    /api/orgs/me               — my memberships (+ master stand-ins for a platform_admin)
//   GET    /api/orgs/by-slug/:slug    — resolve slug → orgId (redirects handled)
//   GET    /api/orgs/:orgId           — org metadata (members only)
//   GET    /api/orgs/:orgId/desktop-app/download?os=mac|win — resolve the download link (audited)
//   PATCH  /api/orgs/:orgId/slug      — change the slug (owner)
//   GET    /api/orgs (admin)          — full org list for platform admins

const express = require("express");
const orgService = require("../services/orgService");
const authService = require("../services/authService");
const issueSvc = require("../services/issueManagerService");
const auditSvc = require("../services/auditService");
const notificationService = require("../services/notificationService");
const authMiddleware = require("../middleware/authMiddleware");
const { t, resolveRequestLocale } = require("../i18n");
const { findActiveMembership, hasActiveMembership } = require("../utils/authz");

const router = express.Router();
router.use(authMiddleware);

// message is an i18n key; errorHandler resolves it against the request locale.
// vars fill {placeholder} tokens in the translated string.
function appError(message, statusCode, errorCode, vars) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  if (vars) err.messageVars = vars;
  return err;
}

function getUser(req) {
  return req.currentUser || {};
}

// Create an org — platform_admin only.
// body: { slug, name, ownerUserId?, emailLang?, seedSample? } — without ownerUserId the org has no members,
// except on the Standalone server, where the calling platform_admin becomes its owner and master.
router.post("/", async (req, res, next) => {
  try {
    const user = getUser(req);
    const callerId = user.UserID || user.userId || user.sub;
    if (!callerId) {
      throw appError("errors.org.unauthenticated", 401, "UNAUTHENTICATED");
    }
    if (user.platformRole !== "platform_admin") {
      throw appError("errors.org.create_requires_platform_admin", 403, "FORBIDDEN");
    }
    const { slug, name, ownerUserId, seedSample, emailLang } = req.body || {};
    // A platform_admin creating an org is not auto-enrolled as an owner member.
    // To have an owner, ownerUserId must be given; otherwise the org is created with no members
    // (platform_admins reach every org without membership). emailLang sets the org language, which drives default labels.
    // Standalone is the exception: the person who installed it runs every org on it, so the org
    // they create is theirs — they join it as owner and master instead of standing in for a master.
    const ownerId = ownerUserId || (process.env.STAGE === "standalone" ? callerId : null);
    const org = await orgService.createOrg({
      slug,
      name,
      ownerUserId: ownerId,
      emailLang,
    });
    auditSvc.recordFromReq(req, "org.created", { orgId: org && org.id, meta: { orgId: org && org.id, slug: org && org.slug, name: org && org.name } });
    // Optional: also create a "getting started" sample project in this org (non-fatal).
    // Its author is the owner when one was given, otherwise the calling platform_admin: the web
    // form sends no ownerUserId, and a platform_admin reaches the memberless org it just created.
    // The text is written in the org language chosen on the form.
    if (seedSample && org && org.id) {
      try {
        await require("../services/seedFirstUserService").seedSampleProject({
          orgId: org.id,
          userId: ownerUserId || callerId,
          displayName: user.name,
          lang: emailLang,
        });
      } catch (err) {
        console.warn("[orgRoutes] seedSampleProject failed:", err?.message || err);
      }
    }
    res.status(201).json({ success: true, data: org });
  } catch (err) { next(err); }
});

// My memberships. A platform_admin also gets a master stand-in entry for every org that has no
// master yet (orgService.listOrgsForUser), so a freshly created, memberless org can be opened and
// staffed from the screens.
router.get("/me", async (req, res, next) => {
  try {
    const user = getUser(req);
    if (!user.UserID && !user.userId && !user.sub) {
      throw appError("errors.org.unauthenticated", 401, "UNAUTHENTICATED");
    }
    const memberships = await orgService.listOrgsForUser(user.UserID || user.userId || user.sub, { platformStandIns: true });
    res.json({ success: true, data: memberships });
  } catch (err) { next(err); }
});

// Resolve slug → orgId. An expired redirect returns null.
router.get("/by-slug/:slug", async (req, res, next) => {
  try {
    const result = await orgService.getOrgBySlug(req.params.slug);
    if (!result) {
      return res.status(404).json({ success: false, error: { code: "ORG_NOT_FOUND" }, message: t("errors.auth.org_not_found", resolveRequestLocale(req)) });
    }
    // For the signup/invite page — returns the org name and canonical slug alongside orgId.
    const org = await orgService.getOrgById(result.orgId);
    res.json({ success: true, data: { ...result, name: org?.name || "", slug: org?.slug || req.params.slug } });
  } catch (err) { next(err); }
});

// Org metadata. Members only (or a platform_admin).
router.get("/:orgId", async (req, res, next) => {
  try {
    const user = getUser(req);
    const orgId = req.params.orgId;
    if (!hasActiveMembership(user, orgId)) {
      throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP");
    }
    const org = await orgService.getOrgById(orgId);
    if (!org) {
      return res.status(404).json({ success: false, error: { code: "ORG_NOT_FOUND" } });
    }
    res.json({ success: true, data: org });
  } catch (err) { next(err); }
});

// Resolve the desktop app download link for a platform and record it in the audit log.
// Members only (or a platform_admin). Query: os=mac|win.
// The link is returned rather than followed with a 302 because auth rides on the Authorization
// header: a plain <a href> navigation could not authenticate. The client navigates to the url it
// gets back, which is also where a presigned URL would be issued if the binaries ever move to a
// private bucket.
router.get("/:orgId/desktop-app/download", async (req, res, next) => {
  try {
    const user = getUser(req);
    const orgId = req.params.orgId;
    if (!hasActiveMembership(user, orgId)) {
      throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP");
    }
    const os = String(req.query.os || "").toLowerCase();
    if (os !== "mac" && os !== "win") {
      throw appError("errors.org.desktop_os_invalid", 400, "INVALID_OS");
    }
    const org = await orgService.getOrgById(orgId);
    const desktopApp = (org && org.desktopApp) || {};
    const url = os === "mac" ? desktopApp.macUrl : desktopApp.winUrl;
    if (!url) throw appError("errors.org.desktop_url_missing", 404, "DESKTOP_URL_NOT_SET");
    auditSvc.recordFromReq(req, "desktop_app.downloaded", {
      orgId,
      meta: { os, version: desktopApp.version || null, url },
    });
    res.json({ success: true, data: { os, url, version: desktopApp.version || null } });
  } catch (err) { next(err); }
});

// Org member list — members or platform_admins. Reads holders of a membership for this orgId from the users table.
router.get("/:orgId/members", async (req, res, next) => {
  try {
    const user = getUser(req);
    const orgId = req.params.orgId;
    if (!hasActiveMembership(user, orgId)) {
      throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP");
    }
    const users = await authService.getAllUsers(orgId);
    let members = (users || []).map(u => {
      const m = (Array.isArray(u.memberships) ? u.memberships : []).find(x => x.orgId === orgId) || {};
      // actorType must be included so the frontend can tell bot accounts from human members.
      return { userId: u.userId, name: u.name, email: u.email, actorType: u.actorType || "human", agentMeta: u.agentMeta || null, orgRole: m.orgRole || null, platformRole: u.platformRole || "platform_user", joinedAt: m.joinedAt || null, withdrawn: u.withdrawn === true, withdrawnAt: m.withdrawnAt || null };
    });

    // Server-side sort: role (platform → owner → admin → member), then join date descending (newest first).
    const effRole = (mm) => mm.platformRole === "platform_admin" ? "platform" : (mm.orgRole === "owner" || mm.orgRole === "admin" ? mm.orgRole : "member");
    const ROLE_ORDER = { platform: 0, owner: 1, admin: 2, member: 3 };
    // Search, role and status filters (applied server-side). status: 'withdrawn' returns archived members only; anything else returns active ones (the default).
    const { keyword, role, page, pageSize, status, actorType } = req.query || {};
    members = members.filter(mm => status === "withdrawn" ? mm.withdrawn : !mm.withdrawn);
    // Bot accounts and people share this list. Same test as the user-management screen, so the
    // two filters agree on what an agent is.
    const isAgentRow = (mm) => mm.actorType === "agent" || mm.actorType === "device" || String(mm.userId || "").startsWith("DEVICE#");
    if (actorType === "human") members = members.filter(mm => !isAgentRow(mm));
    else if (actorType === "agent") members = members.filter(mm => isAgentRow(mm));
    if (keyword) {
      const q = String(keyword).toLowerCase();
      members = members.filter(mm => `${mm.name || ""} ${mm.email || ""} ${mm.userId || ""}`.toLowerCase().includes(q));
    }
    if (role) members = members.filter(mm => effRole(mm) === role);
    members.sort((a, b) => {
      const r = (ROLE_ORDER[effRole(a)] ?? 9) - (ROLE_ORDER[effRole(b)] ?? 9);
      if (r) return r;
      return String(b.joinedAt || "").localeCompare(String(a.joinedAt || ""));
    });

    // With page/pageSize the response is a paged envelope; without them it stays a plain array for backward compatibility.
    if (page || pageSize) {
      const ps = Math.max(1, Math.min(200, parseInt(pageSize, 10) || 20));
      const p = Math.max(1, parseInt(page, 10) || 1);
      const total = members.length;
      const totalPages = Math.max(1, Math.ceil(total / ps));
      const items = members.slice((p - 1) * ps, (p - 1) * ps + ps);
      return res.json({ success: true, data: { items, page: p, pageSize: ps, total, totalPages } });
    }
    res.json({ success: true, data: members });
  } catch (err) { next(err); }
});

// Add an existing user to this org — owner/admin (or platform_admin). Used to invite members of other orgs.
// body: { userId } or { email }. Idempotent when already a member (the existing role is kept). Tombstoned orgs are rejected.
router.post("/:orgId/members", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    ensureOrgAdmin(req, orgId);
    const org = await orgService.getOrgById(orgId);
    if (!org) throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
    if (org.deleted === true) throw appError("errors.org.deleted_cannot_add_member", 400, "ORG_DELETED");

    // In this system userId always equals the email — both self-signup and admin creation use the email as UserID.
    const { userId, email } = req.body || {};
    const targetId = (userId || email || "").trim();
    if (!targetId) throw appError("errors.org.invalid_target", 400, "INVALID_TARGET");
    const targetUser = await authService.findUserById(targetId);
    if (!targetUser) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");

    const existing = (Array.isArray(targetUser.memberships) ? targetUser.memberships : [])
      .find(m => m && m.orgId === orgId);
    if (existing) {
      // Already a member — keep the existing role (idempotent).
      return res.status(200).json({ success: true, data: existing, message: t("errors.org.already_member", resolveRequestLocale(req)) });
    }

    const membership = await orgService.addMembership({
      userId: targetUser.UserID, orgId, slug: org.slug, orgRole: "member", projectIds: [], teamId: null,
    });
    res.status(201).json({ success: true, data: membership });
  } catch (err) { next(err); }
});

// Remove (archive) a member from this org — owner/platform_admin only; plain members and leaders cannot.
// Their data (assigned and authored issues, comments) is never deleted. Only a withdrawn marker is set on the membership,
// and if this was the user's last active org the account itself is archived, blocking login.
router.delete("/:orgId/members/:userId", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    const targetUserId = req.params.userId;
    ensureOrgManager(req, orgId); // permission: master/owner/platform_admin (not plain members or leaders)
    if (await orgService.isSystemOrgId(orgId)) throw appError("errors.org.system_org", 403, "SYSTEM_ORG");
    const caller = getUser(req);
    const callerId = caller.UserID || caller.userId || caller.sub;
    if (callerId === targetUserId) throw appError("errors.org.cannot_delete_self", 400, "CANNOT_DELETE_SELF");
    const target = await authService.findUserById(targetUserId);
    if (!target) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");

    const { activeCount } = await orgService.setMembershipWithdrawn(targetUserId, orgId, true);
    const lastOrg = activeCount === 0; // left their last org → the account is withdrawn
    if (lastOrg) await authService.setUserWithdrawn(targetUserId, true);

    // Footprint tally across the whole account, used to tell the caller whether a purge is possible. The data itself is preserved.
    const footprint = await issueSvc.getUserFootprint({ userId: targetUserId, name: target.name, orgId: null });
    auditSvc.recordFromReq(req, "org.member.withdrawn", { orgId, meta: { orgId, userId: targetUserId, name: target.name || targetUserId, email: target.email || null, lastOrg, footprint } });
    // Inbox notice to the org admins, skipping whoever performed the action. Best-effort.
    notificationService.notifyOrgManagers(orgId, {
      type: "member",
      messageKey: lastOrg ? "notify.member.withdrawn_last" : "notify.member.withdrawn",
      vars: { by: caller.name || callerId, name: target.name || targetUserId, email: target.email || "" },
      senderId: callerId,
      senderName: caller.name || null,
      excludeUserId: callerId,
    }).catch(() => { /* a notification failure must not block the delete */ });
    res.json({ success: true, data: { withdrawn: true, lastOrg, footprint, canPurge: lastOrg && footprint.total === 0 } });
  } catch (err) { next(err); }
});

// Restore an archived (withdrawn) member — owner/platform_admin. Clears the membership's withdrawn flag and, when this was the last org, un-archives the account.
router.post("/:orgId/members/:userId/restore", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    const targetUserId = req.params.userId;
    ensureOrgManager(req, orgId);
    // System org membership follows the platform role (systemOrgService), never manual management.
    if (await orgService.isSystemOrgId(orgId)) throw appError("errors.org.system_org", 403, "SYSTEM_ORG");
    const target = await authService.findUserById(targetUserId);
    if (!target) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
    const { membership } = await orgService.setMembershipWithdrawn(targetUserId, orgId, false);
    await authService.setUserWithdrawn(targetUserId, false);
    auditSvc.recordFromReq(req, "org.member.restored", { orgId, meta: { orgId, userId: targetUserId, name: target.name || targetUserId, email: target.email || null } });
    res.json({ success: true, data: { restored: true, membership } });
  } catch (err) { next(err); }
});

// Purge a member — owner/platform_admin. Allowed only when they left no footprint at all (no assigned or authored issues, no comments).
// With any footprint it is refused with 409 and the data preserved; the member stays archived.
router.delete("/:orgId/members/:userId/purge", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    const targetUserId = req.params.userId;
    ensureOrgManager(req, orgId);
    if (await orgService.isSystemOrgId(orgId)) throw appError("errors.org.system_org", 403, "SYSTEM_ORG");
    const caller = getUser(req);
    const callerId = caller.UserID || caller.userId || caller.sub;
    if (callerId === targetUserId) throw appError("errors.org.cannot_delete_self", 400, "CANNOT_DELETE_SELF");
    const target = await authService.findUserById(targetUserId);
    if (!target) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
    const footprint = await issueSvc.getUserFootprint({ userId: targetUserId, name: target.name, orgId: null });
    if (footprint.total > 0) throw appError("errors.org.has_footprint", 409, "HAS_FOOTPRINT");
    await authService.deleteUser(targetUserId);
    auditSvc.recordFromReq(req, "org.member.purged", { orgId, meta: { orgId, userId: targetUserId, name: target.name || targetUserId, email: target.email || null } });
    res.json({ success: true, data: { purged: true } });
  } catch (err) { next(err); }
});

// Invite-link self-join — an authenticated user adds themselves to an org by slug.
// body: { name? } updates the display name. Idempotent when already a member. Tombstoned or missing orgs are rejected.
router.post("/by-slug/:slug/join", async (req, res, next) => {
  try {
    const user = getUser(req);
    const callerId = user.UserID || user.userId || user.sub;
    if (!callerId) throw appError("errors.org.unauthenticated", 401, "UNAUTHENTICATED");

    const resolved = await orgService.getOrgBySlug(req.params.slug);
    if (!resolved) throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
    const org = await orgService.getOrgById(resolved.orgId);
    if (!org) throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
    if (org.deleted === true) throw appError("errors.org.deleted_cannot_join", 400, "ORG_DELETED");

    // Idempotent for existing members — the profile name is never overwritten (any name from the join form is ignored).
    // Deliberately looks at *all* memberships, archived included: someone who was removed from this
    // org must not be able to walk back in through an invite link. Rejoining is an admin restore.
    const memberships = Array.isArray(user.memberships) ? user.memberships : [];
    const existing = memberships.find(m => m && m.orgId === org.id);
    if (existing) {
      return res.status(200).json({ success: true, data: { ...existing, slug: org.slug }, message: t("errors.org.already_member", resolveRequestLocale(req)) });
    }

    // New joins require an invite token (or the openSignup policy) — a slug alone is not enough to self-join.
    // resolveSignupTarget throws when invite or policy validation fails (INVITE_REQUIRED and friends).
    const { inviteToken } = req.body || {};
    const target = await authService.resolveSignupTarget({ inviteToken, email: user.email });
    if (!target.orgId || target.orgId !== org.id) {
      throw appError("errors.org.invite_org_mismatch", 403, "INVITE_ORG_MISMATCH");
    }

    const { name } = req.body || {};
    if (typeof name === "string" && name.trim()) {
      try { await authService.updateMyProfile(callerId, { name: name.trim() }); } catch { /* non-fatal */ }
    }

    // A single-use invite is consumed atomically *before* the membership is granted (multi-use invites are left intact).
    // consumeInvite is a conditional write, so of several concurrent requests exactly one succeeds and the rest throw
    // INVITE_ALREADY_USED — this closes the TOCTOU window that allowed double signups on one invite. The error is not swallowed.
    if (target.inviteId && !target.multiUse) {
      await authService.consumeInvite(target.inviteId);
    }
    const membership = await orgService.addMembership({
      userId: callerId, orgId: org.id, slug: org.slug, orgRole: "member", projectIds: [], teamId: null,
    });
    res.status(201).json({ success: true, data: membership });
  } catch (err) { next(err); }
});

// Upload URL for my per-org profile avatar — members only. Reuses the global avatar upload machinery.
router.post("/:orgId/me/avatar/upload-url", async (req, res, next) => {
  try {
    const user = getUser(req);
    const callerId = user.UserID || user.userId || user.sub;
    if (!callerId) throw appError("errors.org.unauthenticated", 401, "UNAUTHENTICATED");
    const orgId = req.params.orgId;
    if (!hasActiveMembership(user, orgId)) {
      throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP");
    }
    const result = await authService.generateAvatarUploadUrl(callerId, req.body || {});
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// Update my per-org profile (name/color/photo) on my own membership. An empty value or null clears it, falling back to the global profile.
router.patch("/:orgId/me/profile", async (req, res, next) => {
  try {
    const user = getUser(req);
    const callerId = user.UserID || user.userId || user.sub;
    if (!callerId) throw appError("errors.org.unauthenticated", 401, "UNAUTHENTICATED");
    const orgId = req.params.orgId;
    const { displayName, color, photoKey } = req.body || {};
    const m = await orgService.updateMembershipProfile(callerId, orgId, { displayName, color, photoKey });
    const userAvatarUrl = await authService.buildAvatarUrl(m.photoKey, null);
    res.json({ success: true, data: { ...m, userAvatarUrl } });
  } catch (err) { next(err); }
});

// Change a user's per-org rank (master/leader/member). Stored on the membership; the global rank is untouched.
// Permission: platform_admin, the active org's owner, or a per-org master of this org.
router.patch("/:orgId/members/:userId/user-role", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    const targetUserId = req.params.userId;
    const user = getUser(req);
    const mine = findActiveMembership(user, orgId);
    const allowed = user.platformRole === "platform_admin"
      || (mine && (mine.orgRole === "owner" || mine.orgRole === "admin" || mine.userRole === "master"));
    if (!allowed) throw appError("errors.org.forbidden", 403, "FORBIDDEN");
    const { userRole } = req.body || {};
    if (!userRole) throw appError("errors.org.user_role_required", 400, "INVALID_USER_ROLE");
    const updated = await orgService.updateMembershipUserRole(targetUserId, orgId, userRole);
    res.json({ success: true, data: updated });
  } catch (err) { next(err); }
});

// Org activity (audit) log — owner/admin or platform_admin. Only events that happened in this org (scoped by orgId).
router.get("/:orgId/audit", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    ensureOrgAdmin(req, orgId);
    const { limit, cursor } = req.query || {};
    const members = await authService.getAllUsers(orgId);
    const allowedUserIds = (members || []).map(u => u.userId);
    const result = await auditSvc.listAllAudit({
      limit: limit ? parseInt(limit, 10) : 30,
      cursor: cursor || undefined,
      allowedUserIds,
      orgId,
    });
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// Org usage — project, issue, comment and member counts plus attachment count and size (owner/admin or platform_admin).
router.get("/:orgId/usage", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    ensureOrgAdmin(req, orgId);
    const usage = await orgService.getOrgUsage(orgId);
    res.json({ success: true, data: usage });
  } catch (err) { next(err); }
});

// Change the slug — owner only.
router.patch("/:orgId/slug", async (req, res, next) => {
  try {
    const user = getUser(req);
    const orgId = req.params.orgId;
    const m = findActiveMembership(user, orgId);
    if (!m || m.orgRole !== "owner") {
      if (user.platformRole !== "platform_admin") {
        throw appError("errors.org.slug_owner_only", 403, "FORBIDDEN");
      }
    }
    const { slug } = req.body || {};
    if (!slug) throw appError("errors.org.slug_required", 400, "INVALID_SLUG");
    const updated = await orgService.changeOrgSlug(orgId, slug);
    res.json({ success: true, data: updated });
  } catch (err) { next(err); }
});

// Checks for owner (or platform_admin). Guards the org-identity routes (org info, slug, avatar) that
// an org admin must not reach.
function ensureOrgOwner(req, orgId) {
  const user = getUser(req);
  const m = findActiveMembership(user, orgId);
  if ((!m || m.orgRole !== "owner") && user.platformRole !== "platform_admin") {
    throw appError("errors.org.settings_owner_only", 403, "FORBIDDEN");
  }
}

// Checks for the org admin tier — orgRole 'owner' or 'admin' (or platform_admin). An admin runs the org
// day to day (members, audit, usage, desktop/nav/branding settings) but cannot touch the org identity
// (name, slug, avatar), the env vars, or the org's own deletion.
function ensureOrgAdmin(req, orgId) {
  const user = getUser(req);
  const m = findActiveMembership(user, orgId);
  const allowed = user.platformRole === "platform_admin"
    || (m && (m.orgRole === "owner" || m.orgRole === "admin"));
  if (!allowed) throw appError("errors.org.settings_owner_only", 403, "FORBIDDEN");
}

// True when the caller may hand out or take away the owner role — owner or platform_admin only.
function isOrgOwnerCaller(req, orgId) {
  const user = getUser(req);
  if (user.platformRole === "platform_admin") return true;
  const m = findActiveMembership(user, orgId);
  return !!(m && m.orgRole === "owner");
}

// Permission for member management (remove/archive/restore/purge) — platform_admin, the org owner, or a per-org master of this org.
// Plain members and leaders are excluded, matching who may open the user-management screen.
function ensureOrgManager(req, orgId) {
  const user = getUser(req);
  const m = findActiveMembership(user, orgId);
  const allowed = user.platformRole === "platform_admin"
    || (m && (m.orgRole === "owner" || m.orgRole === "admin" || m.userRole === "master"));
  if (!allowed) throw appError("errors.org.member_delete_forbidden", 403, "FORBIDDEN");
}

// Fields of PATCH /:orgId that only the owner (or a platform_admin) may change — the org's identity.
// Everything else on this route (branding, desktop app, relay app, download items, sidebar menu) is open to the admin tier.
const OWNER_ONLY_ORG_FIELDS = ["name", "avatarColor", "avatarKey", "emailLang", "passwordExpireDays"];
// Env vars reach every client app at sign-in, so they are platform_admin territory — not even the owner.
const PLATFORM_ONLY_ORG_FIELDS = ["envVars"];

// Update org details (name, avatar, white-label branding, env vars, sidebar menu) — owner/admin, with
// the owner-only and platform_admin-only fields above carved out.
// body: { name?, avatarColor?, avatarKey?, themeId?, themeMode?, iconId?, desktopApp?, downloadItems?, envVars?, navMenu?, holidays?, holidayCountry? }.
router.patch("/:orgId", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    ensureOrgAdmin(req, orgId);
    const body = req.body || {};
    const user = getUser(req);
    if (PLATFORM_ONLY_ORG_FIELDS.some(f => body[f] !== undefined) && user.platformRole !== "platform_admin") {
      throw appError("errors.org.env_platform_admin_only", 403, "FORBIDDEN");
    }
    if (OWNER_ONLY_ORG_FIELDS.some(f => body[f] !== undefined) && !isOrgOwnerCaller(req, orgId)) {
      throw appError("errors.org.org_info_owner_only", 403, "FORBIDDEN");
    }
    const { name, avatarColor, avatarKey, emailLang, passwordExpireDays, themeId, themeMode, iconId, desktopApp, downloadItems, envVars, navMenu, holidays, holidayCountry, dailyQuotaHours } = body;
    const updated = await orgService.updateOrg(orgId, { name, avatarColor, avatarKey, emailLang, passwordExpireDays, themeId, themeMode, iconId, desktopApp, downloadItems, envVars, navMenu, holidays, holidayCountry, dailyQuotaHours });
    auditSvc.recordFromReq(req, "org.updated", { orgId, meta: { orgId, name: updated && updated.name, fields: Object.keys(req.body || {}) } });
    res.json({ success: true, data: updated });
  } catch (err) { next(err); }
});

// A member's work schedule (IST-65) — weekly work days and per-date leave, set by someone who runs
// the team: per-org master/leader, org owner/admin, or platform_admin. body: { workWeekdays?, workDayOverrides? }.
router.patch("/:orgId/members/:userId/work-schedule", async (req, res, next) => {
  try {
    const { orgId, userId: targetUserId } = req.params;
    const user = getUser(req);
    const m = findActiveMembership(user, orgId);
    const allowed = user.platformRole === "platform_admin"
      || (m && (m.orgRole === "owner" || m.orgRole === "admin" || m.userRole === "master" || m.userRole === "leader"));
    if (!allowed) throw appError("errors.org.work_schedule_forbidden", 403, "FORBIDDEN");
    const target = await authService.findUserById(targetUserId);
    const member = target && (target.memberships || []).some((x) => x && x.orgId === orgId && !x.withdrawn);
    if (!member) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
    const { workWeekdays, workDayOverrides } = req.body || {};
    const updated = await authService.updateMyProfile(targetUserId, { workWeekdays, workDayOverrides });
    auditSvc.recordFromReq(req, "org.member.work_schedule", { orgId, meta: { orgId, userId: targetUserId, name: target.name || targetUserId } });
    res.json({ success: true, data: { userId: targetUserId, workWeekdays: updated.workWeekdays, workDayOverrides: updated.workDayOverrides } });
  } catch (err) { next(err); }
});

// Import one year of public holidays from Nager.Date into the org list — owner/admin. body: { year, countryCode? }.
router.post("/:orgId/holidays/import", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    ensureOrgAdmin(req, orgId);
    const { year, countryCode } = req.body || {};
    const updated = await require("../services/holidayService").importHolidays(orgId, { year, countryCode });
    auditSvc.recordFromReq(req, "org.updated", { orgId, meta: { orgId, name: updated && updated.name, fields: ["holidays"] } });
    res.json({ success: true, data: updated });
  } catch (err) { next(err); }
});

// Presigned URL for uploading the org avatar — owner. body: { fileName?, contentType? }.
router.post("/:orgId/avatar/upload-url", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    ensureOrgOwner(req, orgId);
    const { fileName, contentType } = req.body || {};
    const result = await orgService.getOrgAvatarUploadUrl(orgId, fileName, contentType);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// Change a member's org role — owner/admin (or platform_admin). body: { orgRole }.
// Demoting the last owner would leave the org without one, so it is blocked.
router.patch("/:orgId/members/:userId/role", async (req, res, next) => {
  try {
    const orgId = req.params.orgId;
    const targetUserId = req.params.userId;
    ensureOrgAdmin(req, orgId);
    const { orgRole } = req.body || {};
    if (!orgRole) throw appError("errors.org.org_role_required", 400, "INVALID_ORG_ROLE");
    const callerIsOwner = isOrgOwnerCaller(req, orgId);

    // Determine the current owner count and the target's current role.
    const users = await authService.getAllUsers(orgId);
    let ownerCount = 0;
    let targetCurrentRole = null;
    for (const u of users || []) {
      // Active memberships only. Counting archived owners inflates ownerCount, so the guard below
      // would let the last *active* owner be demoted and leave the org with nobody who can reach its
      // settings — the same miscount that had archived masters still receiving org mail (SEC-03).
      const m = findActiveMembership(u, orgId);
      if (!m) continue;
      if (m.orgRole === "owner") ownerCount += 1;
      if (u.userId === targetUserId) targetCurrentRole = m.orgRole;
    }
    if (targetCurrentRole === null) {
      throw appError("errors.org.no_membership", 404, "NO_MEMBERSHIP");
    }
    if (targetCurrentRole === "owner" && orgRole !== "owner" && ownerCount <= 1) {
      throw appError("errors.org.last_owner", 400, "LAST_OWNER");
    }
    // An admin manages the ranks below them: they can neither create an owner nor demote one, which
    // would otherwise let them promote themselves through a second account.
    if (!callerIsOwner && (orgRole === "owner" || targetCurrentRole === "owner")) {
      throw appError("errors.org.owner_role_owner_only", 403, "FORBIDDEN");
    }

    const updated = await orgService.updateMembershipRole(targetUserId, orgId, orgRole);
    res.json({ success: true, data: updated });
  } catch (err) { next(err); }
});

// Archive/unarchive an org — platform_admin only. body: { archived?: boolean } (defaults to true).
router.patch("/:orgId/archive", async (req, res, next) => {
  try {
    const user = getUser(req);
    if (user.platformRole !== "platform_admin") {
      throw appError("errors.org.platform_admin_required", 403, "FORBIDDEN");
    }
    const { archived } = req.body || {};
    const isArchive = archived === undefined ? true : archived;
    const org = await orgService.archiveOrg(req.params.orgId, isArchive);
    auditSvc.recordFromReq(req, isArchive ? "org.archived" : "org.restored", { orgId: req.params.orgId, meta: { orgId: req.params.orgId, name: org && org.name } });
    res.json({ success: true, data: org });
  } catch (err) { next(err); }
});

// Org hard delete (cascade) — platform_admin only, and only for archived orgs.
router.delete("/:orgId", async (req, res, next) => {
  try {
    const user = getUser(req);
    if (user.platformRole !== "platform_admin") {
      throw appError("errors.org.platform_admin_required", 403, "FORBIDDEN");
    }
    const result = await orgService.deleteOrg(req.params.orgId);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// Preview of what an org hard delete would remove — platform_admin only, archived orgs only.
router.get("/:orgId/purge-preview", async (req, res, next) => {
  try {
    const user = getUser(req);
    if (user.platformRole !== "platform_admin") {
      throw appError("errors.org.platform_admin_required", 403, "FORBIDDEN");
    }
    const org = await orgService.getOrgById(req.params.orgId);
    if (!org) throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
    if (org.archived !== true) throw appError("errors.org.not_archived", 400, "ORG_NOT_ARCHIVED");
    const preview = await orgService.getOrgPurgePreview(req.params.orgId);
    res.json({ success: true, data: preview });
  } catch (err) { next(err); }
});

// One batch of an org hard delete — platform_admin only, archived orgs only. body: { cursor? }.
// Returns { deleted, total, done, cursor }. The first call takes the S3 backup, then deletion proceeds in batches with progress.
router.post("/:orgId/purge", async (req, res, next) => {
  try {
    const user = getUser(req);
    if (user.platformRole !== "platform_admin") {
      throw appError("errors.org.platform_admin_required", 403, "FORBIDDEN");
    }
    const cursor = req.body && req.body.cursor ? req.body.cursor : null;
    const result = await orgService.purgeOrgBatch(req.params.orgId, cursor);
    if (result && result.done) auditSvc.recordFromReq(req, "org.purged", { orgId: req.params.orgId, meta: { orgId: req.params.orgId } });
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// Platform admins only — the full org list.
router.get("/", async (req, res, next) => {
  try {
    const user = getUser(req);
    if (user.platformRole !== "platform_admin") {
      throw appError("errors.org.platform_admin_required", 403, "FORBIDDEN");
    }
    const orgs = await orgService.listAllOrgs();
    res.json({ success: true, data: orgs });
  } catch (err) { next(err); }
});

module.exports = router;
