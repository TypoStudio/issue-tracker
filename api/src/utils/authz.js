// Single source of truth for "is this membership / account currently entitled to act?".
//
// The check used to be spelled out inline at roughly twenty call sites — orgContext, roleMiddleware,
// orgRoutes and authService each wrote their own `memberships.find(m => m.orgId === orgId)`. None of
// them excluded archived (withdrawn) memberships, so removing someone from an org left their old
// role selectable the moment they authenticated again through another org (SEC-03). Keeping the
// predicate in one place is what makes that class of drift visible.

// The hidden system org (guide and policy projects). Its slug can be neither chosen nor changed, so
// a membership entry naming it identifies the system org on its own.
const SYSTEM_ORG_SLUG = "_";
// orgIds seen to be the system org (orgService records them), for entries whose cached slug is off.
const systemOrgIds = new Set();
function noteSystemOrgId(orgId) {
  if (orgId) systemOrgIds.add(orgId);
}

function isSystemMembership(m) {
  return !!m && (m.slug === SYSTEM_ORG_SLUG || systemOrgIds.has(m.orgId));
}

// A membership entry is active unless it has been archived by the member-removal flow.
function isActiveMembership(m) {
  return !!m && m.withdrawn !== true;
}

// Whether a stored entry grants anything to this user. A system org entry counts only while the
// user is a platform admin: membership there follows the platform role, and a stored entry can
// outlive a demotion (a concurrent read-modify-write of the memberships array can bring it back).
function isEntitledMembership(user, m) {
  if (!isActiveMembership(m)) return false;
  return !isSystemMembership(m) || (!!user && user.platformRole === "platform_admin");
}

// Every membership the user may currently act through.
function activeMemberships(user) {
  const list = Array.isArray(user && user.memberships) ? user.memberships : [];
  return list.filter((m) => isEntitledMembership(user, m));
}

// The user's active membership in one org, or null. Archived entries never match.
function findActiveMembership(user, orgId) {
  if (!orgId) return null;
  return activeMemberships(user).find(m => m.orgId === orgId) || null;
}

// Whether the user may act in the org at all. platform_admins reach every org by design.
function hasActiveMembership(user, orgId) {
  if (user && user.platformRole === "platform_admin") return true;
  return !!findActiveMembership(user, orgId);
}

// Account-level state gate, applied at authentication time for every credential type.
// Membership archival is per-org; these three flags are global and mean the account itself is out of
// service. Throws a 401 so an already-issued JWT stops working the moment the account is disabled
// (SEC-09) rather than at its 30-day expiry.
function assertAccountUsable(user) {
  const blocked =
    !user ||
    user.approved === false ||
    user.disabled === true ||
    user.withdrawn === true;
  if (!blocked) return;
  const err = new Error("errors.auth.account_unavailable");
  err.statusCode = 401;
  err.errorCode = "ACCOUNT_UNAVAILABLE";
  throw err;
}

module.exports = {
  SYSTEM_ORG_SLUG,
  noteSystemOrgId,
  isSystemMembership,
  isEntitledMembership,
  isActiveMembership,
  activeMemberships,
  findActiveMembership,
  hasActiveMembership,
  assertAccountUsable,
};
