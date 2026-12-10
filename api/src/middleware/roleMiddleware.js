// Role/scope-based authorization middleware.
// authMiddleware must run first so req.currentUser is populated.

const { t, resolveRequestLocale } = require("../i18n");
const { activeMemberships, findActiveMembership, hasActiveMembership } = require("../utils/authz");

const SINGLE_TENANT_MODE = process.env.SINGLE_TENANT_MODE === "true";

function forbidden(message, code = "FORBIDDEN") {
  if (message === undefined) message = t("errors.role.forbidden_default");
  const err = new Error(message);
  err.statusCode = 403;
  err.errorCode = code;
  return err;
}

// The authority for permission decisions is the userRole on the active org's membership (req.activeOrgId).
// - platform_admin: a global master, across every org.
// - Otherwise the userRole on the active org's membership, when present.
// - Single-tenant: fall back to the global userRole, since there is effectively one org.
// - Everything else — multi-tenant with no active-org membership, or the field missing — is 'user', the lowest rank.
//   Note: legacy memberships without a userRole field must be filled in beforehand by backfill-membership-userrole.js.
// Must run after softOrgContext/injectOrgContext so req.activeOrgId and memberships are populated.
function effectiveRole(req) {
  const u = req.currentUser || {};
  if (u.platformRole === "platform_admin") return "master";
  // Single-tenant deployments may not use the membership model at all, so the global userRole is authoritative.
  if (SINGLE_TENANT_MODE) return u.userRole || "user";
  // Archived memberships confer nothing — a removed owner must not get their role back by
  // re-selecting the org they were removed from (SEC-03).
  const m = findActiveMembership(u, req.activeOrgId);
  if (m && m.userRole) return m.userRole;
  // An active org context with no membership or role in that org drops to the lowest rank, blocking cross-org privilege escalation (#3).
  // Legacy memberships without a role field must be backfilled by backfill-membership-userrole.js or they will be demoted.
  if (req.activeOrgId) return "user";
  // No active org. The legacy global userRole is honoured only for an account that holds no
  // memberships at all — a genuinely pre-org record. Someone who *does* belong to orgs but reached a
  // route without org context must not thereby collect a cross-org master role (SEC-04); that was
  // how a single-tenant-era global master could act on members of every org.
  if (activeMemberships(u).length > 0) return "user";
  return u.userRole || "user";
}

// The membership record for the active org (req.activeOrgId), or null when there is none.
function activeMembership(req) {
  return findActiveMembership(req.currentUser || {}, req.activeOrgId);
}

// The "org manager" test, which grants visibility into every issue, including confidential projects.
// True for a master effectiveRole, or an orgRole of owner or admin on the active org's membership.
function isOrgManager(req) {
  if (effectiveRole(req) === "master") return true;
  const m = activeMembership(req);
  return !!(m && (m.orgRole === "owner" || m.orgRole === "admin"));
}

// The active org membership's teamId, falling back to the global one. Used for a leader's team scope.
function activeTeamId(req) {
  const m = activeMembership(req);
  return (m && m.teamId) || (req.currentUser && req.currentUser.teamId) || "";
}

// Usage: requireRole('master'), requireRole('master', 'leader')
// master always passes.
function requireRole(...allowed) {
  const allow = new Set(allowed);
  return (req, res, next) => {
    if (!req.currentUser) return next(forbidden(t("errors.role.unauthenticated", resolveRequestLocale(req)), "FORBIDDEN"));
    const role = effectiveRole(req);
    if (role === "master") return next();
    if (allow.has(role)) return next();
    return next(forbidden(t("errors.role.forbidden_default", resolveRequestLocale(req))));
  };
}

// Only the active org's owner or a platform admin passes.
// A master does not pass automatically. Used for owner-only settings such as mail templates.
function requireOrgOwner(req, res, next) {
  const u = req.currentUser;
  if (!u) return next(forbidden(t("errors.role.unauthenticated", resolveRequestLocale(req)), "FORBIDDEN"));
  if (u.platformRole === "platform_admin") return next();
  const m = findActiveMembership(u, req.activeOrgId);
  if (m && m.orgRole === "owner") return next();
  return next(forbidden(t("errors.role.forbidden_default", resolveRequestLocale(req))));
}

