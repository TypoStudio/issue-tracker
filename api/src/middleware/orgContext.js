// Injects the active org context.
//
// Modes:
// - SINGLE_TENANT_MODE=true: every request gets DEFAULT_ORG_ID automatically.
//   Used for internal and standalone deployments; works without an orgId in the URL or headers.
// - Multi-tenant: when the router is mounted as /api/o/:orgId/..., req.params.orgId is used.
//   Where a sub-router cannot be mounted that way, the X-Org-Id header is the fallback.
//
// Global endpoints (/api/auth/*, /api/orgs, /api/docs, /api/health) need no active org, so they either
// skip this middleware or live on a separate router.

const { activeMemberships, findActiveMembership } = require("../utils/authz");

const SINGLE_TENANT_MODE = process.env.SINGLE_TENANT_MODE === "true";
const DEFAULT_ORG_ID = process.env.DEFAULT_ORG_ID;

function configError(message) {
  const err = new Error(message);
  err.statusCode = 500;
  err.errorCode = "ORG_CONTEXT_CONFIG";
  return err;
}

function clientError(message, errorCode, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

// Entry point: sets req.activeOrgId, then calls next().
function injectOrgContext(req, res, next) {
  if (SINGLE_TENANT_MODE) {
    if (!DEFAULT_ORG_ID) {
      return next(configError("errors.org.single_tenant_missing_default"));
    }
    req.activeOrgId = DEFAULT_ORG_ID;
    return next();
  }

  // The URL parameter wins (/api/o/:orgId/... routing).
  if (req.params && req.params.orgId) {
    req.activeOrgId = req.params.orgId;
    return next();
  }

  // Header fallback.
  const headerOrgId = req.headers["x-org-id"];
  if (headerOrgId) {
    req.activeOrgId = headerOrgId;
    return next();
  }

  return next(clientError("errors.org.no_active_org_context", "NO_ACTIVE_ORG", 400));
}

// Verifies the user holds a membership in the active org.
// platform_admins bypass this.
// Mount after injectOrgContext and authMiddleware.
function requireMembership(req, res, next) {
  const user = req.currentUser;
  if (!user) {
    return next(clientError("errors.role.unauthenticated", "UNAUTHENTICATED", 401));
  }

  if (user.platformRole === "platform_admin") {
    return next();
  }

  // Archived (withdrawn) memberships are not memberships — see utils/authz.js (SEC-03).
  const hit = findActiveMembership(user, req.activeOrgId);
  if (!hit) {
    return next(clientError("errors.org.no_membership", "NO_MEMBERSHIP", 403));
  }

  // The active membership is exposed as well, for permission calculations.
  req.activeMembership = hit;
  return next();
}

// Soft org context for the V1 (/api/manage) routes.
// The V1 router is not mounted under /api/o/:orgId, so unlike injectOrgContext it cannot read the orgId from a URL param.
// It uses the X-Org-Id header the frontend sends, but trusts it only when the value appears in the memberships.
// Without the header it falls back to lastActiveOrgId, then to the first membership.
// If no active org can be settled on, req.activeOrgId is left unset — no org scope applies and legacy global behavior is preserved.
// For a platform_admin the header value is trusted as-is, since they may reach every org.
// Mount after authMiddleware. It never throws, for compatibility with single-tenant and org-less deployments.
async function softOrgContext(req, res, next) {
  try {
    if (SINGLE_TENANT_MODE && DEFAULT_ORG_ID) {
      req.activeOrgId = DEFAULT_ORG_ID;
      await expandTeamAccess(req);
      return next();
    }
    const user = req.currentUser || {};
    const headerOrgId = req.headers["x-org-id"];
    // Only active memberships may be selected as the org context, so an archived member cannot
    // reactivate their old role by sending its orgId in the header (SEC-03).
    const memberships = activeMemberships(user);
    const isAdmin = user.platformRole === "platform_admin";

    // Choosing the active org: a header value present in the memberships, then lastActiveOrgId, then the first membership. Failing all three, legacy global.
    if (headerOrgId && (isAdmin || memberships.some(m => m.orgId === headerOrgId))) {
      req.activeOrgId = headerOrgId;
    } else if (user.lastActiveOrgId && memberships.some(m => m.orgId === user.lastActiveOrgId)) {
      req.activeOrgId = user.lastActiveOrgId;
    } else if (memberships.length) {
      req.activeOrgId = memberships[0].orgId;
    }
    // Multi-tenant with no settled active org leaves only a marker rather than throwing, for single-tenant and legacy compatibility.
    // The controller (combinedAllowedProjectIds) reads that marker and denies, rather than falling through to global access.
    if (!req.activeOrgId) req.noActiveOrg = true;
    if (req.activeOrgId) await expandTeamAccess(req);
    return next();
  } catch (err) {
    // A failure to widen the scope is not fatal — the existing projectIds are used.
    return next();
  }
}

// Access model C: the effective project set is (explicit projectIds) ∪ (projects owned by my team) ∪ (team-less shared projects).
// The requesting user's projectIds is overwritten with that union, so roleMiddleware and the controllers pick up team-based access unchanged.
// Team-less shared projects are open to every org member, so they enter the scope even for users without a team.
// masters and platform_admins are unrestricted in roleMiddleware and are left alone.
async function expandTeamAccess(req) {
  const user = req.currentUser;
  if (!user) return;
  if (user.userRole === "master" || user.platformRole === "platform_admin") return;
  const svc = require("../services/issueManagerService");
  const projects = await svc.getProjects(req.activeOrgId);
  const explicit = Array.isArray(user.projectIds) ? user.projectIds : [];
  const teamId = user.teamId;
  const extra = (projects || [])
    .filter(p => !p.teamId || (teamId && p.teamId === teamId))
    .map(p => p.id);
  user.projectIds = [...new Set([...explicit, ...extra])];
}

module.exports = {
  injectOrgContext,
  requireMembership,
  softOrgContext,
  SINGLE_TENANT_MODE,
  DEFAULT_ORG_ID,
};
