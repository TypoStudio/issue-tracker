// Org and membership management service (V2 multi-tenant).
//
// Identifiers:
// - orgId  : permanent, system-owned. Format `org_<12 hex chars>`. Used in PKs, JWTs and API URLs.
// - slug   : user-facing. Changeable; the old slug keeps redirecting for 90 days.
//
// Storage model (`issue-tracker-org` table):
// - PK=ORG#<orgId>,   SK=METADATA    → org metadata
// - PK=ORGS,          SK=ORG#<orgId> → collection entry (for listing them all)
// - PK=SLUG#<slug>,   SK=INDEX       → slug reverse index. `kind=active|redirect`, plus expiresAt when redirecting
//
// Memberships live on the user record in the users table, under the `memberships=[...]` attribute.
// No SK is added — the existing single-PK table layout is preserved.

const crypto = require("crypto");
const { findActiveMembership, activeMemberships, isEntitledMembership, noteSystemOrgId, SYSTEM_ORG_SLUG } = require("../utils/authz");
const fileSvc = require("./fileService");
const { PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { getRepos } = require("../repositories");
const s3Client = require("../config/s3");
// Presigned URLs are hit directly by the browser, so they are signed by the public-endpoint client (see s3.js).
const presignClient = s3Client.presignClient || s3Client;

// Access to the users table (users, memberships, tokens) is delegated to userRepo, which picks the
// dynamo/postgres implementation from DB_BACKEND (same shape as authService). Org-scoped tables go through orgRepo.
const userRepo = () => getRepos().userRepo;

// Bucket for org avatar images — the same one, and the same rules, as user profile photos in authService.
const AVATAR_BUCKET = process.env.UPLOAD_BUCKET
  || (process.env.AWS_LAMBDA_FUNCTION_NAME ? "issue-tracker-upload-files" : "my-issue-tracker-upload");
const ORG_AVATAR_URL_TTL = 604800; // 7 days (the S3 SigV4 maximum). The same avatarKey reuses the same presigned URL so the browser can cache it.

// avatarKey → presigned GET URL cache (in-memory is enough for the long-lived self-host process).
const _orgAvatarCache = new Map();
async function buildOrgAvatarUrl(avatarKey) {
  if (!avatarKey) return null;
  const now = Math.floor(Date.now() / 1000);
  const cached = _orgAvatarCache.get(avatarKey);
  if (cached && cached.expiresAt - 60 > now) return cached.url;
  const url = await getSignedUrl(
    presignClient,
    new GetObjectCommand({ Bucket: AVATAR_BUCKET, Key: avatarKey }),
    { expiresIn: ORG_AVATAR_URL_TTL },
  );
  _orgAvatarCache.set(avatarKey, { url, expiresAt: now + ORG_AVATAR_URL_TTL });
  return url;
}

// The multi-table cascade over org-scoped data (backup, counting, destruction) is concentrated in orgRepo — no backend branching here.
// dynamo: `ORG#<orgId>#` prefix Scan plus batchDelete. postgres: an org_id column plus FK ON DELETE CASCADE.

// Everything is backed up here before a hard delete; retention in S3 is the service's responsibility.
// A separate bucket also needs s3:PutObject on it in the deployment's role.
const BACKUP_BUCKET = process.env.ORG_BACKUP_BUCKET || process.env.UPLOAD_BUCKET;

const SLUG_REDIRECT_DAYS = 90;

// Slugs that would collide with a global endpoint are rejected.
const RESERVED_SLUGS = new Set([
  "api", "auth", "login", "signup", "logout", "orgs", "admin", "docs",
  "static", "share", "i", "o", "well-known", "robots.txt",
  "favicon.ico", "manifest.json", "select-org",
  "_internal", "_health", "_metrics",
  // Web routes for the service policies (privacy policy / terms of service).
  "privacy", "term", "terms",
]);

// The hidden system org that holds the guide and policy projects (SYSTEM_ORG_SLUG, from utils/authz).
// "_" fails SLUG_PATTERN on purpose: no user-facing create/rename path can produce it — only
// createSystemOrg below.

// Alphanumerics and hyphens, 1–30 characters, ending in an alphanumeric (a single character must be alphanumeric).
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$/;

const ORG_ROLES = new Set(["owner", "admin", "member", "guest"]);

// message is an i18n key; errorHandler resolves it against the request locale.
// vars fill {placeholder} tokens in the translated string.
function appError(message, statusCode, errorCode, vars) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  if (vars) err.messageVars = vars;
  return err;
}

function newOrgId() {
  return `org_${crypto.randomBytes(6).toString("hex")}`;
}

function validateSlug(slug) {
  if (typeof slug !== "string") {
    throw appError("errors.org.invalid_slug_type", 400, "INVALID_SLUG");
  }
  const lower = slug.toLowerCase();
  if (!SLUG_PATTERN.test(lower)) {
    throw appError("errors.org.invalid_slug_format", 400, "INVALID_SLUG");
  }
  if (RESERVED_SLUGS.has(lower)) {
    throw appError("errors.org.reserved_slug", 400, "RESERVED_SLUG", { slug: lower });
  }
  return lower;
}

function isSystemOrg(org) {
  const yes = !!org && (org.system === true || org.slug === SYSTEM_ORG_SLUG);
  if (yes) noteSystemOrgId(org.id);
  return yes;
}

async function isSystemOrgId(orgId) {
  if (!orgId) return false;
  return isSystemOrg(await getRepos().orgRepo.getOrg(orgId));
}

function systemOrgError() {
  return appError("errors.org.system_org", 403, "SYSTEM_ORG");
}

function assertNotSystemOrg(org) {
  if (isSystemOrg(org)) throw systemOrgError();
}

function validateOrgRole(role) {
  if (!ORG_ROLES.has(role)) {
    throw appError("errors.org.invalid_org_role", 400, "INVALID_ORG_ROLE", { role });
  }
}

function validateOrgName(name) {
  if (typeof name !== "string") {
    throw appError("errors.org.invalid_name_type", 400, "INVALID_NAME");
  }
  const trimmed = name.trim();
  if (!trimmed) throw appError("errors.org.name_empty", 400, "INVALID_NAME");
  if (trimmed.length > 80) throw appError("errors.org.name_too_long", 400, "INVALID_NAME");
  return trimmed;
}

// An expired redirect counts as free.
function isRedirectExpired(item) {
  if (item.kind !== "redirect") return false;
  if (!item.expiresAt) return false;
  return new Date(item.expiresAt).getTime() < Date.now();
}

async function getSlugIndex(slug) {
  return getRepos().orgRepo.getOrgBySlug(slug);
}

// A deleted org keeps its record (accounts and the audit trail still point at it) but not its
// address. One deleted before it gave the slug back is made to do so here, when someone asks for it.
async function isSlugTaken(slug) {
  const idx = await getSlugIndex(slug);
  if (!idx) return false;
  if (isRedirectExpired(idx)) return false;
  if (await releaseSlugsIfDeleted(idx.orgId)) return false;
  return true;
}

async function releaseSlugsIfDeleted(orgId) {
  if (!orgId) return false;
  const repo = getRepos().orgRepo;
  const org = await repo.getOrg(orgId);
  if (!org || org.deleted !== true) return false;
  await repo.releaseSlugs(orgId);
  return true;
}

// Public lookup of an org by slug. For a redirect it returns redirected=true along with the new orgId.
async function getOrgBySlug(slug) {
  const normalized = slug.toLowerCase();
  const idx = await getSlugIndex(normalized);
  if (!idx) return null;
  if (idx.kind === "redirect") {
    if (isRedirectExpired(idx)) return null;
    return { orgId: idx.orgId, redirected: true };
  }
  return { orgId: idx.orgId, redirected: false };
}