// User-administration routes act on a target user id from the URL. Being a master somewhere is not
// authority over someone in a different org, so the target has to be an active member of the
// caller's active org (SEC-04). platform_admins are global by design and skip this.
//
// With no active org — a pre-org deployment — there is nothing to compare against, and the route's
// own requireRole gate stands alone. That is the legacy shape effectiveRole also still allows.
function requireTargetUserInActiveOrg(req, res, next) {
  const caller = req.currentUser;
  if (!caller) return next(forbidden(t("errors.role.unauthenticated", resolveRequestLocale(req)), "FORBIDDEN"));
  if (caller.platformRole === "platform_admin") return next();

  const orgId = req.activeOrgId;
  if (!orgId) return next();

  const targetId = req.params?.userId;
  if (!targetId) return next();
  const callerId = caller.UserID || caller.userId || req.user?.sub;
  if (targetId === callerId) return next();

  const authService = require("../services/authService");
  authService.findUserById(targetId)
    .then((target) => {
      if (!target) return next(); // the controller reports "not found" with its own message
      if (hasActiveMembership(target, orgId)) return next();
      return next(forbidden(t("errors.role.forbidden_default", resolveRequestLocale(req))));
    })
    .catch(next);
}

// Only a platform_admin passes. Reserved for global, org-independent settings — even an org owner is excluded.
function requirePlatformAdmin(req, res, next) {
  const u = req.currentUser;
  if (!u) return next(forbidden(t("errors.role.unauthenticated", resolveRequestLocale(req)), "FORBIDDEN"));
  if (u.platformRole === "platform_admin") return next();
  return next(forbidden(t("errors.role.forbidden_default", resolveRequestLocale(req))));
}

// Extract projectId from req.params or req.body and verify membership.
// master always passes. Must be in the projectIds array to pass.
function assertProjectAccess(req, projectId) {
  if (!projectId) {
    throw forbidden(t("errors.role.project_id_required", resolveRequestLocale(req)), "FORBIDDEN");
  }
  const user = req.currentUser;
  if (!user) throw forbidden(t("errors.role.unauthenticated", resolveRequestLocale(req)), "FORBIDDEN");
  // A master, judged against the active org, reaches every project. Leaders and plain members are scoped by projectIds.
  if (effectiveRole(req) === "master") return;
  const ids = Array.isArray(user.projectIds) ? user.projectIds : [];
  if (!ids.includes(projectId)) {
    throw forbidden(t("errors.role.project_access_denied", resolveRequestLocale(req)), "FORBIDDEN");
  }
}

// Route middleware form: checks req.params.projectId or req.body.projectId
function requireProjectAccess(req, res, next) {
  try {
    const projectId = req.params?.projectId || req.body?.projectId;
    assertProjectAccess(req, projectId);
    return next();
  } catch (err) {
    return next(err);
  }
}

// Verifies the project belongs to the active org. requireProjectAccess alone, which only checks projectIds membership,
// left an IDOR across the org boundary (#5, #6): a master of org A could send X-Org-Id:A together with a projectId
// from org B and pass requireProjectAccess, because effectiveRole was "master".
// Single-tenant and legacy global projects, where no orgId can be derived, are allowed through for single-to-multi migration compatibility.
// An org-bound project with no active org — zero memberships plus a legacy global master account — is denied, failing closed.
// This closes the remainder of #3, where a single resource failed open without an active org. For normal users softOrgContext always populates activeOrgId.
async function assertProjectInActiveOrg(req, projectId) {
  if (SINGLE_TENANT_MODE || !projectId) return;
  const svc = require("../services/issueManagerService"); // lazy require to avoid a circular import
  const org = await svc.getProjectOrgId(projectId);
  if (!org) return; // legacy global project with no derivable org — allowed through
  if (org !== req.activeOrgId) {
    throw forbidden(t("errors.role.forbidden_default", resolveRequestLocale(req)), "FORBIDDEN");
  }
}

// Route middleware form: validates req.params.projectId or req.body.projectId against the active org.
// Applied alongside requireProjectAccess across the project-scoped routes.
function requireProjectInActiveOrg(req, res, next) {
  assertProjectInActiveOrg(req, req.params?.projectId || req.body?.projectId)
    .then(() => next())
    .catch(next);
}

