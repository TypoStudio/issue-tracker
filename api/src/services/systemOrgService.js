// System org (slug "_") — a hidden org holding the install's shared content:
//   - the GUIDE project (guide issues + usage docs), private;
//   - the POLICY project, public-readable, holding the privacy policy and terms of service as
//     editable docs (ko + en), found by their tags (policy:<kind>, lang:<lang>).
// Its members are exactly the platform admins, kept in sync here. Every other way in (signup,
// invite, member add, join, restore) is refused by orgService/authService.

const orgService = require("./orgService");
const { getRepos } = require("../repositories");
const { POLICY_DEFAULTS } = require("./policyDefaults");

const SYSTEM_ORG_NAME = "Issue Tracker";
const GUIDE_PREFIX = "GUIDE";
const POLICY_PROJECT = { name: "서비스 정책", prefix: "POLICY", color: "#6a748a" };
const POLICY_KINDS = ["privacy", "terms"];
const POLICY_LANGS = ["ko", "en"];

const policyTag = (kind) => `policy:${kind}`;
const langTag = (lang) => `lang:${lang}`;

async function getSystemOrg() {
  const found = await orgService.getOrgBySlug(orgService.SYSTEM_ORG_SLUG);
  if (!found || found.redirected) return null;
  const org = await getRepos().orgRepo.getOrg(found.orgId);
  return orgService.isSystemOrg(org) ? org : null;
}

function isPlatformAdminAccount(u) {
  return !!u && u.platformRole === "platform_admin" && u.withdrawn !== true
    && u.actorType !== "agent" && u.actorType !== "device";
}

function activeSystemMembership(user, orgId) {
  const m = (Array.isArray(user.memberships) ? user.memberships : []).find((x) => x && x.orgId === orgId);
  return m && m.withdrawn !== true ? m : null;
}

async function joinSystemOrg(user, org) {
  return orgService.addMembership({
    userId: user.UserID, orgId: org.id, slug: org.slug,
    orgRole: "owner", userRole: "master", allProjects: true, projectIds: [], teamId: null,
    allowSystemOrg: true,
  });
}

// Promote → add (or restore) the system org membership; demote → withdraw it.
// A no-op while the system org does not exist yet (ensureSystemOrg adds every admin when it runs).
async function syncPlatformAdminMembership(userId, isPlatformAdmin) {
  const org = await getSystemOrg();
  if (!org) {
    console.warn(`[systemOrg] no system org yet — membership sync for ${userId} skipped (run scripts/backfill-system-org.js)`);
    return { skipped: true };
  }
  const user = await getRepos().userRepo.getById(userId);
  if (!user) return { skipped: true };
  const active = activeSystemMembership(user, org.id);
  if (isPlatformAdmin && !active) {
    await joinSystemOrg(user, org);
    return { joined: true };
  }
  if (!isPlatformAdmin && active) {
    await orgService.setMembershipWithdrawn(userId, org.id, true);
    return { withdrawn: true };
  }
  return { unchanged: true };
}