async function getOrgById(orgId) {
  const item = await getRepos().orgRepo.getOrg(orgId);
  if (item) {
    item.avatarUrl = await buildOrgAvatarUrl(item.avatarKey);
    // White-label branding (theme/mode/icon) — normalized to null when unset.
    item.themeId = item.themeId || null;
    item.themeMode = item.themeMode || null;
    item.iconId = item.iconId || null;
  }
  return item;
}

// Creates an org, writing the metadata, collection entry and slug index as three records in one transaction.
// When ownerUserId is given, an owner membership is added too (a separate step that updates the users table).
async function createOrg({ slug, name, ownerUserId, emailLang }) {
  return createOrgWithSlug(validateSlug(slug), { name, ownerUserId, emailLang });
}

// Creates the system org (slug "_", system=true) with no members. Internal only — no route calls
// this; systemOrgService.ensureSystemOrg does, and it adds the platform admins itself.
async function createSystemOrg({ name, emailLang } = {}) {
  return createOrgWithSlug(SYSTEM_ORG_SLUG, { name, emailLang, system: true });
}

async function createOrgWithSlug(normalizedSlug, { name, ownerUserId, emailLang, system }) {
  if (await isSlugTaken(normalizedSlug)) {
    throw appError("errors.org.slug_taken", 409, "SLUG_TAKEN", { slug: normalizedSlug });
  }

  const orgId = newOrgId();
  const now = new Date().toISOString();
  const orgName = name || normalizedSlug;

  // The three records are created atomically in one transaction; the slug UNIQUE guard is a condition inside the repo.
  await getRepos().orgRepo.createOrg({
    orgId,
    slug: normalizedSlug,
    name: orgName,
    ownerUserId,
    planTier: "free",
    now,
  });
  if (system) {
    noteSystemOrgId(orgId);
    await getRepos().orgRepo.updateOrgMeta(orgId, { system: true });
    await getRepos().orgRepo.updateOrgCollection(orgId, { system: true });
  }

  if (ownerUserId) {
    await addMembership({
      userId: ownerUserId,
      orgId,
      slug: normalizedSlug,
      orgRole: "owner",
      userRole: "master", // whoever creates the org is a master within it
      projectIds: [],
      teamId: null,
    });
  }

  // Persist the org language (emailLang) chosen on the creation form; it drives later defaults and email language.
  // The org language only exists in ko/en: a UI-only locale (ja) maps to its content language (en).
  const { contentLang, SUPPORTED: UI_LANGS } = require("../i18n");
  const orgLang = UI_LANGS.includes(emailLang) ? contentLang(emailLang) : null;
  if (orgLang) {
    try { await updateOrg(orgId, { emailLang: orgLang }); } catch (err) { console.warn("[createOrg] emailLang set skipped:", err?.message || err); }
  }

  // Seed the default outbound mail templates (including initial settings). Best-effort — a failure does not fail org creation.
  try {
    await require("./emailTemplateService").seedDefaults(orgId);
  } catch (err) {
    console.warn("[createOrg] email template seed skipped:", err?.message || err);
  }

  // Seed the default status and issue-type options, only at org creation and in the org language. If an admin later
  // deletes them all they are not regenerated — the settings screen's "add defaults" button restores them. Best-effort.
  try {
    await require("./issueManagerService").seedDefaultConfig(orgId, orgLang || "ko");
  } catch (err) {
    console.warn("[createOrg] default config seed skipped:", err?.message || err);
  }

  return await getOrgById(orgId);
}

// Changes the slug. The old one redirects for 90 days, then expires automatically.
async function changeOrgSlug(orgId, newSlug) {
  const normalizedNew = validateSlug(newSlug);
  const org = await getOrgById(orgId);
  if (!org) {
    throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }
  assertNotSystemOrg(org);
  const oldSlug = org.slug;
  if (oldSlug === normalizedNew) return org;

  if (await isSlugTaken(normalizedNew)) {
    throw appError("errors.org.slug_taken", 409, "SLUG_TAKEN", { slug: normalizedNew });
  }

  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SLUG_REDIRECT_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // Turning the old slug into a redirect, creating the new slug index and updating metadata/collection happen in one transaction (atomicity plus a guard against the new slug being taken).
  await getRepos().orgRepo.changeSlug({ orgId, oldSlug, newSlug: normalizedNew, now, expiresAt });

  return await getOrgById(orgId);
}

// Adds or updates an entry in the user record's memberships array.
// allowSystemOrg is passed only by systemOrgService: nobody joins the system org any other way.
// Every caller passes the org's current slug, and the system org's "_" can neither be chosen by
// another org nor changed, so the slug identifies it without another read.
async function addMembership({ userId, orgId, slug, orgRole, projectIds, allProjects, teamId, userRole, displayName, color, photoKey, withdrawn, orgImportId, allowSystemOrg }) {
  validateOrgRole(orgRole);
  if (allowSystemOrg !== true && slug === SYSTEM_ORG_SLUG) throw systemOrgError();

  const user = await userRepo().getById(userId);
  if (!user) {
    throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
  }

  const memberships = Array.isArray(user.memberships) ? [...user.memberships] : [];
  const idx = memberships.findIndex(m => m.orgId === orgId);
  const now = new Date().toISOString();
  const next = {
    orgId,
    slug,
    orgRole,
    // Per-org rank (master/leader/member). An explicit value wins, then the existing one, then the default 'user'.
    // Joining another org yields 'user' unless specified — the global rank is not inherited.
    userRole: userRole || (idx >= 0 ? memberships[idx].userRole : null) || "user",
    // Per-org profile overrides (name/color/photo). Explicit value, then existing, then unset (falls back to the global profile).
    displayName: displayName !== undefined ? (displayName || null) : (idx >= 0 ? (memberships[idx].displayName ?? null) : null),
    color: color !== undefined ? (color || null) : (idx >= 0 ? (memberships[idx].color ?? null) : null),
    photoKey: photoKey !== undefined ? (photoKey || null) : (idx >= 0 ? (memberships[idx].photoKey ?? null) : null),
    projectIds: Array.isArray(projectIds) ? projectIds : [],
    // Every project in the org, present and future. Explicit value wins, then the existing one.
    // Supersedes projectIds when true — roleMiddleware.hasAllProjects reads it.
    allProjects: allProjects !== undefined ? allProjects === true : (idx >= 0 ? memberships[idx].allProjects === true : false),
    teamId: teamId || null,
    joinedAt: idx >= 0 ? memberships[idx].joinedAt : now,
    updatedAt: now,
    // Archived from the start: an org import brings former members in this way (IST-89-5).
    ...(withdrawn === true ? { withdrawn: true, withdrawnAt: now, ...(orgImportId ? { orgImportId } : {}) } : {}),
  };

  if (idx >= 0) memberships[idx] = next;
  else memberships.push(next);

  await userRepo().update(userId, { memberships });

  return next;
}

// Updates the per-org profile overrides (name/color/photo). Only supplied fields apply: undefined keeps, null or '' clears.
// Errors when there is no membership for that orgId.
async function updateMembershipProfile(userId, orgId, { displayName, color, photoKey } = {}) {
  const user = await userRepo().getById(userId);
  if (!user) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");

  const memberships = Array.isArray(user.memberships) ? [...user.memberships] : [];
  const idx = memberships.findIndex(m => m && m.orgId === orgId);
  if (idx < 0) throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP");

  const m = { ...memberships[idx] };
  if (displayName !== undefined) m.displayName = displayName || null;
  if (color !== undefined) m.color = color || null;
  if (photoKey && photoKey !== m.photoKey) await require("./authService").assertOwnAvatarUpload(userId, photoKey);
  if (photoKey !== undefined) m.photoKey = photoKey || null;
  m.updatedAt = new Date().toISOString();
  memberships[idx] = m;

  await userRepo().update(userId, { memberships });
  return m;
}