// Phase 7-1: check API token scopes. Browser JWTs pass through (user permissions checked separately via role/projectIds).
function requireScope(...scopes) {
  return (req, res, next) => {
    if (req.user?.authType !== "api_token") return next();
    const granted = req.tokenScopes || [];
    const ok = scopes.some(s => granted.includes(s));
    if (!ok) {
      const err = new Error(t("errors.role.insufficient_scope", resolveRequestLocale(req), { scopes: scopes.join(",") }));
      err.statusCode = 403;
      err.errorCode = "INSUFFICIENT_SCOPE";
      err.requiredScopes = scopes;
      return next(err);
    }
    return next();
  };
}

// "Every project in this org", stored on the membership.
//
// A list of project ids is a snapshot: an agent granted three projects today silently loses the
// fourth one created tomorrow, and nothing reports that it was left out. This flag says breadth
// rather than membership, so it keeps up.
//
// Breadth only. It is deliberately not orgRole owner/admin, which would also hand over member
// management and the org-manager bypass in confidential projects — inside those, a holder of this
// flag still sees only what it reported itself.
function hasAllProjects(req) {
  const m = activeMembership(req);
  return !!(m && m.allProjects === true);
}

// User permission scope helper: used in controllers for automatic scope application.
// - master: { unrestricted: true }
// - leader / regular user: { unrestricted: false, projectIds: [...] }
function getUserScope(req) {
  const u = req.currentUser || {};
  if (effectiveRole(req) === "master" || hasAllProjects(req)) {
    return { unrestricted: true, userId: u.userId, teamId: u.teamId || "" };
  }
  return {
    unrestricted: false,
    projectIds: Array.isArray(u.projectIds) ? u.projectIds : [],
    userId: u.userId,
    teamId: u.teamId || "",
  };
}

// V2: the permission scope within a multi-tenant context.
// Uses the V2 JWT claims on req.currentUser: platformRole, memberships and activeOrgId.
// Must run after orgContext.injectOrgContext and requireMembership.
function getUserScopeV2(req) {
  const u = req.currentUser || {};
  const orgId = req.activeOrgId;

  // Platform admins are unrestricted across every org.
  if (u.platformRole === "platform_admin") {
    return {
      unrestricted: true,
      userId: u.UserID || u.userId || u.sub,
      orgId,
      teamId: "",
      orgRole: null,
      platformAdmin: true,
    };
  }

  const m = findActiveMembership(u, orgId);

  if (!m) {
    // Safety net — requireMembership should already have rejected this.
    return {
      unrestricted: false,
      projectIds: [],
      userId: u.UserID || u.userId || u.sub,
      orgId,
      teamId: "",
      orgRole: null,
    };
  }

  // An owner or admin is unrestricted within their own org, as is a member granted every project.
  if (m.orgRole === "owner" || m.orgRole === "admin" || m.allProjects === true) {
    return {
      unrestricted: true,
      userId: u.UserID || u.userId || u.sub,
      orgId,
      teamId: m.teamId || "",
      orgRole: m.orgRole,
    };
  }

  return {
    unrestricted: false,
    projectIds: Array.isArray(m.projectIds) ? m.projectIds : [],
    userId: u.userId || u.sub,
    orgId,
    teamId: m.teamId || "",
    orgRole: m.orgRole,
  };
}

// V2: verifies the projectId falls inside the user's scope for the active org.
function assertProjectAccessV2(req, projectId) {
  if (!projectId) {
    throw forbidden(t("errors.role.project_id_required", resolveRequestLocale(req)), "FORBIDDEN");
  }
  const scope = getUserScopeV2(req);
  if (scope.unrestricted) return;
  if (!scope.projectIds.includes(projectId)) {
    throw forbidden(t("errors.role.project_access_denied", resolveRequestLocale(req)), "FORBIDDEN");
  }
}

// V2: the route middleware form.
function requireProjectAccessV2(req, res, next) {
  try {
    const projectId = req.params?.projectId || req.body?.projectId;
    assertProjectAccessV2(req, projectId);
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  requireRole,
  effectiveRole,
  activeMembership,
  isOrgManager,
  activeTeamId,
  requireOrgOwner,
  requirePlatformAdmin,
  requireTargetUserInActiveOrg,
  requireProjectAccess,
  assertProjectAccess,
  assertProjectInActiveOrg,
  requireProjectInActiveOrg,
  requireScope,
  getUserScope,
  getUserScopeV2,
  assertProjectAccessV2,
  requireProjectAccessV2,
};