// Idempotent: creates whatever is missing — the org, admin memberships, the GUIDE project, the
// POLICY project and its four docs. Existing pieces are left alone (an edited policy doc is never
// overwritten). With dryRun nothing is written; the summary lists what would be done.
// skipGuide: leave GUIDE out when the caller already has the guide elsewhere (Standalone data from
// before the system org, where the first signup seeded GUIDE into the admin's own org).
async function ensureSystemOrg({ actorUserId, dryRun = false, skipGuide = false } = {}) {
  const summary = { dryRun: dryRun === true, orgId: null, created: [], membersAdded: [], membersWithdrawn: [] };
  // Seeded content is public (POLICY) or shared (GUIDE), so it carries the org's name as the author
  // rather than the actor's name or email. createdBy keeps the actor's userId.
  const actorName = SYSTEM_ORG_NAME;

  let org = await getSystemOrg();
  if (!org) {
    summary.created.push("org");
    if (!dryRun) org = await orgService.createSystemOrg({ name: SYSTEM_ORG_NAME });
  }
  summary.orgId = org ? org.id : null;

  const users = await getRepos().userRepo.listUsers();
  const admins = users.filter(isPlatformAdminAccount);
  // A just-created first user can be missing from the directory scan; read them directly.
  if (actorUserId && !admins.some((u) => u.UserID === actorUserId)) {
    const actor = await getRepos().userRepo.getById(actorUserId);
    if (actor && actor.platformRole === "platform_admin") admins.push(actor);
  }
  for (const user of admins) {
    if (org && activeSystemMembership(user, org.id)) continue;
    summary.membersAdded.push(user.UserID);
    if (!dryRun) await joinSystemOrg(user, org);
  }
  // Anyone else still holding an active entry (a demotion whose sync failed or raced) is withdrawn.
  if (org) {
    for (const user of users) {
      if (!user || user.platformRole === "platform_admin" || !activeSystemMembership(user, org.id)) continue;
      summary.membersWithdrawn.push(user.UserID);
      if (!dryRun) await orgService.setMembershipWithdrawn(user.UserID, org.id, true);
    }
  }

  const projects = org ? await getRepos().orgRepo.getProjectsByOrgId(org.id) : [];
  const byPrefix = (prefix) => projects.find((p) => String(p.prefix || "").toUpperCase() === prefix);
  // Seeded issues and docs need an author; callers pass the signing-up user or a platform admin.
  const needsActor = () => { if (!actorUserId) throw new Error("ensureSystemOrg: actorUserId is required to seed content"); };

  if (!skipGuide && !byPrefix(GUIDE_PREFIX)) {
    summary.created.push(`project:${GUIDE_PREFIX}`);
    if (!dryRun) {
      needsActor();
      await require("./seedFirstUserService").seedSampleProject({ orgId: org.id, userId: actorUserId, displayName: actorName });
    }
  }

  let policy = byPrefix(POLICY_PROJECT.prefix);
  if (!policy) {
    summary.created.push(`project:${POLICY_PROJECT.prefix}`);
    if (!dryRun) {
      needsActor();
      policy = await require("./issueManagerService").createProject({
        ...POLICY_PROJECT, teamId: "", webhookUrl: "", orgId: org.id, isPublicReadable: true,
        createdBy: actorUserId, createdByName: actorName,
      });
    }
  }

  const docs = policy ? await getRepos().documentRepo.listBySpace(org.id, policy.id) : [];
  const viewer = { userId: actorUserId, userName: actorName, isManager: true, teamId: "" };
  let order = 0;
  for (const kind of POLICY_KINDS) {
    for (const lang of POLICY_LANGS) {
      order += 1;
      const tags = [policyTag(kind), langTag(lang)];
      if (docs.some((d) => tags.every((tag) => (d.tags || []).includes(tag)))) continue;
      summary.created.push(`doc:${kind}/${lang}`);
      if (dryRun) continue;
      needsActor();
      const text = POLICY_DEFAULTS[kind][lang];
      await require("./documentService").createDoc(org.id, viewer, {
        spaceId: policy.id,
        title: text.title,
        bodyHtml: text.markdown,
        bodyFormat: "markdown",
        order,
        visibility: "org",
        tags,
      });
    }
  }

  if (!dryRun) _policyCache.clear();
  return summary;
}

// Policy doc lookup for /api/public/policy/:kind — the doc tagged with the kind and language among
// the system org's public projects, else the same kind in another language, else null.
// Briefly cached: the endpoint is anonymous and the lookup scans projects and docs.
const POLICY_CACHE_TTL_MS = 60 * 1000;
const _policyCache = new Map();

async function findPolicyDoc(kind, lang) {
  const key = `${kind}:${lang}`;
  const hit = _policyCache.get(key);
  if (hit && Date.now() - hit.at < POLICY_CACHE_TTL_MS) return hit.value;
  const value = await lookupPolicyDoc(kind, lang);
  _policyCache.set(key, { at: Date.now(), value });
  return value;
}

async function lookupPolicyDoc(kind, lang) {
  const org = await getSystemOrg();
  if (!org) return null;
  const projects = (await getRepos().orgRepo.getProjectsByOrgId(org.id))
    .filter((p) => p.isPublicReadable === true && p.archived !== true);
  const docSvc = require("./documentService");
  let fallback = null;
  for (const p of projects) {
    for (const d of await docSvc.listPublicDocs(org.id, p.id)) {
      const tags = Array.isArray(d.tags) ? d.tags : [];
      if (!tags.includes(policyTag(kind))) continue;
      const ref = { prefix: p.prefix, projectId: p.id, docId: d.id };
      if (tags.includes(langTag(lang))) return ref;
      fallback = fallback || ref;
    }
  }
  return fallback;
}

module.exports = {
  SYSTEM_ORG_SLUG: orgService.SYSTEM_ORG_SLUG,
  POLICY_KINDS,
  getSystemOrg,
  isSystemOrgId: orgService.isSystemOrgId,
  ensureSystemOrg,
  syncPlatformAdminMembership,
  findPolicyDoc,
};