// Updates the per-org rank (master/leader/member). Stored on the membership; the global userRole is untouched.
const PER_ORG_USER_ROLES = ["master", "leader", "user"];
async function updateMembershipUserRole(userId, orgId, userRole) {
  if (!PER_ORG_USER_ROLES.includes(userRole)) {
    throw appError("errors.org.invalid_user_role", 400, "INVALID_USER_ROLE");
  }
  const user = await userRepo().getById(userId);
  if (!user) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");

  const memberships = Array.isArray(user.memberships) ? [...user.memberships] : [];
  const idx = memberships.findIndex(m => m && m.orgId === orgId);
  if (idx < 0) throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP");

  // Demoting the last master would lock everyone out of the org admin UI (settings/members), so it is blocked — mirroring the LAST_OWNER guard on the owner path.
  const wasMaster = (memberships[idx].userRole || "") === "master";
  if (wasMaster && userRole !== "master") {
    const masters = await getOrgMasters(orgId).catch(() => []);
    const otherMasters = masters.filter(m => m.userId !== userId);
    if (!otherMasters.length) {
      throw appError("errors.org.last_master", 400, "LAST_MASTER");
    }
  }

  memberships[idx] = { ...memberships[idx], userRole, updatedAt: new Date().toISOString() };
  await userRepo().update(userId, { memberships });
  return memberships[idx];
}

async function removeMembership(userId, orgId) {
  const user = await userRepo().getById(userId);
  if (!user) return;

  const memberships = (Array.isArray(user.memberships) ? user.memberships : [])
    .filter(m => m.orgId !== orgId);

  await userRepo().update(userId, { memberships });
}

// Toggles a membership into the withdrawn (archived) state. The entry is kept and only the withdrawn flag is set,
// so assignee-name resolution (getAllUsers(orgId) still returns them) and search keep working.
// Returns { membership, activeCount }, where activeCount is how many active (non-archived) memberships remain after the toggle.
async function setMembershipWithdrawn(userId, orgId, withdrawn) {
  const user = await userRepo().getById(userId);
  if (!user) throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");

  const memberships = Array.isArray(user.memberships) ? [...user.memberships] : [];
  const m = memberships.find(x => x && x.orgId === orgId);
  if (!m) throw appError("errors.org.no_membership", 404, "NO_MEMBERSHIP");
  m.withdrawn = withdrawn === true;
  m.withdrawnAt = withdrawn === true ? new Date().toISOString() : null;
  m.updatedAt = new Date().toISOString();

  // tokenVersion is bumped too, invalidating the user's existing JWT sessions so the next request re-authenticates with the updated memberships.
  await userRepo().update(userId, {
    memberships,
    tokenVersion: (Number(user.tokenVersion) || 0) + 1,
  });

  const activeCount = memberships.filter(x => x && x.withdrawn !== true).length;
  return { membership: m, activeCount };
}

async function updateMembershipRole(userId, orgId, newRole) {
  validateOrgRole(newRole);

  const user = await userRepo().getById(userId);
  if (!user) {
    throw appError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
  }

  const memberships = Array.isArray(user.memberships) ? [...user.memberships] : [];
  const m = memberships.find(x => x.orgId === orgId);
  if (!m) {
    throw appError("errors.org.no_membership", 404, "NO_MEMBERSHIP");
  }
  m.orgRole = newRole;
  m.updatedAt = new Date().toISOString();

  await userRepo().update(userId, { memberships });

  return m;
}

// Lists the orgs a user can switch to, enriched for the org picker (name, slug, branding, per-org role).
//
// With `{ platformStandIns: true }` a platform_admin also gets every org that has no sitting master,
// as a stand-in entry with userRole 'master' (standIn: true). An org a platform_admin creates starts
// with no members, and until someone is made its master nobody — the platform_admin included, as far
// as the screens go — could invite or approve anyone into it. Once a master exists the stand-in goes
// away and the platform_admin is back to whatever their own membership says. A platform_admin who is
// a plain member of a masterless org has that entry raised to master the same way.
// Only the /orgs/me response asks for this; other callers (the cross-org due-soon list) keep to real memberships.
async function listOrgsForUser(userId, { platformStandIns = false } = {}) {
  const user = await userRepo().getById(userId);
  if (!user) return [];
  const memberships = Array.isArray(user.memberships) ? user.memberships : [];
  const standIns = platformStandIns && user.platformRole === "platform_admin";
  if (!memberships.length && !standIns) return [];
  // A single query over the ORGS collection filters tombstones (deleted) and enriches with the org name and current slug.
  // The membership record caches only the slug, so the display name is joined in here.
  const orgItems = await getRepos().orgRepo.listOrgs();
  const orgMap = new Map();
  for (const it of orgItems) {
    if (it.id) orgMap.set(it.id, it);
  }
  const visible = memberships.filter(m => {
    // Archived entries, and a system org entry of a non-platform-admin, are hidden (utils/authz).
    if (!isEntitledMembership(user, m)) return false;
    const o = orgMap.get(m.orgId);
    return !o || o.deleted !== true;
  });

  let entries = visible;
  if (standIns) {
    const mastered = await listOrgIdsWithMaster();
    const isMasterless = (o) => !!o && !!o.id && o.deleted !== true && o.archived !== true && !isSystemOrg(o) && !mastered.has(o.id);
    // Raise the platform_admin's own plain membership in a masterless org.
    entries = visible.map(m => (isMasterless(orgMap.get(m.orgId)) ? { ...m, userRole: "master", standIn: true } : m));
    // Add the masterless orgs they do not belong to at all.
    const mine = new Set(visible.map(m => m.orgId));
    for (const o of orgItems) {
      if (!isMasterless(o) || mine.has(o.id)) continue;
      entries.push({ orgId: o.id, slug: o.slug, orgRole: "member", userRole: "master", projectIds: [], teamId: null, standIn: true });
    }
  }

  // Enrich with avatar, color, name and rank. avatarUrl is presigned and therefore async, hence Promise.all.
  const { buildAvatarUrl } = require("./authService"); // per-org user avatar URL (lazy require to avoid a circular import)
  return Promise.all(entries.map(async m => {
    const o = orgMap.get(m.orgId);
    // Per-org rank. Legacy memberships without the field are backfilled from the global userRole, preserving existing ranks.
    // New joins store 'user' via addMembership, so they do not inherit the global rank.
    return {
      ...m, // includes displayName/color/photoKey — my per-org profile
      name: (o && o.name) || "",
      slug: (o && o.slug) || m.slug,
      userRole: m.userRole || user.userRole || "user",
      avatarColor: (o && o.avatarColor) || null, // org avatar color
      avatarUrl: o ? await buildOrgAvatarUrl(o.avatarKey) : null, // org avatar image
      userAvatarUrl: m.photoKey ? await buildAvatarUrl(m.photoKey, null) : null, // my per-org avatar image
      // White-label branding — the frontend applies the active org's branding as a fallback at boot.
      themeId: (o && o.themeId) || null,
      themeMode: (o && o.themeMode) || null,
      iconId: (o && o.iconId) || null,
      // Desktop download links. Every member sees them (the sidebar entry), only owners set them.
      desktopApp: (o && o.desktopApp) || null,
      // Org-managed extra entries on the downloads page (IST-56), shown below the app card.
      downloadItems: (o && o.downloadItems) || null,
      // Org environment variables. Every member reads them at boot, only owners set them.
      envVars: (o && o.envVars) || null,
      // Sidebar menu order + custom links. Every member renders them, only owners set them.
      navMenu: (o && o.navMenu) || null,
      // Org public holidays (IST-65). Every member reads them to tell work days from days off.
      holidays: (o && o.holidays) || null,
      holidayCountry: (o && o.holidayCountry) || null,
      dailyQuotaHours: (o && o.dailyQuotaHours) || null,
    };
  }));
}

// Set of orgIds marked deleted=true in the ORGS collection. Used as the tombstone filter by listOrgsForUser and listAllOrgs.
async function getDeletedOrgIdSet() {
  const set = new Set();
  const items = await getRepos().orgRepo.listOrgs();
  for (const it of items) {
    if (it.deleted === true && it.id) set.add(it.id);
  }
  return set;
}

// Active (neither deleted nor archived) orgs, used by getSignupPolicy to decide whether there is exactly one.
// The system org is never counted — it is not a place anyone signs up into.
async function listActiveOrgs() {
  const items = await getRepos().orgRepo.listOrgs();
  return items.filter((o) => o.deleted !== true && o.archived !== true && !isSystemOrg(o));
}

// Full org list for platform admins.
// Archived orgs stay in the list so the "archived" badge can be shown, but tombstones (deleted — the marker left
// behind when an org that owned projects is hard-deleted) are excluded. Without that filter a hard-deleted org
// would linger in the list — the classic "I deleted it but it is still there" problem.
// Active member count per org. One pass over the user directory aggregates every org at once, rather than querying per org.
// Criteria: neither the account nor the membership is withdrawn, and human accounts only (agents and devices excluded).
// Pending approvals are included, matching the "N members" total on the user-management screen.
async function countMembersByOrg() {
  const counts = new Map();
  const all = await userRepo().listUsers();
  for (const u of all) {
    if (u.withdrawn === true) continue;
    const isAgent = u.actorType === "agent" || u.actorType === "device"
      || (typeof u.UserID === "string" && u.UserID.startsWith("DEVICE#"));
    if (isAgent) continue;
    for (const m of activeMemberships(u)) {
      if (!m.orgId) continue;
      counts.set(m.orgId, (counts.get(m.orgId) || 0) + 1);
    }
  }
  return counts;
}

async function listAllOrgs() {
  const items = await getRepos().orgRepo.listOrgs();
  const alive = items.filter((o) => o.deleted !== true);
  const memberCounts = await countMembersByOrg().catch(() => new Map()); // a failed count must not break the list
  // Which orgs still need a master — the list badges them, since a platform_admin stands in until one is appointed.
  const mastered = await listOrgIdsWithMaster().catch(() => null);
  await Promise.all(alive.map(async (it) => {
    it.avatarUrl = await buildOrgAvatarUrl(it.avatarKey);
    it.memberCount = memberCounts.get(it.id) || 0;
    if (mastered) it.hasMaster = mastered.has(it.id);
  }));
  return alive;
}

// Updates org details (name, avatar color, avatar image key), syncing both METADATA and the ORGS collection.
// Only supplied fields change: undefined is skipped, null clears. The slug is handled solely by changeOrgSlug.
const PASSWORD_EXPIRE_ALLOWED = [0, 60, 90, 180];

/// Download links for an installable client app, shown on the downloads page and in the sidebar.
/// Every field is optional; when none of them is filled in the whole thing is stored as null, which
/// is what hides the sidebar entry.
///
/// Used by `desktopApp`. The relay app's separate `relayApp` record was retired by IST-86-2 — the
/// desktop app (Simple Issue Tracker) ships under this field.
function validateAppLinks(input) {
  if (input === null) return null;
  const src = (input && typeof input === "object") ? input : {};
  const asUrl = (value) => {
    const v = String(value == null ? "" : value).trim();
    if (!v) return null;
    if (!/^https?:\/\//i.test(v) || v.length > 2048) {
      throw appError("errors.org.invalid_desktop_url", 400, "INVALID_DESKTOP_URL");
    }
    return v;
  };
  const links = {
    version: String(src.version == null ? "" : src.version).trim().slice(0, 40) || null,
    macUrl: asUrl(src.macUrl),
    winUrl: asUrl(src.winUrl),
    releaseNotesUrl: asUrl(src.releaseNotesUrl),
  };
  return Object.values(links).some(Boolean) ? links : null;
}

/// Extra entries on the downloads page, managed by the org — mobile apps, store links, in-house
/// tools — listed below the desktop and relay cards in the order stored here. The array is
/// replaced wholesale like `desktopApp`; an empty array is stored as null, which shows nothing.
const DOWNLOAD_ITEM_TYPES = ["macos", "windows", "ios", "android", "linux", "web", "other"];
const DOWNLOAD_MAX_ITEMS = 20;
const DOWNLOAD_TITLE_MAX = 80;
const DOWNLOAD_VERSION_MAX = 40;
const DOWNLOAD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function validateDownloadItems(input) {
  if (input === null) return null;
  if (!Array.isArray(input)) throw appError("errors.org.invalid_download_items", 400, "INVALID_DOWNLOAD_ITEM");
  if (input.length > DOWNLOAD_MAX_ITEMS) {
    throw appError("errors.org.too_many_download_items", 400, "TOO_MANY_DOWNLOAD_ITEMS", { max: DOWNLOAD_MAX_ITEMS });
  }
  const str = (v) => String(v == null ? "" : v).trim();
  const items = [];
  for (const raw of input) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const type = str(src.type);
    if (!DOWNLOAD_ITEM_TYPES.includes(type)) {
      throw appError("errors.org.invalid_download_type", 400, "INVALID_DOWNLOAD_ITEM", { type });
    }
    const title = str(src.title);
    if (!title || title.length > DOWNLOAD_TITLE_MAX) {
      throw appError("errors.org.invalid_download_title", 400, "INVALID_DOWNLOAD_ITEM", { max: DOWNLOAD_TITLE_MAX });
    }
    const version = str(src.version);
    if (version.length > DOWNLOAD_VERSION_MAX) {
      throw appError("errors.org.invalid_download_version", 400, "INVALID_DOWNLOAD_ITEM", { max: DOWNLOAD_VERSION_MAX });
    }
    const url = str(src.url);
    if (!/^https?:\/\//i.test(url) || url.length > 2048) {
      throw appError("errors.org.invalid_download_url", 400, "INVALID_DOWNLOAD_ITEM", { title });
    }
    // The client may send a fresh item without an id; the server fills it (and replaces a malformed or duplicate one).
    let id = str(src.id);
    if (!DOWNLOAD_ID_RE.test(id) || items.some(x => x.id === id)) id = `dl_${crypto.randomBytes(6).toString("hex")}`;
    items.push({ id, type, title, version: version || null, url });
  }
  return items.length ? items : null;
}

/// Sidebar navigation layout — the order of the built-in menu entries plus org-defined custom
/// links. `order` holds keys (built-in nav key or a custom link id) in display order; the client
/// appends anything missing (a menu added by a later release) at the end, so an old saved order
/// never hides a new entry. Custom link urls are http(s) or an in-app absolute path.
const NAV_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NAV_MAX_ORDER = 60;
const NAV_MAX_LINKS = 20;
const NAV_MAX_FOLDERS = 10;

function validateNavMenu(input) {
  if (input === null) return null;
  const src = (input && typeof input === "object") ? input : {};
  const bad = () => appError("errors.org.invalid_nav_menu", 400, "INVALID_NAV_MENU");

  const rawOrder = Array.isArray(src.order) ? src.order : [];
  if (rawOrder.length > NAV_MAX_ORDER) throw bad();
  const order = [];
  for (const k of rawOrder) {
    const v = String(k == null ? "" : k).trim();
    if (!NAV_KEY_RE.test(v)) throw bad();
    if (!order.includes(v)) order.push(v);
  }

  const rawLinks = Array.isArray(src.links) ? src.links : [];
  if (rawLinks.length > NAV_MAX_LINKS) throw bad();
  const links = [];
  for (const raw of rawLinks) {
    const l = (raw && typeof raw === "object") ? raw : {};
    const id = String(l.id == null ? "" : l.id).trim();
    const label = String(l.label == null ? "" : l.label).trim().slice(0, 40);
    const url = String(l.url == null ? "" : l.url).trim();
    const icon = String(l.icon == null ? "" : l.icon).trim();
    if (!NAV_KEY_RE.test(id) || !label || links.some(x => x.id === id)) throw bad();
    // An in-app path ("/downloads") or an external address. Anything else — javascript:, data: — is rejected.
    if (!/^https?:\/\//i.test(url) && !/^\/[^/]/.test(url)) throw bad();
    if (url.length > 2048) throw bad();
    if (icon && !NAV_KEY_RE.test(icon)) throw bad();
    links.push({ id, label, url, icon: icon || "link", newTab: l.newTab !== false });
  }

  // Folders group menus into a submenu. One level only — a folder inside a folder is rejected.
  const rawFolders = Array.isArray(src.folders) ? src.folders : [];
  if (rawFolders.length > NAV_MAX_FOLDERS) throw bad();
  const folders = [];
  for (const raw of rawFolders) {
    const f = (raw && typeof raw === "object") ? raw : {};
    const id = String(f.id == null ? "" : f.id).trim();
    const label = String(f.label == null ? "" : f.label).trim().slice(0, 40);
    const icon = String(f.icon == null ? "" : f.icon).trim();
    if (!NAV_KEY_RE.test(id) || !label || folders.some(x => x.id === id)) throw bad();
    if (icon && !NAV_KEY_RE.test(icon)) throw bad();
    const rawChildren = Array.isArray(f.children) ? f.children : [];
    if (rawChildren.length > NAV_MAX_ORDER) throw bad();
    const children = [];
    for (const c of rawChildren) {
      const v = String(c == null ? "" : c).trim();
      if (!NAV_KEY_RE.test(v)) throw bad();
      if (!children.includes(v)) children.push(v);
    }
    folders.push({ id, label, icon: icon || "folder", children });
  }
  const folderIds = new Set(folders.map(f => f.id));
  if (folders.some(f => f.children.some(c => folderIds.has(c)))) throw bad();

  return (order.length || links.length || folders.length) ? { order, links, folders } : null;
}

/// Org-scoped environment variables — a free-form key/value map that clients (web, desktop, mobile)
/// read at boot, so a server address or feature flag is set once here instead of in every install.
/// Keys follow the usual env-var shape. An entry with an empty value is dropped, and an empty map
/// is stored as null. Every member can read these, so they hold configuration, not secrets.
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_MAX_KEYS = 50;
const ENV_MAX_KEY_LEN = 64;
const ENV_MAX_VALUE_LEN = 2048;

function validateEnvVars(input) {
  if (input === null) return null;
  const src = (input && typeof input === "object" && !Array.isArray(input)) ? input : {};
  const out = {};
  for (const [rawKey, rawValue] of Object.entries(src)) {
    const key = String(rawKey).trim();
    if (!key) continue;
    if (key.length > ENV_MAX_KEY_LEN || !ENV_KEY_RE.test(key)) {
      throw appError("errors.org.invalid_env_key", 400, "INVALID_ENV_KEY", { key });
    }
    const value = String(rawValue == null ? "" : rawValue).trim();
    if (value.length > ENV_MAX_VALUE_LEN) {
      throw appError("errors.org.env_value_too_long", 400, "ENV_VALUE_TOO_LONG", { key, max: ENV_MAX_VALUE_LEN });
    }
    if (value) out[key] = value;
  }
  if (Object.keys(out).length > ENV_MAX_KEYS) {
    throw appError("errors.org.too_many_env_vars", 400, "TOO_MANY_ENV_VARS", { max: ENV_MAX_KEYS });
  }
  return Object.keys(out).length ? out : null;
}

async function updateOrg(orgId, { name, avatarColor, avatarKey, emailLang, passwordExpireDays, themeId, themeMode, iconId, desktopApp, downloadItems, envVars, navMenu, holidays, holidayCountry, dailyQuotaHours } = {}) {
  const org = await getOrgById(orgId);
  if (!org) {
    throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }

  // Collect only the fields being updated into the patch (undefined skipped, null clears).
  const patch = {};
  if (name !== undefined) patch.name = validateOrgName(name);
  if (passwordExpireDays !== undefined) {
    // Password expiry policy in days. 0 means never. On expiry the next login forces a password change.
    const n = Number(passwordExpireDays);
    if (!PASSWORD_EXPIRE_ALLOWED.includes(n)) {
      throw appError("errors.org.invalid_password_expire", 400, "INVALID_PASSWORD_EXPIRE");
    }
    patch.passwordExpireDays = n;
  }
  if (desktopApp !== undefined) patch.desktopApp = validateAppLinks(desktopApp);
  if (downloadItems !== undefined) patch.downloadItems = validateDownloadItems(downloadItems);
  if (envVars !== undefined) patch.envVars = validateEnvVars(envVars);
  if (navMenu !== undefined) patch.navMenu = validateNavMenu(navMenu);
  // Org public holidays (IST-65) — the whole list is replaced; imported from Nager.Date via holidayService.
  if (holidays !== undefined) patch.holidays = require("./holidayService").validateHolidays(holidays);
  if (holidayCountry !== undefined) patch.holidayCountry = require("./holidayService").validateHolidayCountry(holidayCountry);
  // Daily workload quota in hours (IST-65); null resets to the 8h default.
  if (dailyQuotaHours !== undefined) {
    const n = dailyQuotaHours === null || dailyQuotaHours === "" ? null : Number(dailyQuotaHours);
    if (n !== null && !(n >= 1 && n <= 24 && Math.round(n * 2) === n * 2)) {
      throw appError("errors.org.invalid_daily_quota", 400, "INVALID_DAILY_QUOTA");
    }
    patch.dailyQuotaHours = n;
  }
  if (avatarColor !== undefined) patch.avatarColor = avatarColor || null;
  if (avatarKey !== undefined) {
    if (avatarKey && avatarKey !== org.avatarKey) {
      // The key is later presigned for reading, so it must be this org's own upload — and an image.
      if (typeof avatarKey !== "string" || !avatarKey.startsWith(`upload/org-avatars/${orgId}/`) || avatarKey.split("/").includes("..")) {
        throw appError("errors.file.attachment_key_invalid", 400, "ATTACHMENT_KEY_INVALID");
      }
      await fileSvc.assertStoredImage(avatarKey);
    }
    patch.avatarKey = avatarKey || null;
  }
  if (emailLang !== undefined) {
    // Language for outbound org mail. An empty value removes it (falling back to the default). Only supported languages are allowed.
    const { SUPPORTED_LANGS } = require("./emailTemplateDefaults");
    const v = (emailLang || "").trim();
    if (v && !SUPPORTED_LANGS.includes(v)) {
      throw appError("errors.org.unsupported_lang", 400, "UNSUPPORTED_LANG", { lang: v });
    }
    patch.emailLang = v || null;
  }
  // White-label branding (theme/mode/icon), validated exactly as in auth/me. An empty value or null clears it (no branding).
  if (themeId !== undefined) {
    const v = (themeId || "").trim();
    if (v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) {
      throw appError("errors.auth.invalid_theme_id", 400, "INVALID_THEME_ID");
    }
    patch.themeId = v || null;
  }
  if (themeMode !== undefined) {
    const v = (themeMode || "").trim();
    if (v && !["light", "dark"].includes(v)) {
      throw appError("errors.org.invalid_theme_mode", 400, "INVALID_THEME_MODE");
    }
    patch.themeMode = v || null;
  }
  if (iconId !== undefined) {
    const v = (iconId || "").trim();
    if (v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) {
      throw appError("errors.auth.invalid_icon_id", 400, "INVALID_ICON_ID");
    }
    patch.iconId = v || null;
  }
  if (!Object.keys(patch).length) return org;

  const repo = getRepos().orgRepo;
  // Sync the metadata (updatedAt is automatic) and the ORGS collection entry (surfaced by listAllOrgs; no updatedAt needed).
  await repo.updateOrgMeta(orgId, patch);
  await repo.updateOrgCollection(orgId, patch);

  if (avatarKey) _orgAvatarCache.delete(avatarKey);
  // Stored text (activity lines, the sample project) is written in the org language, which
  // issueManagerService caches; a change has to show on the very next write.
  if (patch.emailLang !== undefined) require("./issueManagerService").forgetOrgLang(orgId);
  return await getOrgById(orgId);
}

// Presigned PUT URL for uploading an org avatar image — the same pattern as user photo uploads.
// After uploading, the client confirms the returned avatarKey with updateOrg({ avatarKey }).
async function getOrgAvatarUploadUrl(orgId, fileName, contentType) {
  const id = crypto.randomBytes(8).toString("hex");
  const safe = String(fileName || "avatar").replace(/[^\w.\-]/g, "_").slice(-80);
  const avatarKey = `upload/org-avatars/${orgId}/${id}/${safe}`;
  const ct = fileSvc.imageUploadContentType(fileName, contentType, { avatar: true });
  const uploadUrl = await fileSvc.presignPutUrl({ Bucket: AVATAR_BUCKET, Key: avatarKey, ContentType: ct });
  return { uploadUrl, avatarKey, contentType: ct };
}

// Soft archive/unarchive of an org (reversible). Hard deletion is allowed only for archived orgs.
// The archived flag is written to both METADATA and the ORGS collection entry.
async function archiveOrg(orgId, archived) {
  const org = await getOrgById(orgId);
  if (!org) {
    throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }
  assertNotSystemOrg(org);

  const isArchived = archived !== false; // defaults to true
  const now = new Date().toISOString();
  const archivedAt = isArchived ? now : null;

  const repo = getRepos().orgRepo;
  // Update the metadata — archived, archivedAt and updatedAt (automatic).
  await repo.updateOrgMeta(orgId, { archived: isArchived, archivedAt });
  // Sync the same flag onto the collection entry, which is what listAllOrgs reads.
  await repo.updateOrgCollection(orgId, { archived: isArchived });

  return await getOrgById(orgId);
}

// Org hard delete (cascade). Safety rails:
//  1) allowed only for archived (archived=true) orgs;
//  2) nothing is deleted until the full S3 backup succeeds (a failed backup aborts);
//  3) the multi-table cascade (collect and destroy) is concentrated in orgRepo — dynamo prefix Scan / postgres FK CASCADE.
async function deleteOrg(orgId) {
  const org = await getOrgById(orgId);
  if (!org) {
    throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }
  assertNotSystemOrg(org);
  if (org.archived !== true) {
    throw appError("errors.org.not_archived", 400, "ORG_NOT_ARCHIVED");
  }

  const repo = getRepos().orgRepo;

  // 1) Collect everything for the backup (org-scoped data per backend — table name → array of items).
  const byTable = await repo.snapshotOrgScoped(orgId);

  // 2) Back up — write a single JSON object to S3. On failure, abort without deleting (retention in S3 is the service's responsibility).
  const deletedAt = new Date().toISOString();
  const backupKey = `org-deletes/${orgId}-${deletedAt}.json`;
  try {
    await s3Client.send(new PutObjectCommand({
      Bucket: BACKUP_BUCKET,
      Key: backupKey,
      Body: JSON.stringify({ orgId, deletedAt, tables: byTable }),
      ContentType: "application/json",
    }));
  } catch (err) {
    throw appError("errors.org.backup_failed", 500, "ORG_BACKUP_FAILED", { reason: err.message });
  }

  // 3) Backup succeeded → destroy for real: org-scoped data plus the org records (metadata, collection, slug).
  //    dynamo: prefix Scan plus batchDelete. postgres: explicit DELETEs plus the orgs FK ON DELETE CASCADE.
  const deleted = await repo.purgeOrgScoped(orgId);
  await repo.deleteOrgRecord(orgId);
  // Plugin page bundles live in S3, outside the table cascade (IST-60). Best-effort.
  await require("./fileService").deleteByPrefix(`upload/plugins/${orgId}/`)
    .catch((e) => console.error("plugin bundle S3 cleanup failed:", e?.message || e));

  // 4) Clean up memberships — update the memberships array on every user record carrying this orgId (userRepo).
  let membershipsRemoved = 0;
  const allUsers = await userRepo().listUsers();
  for (const u of allUsers) {
    const memberships = Array.isArray(u.memberships) ? u.memberships : [];
    const hasOrg = memberships.some(m => m.orgId === orgId);
    const fixLastActive = u.lastActiveOrgId === orgId;
    if (!hasOrg && !fixLastActive) continue;

    const filtered = memberships.filter(m => m.orgId !== orgId);
    if (fixLastActive) {
      await userRepo().update(u.UserID, { memberships: filtered, lastActiveOrgId: null });
    } else {
      await userRepo().update(u.UserID, { memberships: filtered });
    }
    if (hasOrg) membershipsRemoved += 1;
  }

  return { orgId, deleted, membershipsRemoved, backupKey };
}

// Collects every user record holding a membership in this org, shared by the classification and deletion paths.
async function scanOrgMemberUsers(orgId) {
  // Filters the full user directory (listUsers, system records excluded) down to holders of a membership in this org.
  // Semantically identical to the previous Scan + FilterExpression on memberships.orgId === orgId.
  const all = await userRepo().listUsers();
  return all.filter((u) => {
    const memberships = Array.isArray(u.memberships) ? u.memberships : [];
    return memberships.some(m => m.orgId === orgId);
  });
}

// Whether this account sits as a master of the org: a usable person (not withdrawn, not pending
// approval, not an agent or device) whose active membership there carries the master rank. Same
// test getOrgMasters applies, minus the email requirement — an org whose only master has no email
// still has a master.
function isSittingMaster(u, orgId) {
  if (!u || u.withdrawn === true || u.approved === false || u.disabled === true) return false;
  const isAgent = u.actorType === "agent" || u.actorType === "device"
    || (typeof u.UserID === "string" && u.UserID.startsWith("DEVICE#"));
  if (isAgent) return false;
  const m = findActiveMembership(u, orgId);
  return !!m && (m.userRole || u.userRole) === "master";
}

// Every orgId that has at least one sitting master, from one pass over the user directory.
async function listOrgIdsWithMaster() {
  const out = new Set();
  const all = await userRepo().listUsers();
  for (const u of all) {
    for (const m of activeMemberships(u)) {
      if (m.orgId && !out.has(m.orgId) && isSittingMaster(u, m.orgId)) out.add(m.orgId);
    }
  }
  return out;
}

// Whether the org has no sitting master — the state in which a platform_admin stands in as its master.
async function isOrgMasterless(orgId) {
  if (!orgId) return false;
  const all = await userRepo().listUsers();
  return !all.some((u) => isSittingMaster(u, orgId));
}

// Usable platform_admin accounts with an email, shaped like getOrgMasters' rows. They are the
// fallback recipients for mail and notices an org's masters would get while it has none.
async function getPlatformAdmins() {
  const all = await userRepo().listUsers();
  return all
    .filter((u) => u.platformRole === "platform_admin" && u.withdrawn !== true && u.approved !== false && u.disabled !== true)
    .map((u) => ({ userId: u.UserID, name: u.name || u.UserID, email: u.email || null, locale: u.locale || null, notifyEvents: Array.isArray(u.notifyEvents) ? u.notifyEvents : null }));
}

// Master members (userRole=master) of this org. email and name are projected alongside for picking mail recipients.
// Same rule as getOrgUsage: the membership's userRole wins, falling back to the global one.
// Returns [{ userId, name, email }] — only masters that have an email, since these are mail recipients.
async function getOrgMasters(orgId) {
  const out = [];
  const all = await userRepo().listUsers();
  for (const u of all) {
    // Same active-membership and account-state test getOrgManagers uses. Without it a master who had
    // been removed from the org kept receiving its signup mail, and counted toward the last-active-
    // master guard that is supposed to stop an org losing its last administrator (SEC-03).
    if (u.withdrawn === true) continue;
    const m = findActiveMembership(u, orgId);
    if (!m) continue;
    if (u.approved === false) continue;
    const role = m.userRole || u.userRole;
    if (role !== "master") continue;
    if (!u.email) continue;
    out.push({ userId: u.UserID, name: u.name || u.UserID, email: u.email, locale: u.locale || null, notifyEvents: Array.isArray(u.notifyEvents) ? u.notifyEvents : null });
  }
  return out;
}

// An org manager is orgRole 'owner'/'admin' or per-org userRole 'master' — the same test ensureOrgManager uses.
// Kept separate from getOrgMasters, which looks only at masters for mail. Withdrawn members are excluded.
async function getOrgManagers(orgId) {
  const out = [];
  const all = await userRepo().listUsers();
  for (const u of all) {
    if (u.approved !== true || u.withdrawn === true) continue;
    const m = findActiveMembership(u, orgId);
    if (!m) continue;
    if (!(m.orgRole === "owner" || m.orgRole === "admin" || (m.userRole || u.userRole) === "master")) continue;
    out.push({ userId: u.UserID, name: u.name || u.UserID, email: u.email || null, locale: u.locale || null });
  }
  return out;
}

// Classifies members: accounts belonging only to this org are deleted with it (deletable); the rest (members of other orgs, or platform_admins) are kept and merely detached.
// platform_admins are global administrators and are always kept, to avoid locking the platform out.
function classifyOrgMember(u, orgId) {
  const memberships = Array.isArray(u.memberships) ? u.memberships : [];
  const others = memberships.filter(m => m.orgId !== orgId);
  const isProtected = u.platformRole === "platform_admin";
  return { others, deletable: others.length === 0 && !isProtected };
}

// Hard-deletes an account: the user record plus any API tokens it owns (TOKEN#<id> with userId = owner), so no token survives.
async function deleteUserAccountAndTokens(userId) {
  const tokens = await userRepo().listTokensByUser(userId);
  for (const t of tokens) {
    await userRepo().deleteToken(t.tokenId);
  }
  await userRepo().delete(userId);
}

// Preview of what an org hard delete would remove (by meaning, plus account classification and whether it tombstones). Only called for archived orgs, as validated by the route.
// Many-to-many model:
//  - among projects carrying this org in orgIds, only those left with an empty orgIds are hard-deleted (deleteProjects);
//  - the rest, shared with another org, are preserved (keptProjects).
// Org usage aggregation for the info screen, based on directly-owned projects (getProjectsByOrgId).
// Projects, issues, comments, members, and attachment count and size (the fileSize sum over issue and comment attachments).
// Number of audit records for the org. Counts only events that happened in it (matching orgId), excluding global and account events.
// Storage access is delegated to auditRepo (dynamo/postgres per DB_BACKEND).
async function countOrgAudit(orgId) {
  return getRepos().auditRepo.countByOrg(orgId);
}

// Total API tokens owned by the org's members. Tokens live in the users table under PK=TOKEN# with a userId attribute naming the owner.
async function countOrgTokens(memberIdSet) {
  if (!memberIdSet || !memberIdSet.size) return 0;
  // Sums each member's tokens via userRepo.listTokensByUser. Same result as the previous approach of
  // scanning every TOKEN# and filtering by memberIdSet, since both key off the owner's userId.
  let count = 0;
  for (const uid of memberIdSet) {
    const tokens = await userRepo().listTokensByUser(uid);
    count += tokens.length;
  }
  return count;
}

async function getOrgUsage(orgId) {
  const issueSvc = require("./issueManagerService");
  // Same criteria as the UI's project and tag lists: visible to the org (direct plus legacy global), archived excluded.
  const projects = await issueSvc.getProjects(orgId);

  // Per-project counts are aggregated in parallel (one query classifying the issue partition, plus releases and an activity COUNT).
  const perProject = await Promise.all(projects.map(p => issueSvc.getProjectCounts(p.id)));
  const sum = (k) => perProject.reduce((s, c) => s + (c[k] || 0), 0);
  const tagSet = new Set();
  for (const c of perProject) for (const tg of (c.tags || [])) tagSet.add(tg);

  // Doc rollup over the org space plus every project space. Doc attachments are
  // merged into the attachment totals below, so the count covers issues and docs alike.
  const emptyDocCounts = { docs: 0, attCount: 0, attBytes: 0 };
  const docCountsPer = await Promise.all(
    ["org", ...projects.map(p => p.id)].map(sid =>
      getRepos().documentRepo.countsBySpace(orgId, sid).catch(() => emptyDocCounts)
    )
  );
  const docCounts = docCountsPer.reduce((a, c) => ({
    docs: a.docs + (c.docs || 0),
    attCount: a.attCount + (c.attCount || 0),
    attBytes: a.attBytes + (c.attBytes || 0),
  }), emptyDocCounts);

  // The token tally depends on the member list, so members are fetched first.
  const members = await scanOrgMemberUsers(orgId);
  const memberIdSet = new Set(members.map(u => u.UserID));

  // Head count per rank (userRole) across this org's memberships.
  // Same rule as getAllUsers: the membership userRole wins, then the global one, then plain member.
  const roles = { master: 0, leader: 0, user: 0 };
  for (const u of members) {
    const m = (Array.isArray(u.memberships) ? u.memberships : []).find(x => x.orgId === orgId);
    const role = m?.userRole || u.userRole;
    if (role === "master") roles.master += 1;
    else if (role === "leader") roles.leader += 1;
    else roles.user += 1;
  }

  // Org-level tallies: teams, triggers, notifications, audit records, status/type options and member tokens.
  const [teams, triggers, notifications, audit, statuses, types, tokens] = await Promise.all([
    issueSvc.getTeams(orgId), // teams visible to the org, including global/legacy ones — same criteria as the team list screen
    require("./triggerService").listTriggers(orgId).catch(() => []),
    getRepos().orgRepo.countOrgScoped(orgId).then((c) => c.notifications).catch(() => 0),
    countOrgAudit(orgId).catch(() => 0),
    issueSvc.getStatusOptions(orgId).catch(() => []),
    issueSvc.getTypeOptions(orgId).catch(() => []),
    countOrgTokens(memberIdSet).catch(() => 0),
  ]);

  return {
    projects: projects.length,
    issues: sum("issues"),
    comments: sum("comments"),
    members: members.length,
    tokens,
    documents: docCounts.docs,
    attachments: { count: sum("attCount") + docCounts.attCount, bytes: sum("attBytes") + docCounts.attBytes },
    subIssues: sum("subIssues"),
    tags: tagSet.size,
    links: sum("links"),
    suggestions: sum("suggestions"),
    webhooks: sum("webhooks"),
    releases: sum("releases"),
    activity: sum("activity"),
    notifications,
    audit,
    statuses: (statuses || []).length,
    types: (types || []).length,
    teams: teams.length,
    roles,
    triggers: (triggers || []).length,
  };
}

//  - reports the issue, release and attachment totals across the projects being deleted;
//  - hadProjects (the org owned projects) leads to a tombstone; otherwise the org and its members are really deleted.
async function getOrgPurgePreview(orgId) {
  if (await isSystemOrgId(orgId)) throw systemOrgError();
  const issueSvc = require("./issueManagerService");
  const fileSvc = require("./fileService");
  const orgProjects = await getRepos().orgRepo.getProjectsByOrgId(orgId);
  const hadProjects = orgProjects.length > 0;

  const deleteProjects = [];
  const keptProjects = [];
  for (const p of orgProjects) {
    const remaining = (p.orgIds || []).filter(o => o !== orgId);
    if (remaining.length === 0) deleteProjects.push(p);
    else keptProjects.push(p);
  }

  // Issue, release and attachment totals for the projects about to be deleted.
  let issues = 0, releases = 0, attachments = 0;
  for (const p of deleteProjects) {
    const [pv, att] = await Promise.all([
      issueSvc.getProjectPurgePreview(p.id),
      fileSvc.countByPrefix(`upload/projects/${p.id}/`),
    ]);
    issues += pv.issues || 0;
    releases += pv.releases || 0;
    attachments += att || 0;
  }

  // Account classification. A tombstone preserves accounts, so this reports 0 when hadProjects is true.
  let accountsDeleted = 0, accountsKept = 0;
  if (!hadProjects) {
    const members = await scanOrgMemberUsers(orgId);
    for (const u of members) {
      if (classifyOrgMember(u, orgId).deletable) accountsDeleted += 1;
      else accountsKept += 1;
    }
  } else {
    const members = await scanOrgMemberUsers(orgId);
    accountsKept = members.length; // tombstone: every account is kept
  }

  return {
    projects: deleteProjects.length,
    keptProjects: keptProjects.length,
    issues,
    releases,
    attachments,
    accountsDeleted,
    accountsKept,
    tombstone: hadProjects,
    total: deleteProjects.length + issues + releases + attachments,
  };
}

// Tombstones the org metadata (deleted=true plus deletedAt), preserving the metadata, collection entry and memberships.
// Deleted orgs are excluded from org lists, the OrgSwitcher and membership lookups — they linger read-only.
// The slug is given back, so a new org can take the same address (the old one stays in releasedSlug).
async function tombstoneOrg(orgId) {
  const now = new Date().toISOString();
  const repo = getRepos().orgRepo;
  await repo.updateOrgMeta(orgId, { deleted: true, deletedAt: now });
  await repo.updateOrgCollection(orgId, { deleted: true, deletedAt: now });
  await repo.releaseSlugs(orgId);
}

// Deletes the org metadata, collection entry and slug index (the hadProjects===false path). Member cleanup is separate.
async function deleteOrgRecords(orgId) {
  await getRepos().orgRepo.deleteOrgRecord(orgId);
}

// Member cleanup (the hadProjects===false path): delete accounts that belong only to this org, and merely detach the rest.
async function cleanupOrgMembers(orgId) {
  const allUsers = await userRepo().listUsers();
  for (const u of allUsers) {
    const memberships = Array.isArray(u.memberships) ? u.memberships : [];
    const hasOrg = memberships.some(m => m.orgId === orgId);
    const fixLastActive = u.lastActiveOrgId === orgId;
    if (!hasOrg && !fixLastActive) continue;

    const { others, deletable } = classifyOrgMember(u, orgId);
    if (hasOrg && deletable) {
      await deleteUserAccountAndTokens(u.UserID);
    } else if (fixLastActive) {
      await userRepo().update(u.UserID, { memberships: others, lastActiveOrgId: null });
    } else {
      await userRepo().update(u.UserID, { memberships: others });
    }
  }
}

// One batch of an org hard delete (many-to-many plus tombstone model). Returns { deleted, total, done, cursor }.
// 1) Find projects carrying this org in orgIds; hadProjects records whether any exist.
// 2) Remove the orgId from each. A project left with an empty orgIds is hard-deleted (cascade); otherwise it is preserved.
// 3) hadProjects=false really deletes the org and its members; hadProjects=true tombstones it, preserving metadata and members.
// The first call takes the org-scoped backup (the safety rail stays) before proceeding.
async function purgeOrgBatch(orgId, cursor) {
  const org = await getOrgById(orgId);
  if (!org) throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  assertNotSystemOrg(org);
  if (org.archived !== true) {
    throw appError("errors.org.not_archived", 400, "ORG_NOT_ARCHIVED");
  }
  const issueSvc = require("./issueManagerService");

  let state = cursor || null;
  if (!state) {
    // Backup (the existing safety rail): every org-scoped record plus the metadata of the affected projects.
    const orgProjects = await getRepos().orgRepo.getProjectsByOrgId(orgId);
    const byTable = await getRepos().orgRepo.snapshotOrgScoped(orgId);
    const deletedAt = new Date().toISOString();
    const backupKey = `org-deletes/${orgId}-${deletedAt}.json`;
    try {
      await s3Client.send(new PutObjectCommand({
        Bucket: BACKUP_BUCKET, Key: backupKey,
        Body: JSON.stringify({ orgId, deletedAt, tables: byTable, orgProjects }),
        ContentType: "application/json",
      }));
    } catch (err) {
      throw appError("errors.org.backup_failed", 500, "ORG_BACKUP_FAILED", { reason: err.message });
    }

    const purgeIds = [];   // projects left empty once the orgId is removed → hard delete
    const stripIds = [];   // shared with another org → drop the orgId but keep the project
    for (const p of orgProjects) {
      const remaining = (p.orgIds || []).filter(o => o !== orgId);
      if (remaining.length === 0) purgeIds.push(p.id);
      else stripIds.push({ id: p.id, remaining });
    }
    const hadProjects = orgProjects.length > 0;
    // total = projects deleted + projects stripped + one final step for metadata/members.
    state = {
      purgeIds, stripIds, hadProjects, backupKey,
      finalized: false, deleted: 0,
      total: purgeIds.length + stripIds.length + 1,
    };
  }

  let processed = 0;

  // One project is hard-deleted per call; purgeProjectFull batches internally.
  if (state.purgeIds.length) {
    const pid = state.purgeIds.shift();
    await issueSvc.purgeProjectFull(pid);
    processed = 1;
  } else if (state.stripIds.length) {
    // Shared project: drop the orgId and keep it.
    const { id, remaining } = state.stripIds.shift();
    await issueSvc.updateProject(id, { orgIds: remaining });
    processed = 1;
  } else if (!state.finalized) {
    // Final step: tombstone versus real deletion.
    if (state.hadProjects) {
      await tombstoneOrg(orgId);
    } else {
      await cleanupOrgMembers(orgId);
      await deleteOrgRecords(orgId);
    }
    state.finalized = true;
    processed = 1;
  }

  state.deleted = Math.min((state.deleted || 0) + processed, state.total);
  const done = !state.purgeIds.length && !state.stripIds.length && state.finalized;
  if (done) state.deleted = state.total;
  return { deleted: state.deleted, total: state.total, done, cursor: done ? null : state };
}

module.exports = {
  createOrg,
  createSystemOrg,
  isSystemOrg,
  isSystemOrgId,
  SYSTEM_ORG_SLUG,
  getOrgBySlug,
  getOrgById,
  changeOrgSlug,
  updateOrg,
  getOrgAvatarUploadUrl,
  addMembership,
  removeMembership,
  setMembershipWithdrawn,
  updateMembershipRole,
  updateMembershipUserRole,
  updateMembershipProfile,
  listOrgsForUser,
  listAllOrgs,
  listActiveOrgs,
  archiveOrg,
  deleteOrg,
  getOrgUsage,
  getOrgMasters,
  isOrgMasterless,
  listOrgIdsWithMaster,
  getPlatformAdmins,
  getOrgManagers,
  getOrgPurgePreview,
  purgeOrgBatch,
  getDeletedOrgIdSet,
  validateSlug,
  validateDownloadItems,
  DOWNLOAD_ITEM_TYPES,
  validateOrgRole,
  newOrgId,
  RESERVED_SLUGS,
  ORG_ROLES,
  SLUG_REDIRECT_DAYS,
};
