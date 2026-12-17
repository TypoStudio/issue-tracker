const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const {
  GetObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { getRepos } = require("../repositories");
const { findActiveMembership, activeMemberships, isSystemMembership } = require("../utils/authz");
// All users-table access goes through userRepo (getRepos picks dynamo/postgres per DB_BACKEND).
const userRepo = () => getRepos().userRepo;
const s3Client = require("../config/s3");
// Presigned URLs are hit directly by the browser, so they are signed by the public-endpoint client (see s3.js).
const presignClient = s3Client.presignClient || s3Client;
const emailTemplates = require("./emailTemplateService");
const fileSvc = require("./fileService");

const AVATAR_BUCKET = process.env.UPLOAD_BUCKET
  || (process.env.AWS_LAMBDA_FUNCTION_NAME ? "issue-tracker-upload-files" : "my-issue-tracker-upload");
const AVATAR_URL_TTL = 604800; // 7 days (S3 SigV4 max). same URL for same photoKey → browser cache reuse
const AVATAR_MAX_SIZE = 3 * 1024 * 1024;
const SALT_ROUNDS = 10;
const RESET_CODE_EXPIRE_MINUTES = 10;
const RESET_TOKEN_EXPIRE_MINUTES = 30;
const FRONT_URL = process.env.FRONT_URL || "http://localhost:5173";

// message is an i18n key; errorHandler resolves it against the request locale.
// vars fill {placeholder} tokens in the translated string.
function createAppError(message, statusCode, errorCode, vars) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.errorCode = errorCode;
  if (vars) error.messageVars = vars;
  return error;
}

// Password policy: 8+ chars containing letters, digits, and a special char.
// Single source of truth for signup / self-service reset / change flows.
const PASSWORD_MIN_LENGTH = 8;
function validatePasswordStrength(password) {
  const pw = String(password || "");
  const ok =
    pw.length >= PASSWORD_MIN_LENGTH &&
    /[a-zA-Z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    /[^a-zA-Z0-9]/.test(pw);
  if (!ok) {
    throw createAppError(
      "비밀번호는 8자 이상이며 영문·숫자·특수문자를 모두 포함해야 합니다.",
      400,
      "WEAK_PASSWORD",
    );
  }
}

// Admin-reset temp password that satisfies the policy above. Returned to the
// admin once (shown in UI); the user changes it after first login.
function generateTempPassword() {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digit = "23456789";
  const special = "!@#$%^&*";
  const all = upper + lower + digit + special;
  const pick = (s) => s[crypto.randomInt(s.length)];
  const chars = [pick(upper), pick(lower), pick(digit), pick(special)];
  for (let i = 0; i < 8; i++) chars.push(pick(all)); // 12 chars total
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

// photoKey → presigned URL cache.
// Lambda in-memory cache is per container, so a cold-start issues a different URL for the same photoKey,
// invalidating the browser image cache. Persist photoUrl + photoUrlExpiresAt on the user record (DDB)
// so all Lambda containers share the same URL.
const _avatarCache = new Map();
const AVATAR_REUSE_RATIO = 0.8;
async function buildAvatarUrl(photoKey, user) {
  if (!photoKey) return null;
  const now = Date.now();
  // 1) DDB persistent cache first — return as-is if still valid
  if (user && user.photoUrl && typeof user.photoUrlExpiresAt === "number" && user.photoUrlExpiresAt > now) {
    if (!_avatarCache.has(photoKey)) {
      _avatarCache.set(photoKey, { url: user.photoUrl, expiresAt: user.photoUrlExpiresAt });
    }
    return user.photoUrl;
  }
  // 2) in-memory cache — prevent duplicate calls within the same Lambda container
  const cached = _avatarCache.get(photoKey);
  if (cached && cached.expiresAt > now) return cached.url;
  try {
    const url = await getSignedUrl(
      presignClient,
      new GetObjectCommand({ Bucket: AVATAR_BUCKET, Key: photoKey }),
      { expiresIn: AVATAR_URL_TTL }
    );
    const expiresAt = now + AVATAR_URL_TTL * 1000 * AVATAR_REUSE_RATIO;
    _avatarCache.set(photoKey, { url, expiresAt });
    // 3) DDB persist (fire-and-forget) — so the next Lambda sees the same URL
    if (user && user.UserID) {
      userRepo().persistAvatarUrl(user.UserID, url, expiresAt)
        .catch(err => console.error("avatar URL 영속화 실패:", err?.message || err));
    }
    // prevent memory growth — evict oldest entries when cache exceeds 1000
    if (_avatarCache.size > 1000) {
      const oldest = [..._avatarCache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt).slice(0, 200);
      for (const [k] of oldest) _avatarCache.delete(k);
    }
    return url;
  } catch {
    return null;
  }
}

function _invalidateAvatarCache(photoKey) {
  if (photoKey) _avatarCache.delete(photoKey);
}

// Picks a deterministic avatar color from a seed string such as name or email. Used as the
// default when the user has not chosen one, so the same person always gets the same color.
// The palette is mid-luminance so white avatar text stays legible.
const AVATAR_PALETTE = [
  "#e0544e", "#e8743b", "#d9883e", "#c8a23a", "#7ea63f",
  "#46a06e", "#3aa6a0", "#3f8fce", "#5a6fd1", "#8a5fd1",
  "#c25bb5", "#d65a8a", "#7a8290", "#5f9ea0", "#b07d4f",
];
function colorFromSeed(seed) {
  const s = String(seed || "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

async function buildPublicUser(user) {
  const photoKey = user.photoKey || null;
  const uid = String(user.UserID || "");
  // Items starting with DEVICE# are temporary records from the OAuth Device Authorization flow.
  // Not real users, so distinguish by actorType so the frontend can filter them out.
  const actorType = uid.startsWith("DEVICE#")
    ? "device"
    : (user.actorType || "human");
  return {
    userId: user.UserID,
    name: user.name || null,
    email: user.email || null,
    phoneNumber: user.phoneNumber || null,
    approved: user.approved !== false,
    userRole: user.userRole || "user",
    platformRole: user.platformRole || "platform_user",
    teamId: user.teamId || "",
    projectIds: user.projectIds || [],
    color: user.color || colorFromSeed(user.email || user.name || user.UserID),
    photoKey,
    photoUrl: await buildAvatarUrl(photoKey, user),
    actorType,
    disabled: user.disabled === true,
    // Force-change flag (admin temp password / new account). Policy expiry is judged additionally in login().
    mustChangePassword: user.mustChangePassword === true,
    // Withdrawn member — every membership is archived, so the account itself is withdrawn.
    // getAllUsers(orgId) overrides this with the per-org membership's withdrawn flag.
    withdrawn: user.withdrawn === true,
    withdrawnAt: user.withdrawnAt || null,
    agentMeta: user.agentMeta || null,
    locale: user.locale || "ko",
    timezone: user.timezone || "Asia/Seoul",
    webhookUrl: user.webhookUrl || null,
    themeId: user.themeId || null,
    themeMode: user.themeMode || null,
    iconId: user.iconId || null,
    // Issue detail view mode — auto (default) | page | modal. Falls back to auto when unset.
    issueViewMode: user.issueViewMode || "auto",
    // Work schedule (IST-65). Default Mon–Fri; per-date exceptions are leave ("off" full day, "half" 4h, "quarter" 2h) or "work" (e.g. a Saturday shift).
    workWeekdays: Array.isArray(user.workWeekdays) && user.workWeekdays.length ? user.workWeekdays : [1, 2, 3, 4, 5],
    workDayOverrides: user.workDayOverrides && typeof user.workDayOverrides === "object" ? user.workDayOverrides : {},
    slackUserId: user.slackUserId || null,
    slackTeamId: user.slackTeamId || null,
    slackNotifyEnabled: user.slackNotifyEnabled !== false,
    // Personal Chatto (chatto.run) notifications — server URL/room are exposed, but the bot token is reported only as chattoTokenSet.
    chattoServerUrl: user.chattoServerUrl || null,
    chattoRoomId: user.chattoRoomId || null,
    chattoTokenSet: !!user.chattoToken,
    chattoNotifyEnabled: user.chattoNotifyEnabled !== false,
    // Issue-event email delivery — opt-in (false by default).
    emailNotify: user.emailNotify === true,
    // Event types delivered to personal webhook/Slack/email. null = unset (receive all, for backward compatibility). The in-app inbox always shows everything.
    notifyEvents: Array.isArray(user.notifyEvents) ? user.notifyEvents : null,
    // Connected external OAuth providers. Legacy accounts without the field fall back to their single loginType.
    connectedProviders: Array.isArray(user.connectedProviders) && user.connectedProviders.length
      ? user.connectedProviders
      : (user.loginType ? [user.loginType] : []),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastSeenAt: user.lastSeenAt || null,
    lastSeenEventType: user.lastSeenEventType || null,
    // A system org entry is shown only to a platform admin (it grants nothing otherwise — utils/authz).
    memberships: (Array.isArray(user.memberships) ? user.memberships : [])
      .filter((m) => !isSystemMembership(m) || user.platformRole === "platform_admin"),
  };
}

// The session token carries identity and nothing else. Deliberately no role, platformRole,
// memberships or active org.
//
// Authorization reads those from the user record on every request (authMiddleware loads it, and
// utils/authz decides from it), so a claim here would be a second, staler copy of an answer that
// already exists — and one an attacker keeps for up to 30 days after the real value changes. A
// previous revision did emit them; nothing ever read them, which is why the sliding refresh below
// could reissue a token without them and break nothing. Do not add them back.
function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user.UserID,
      name: user.name || null,
      email: user.email || null,
      tokenVersion: user.tokenVersion || 0,
    },
    process.env.JWT_SECRET,
    {
      expiresIn: process.env.JWT_EXPIRES_IN || "30d",
    }
  );
}

// Migration tool: bumps tokenVersion by 1 on every user record.
// The next request then fails the token-version check with 401 and forces a re-login.
// Called by the backfill script only — never from normal runtime code.
async function bumpAllTokenVersions() {
  return userRepo().bumpAllTokenVersions();
}

async function findUserById(userId) {
  return userRepo().getById(userId);
}

// Server-only: reads the personal Chatto settings, token included, straight from the raw record.
// buildPublicUser never exposes the token, so fan-out must obtain it through this function.
async function getUserChattoConfig(userId) {
  const u = await findUserById(userId);
  if (!u) return null;
  return {
    serverUrl: u.chattoServerUrl || null,
    token: u.chattoToken || null,
    roomId: u.chattoRoomId || null,
    enabled: u.chattoNotifyEnabled !== false,
  };
}

async function requireUser(userId) {
  const user = await findUserById(userId);

  if (!user) {
    throw createAppError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
  }

  return user;
}

// Prevents duplicate signups by email. UserID usually equals the email, but the API allows
// signing up with an arbitrary userId, so uniqueness is enforced on the email attribute itself.
// Signups are rare, so the Scan cost is negligible. Case is normalized in code before comparing.
// (TOKEN#/RL#/METER# records have no email attribute and are excluded naturally.)
async function findUserByEmail(email) {
  return userRepo().findByEmail(email);
}

async function assertEmailAvailable(email, { excludeUserId } = {}) {
  const existing = await findUserByEmail(email);
  if (existing && existing.UserID !== excludeUserId) {
    throw createAppError("errors.auth.email_already_exists", 409, "EMAIL_ALREADY_EXISTS");
  }
}

// Records the provider name on the account at external OAuth login (deduplicated; several may be linked).
// Legacy accounts without the field seed it from their single loginType. The user object is updated in place.
async function ensureProviderLinked(userId, user, provider) {
  const current = Array.isArray(user.connectedProviders) && user.connectedProviders.length
    ? user.connectedProviders
    : (user.loginType ? [user.loginType] : []);
  if (current.includes(provider)) return current;
  const next = [...current, provider];
  await userRepo().update(userId, { connectedProviders: next });
  user.connectedProviders = next;
  return next;
}

// Password-reset tokens: a high-entropy raw token goes in the email/MCP link;
// only its sha256 hash is persisted, so a DB read cannot reconstruct the link.
function hashResetToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function buildResetTokenExpiry() {
  return new Date(Date.now() + RESET_TOKEN_EXPIRE_MINUTES * 60 * 1000).toISOString();
}

// Mint a single-use reset token, store its hash, and return the clickable link.
// Shared by the email flow (requestPasswordReset) and the MCP link tool. Any
// previous code/token is cleared so only the latest link is valid.
async function generatePasswordResetLink(userId) {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const resetTokenExpiresAt = buildResetTokenExpiry();

  await userRepo().update(
    userId,
    { resetTokenHash: hashResetToken(rawToken), resetTokenExpiresAt },
    { remove: ["resetCode", "resetCodeExpiresAt"] }
  );

  const link = `${FRONT_URL.replace(/\/+$/, "")}/reset-password?uid=${encodeURIComponent(userId)}&token=${rawToken}`;
  return { link, expiresAt: resetTokenExpiresAt };
}

async function checkDynamoDbConnection() {
  return userRepo().healthCheck();
}

// True when no real password account exists yet — the next signup becomes the
// installation's first admin (auto master + platform_admin + org setup).
// passwordHash present excludes TOKEN#/RL#/METER#/__healthcheck__ rows.
async function isFirstUserSignup() {
  // First user when no real account with a passwordHash exists yet.
  return !(await userRepo().hasPasswordUser());
}

// A short-lived mutex around "become the installation's first administrator" — not a permanent
// marker. The permanent fact is the admin account itself, which hasPasswordUser() already sees, so
// the lock only has to survive long enough for one signup to finish.
//
// A permanent claim would settle the race but introduce a worse failure: claim written, then bcrypt
// or the user insert fails, and the installation can never be bootstrapped again because the slot is
// held by an account that does not exist. Tying the lock to a TTL makes that state self-healing, and
// the explicit release below makes the usual case recover immediately.
const BOOTSTRAP_CLAIM_KEY = "BOOTSTRAP#platform_admin";
const BOOTSTRAP_LOCK_SECONDS = 120;

// ── Invite tokens (signup gate) ────────────────────────────────────────────
// Signup requires a single-use, expiring invite token (except in single/default-org open mode
// and for the very first user). The token follows the itk_ pattern as `inv_<inviteId>_<secret>`;
// only sha256(secret) is stored at `UserID=INVITE#<inviteId>` in the users table, cleaned up by TTL.
const INVITE_PREFIX = "inv_";
const INVITE_RECORD_PK = "INVITE#";
const INVITE_EXPIRE_DAYS_DEFAULT = 7;

function parseInviteToken(raw) {
  if (typeof raw !== "string" || !raw.startsWith(INVITE_PREFIX)) return null;
  const body = raw.slice(INVITE_PREFIX.length);
  const sep = body.indexOf("_");
  if (sep < 0) return null;
  const inviteId = body.slice(0, sep);
  const secret = body.slice(sep + 1);
  if (!inviteId || !secret) return null;
  return { inviteId, secret };
}

async function createInvite({ orgId, orgSlug, email, inviterUserId, expiresInDays, multiUse }) {
  const inviteId = crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(24).toString("hex");
  const rawToken = `${INVITE_PREFIX}${inviteId}_${secret}`;
  const nowMs = Date.now();
  const days = Number.isFinite(expiresInDays) && expiresInDays > 0 ? expiresInDays : INVITE_EXPIRE_DAYS_DEFAULT;
  const expiresAtMs = nowMs + days * 86400000;

  const record = {
    UserID: `${INVITE_RECORD_PK}${inviteId}`,
    inviteId,
    hash: sha256(secret),
    orgId,
    orgSlug,
    email: email ? email.trim().toLowerCase() : null, // when set, only this email may sign up
    inviterUserId: inviterUserId || null,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    ttl: Math.floor(expiresAtMs / 1000) + 86400, // DynamoDB TTL removes it a day after expiry
    used: false,
    multiUse: multiUse === true, // when true the token is not consumed — many people may sign up until it expires
  };
  await userRepo().putInvite(record);
  return { token: rawToken, inviteId, expiresAt: record.expiresAt };
}

async function getInviteRecord(rawToken) {
  const parsed = parseInviteToken(rawToken);
  if (!parsed) return null;
  const rec = await userRepo().getInvite(parsed.inviteId);
  if (!rec) return null;
  if (sha256(parsed.secret) !== rec.hash) return null;
  return rec;
}

// Validates and returns the invite record without consuming it. Used both just before signup and for prefill.
async function validateInviteToken(rawToken) {
  const rec = await getInviteRecord(rawToken);
  if (!rec) throw createAppError("errors.auth.invalid_invite", 400, "INVALID_INVITE");
  if (rec.used) throw createAppError("errors.auth.invite_already_used", 400, "INVITE_ALREADY_USED");
  if (rec.expiresAt && new Date(rec.expiresAt).getTime() < Date.now()) {
    throw createAppError("errors.auth.invite_expired", 400, "INVITE_EXPIRED");
  }
  return rec;
}

// Public subset for prefill (secrets and internal keys excluded).
async function describeInvite(rawToken) {
  const rec = await validateInviteToken(rawToken);
  let orgName = rec.orgSlug;
  try {
    const orgService = require("./orgService");
    const org = await orgService.getOrgById(rec.orgId);
    if (org && org.name) orgName = org.name;
  } catch { /* display only, so ignore */ }
  return { orgId: rec.orgId, orgSlug: rec.orgSlug, orgName, email: rec.email || null };
}

async function consumeInvite(inviteId) {
  try {
    await userRepo().consumeInvite(inviteId);
  } catch (err) {
    // Only the concurrent-use race (already consumed) is ignored.
    if (err && err.name === "ConditionalCheckFailedException") {
      throw createAppError("errors.auth.invite_already_used", 400, "INVITE_ALREADY_USED");
    }
    throw err;
  }
}

// ── Signup policy ──────────────────────────────────────────────────────────
function publicSignupEnabled() {
  const v = String(process.env.PUBLIC_SIGNUP ?? "").trim().toLowerCase();
  return !["false", "0", "off", "no"].includes(v);
}

// Whether the login screen shows a public signup link (openSignup), and which org such signups join.
// Precedence: first user (setup) > PUBLIC_SIGNUP=false env > DEFAULT_ORG_SLUG env > exactly one active org.
async function getSignupPolicy() {
  const needsSetup = await isFirstUserSignup();
  if (needsSetup) return { needsSetup: true, openSignup: false, defaultOrg: null };
  // Kill switch for public signup (IST-121). Off means invite-only for password and OAuth signups
  // alike, since both resolve their target org through this policy.
  if (!publicSignupEnabled()) return { needsSetup: false, openSignup: false, defaultOrg: null };

  const orgService = require("./orgService");
  const defaultSlug = (process.env.DEFAULT_ORG_SLUG || "").trim().toLowerCase();
  let defaultOrg = null;

  if (defaultSlug) {
    const found = await orgService.getOrgBySlug(defaultSlug);
    if (found) {
      const org = await orgService.getOrgById(found.orgId);
      if (org && org.deleted !== true && !orgService.isSystemOrg(org)) {
        defaultOrg = { orgId: found.orgId, slug: org.slug || defaultSlug, name: org.name || defaultSlug };
      }
    }
  }

  if (!defaultOrg) {
    const orgs = await orgService.listActiveOrgs();
    if (orgs.length === 1) {
      const o = orgs[0];
      defaultOrg = { orgId: o.id, slug: o.slug, name: o.name || o.slug };
    }
  }

  return { needsSetup: false, openSignup: !!defaultOrg, defaultOrg };
}

// Decides which org a non-first-user signup joins. An invite token wins outright (with its
// email binding verified); otherwise the default org, but only in open mode; otherwise blocked.
async function resolveSignupTarget({ inviteToken, email }) {
  if (inviteToken) {
    const invite = await validateInviteToken(inviteToken);
    if (invite.email && email && invite.email !== email.trim().toLowerCase()) {
      throw createAppError("errors.auth.invite_email_mismatch", 400, "INVITE_EMAIL_MISMATCH");
    }
    // Invites into the system org are never issued; one that predates the guard is refused here.
    if (invite.orgSlug === require("./orgService").SYSTEM_ORG_SLUG) {
      throw createAppError("errors.org.system_org", 403, "SYSTEM_ORG");
    }
    return { orgId: invite.orgId, slug: invite.orgSlug, inviteId: invite.inviteId, inviterUserId: invite.inviterUserId || null, multiUse: invite.multiUse === true };
  }
  const policy = await getSignupPolicy();
  if (policy.openSignup && policy.defaultOrg) {
    return { orgId: policy.defaultOrg.orgId, slug: policy.defaultOrg.slug, inviteId: null };
  }
  throw createAppError("errors.auth.invite_required", 403, "INVITE_REQUIRED");
}

// Post-signup mail — a receipt to the applicant and an approval request to the org masters.
// All best-effort: callers fire-and-forget so a mail failure never blocks the signup itself.
// user.signup audit log for social signups. Password signups are logged by the controller, but a
// social signup throws NOT_APPROVED right after account creation and never reaches it, so it is logged here.
// ctx (ip/userAgent) is extracted from the request by the controller and passed in.
function recordSignupAudit({ userId, name, email, joinOrg, method, ctx }) {
  require("./auditService").recordAudit(userId, {
    eventType: "user.signup",
    orgId: joinOrg?.orgId || null,
    actorUserId: userId,
    actorName: name || null,
    ip: ctx?.ip || null,
    userAgent: ctx?.userAgent || null,
    meta: {
      email: email || null,
      name: name || null,
      method,
      invitedBy: joinOrg?.inviterUserId || null,
      invitedVia: joinOrg?.inviteId || null,
    },
  }).catch(() => { /* an audit failure must not block signup */ });
}

// Signup notifications — applicant receipt mail, org-master approval mail, and in-app notices to org admins.
// Called by all three signup paths (password/Google/Slack). Best-effort — never blocks the signup flow.
async function notifySignup({ name, email, orgId, slug }) {
  const orgService = require("./orgService");
  let orgName = slug;
  try {
    const org = await orgService.getOrgById(orgId);
    if (org && org.name) orgName = org.name;
  } catch { /* display only — fall back to the slug */ }

  const base = FRONT_URL.replace(/\/+$/, "");
  const loginLink = `${base}/login`;
  const manageLink = `${base}/${encodeURIComponent(slug)}/users`;

  // 1) The applicant.
  if (email) {
    await emailTemplates.sendTemplated({
      orgId, key: "member.signup.applicant", to: email,
      vars: { orgName, userName: name || email, approved: "false", loginLink },
    }).catch((e) => console.warn("[signup] applicant mail failed:", e?.message || e));
  }

  // 2) Every org master (the approvers). Masters who disabled "member" in notifyEvents are skipped.
  //    An org with no master yet is approved by a platform_admin standing in, so they get it instead.
  try {
    let masters = await orgService.getOrgMasters(orgId);
    if (!masters.length && await orgService.isOrgMasterless(orgId)) masters = (await orgService.getPlatformAdmins()).filter((m) => m.email);
    const recipients = masters.filter((m) => !Array.isArray(m.notifyEvents) || m.notifyEvents.includes("member"));
    await Promise.all(recipients.map((m) =>
      emailTemplates.sendTemplated({
        orgId, key: "member.signup.masters", to: m.email, recipientLang: m.locale,
        vars: { orgName, applicantName: name || email || "", applicantEmail: email || "", manageLink },
      }).catch((e) => console.warn("[signup] master mail failed:", e?.message || e))
    ));
  } catch (e) {
    console.warn("[signup] master lookup failed:", e?.message || e);
  }

  // 3) In-app notice to org admins (owner/master) — it stays in the inbox even if the mail is missed.
  await require("./notificationService").notifyOrgManagers(orgId, {
    type: "member",
    messageKey: "notify.member.signup",
    vars: { name: name || email || "", email: email || "", orgName },
  }).catch((e) => console.warn("[signup] manager noti failed:", e?.message || e));
}

async function signup({ userId, password, name, email, phoneNumber, orgName, orgSlug, inviteToken }) {
  const existingUser = await findUserById(userId);

  if (existingUser) {
    throw createAppError("errors.auth.user_already_exists", 409, "USER_ALREADY_EXISTS");
  }

  // Prevent duplicate signups: uniqueness is on the email itself, independent of userId.
  await assertEmailAvailable(email);

  validatePasswordStrength(password);

  // First registrant is auto-admin + auto-approved (see isFirstUserSignup). This read only says
  // "nobody has registered yet" — it is not the decision. Two people signing up at the same moment
  // both saw an empty install and both became platform admins (SEC-10); the claim below settles it.
  const looksLikeFirstUser = await isFirstUserSignup();

  // Hash before taking the lock. bcrypt is the slowest step here and can throw; doing it first keeps
  // the window in which the lock is held down to the single write that follows.
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  let isFirstUser = false;
  if (looksLikeFirstUser) {
    isFirstUser = await userRepo().claimOnce(
      BOOTSTRAP_CLAIM_KEY,
      Math.floor(Date.now() / 1000) + BOOTSTRAP_LOCK_SECONDS
    );
  }

  // Non-first users may sign up only with an invite token (or in single/default-org open mode).
  // The target org is resolved before the account is created, so an unauthorized signup creates nothing.
  let joinOrg = null;
  if (!isFirstUser) {
    joinOrg = await resolveSignupTarget({ inviteToken, email });
  }

  const now = new Date().toISOString();

  const userItem = {
    UserID: userId,
    passwordHash,
    name: name || null,
    email: email || null,
    phoneNumber: phoneNumber || null,
    tokenVersion: 0,
    passwordChangedAt: now, // baseline for the expiry policy (self-chosen password, so no forced change)
    approved: isFirstUser,
    userRole: isFirstUser ? "master" : "user",
    // First registrant also gets platform-level admin so /settings/org and
    // cross-Org management are usable out of the box.
    platformRole: isFirstUser ? "platform_admin" : "platform_user",
    createdAt: now,
    updatedAt: now,
    // Tracks the invite used — which link, created by whom, was signed up through.
    ...(joinOrg && joinOrg.inviteId ? { invitedVia: joinOrg.inviteId, invitedBy: joinOrg.inviterUserId || null, invitedAt: now } : {}),
    ...computeSearchAttrs({ name, email }),
  };

  try {
    await userRepo().create(userItem, { ifNotExists: true });
  } catch (err) {
    // The admin account was not created, so the slot was never really taken. Hand it back rather
    // than making the next person wait out the TTL.
    if (isFirstUser) {
      await userRepo().releaseClaim(BOOTSTRAP_CLAIM_KEY).catch(() => { /* the TTL still covers it */ });
    }
    throw err;
  }

  // First-user bootstrap: provision a sample Org + project + issues so the
  // initial dashboard is not empty. Non-fatal — signup completes either way.
  if (isFirstUser) {
    const { seedFirstUserWorkspace } = require("./seedFirstUserService");
    seedFirstUserWorkspace({ userId, name: userItem.name, orgName, orgSlug }).catch((err) => {
      console.warn("[signup] first-user seed failed:", err?.message || err);
    });
  } else {
    // Joins an existing org as a plain member. approved=false means no login until an admin approves,
    // but the membership is granted at signup time.
    const orgService = require("./orgService");
    await orgService.addMembership({
      userId,
      orgId: joinOrg.orgId,
      slug: joinOrg.slug,
      orgRole: "member",
      projectIds: [],
      teamId: null,
    });
    // multiUse links are not consumed — many people may sign up until they expire.
    if (joinOrg.inviteId && !joinOrg.multiUse) await consumeInvite(joinOrg.inviteId);

    // Receipt to the applicant plus an approval request to the org masters. Best-effort — never blocks the signup flow.
    notifySignup({ name, email, orgId: joinOrg.orgId, slug: joinOrg.slug })
      .catch((e) => console.warn("[signup] notify failed:", e?.message || e));
  }

  const publicUser = await buildPublicUser(userItem);
  // Returned alongside so the controller's user.signup audit log can carry the invite trail (the response body exposes only user).
  const invite = joinOrg && joinOrg.inviteId
    ? { inviteId: joinOrg.inviteId, invitedBy: joinOrg.inviterUserId || null }
    : null;
  return { user: publicUser, invite };
}

// Path where an admin adds a user from the user-management screen. Unlike self-signup:
// - userId is always the email (no separate login id)
// - admin-created, so immediately active (approved=true) and a member of the given org
// - a temporary password is allowed (strength check skipped), assuming the user changes it after logging in
async function adminCreateUser({ name, email, phoneNumber, password, orgSlug, color }) {
  const userId = (email || "").trim();
  if (!userId) {
    throw createAppError("errors.auth.email_required", 400, "EMAIL_REQUIRED");
  }
  const existing = await findUserById(userId);
  if (existing) {
    throw createAppError("errors.auth.user_already_exists", 409, "USER_ALREADY_EXISTS");
  }
  await assertEmailAvailable(email, { excludeUserId: userId });

  const slug = (orgSlug || "").trim().toLowerCase();
  if (!slug) {
    throw createAppError("errors.auth.org_slug_required", 400, "ORG_SLUG_REQUIRED");
  }
  const orgService = require("./orgService");
  const found = await orgService.getOrgBySlug(slug);
  if (!found) {
    throw createAppError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }
  const org = await orgService.getOrgById(found.orgId);
  // Checked before the account exists, so a refused add leaves no orphan user behind.
  if (orgService.isSystemOrg(org)) {
    throw createAppError("errors.org.system_org", 403, "SYSTEM_ORG");
  }

  // With no password given, never use a guessable default like "0000" (prevents takeover right after creation).
  // Like adminResetPassword, generate a policy-compliant temp password and return it once below.
  const explicitPw = password && String(password).trim();
  const finalPassword = explicitPw ? password : generateTempPassword();
  const passwordHash = await bcrypt.hash(finalPassword, SALT_ROUNDS);
  const now = new Date().toISOString();

  const userItem = {
    UserID: userId,
    passwordHash,
    name: name || null,
    email: userId,
    phoneNumber: phoneNumber || null,
    color: color || null,
    tokenVersion: 0,
    passwordChangedAt: now,
    // A random temp password (admin gave none) forces a change at first login; an explicitly set one does not.
    mustChangePassword: !explicitPw,
    approved: true,
    userRole: "user",
    platformRole: "platform_user",
    createdAt: now,
    updatedAt: now,
    ...computeSearchAttrs({ name, email: userId }),
  };

  await userRepo().create(userItem, { ifNotExists: true });

  await orgService.addMembership({
    userId,
    orgId: found.orgId,
    slug: org ? org.slug : slug,
    orgRole: "member",
    projectIds: [],
    teamId: null,
  });

  const publicUser = await buildPublicUser(userItem);
  // The generated temp password is exposed here once, for the admin to hand over. Not exposed when explicitly supplied.
  return explicitPw ? publicUser : { ...publicUser, tempPassword: finalPassword };
}

// An account for a person an org import brings in archived (IST-89-5). It has no password and the
// account itself is withdrawn, so nobody can sign in to it until an admin restores the membership
// and the person sets a password through the reset link.
async function createArchivedAccount({ email, name, importedFrom }) {
  const userId = String(email || "").trim();
  if (!userId) throw createAppError("errors.auth.email_required", 400, "EMAIL_REQUIRED");
  const now = new Date().toISOString();
  const item = {
    UserID: userId, name: name || null, email: userId, phoneNumber: null, color: null, tokenVersion: 0,
    approved: true, userRole: "user", platformRole: "platform_user",
    withdrawn: true, withdrawnAt: now, importedFrom: importedFrom || null,
    createdAt: now, updatedAt: now, ...computeSearchAttrs({ name, email: userId }),
  };
  await userRepo().create(item, { ifNotExists: true });
  return item;
}

// Per-account login-failure backoff — defends against distributed (multi-IP) brute force that the IP limiter cannot stop (#10).
// Failures accumulate under a 15-minute window bucket key; past the threshold the whole window is blocked (even correct passwords).
// The bucket key changes every window, so earlier counts are never read (no TTL expiry check needed).
const ACCOUNT_FAIL_MAX = 10;
const ACCOUNT_FAIL_WINDOW_MS = 15 * 60 * 1000;
function loginFailKey(uid) {
  return `LOGINFAIL#${uid}#${Math.floor(Date.now() / ACCOUNT_FAIL_WINDOW_MS)}`;
}

// Strictest password-expiry policy (smallest value above 0) across the user's non-archived orgs. 0 means never expires.
async function resolvePasswordExpireDays(user) {
  const memberships = activeMemberships(user);
  const orgIds = [...new Set(memberships.map(m => m && m.orgId).filter(Boolean))];
  if (!orgIds.length) return 0;
  const orgService = require("./orgService");
  // Orgs are fetched in parallel (a previous sequential for-await made multi-org login slow).
  const orgs = await Promise.all(orgIds.map(id => orgService.getOrgById(id).catch(() => null)));
  let strict = 0;
  for (const org of orgs) {
    const d = Number(org && org.passwordExpireDays) || 0;
    if (d > 0 && (strict === 0 || d < strict)) strict = d;
  }
  return strict;
}

// Expiry is measured from passwordChangedAt (ISO). A missing value is not treated as expired (avoids mass lockout of legacy accounts).
function isPasswordExpired(passwordChangedAt, expireDays) {
  if (!expireDays || expireDays <= 0 || !passwordChangedAt) return false;
  const changed = new Date(passwordChangedAt).getTime();
  if (Number.isNaN(changed)) return false;
  return Date.now() - changed > expireDays * 24 * 60 * 60 * 1000;
}

async function login({ userId, password }) {
  const user = await findUserById(userId);

  // Accounts without a passwordHash (social-only signups) cannot log in with a password.
  // Passing undefined to bcrypt.compare surfaces a raw "Illegal arguments: string, undefined"
  // error as a 500, so this is treated as 401 just like a missing user.
  if (!user || !user.passwordHash) {
    throw createAppError("errors.auth.invalid_credentials", 401, "INVALID_CREDENTIALS");
  }

  // Account lockout (backoff): if this window's failures hit the threshold, block before checking the password.
  const failKey = loginFailKey(user.UserID || userId);
  const recentFails = await userRepo().getCounter(failKey).catch(() => 0);
  if (recentFails >= ACCOUNT_FAIL_MAX) {
    throw createAppError("errors.auth.too_many_attempts", 429, "TOO_MANY_ATTEMPTS");
  }

  const isPasswordValid = await bcrypt.compare(password, user.passwordHash);

  if (!isPasswordValid) {
    const ttl = Math.floor(Date.now() / 1000) + Math.floor(ACCOUNT_FAIL_WINDOW_MS / 1000);
    await userRepo().incrementRateCounter(failKey, ttl).catch(() => {});
    throw createAppError("errors.auth.invalid_credentials", 401, "INVALID_CREDENTIALS");
  }

  // Fail closed: reject unless approved is explicitly true (records missing the field are blocked too).
  if (user.approved !== true) {
    // 401 = avoid being intercepted by CloudFront SPA fallback (403→/index.html). Semantically "account inactive = auth denied".
    throw createAppError("errors.auth.not_approved", 401, "NOT_APPROVED");
  }

  if (user.withdrawn === true) {
    throw createAppError("errors.auth.withdrawn", 401, "WITHDRAWN");
  }

  // Force a password change when the stored flag is set (admin temp password / new account) or the org expiry policy is exceeded.
  const expireDays = await resolvePasswordExpireDays(user);
  const mustChange = user.mustChangePassword === true || isPasswordExpired(user.passwordChangedAt, expireDays);

  const publicUser = await buildPublicUser(user);
  publicUser.mustChangePassword = mustChange;
  return {
    token: signAccessToken(user),
    user: publicUser,
  };
}

// Toggles the account-level withdrawn flag — set when the last org removes the member, cleared on restore.
async function setUserWithdrawn(userId, withdrawn) {
  await requireUser(userId);
  await userRepo().update(userId, {
    withdrawn: withdrawn === true,
    withdrawnAt: withdrawn === true ? new Date().toISOString() : null,
  });
}

async function getMyProfile(userId) {
  const user = await requireUser(userId);
  return await buildPublicUser(user);
}

// "member" — membership events such as new-signup approval requests. Selectable by masters only (the frontend shows it conditionally).
const NOTIFY_EVENT_TYPES = ["assigned", "commented", "mentioned", "updated", "member"];
const MAX_WORK_DAY_OVERRIDES = 500;
// Per-date exception values: full-day / half-day / quarter-day (2h) leave, or an extra work day.
const WORK_DAY_OVERRIDE_VALUES = ["off", "half", "quarter", "work"];

async function updateMyProfile(userId, { name, email, phoneNumber, locale, timezone, webhookUrl, themeId, themeMode, iconId, issueViewMode, slackNotifyEnabled, emailNotify, notifyEvents, chattoServerUrl, chattoToken, chattoRoomId, chattoNotifyEnabled, workWeekdays, workDayOverrides }) {
  await requireUser(userId);

  const patch = {};

  if (name !== undefined) patch.name = name || null;
  if (email !== undefined) patch.email = email || null;
  if (phoneNumber !== undefined) patch.phoneNumber = phoneNumber || null;

  if (locale !== undefined) {
    if (locale && !["ko", "en", "ja"].includes(locale)) {
      throw createAppError("errors.auth.invalid_locale", 400, "INVALID_LOCALE");
    }
    patch.locale = locale || null;
  }

  if (timezone !== undefined) patch.timezone = timezone || null;

  if (webhookUrl !== undefined) {
    const trimmed = (webhookUrl || "").trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      throw createAppError("errors.auth.invalid_webhook_url", 400, "INVALID_WEBHOOK_URL");
    }
    if (trimmed) {
      // SSRF: validate on save so a personal webhook URL cannot point at the internal network.
      const { assertSafeOutboundUrl } = require("../utils/outboundGuard");
      await assertSafeOutboundUrl(trimmed);
    }
    patch.webhookUrl = trimmed || null;
  }

  if (themeId !== undefined) {
    const v = (themeId || "").trim();
    if (v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) {
      throw createAppError("errors.auth.invalid_theme_id", 400, "INVALID_THEME_ID");
    }
    patch.themeId = v || null;
  }

  if (themeMode !== undefined) {
    const v = (themeMode || "").trim();
    if (v && !["light", "dark", "auto"].includes(v)) {
      throw createAppError("errors.auth.invalid_theme_mode", 400, "INVALID_THEME_MODE");
    }
    patch.themeMode = v || null;
  }

  if (iconId !== undefined) {
    const v = (iconId || "").trim();
    if (v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) {
      throw createAppError("errors.auth.invalid_icon_id", 400, "INVALID_ICON_ID");
    }
    patch.iconId = v || null;
  }

  if (issueViewMode !== undefined) {
    const v = (issueViewMode || "").trim();
    if (v && !["auto", "modal", "page"].includes(v)) {
      throw createAppError("errors.auth.invalid_issue_view_mode", 400, "INVALID_ISSUE_VIEW_MODE");
    }
    patch.issueViewMode = v || null;
  }

  if (slackNotifyEnabled !== undefined) patch.slackNotifyEnabled = !!slackNotifyEnabled;
  if (emailNotify !== undefined) patch.emailNotify = !!emailNotify;

  if (chattoServerUrl !== undefined) {
    const trimmed = (chattoServerUrl || "").trim().replace(/\/+$/, "");
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      throw createAppError("errors.auth.invalid_chatto_url", 400, "INVALID_CHATTO_URL");
    }
    if (trimmed) {
      // SSRF: validate on save so a personal Chatto server URL cannot point at the internal network.
      const { assertSafeOutboundUrl } = require("../utils/outboundGuard");
      await assertSafeOutboundUrl(trimmed);
    }
    patch.chattoServerUrl = trimmed || null;
  }
  if (chattoToken !== undefined) {
    const v = String(chattoToken || "").trim();
    patch.chattoToken = v || null;
  }
  if (chattoRoomId !== undefined) {
    const v = String(chattoRoomId || "").trim();
    patch.chattoRoomId = v || null;
  }
  if (chattoNotifyEnabled !== undefined) patch.chattoNotifyEnabled = !!chattoNotifyEnabled;

  if (notifyEvents !== undefined) {
    if (!Array.isArray(notifyEvents) || notifyEvents.some((e) => !NOTIFY_EVENT_TYPES.includes(e))) {
      throw createAppError("errors.auth.invalid_notify_events", 400, "INVALID_NOTIFY_EVENTS", { types: NOTIFY_EVENT_TYPES.join(", ") });
    }
    patch.notifyEvents = [...new Set(notifyEvents)];
  }

  // Work schedule (IST-65): weekly work days (0=Sun … 6=Sat) plus per-date exceptions.
  if (workWeekdays !== undefined) {
    if (workWeekdays === null) patch.workWeekdays = null;
    else if (!Array.isArray(workWeekdays) || !workWeekdays.length || workWeekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      throw createAppError("errors.auth.invalid_work_weekdays", 400, "INVALID_WORK_WEEKDAYS");
    } else patch.workWeekdays = [...new Set(workWeekdays)].sort((a, b) => a - b);
  }
  if (workDayOverrides !== undefined) {
    const { isValidDate } = require("./holidayService");
    const src = workDayOverrides || {};
    const entries = typeof src === "object" && !Array.isArray(src) ? Object.entries(src) : null;
    if (!entries || entries.length > MAX_WORK_DAY_OVERRIDES || entries.some(([d, v]) => !isValidDate(d) || !WORK_DAY_OVERRIDE_VALUES.includes(v))) {
      throw createAppError("errors.auth.invalid_work_day_overrides", 400, "INVALID_WORK_DAY_OVERRIDES", { max: MAX_WORK_DAY_OVERRIDES });
    }
    patch.workDayOverrides = Object.fromEntries(entries);
  }

  if (Object.keys(patch).length === 0) {
    throw createAppError(
      "수정할 값이 없습니다. name 또는 email을 보내주세요.",
      400,
      "NO_UPDATE_FIELDS"
    );
  }

  const attributes = await userRepo().update(userId, patch, { returnValues: "ALL_NEW" });
  return await buildPublicUser(attributes);
}

async function changeMyPassword(userId, { currentPassword, newPassword }) {
  const user = await requireUser(userId);

  validatePasswordStrength(newPassword);

  const isCurrentPasswordValid = await bcrypt.compare(
    currentPassword,
    user.passwordHash
  );

  if (!isCurrentPasswordValid) {
    throw createAppError(
      "현재 비밀번호가 올바르지 않습니다.",
      401,
      "INVALID_CURRENT_PASSWORD"
    );
  }

  const isSamePassword = await bcrypt.compare(newPassword, user.passwordHash);

  if (isSamePassword) {
    throw createAppError(
      "새 비밀번호는 현재 비밀번호와 달라야 합니다.",
      400,
      "PASSWORD_NOT_CHANGED"
    );
  }

  const newPasswordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
  const nextTokenVersion = (user.tokenVersion || 0) + 1;

  await userRepo().update(userId, {
    passwordHash: newPasswordHash,
    tokenVersion: nextTokenVersion,
    passwordChangedAt: new Date().toISOString(),
    mustChangePassword: false, // the user changed it themselves, so clear the force flag
  });
}

// Email a reset link. Always resolves the same way regardless of whether the
// account exists or has a password (account-enumeration guard) — the caller's
// HTTP response must not vary either. In dev (no mail transport) the link is
// returned so it can be used without a mail server.
// Reset mails per target account per hour. The IP limiter alone lets a spread-out caller flood one inbox.
const RESET_REQUESTS_PER_HOUR = 3;

async function requestPasswordReset({ userId, email }) {
  // Counted before the account lookup so the answer is the same for unknown ids. Over the limit — or
  // when the counter fails — the request is dropped silently, which looks like any other no-op here.
  const hour = new Date().toISOString().slice(0, 13);
  const resetKey = `RESETREQ#${String(userId).trim().toLowerCase()}#${hour}`;
  const sent = await userRepo()
    .incrementRateCounter(resetKey, Math.floor(Date.now() / 1000) + 2 * 60 * 60)
    .catch(() => Infinity);
  if (sent > RESET_REQUESTS_PER_HOUR) {
    return { delivered: false };
  }

  const user = await findUserById(userId);

  // Silently no-op for unknown / non-password (OAuth-only) accounts.
  if (!user || !user.passwordHash) {
    return { delivered: false };
  }
  // If an email hint was supplied, it must match — but still don't reveal a mismatch.
  if (email && (user.email || null) !== email) {
    return { delivered: false };
  }

  const to = user.email || userId;
  const { link, expiresAt } = await generatePasswordResetLink(userId);

  const result = await emailTemplates.sendTemplated({
    orgId: user.lastActiveOrgId || null,
    key: "member.password_reset",
    to,
    recipientLang: user.locale,
    vars: { resetLink: link, expireMins: RESET_TOKEN_EXPIRE_MINUTES },
  });

  // Only surface the raw link when no real mail transport delivered it (local dev),
  // or when the template was skipped (disabled/missing) so the user can still proceed.
  // Never expose devLink in prod — with mail unconfigured it becomes an account-takeover primitive (#Med).
  const allowDevLink = process.env.STAGE !== "prod" && process.env.NODE_ENV !== "production";
  return (allowDevLink && (result.devFallback || result.skipped))
    ? { delivered: false, devLink: link, expiresAt }
    : { delivered: result.devFallback || result.skipped ? false : true, expiresAt };
}

// Who may invite into an org: a platform_admin, or an *active* member of that org holding
// owner/admin (orgRole) or master (userRole). Before this check the org was taken straight from the
// request body, so any authenticated user could mint a multi-use invite link for any org by slug and
// then walk in through it (SEC-02). The check lives in the service, not the controller, because MCP
// and the CLI reach these functions through the same door.
async function assertMayInvite(inviterUserId, orgId) {
  if (!inviterUserId) {
    throw createAppError("errors.org.unauthenticated", 401, "UNAUTHENTICATED");
  }
  const inviter = await userRepo().getById(inviterUserId);
  if (!inviter) {
    throw createAppError("errors.auth.user_not_found", 404, "USER_NOT_FOUND");
  }
  if (inviter.platformRole === "platform_admin") return inviter;

  const membership = findActiveMembership(inviter, orgId);
  const allowed = membership && (
    membership.orgRole === "owner" ||
    membership.orgRole === "admin" ||
    membership.userRole === "master"
  );
  if (!allowed) {
    throw createAppError("errors.auth.invite_forbidden", 403, "INVITE_FORBIDDEN");
  }
  return inviter;
}

// An org member sends a signup invite link to an arbitrary email. The link carries a single-use,
// expiring invite token (`/<slug>/signup?invite=<token>`), and signup requires it
// (except in single/default-org open mode). The token works only for the invited email.
async function sendOrgInvite({ email, orgSlug, inviterName, inviterUserId }) {
  const slug = (orgSlug || "").trim().toLowerCase();
  if (!slug) {
    throw createAppError("errors.auth.org_slug_required", 400, "ORG_SLUG_REQUIRED");
  }
  if (!email || !String(email).trim()) {
    throw createAppError("errors.auth.invite_email_required", 400, "EMAIL_REQUIRED");
  }
  const orgService = require("./orgService");
  const found = await orgService.getOrgBySlug(slug);
  if (!found) {
    throw createAppError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }
  await assertMayInvite(inviterUserId, found.orgId);
  const org = await orgService.getOrgById(found.orgId);
  if (orgService.isSystemOrg(org)) throw createAppError("errors.org.system_org", 403, "SYSTEM_ORG");
  const orgName = (org && org.name) || slug;
  const canonicalSlug = (org && org.slug) || slug;

  const { token } = await createInvite({
    orgId: found.orgId, orgSlug: canonicalSlug, email, inviterUserId,
  });
  const link = `${FRONT_URL.replace(/\/+$/, "")}/${encodeURIComponent(canonicalSlug)}/signup?invite=${encodeURIComponent(token)}`;
  const inviter = (inviterName || "").trim() || "관리자";

  // The token is already issued, so a mail failure still counts as a successful invite.
  // Returning 500 on a send error would deny the admin even the link, closing the manual hand-off path.
  let result = null;
  let deliveryError = null;
  try {
    result = await emailTemplates.sendTemplated({
      orgId: found.orgId,
      key: "org.invite",
      to: email,
      vars: { orgName, inviterName: inviter, inviteLink: link },
    });
  } catch (err) {
    deliveryError = (err && err.message) || String(err);
  }

  // Returns the not-sent reason as a code so the UI can show exactly why it did not go out:
  //   send-error   — SMTP/SES delivery failed (cause in deliveryError)
  //   disabled     — the org has this mail type switched off
  //   no-template  — no invite mail template
  //   no-recipient — no recipient
  //   dev-fallback — mail server not configured (local)
  let deliveryReason = null;
  if (deliveryError) deliveryReason = "send-error";
  else if (result && result.skipped) deliveryReason = result.reason || "skipped";
  else if (result && result.devFallback) deliveryReason = "dev-fallback";

  // The link is always returned so the UI can copy and hand over the tokenized invite directly.
  // When delivered=false the mail never left, so sharing the link is the only way to deliver it.
  return { ok: true, link, delivered: !deliveryReason, deliveryReason, deliveryError };
}

// Creates a shareable invite link with no email binding (no mail sent). Anyone holding it may
// sign up, once, before it expires. The backend validates the token at signup (resolveSignupTarget).
async function createInviteLink({ orgSlug, inviterUserId }) {
  const slug = (orgSlug || "").trim().toLowerCase();
  if (!slug) {
    throw createAppError("errors.auth.org_slug_required", 400, "ORG_SLUG_REQUIRED");
  }
  const orgService = require("./orgService");
  const found = await orgService.getOrgBySlug(slug);
  if (!found) {
    throw createAppError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  }
  // A multi-use link is a standing invitation, so it is restricted to org managers rather than any member.
  await assertMayInvite(inviterUserId, found.orgId);
  const org = await orgService.getOrgById(found.orgId);
  // The system org's members follow the platform role; nobody is invited into it.
  if (orgService.isSystemOrg(org)) throw createAppError("errors.org.system_org", 403, "SYSTEM_ORG");
  const canonicalSlug = (org && org.slug) || slug;
  const { token, expiresAt } = await createInvite({
    orgId: found.orgId, orgSlug: canonicalSlug, email: null, inviterUserId, multiUse: true,
  });
  const link = `${FRONT_URL.replace(/\/+$/, "")}/${encodeURIComponent(canonicalSlug)}/signup?invite=${encodeURIComponent(token)}`;
  return { link, expiresAt };
}

async function resetPassword({ userId, token, newPassword }) {
  const user = await requireUser(userId);

  validatePasswordStrength(newPassword);

  if (!user.resetTokenHash || !user.resetTokenExpiresAt) {
    throw createAppError(
      "비밀번호 재설정 요청이 없습니다.",
      400,
      "RESET_REQUEST_NOT_FOUND"
    );
  }

  const provided = hashResetToken(token || "");
  const expected = String(user.resetTokenHash);
  const tokenMatches =
    provided.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  if (!tokenMatches) {
    throw createAppError(
      "재설정 링크가 올바르지 않습니다.",
      400,
      "INVALID_RESET_TOKEN"
    );
  }

  if (new Date(user.resetTokenExpiresAt).getTime() < Date.now()) {
    throw createAppError(
      "재설정 링크가 만료되었습니다.",
      400,
      "RESET_TOKEN_EXPIRED"
    );
  }

  const isSamePassword = await bcrypt.compare(newPassword, user.passwordHash);

  if (isSamePassword) {
    throw createAppError(
      "새 비밀번호는 현재 비밀번호와 달라야 합니다.",
      400,
      "PASSWORD_NOT_CHANGED"
    );
  }

  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
  const nextTokenVersion = (user.tokenVersion || 0) + 1;

  await userRepo().update(
    userId,
    { passwordHash, tokenVersion: nextTokenVersion, passwordChangedAt: new Date().toISOString(), mustChangePassword: false },
    { remove: ["resetTokenHash", "resetTokenExpiresAt"] }
  );
}

async function logoutCurrentToken() {
  return;
}

async function logoutAllDevices(userId) {
  const user = await requireUser(userId);
  const nextTokenVersion = (user.tokenVersion || 0) + 1;
  await userRepo().update(userId, { tokenVersion: nextTokenVersion });
}

async function deleteMyAccount(userId, { currentPassword }) {
  const user = await requireUser(userId);
  const isCurrentPasswordValid = await bcrypt.compare(
    currentPassword,
    user.passwordHash
  );

  if (!isCurrentPasswordValid) {
    throw createAppError(
      "현재 비밀번호가 올바르지 않습니다.",
      401,
      "INVALID_CURRENT_PASSWORD"
    );
  }

  await userRepo().delete(userId);
}

async function deleteUser(userId) {
  await requireUser(userId);
  await userRepo().delete(userId);
}

async function approveUser(userId) {
  const user = await requireUser(userId);
  await userRepo().update(userId, { approved: true });

  // Approval mail — best-effort. The template is resolved against the owning org (last active, or the first membership).
  if (user.email) {
    const memberships = Array.isArray(user.memberships) ? user.memberships : [];
    const m = memberships.find((x) => x.orgId === user.lastActiveOrgId) || memberships[0] || null;
    const orgId = m ? m.orgId : null;
    let orgName = m ? (m.slug || "") : "";
    try {
      if (orgId) {
        const org = await require("./orgService").getOrgById(orgId);
        if (org && org.name) orgName = org.name;
      }
    } catch { /* display only */ }
    const loginLink = `${FRONT_URL.replace(/\/+$/, "")}/login`;
    emailTemplates.sendTemplated({
      orgId, key: "member.approved", to: user.email, recipientLang: user.locale,
      vars: { orgName, userName: user.name || user.email, loginLink },
    }).catch((e) => console.warn("[approveUser] mail failed:", e?.message || e));
  }
}

async function deactivateUser(userId) {
  const user = await requireUser(userId);
  // Bumping tokenVersion is what actually ends the session. Setting approved:false alone left every
  // already-issued JWT working until it expired, so "deactivate" did not take effect for up to
  // 30 days (SEC-09).
  await userRepo().update(userId, {
    approved: false,
    tokenVersion: (Number(user.tokenVersion) || 0) + 1,
  });
}

async function changeUserRole(userId, userRole) {
  await requireUser(userId);
  await userRepo().update(userId, { userRole });
}

// Changes the platform role (platform_admin | platform_user). The caller's permission is checked in the controller.
async function setPlatformRole(userId, platformRole) {
  if (platformRole !== "platform_admin" && platformRole !== "platform_user") {
    const e = new Error("errors.auth.invalid_platform_role"); e.statusCode = 400; e.errorCode = "INVALID_PLATFORM_ROLE"; throw e;
  }
  await requireUser(userId);
  await userRepo().update(userId, { platformRole });
  // Platform admins are the system org's members. A failed promote only logs (ensureSystemOrg or
  // the next promote adds them); a failed demote throws, so the caller sees the withdrawal did not
  // happen. utils/authz ignores the leftover entry either way.
  const promote = platformRole === "platform_admin";
  try {
    await require("./systemOrgService").syncPlatformAdminMembership(userId, promote);
  } catch (err) {
    if (!promote) throw err;
    console.warn("[setPlatformRole] system org sync failed:", err?.message || err);
  }
}

// Fields an org admin may set through the general-purpose user update.
// ALLOWLIST, not a denylist (SEC-01): a denylist here let `platformRole` and `memberships` through,
// so any authenticated user could patch their own record into a platform admin. Privileged fields
// keep their own dedicated entry points (setPlatformRole, changeUserRole, approveUser,
// deactivateUser, orgService.addMembership), each with its own authorization check.
const ADMIN_UPDATABLE_FIELDS = new Set([
  "name", "email", "phoneNumber", "color",
  "userRole", "teamId", "projectIds", "approved",
  "locale", "timezone",
]);

// Never writable through updateUser under any caller. Listed separately from "not in the allowlist"
// so an attempt to set one is reported as a distinct, auditable error rather than a typo.
const PROTECTED_USER_FIELDS = new Set([
  "UserID", "passwordHash", "platformRole", "memberships", "tokenVersion",
  "withdrawn", "withdrawnAt", "disabled", "apiTokens", "googleId", "slackId",
  "emailVerified", "actorType", "createdAt",
]);

async function updateUser(userId, updates) {
  // Validate the field set before the record is even read, so a rejected patch never touches the DB.
  Object.keys(updates || {}).forEach((k) => {
    if (PROTECTED_USER_FIELDS.has(k)) {
      throw createAppError("errors.auth.protected_field", 403, "PROTECTED_FIELD");
    }
    if (!ADMIN_UPDATABLE_FIELDS.has(k)) {
      throw createAppError("errors.auth.unknown_field", 400, "UNKNOWN_FIELD");
    }
  });

  await requireUser(userId);
  const patch = {};
  const remove = [];

  Object.entries(updates || {}).forEach(([k, v]) => {
    patch[k] = v;
  });

  // Keep the search-index attributes in sync on name/email change: SET when present, REMOVE when empty (drops it from the index).
  if ("name" in updates || "email" in updates) {
    const sa = computeSearchAttrs({ name: updates.name, email: updates.email });
    if ("name" in updates) {
      if (sa.searchName) {
        patch.searchName = sa.searchName;
        patch.gsiNameBucket = sa.gsiNameBucket;
      } else {
        remove.push("searchName", "gsiNameBucket");
      }
    }
    if ("email" in updates) {
      if (sa.searchEmailLocal) {
        patch.searchEmailLocal = sa.searchEmailLocal;
      } else {
        remove.push("searchEmailLocal");
      }
    }
  }

  await userRepo().update(userId, patch, { remove });
}

// Admin force-reset. If no password is given, generate a policy-compliant temp
// password and return it (shown once in the UI). An explicit password is still
// validated against the policy. Returns { tempPassword } only when generated.
async function adminResetPassword(userId, newPassword) {
  const user = await requireUser(userId);
  const explicit = newPassword && String(newPassword).trim();
  if (explicit) validatePasswordStrength(newPassword);
  const finalPassword = explicit ? newPassword : generateTempPassword();
  const passwordHash = await bcrypt.hash(finalPassword, SALT_ROUNDS);
  // A forced reset invalidates every existing session (JWT and API tokens) so takeover response actually works.
  // A random temp password forces a change at first login; an admin-specified one does not.
  await userRepo().update(userId, {
    passwordHash,
    tokenVersion: (user.tokenVersion || 0) + 1,
    passwordChangedAt: new Date().toISOString(),
    mustChangePassword: !explicit,
  });
  return { tempPassword: explicit ? null : finalPassword };
}

// Mode 1: the admin sends the user a reset link and the user resets it themselves.
// The admin never sees a plaintext password. Reuses requestPasswordReset's mail and devLink policy, except
// that a missing target is reported as an error, since this path is not guarding against anonymous enumeration.
// When no mail is sent (unconfigured/skipped): non-prod returns the link for the admin to relay; prod hides it (use mode 2 instead).
async function adminSendResetLink(userId) {
  const user = await requireUser(userId);
  if (!user.passwordHash) {
    throw createAppError("errors.auth.not_password_account", 400, "NOT_PASSWORD_ACCOUNT");
  }
  const to = user.email || userId;
  const { link, expiresAt } = await generatePasswordResetLink(userId);
  const result = await emailTemplates.sendTemplated({
    orgId: user.lastActiveOrgId || null,
    key: "member.password_reset",
    to,
    recipientLang: user.locale,
    vars: { resetLink: link, expireMins: RESET_TOKEN_EXPIRE_MINUTES },
  });
  const delivered = !(result.devFallback || result.skipped);
  if (delivered) return { delivered: true, to, expiresAt };
  const allowDevLink = process.env.STAGE !== "prod" && process.env.NODE_ENV !== "production";
  return { delivered: false, to, expiresAt, ...(allowDevLink ? { link } : {}) };
}

let _slackJwks = null;

// Guard for new accounts via OAuth. In login mode auto-creation is forbidden (the user is pointed at an invite link);
// in signup mode the owning org is resolved through the invite/open policy.
async function requireOAuthSignupTarget({ mode, inviteToken, email }) {
  if (mode !== "signup") {
    throw createAppError("errors.auth.account_not_found", 401, "ACCOUNT_NOT_FOUND");
  }
  return resolveSignupTarget({ inviteToken, email });
}

async function slackLogin({ code, redirectUri, mode, inviteToken, ctx }) {
  const clientId = process.env.SLACK_CLIENT_ID;
  const clientSecret = process.env.SLACK_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw createAppError("errors.auth.slack_not_configured", 500, "SLACK_NOT_CONFIGURED");
  }
  if (!code || !redirectUri) {
    throw createAppError("errors.auth.slack_params_required", 400, "SLACK_PARAMS_REQUIRED");
  }

  // 1) exchange code → token (using client_secret on server side)
  const params = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  let tokenJson;
  try {
    const resp = await fetch("https://slack.com/api/openid.connect.token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    tokenJson = await resp.json();
  } catch {
    throw createAppError("errors.auth.slack_network_error", 502, "SLACK_NETWORK_ERROR");
  }
  if (!tokenJson || tokenJson.ok === false || !tokenJson.id_token) {
    throw createAppError("errors.auth.slack_auth_failed", 401, "SLACK_AUTH_FAILED", { reason: tokenJson?.error || "unknown" });
  }

  // 2) verify id_token via JWKS
  let payload;
  try {
    const { jwtVerify, createRemoteJWKSet } = require("jose");
    if (!_slackJwks) {
      _slackJwks = createRemoteJWKSet(new URL("https://slack.com/openid/connect/keys"));
    }
    const result = await jwtVerify(tokenJson.id_token, _slackJwks, {
      issuer: "https://slack.com",
      audience: clientId,
    });
    payload = result.payload;
  } catch {
    throw createAppError("errors.auth.invalid_slack_token", 401, "INVALID_SLACK_TOKEN");
  }

  const email = payload.email;
  if (!email) {
    throw createAppError("errors.auth.slack_no_email", 400, "SLACK_NO_EMAIL");
  }
  const name = payload.name || email;
  const userId = email; // UserID = email (same as Google)
  const slackUserId = payload.sub || null;
  const slackTeamId = payload["https://slack.com/team_id"] || null;

  let user = await findUserById(userId);

  if (!user) {
    // Login mode never auto-creates an unregistered account — signup is by invite link only.
    const joinOrg = await requireOAuthSignupTarget({ mode, inviteToken, email });
    await assertEmailAvailable(email);
    // auto-create new user — approved=false same as googleLogin
    const now = new Date().toISOString();
    user = {
      UserID: userId,
      passwordHash: null,
      name,
      email,
      phoneNumber: null,
      tokenVersion: 0,
      approved: false,
      userRole: "user",
      loginType: "slack",
      connectedProviders: ["slack"],
      slackUserId,
      slackTeamId,
      createdAt: now,
      updatedAt: now,
      // Tracks the invite used — which link, created by whom, was signed up through.
      ...(joinOrg && joinOrg.inviteId ? { invitedVia: joinOrg.inviteId, invitedBy: joinOrg.inviterUserId || null, invitedAt: now } : {}),
      ...computeSearchAttrs({ name, email }),
    };
    await userRepo().create(user);
    const orgService = require("./orgService");
    await orgService.addMembership({
      userId, orgId: joinOrg.orgId, slug: joinOrg.slug,
      orgRole: "member", projectIds: [], teamId: null,
    });
    // multiUse links are not consumed — many people may sign up until they expire.
    if (joinOrg.inviteId && !joinOrg.multiUse) await consumeInvite(joinOrg.inviteId);
    recordSignupAudit({ userId, name, email, joinOrg, method: "slack", ctx });
    notifySignup({ name, email, orgId: joinOrg.orgId, slug: joinOrg.slug })
      .catch((e) => console.warn("[signup] notify failed:", e?.message || e));
  } else {
    // same email → auto-merge, only enrich Slack identifiers
    const enrich = {};
    if (!user.slackUserId && slackUserId) enrich.slackUserId = slackUserId;
    if (!user.slackTeamId && slackTeamId) enrich.slackTeamId = slackTeamId;
    if (Object.keys(enrich).length) {
      await userRepo().update(userId, enrich);
    }
    await ensureProviderLinked(userId, user, "slack");
  }

  // Fail closed: reject unless approved is explicitly true (records missing the field are blocked too).
  if (user.approved !== true) {
    throw createAppError("errors.auth.not_approved", 401, "NOT_APPROVED");
  }

  if (user.withdrawn === true) {
    throw createAppError("errors.auth.withdrawn", 401, "WITHDRAWN");
  }

  return {
    token: signAccessToken(user),
    user: await buildPublicUser(user),
  };
}

/**
 * Desktop shell login: exchanges an authorization code obtained through the system browser
 * (PKCE; the web app bounces the code to the app over `sitk://` — see app/src-tauri/src/tracker/oauth.rs)
 * for an id_token, then hands off to googleLogin. Running the exchange here keeps the client
 * secret off the client. Same OAuth client as the web login, so nothing extra to register.
 */
async function googleCodeLogin({ code, codeVerifier, redirectUri, mode, inviteToken, ctx } = {}) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw createAppError("errors.auth.google_code_not_configured", 500, "GOOGLE_CODE_NOT_CONFIGURED");
  }
  if (!code || !codeVerifier || !redirectUri) {
    throw createAppError("errors.auth.google_params_required", 400, "GOOGLE_PARAMS_REQUIRED");
  }

  const params = new URLSearchParams({
    code,
    code_verifier: codeVerifier,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  let tokenJson;
  try {
    const resp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    tokenJson = await resp.json();
  } catch {
    throw createAppError("errors.auth.google_network_error", 502, "GOOGLE_NETWORK_ERROR");
  }
  if (!tokenJson || !tokenJson.id_token) {
    throw createAppError("errors.auth.google_auth_failed", 401, "GOOGLE_AUTH_FAILED", {
      reason: tokenJson?.error || "unknown",
    });
  }

  return googleLogin(tokenJson.id_token, { mode, inviteToken, ctx });
}

async function googleLogin(idToken, { mode, inviteToken, ctx } = {}) {
  const { OAuth2Client } = require("google-auth-library");
  const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

  let payload;
  try {
    const ticket = await client.verifyIdToken({
      idToken,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    payload = ticket.getPayload();
  } catch {
    throw createAppError("errors.auth.invalid_google_token", 401, "INVALID_GOOGLE_TOKEN");
  }

  const email = payload.email;
  const name = payload.name || email;
  const userId = email; // use email as UserID

  let user = await findUserById(userId);

  if (!user) {
    // Login mode never auto-creates an unregistered account — signup is by invite link only.
    const joinOrg = await requireOAuthSignupTarget({ mode, inviteToken, email });
    await assertEmailAvailable(email);
    // auto-create new user
    const now = new Date().toISOString();
    user = {
      UserID: userId,
      passwordHash: null,
      name,
      email,
      phoneNumber: null,
      tokenVersion: 0,
      approved: false,
      userRole: "user",
      loginType: "google",
      connectedProviders: ["google"],
      createdAt: now,
      updatedAt: now,
      // Tracks the invite used — which link, created by whom, was signed up through.
      ...(joinOrg && joinOrg.inviteId ? { invitedVia: joinOrg.inviteId, invitedBy: joinOrg.inviterUserId || null, invitedAt: now } : {}),
      ...computeSearchAttrs({ name, email }),
    };
    await userRepo().create(user);
    const orgService = require("./orgService");
    await orgService.addMembership({
      userId, orgId: joinOrg.orgId, slug: joinOrg.slug,
      orgRole: "member", projectIds: [], teamId: null,
    });
    // multiUse links are not consumed — many people may sign up until they expire.
    if (joinOrg.inviteId && !joinOrg.multiUse) await consumeInvite(joinOrg.inviteId);
    recordSignupAudit({ userId, name, email, joinOrg, method: "google", ctx });
    notifySignup({ name, email, orgId: joinOrg.orgId, slug: joinOrg.slug })
      .catch((e) => console.warn("[signup] notify failed:", e?.message || e));
  } else {
    await ensureProviderLinked(userId, user, "google");
  }

  // Fail closed: reject unless approved is explicitly true (records missing the field are blocked too).
  if (user.approved !== true) {
    // 401 = avoid being intercepted by CloudFront SPA fallback (403→/index.html). Semantically "account inactive = auth denied".
    throw createAppError("errors.auth.not_approved", 401, "NOT_APPROVED");
  }

  if (user.withdrawn === true) {
    throw createAppError("errors.auth.withdrawn", 401, "WITHDRAWN");
  }

  return {
    token: signAccessToken(user),
    user: await buildPublicUser(user),
  };
}

async function getAllUsers(orgId) {
  // memberships is used for the orgId filter; buildPublicUser decides what reaches the response. System records are excluded by the repo.
  let items = await userRepo().listUsers();
  // With orgId, only members of that org (matching memberships[].orgId). Without it, global (legacy behavior).
  if (orgId) {
    items = items.filter((u) => Array.isArray(u.memberships) && u.memberships.some((m) => m && m.orgId === orgId));
  }
  const pub = await Promise.all(items.map((u) => buildPublicUser(u)));
  if (!orgId) return pub;
  // Merge per-org profile overrides so assignee name/color/avatar follow the active org.
  // Only overwrite when the membership carries a value; otherwise keep the global one.
  return Promise.all(pub.map(async (p, i) => {
    const m = (Array.isArray(items[i].memberships) ? items[i].memberships : []).find((x) => x && x.orgId === orgId);
    if (!m) return p;
    // Per-org withdrawn marker — a member removed from this org drops out of active lists and assignee pickers,
    // but stays in the directory so their name still resolves.
    p.withdrawn = m.withdrawn === true || items[i].withdrawn === true;
    p.allProjects = m.allProjects === true; // org-wide project grant lives on the membership
    if (m.userRole) p.userRole = m.userRole; // per-org rank (master/leader/member)
    if (m.displayName) p.name = m.displayName;
    if (m.color) p.color = m.color;
    if (m.photoKey) {
      p.photoKey = m.photoKey;
      p.photoUrl = await buildAvatarUrl(m.photoKey, null);
    }
    return p;
  }));
}

// Normalized attributes for the search index: name = full lowercase plus a first-character bucket (prefix search); email = lowercase local part before @ (exact).
// Written alongside user create/update so they land in the UserNameIndex / UserEmailLocalIndex GSIs.
function computeSearchAttrs({ name, email }) {
  const out = {};
  const n = String(name || "").trim().toLowerCase();
  if (n) {
    out.searchName = n;
    out.gsiNameBucket = Array.from(n)[0]; // first character by code point (multibyte safe)
  }
  const local = String(email || "").trim().toLowerCase().split("@")[0];
  if (local) out.searchEmailLocal = local;
  return out;
}

// Server-side user search — exact/prefix on name (UserNameIndex) plus exact email local part (UserEmailLocalIndex).
// Candidates come from GSI queries, then the top `limit` (default 10) by most recent activity (lastSeenAt).
// No contains-search and no full Scan. GSI Projection=ALL, so every field buildPublicUser needs is present.
// Deliberately not buildPublicUser. This search is global by design — it is how a master finds an
// existing account in another org to invite — so returning the full profile handed over that
// account's email, phone, platformRole, every org it belongs to, its personal webhook URL and its
// Slack/Chatto configuration, to a master with no relationship to it (SEC-11).
//
// The picker needs four fields. `alreadyMember` is computed here so the caller never has to see the
// membership list to work it out.
function buildSearchResult(user, orgId) {
  const memberships = Array.isArray(user.memberships) ? user.memberships : [];
  return {
    userId: user.UserID,
    name: user.name || null,
    email: user.email || null,
    alreadyMember: !!orgId && memberships.some(m => m && m.orgId === orgId && m.withdrawn !== true),
  };
}

async function searchUsers(query, { limit = 10, orgId = null } = {}) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const byId = new Map();
  const collect = (items) => {
    for (const u of items || []) {
      const id = String(u.UserID || "");
      if (id && !byId.has(id)) byId.set(id, u);
    }
  };

  // Name: begins_with within the first-character bucket partition (exact/prefix). Email local part: exact match.
  const [nameItems, emailItems] = await Promise.all([
    userRepo().searchByName(q, { limit: 100 }),
    userRepo().searchByEmailLocal(q, { limit: 50 }),
  ]);
  collect(nameItems);
  collect(emailItems);

  const candidates = Array.from(byId.values()).filter((u) => {
    const id = String(u.UserID);
    return (
      id !== "__healthcheck__" &&
      !id.startsWith("TOKEN#") &&
      !id.startsWith("IDEMP#") &&
      !id.startsWith("RL#") &&
      !id.startsWith("METER#")
    );
  });
  // Sort by most recent activity (falling back to updatedAt), then take the top `limit`.
  candidates.sort((a, b) =>
    String(b.lastSeenAt || b.updatedAt || "").localeCompare(String(a.lastSeenAt || a.updatedAt || ""))
  );
  return candidates.slice(0, limit).map((u) => buildSearchResult(u, orgId));
}

// ─── Avatar (user profile photo) ───
async function generateAvatarUploadUrl(userId, { fileName, contentType, fileSize }) {
  if (!fileName) throw createAppError("errors.auth.avatar_filename_required", 400, "AVATAR_FILENAME_REQUIRED");
  if (fileSize && fileSize > AVATAR_MAX_SIZE) {
    throw createAppError("errors.auth.avatar_too_large", 400, "AVATAR_TOO_LARGE", { maxMb: AVATAR_MAX_SIZE / 1024 / 1024 });
  }
  await requireUser(userId);
  const id = crypto.randomUUID();
  const safe = String(fileName).replace(/[^\w.\-]/g, "_");
  const photoKey = `upload/avatars/${encodeURIComponent(userId)}/${id}/${safe}`;
  const ct = fileSvc.imageUploadContentType(fileName, contentType, { avatar: true });
  const uploadUrl = await fileSvc.presignPutUrl({ Bucket: AVATAR_BUCKET, Key: photoKey, ContentType: ct });
  return { uploadUrl, photoKey, contentType: ct };
}

// Called when a user attaches an uploaded avatar: the key must be in their own avatar folder (it is
// later presigned for reading and deleted) and the object must really be an image.
async function assertOwnAvatarUpload(userId, photoKey) {
  const prefix = `upload/avatars/${encodeURIComponent(userId)}/`;
  if (typeof photoKey !== "string" || !photoKey.startsWith(prefix) || photoKey.split("/").includes("..")) {
    throw createAppError("errors.file.attachment_key_invalid", 400, "ATTACHMENT_KEY_INVALID");
  }
  await fileSvc.assertStoredImage(photoKey);
}

async function deleteAvatarObject(photoKey) {
  if (!photoKey) return;
  try {
    await s3Client.send(new DeleteObjectCommand({ Bucket: AVATAR_BUCKET, Key: photoKey }));
  } catch {
    /* ignore */
  }
}

async function setMyPhoto(userId, photoKey) {
  if (!photoKey || typeof photoKey !== "string") {
    throw createAppError("errors.auth.photo_key_required", 400, "PHOTO_KEY_REQUIRED");
  }
  const user = await requireUser(userId);
  const prev = user.photoKey || null;
  if (photoKey !== prev) await assertOwnAvatarUpload(userId, photoKey);
  // invalidate cached photoUrl when photoKey changes
  const attributes = await userRepo().update(
    userId,
    { photoKey },
    { remove: ["photoUrl", "photoUrlExpiresAt"], returnValues: "ALL_NEW" }
  );
  if (prev && prev !== photoKey) {
    _invalidateAvatarCache(prev);
    await deleteAvatarObject(prev);
  }
  return await buildPublicUser(attributes);
}

async function deleteMyPhoto(userId) {
  const user = await requireUser(userId);
  const prev = user.photoKey || null;
  const attributes = await userRepo().update(
    userId,
    {},
    { remove: ["photoKey", "photoUrl", "photoUrlExpiresAt"], returnValues: "ALL_NEW" }
  );
  if (prev) {
    _invalidateAvatarCache(prev);
    await deleteAvatarObject(prev);
  }
  return await buildPublicUser(attributes);
}

// ─── API Tokens ───
const TOKEN_PREFIX = "itk_";
const TOKEN_RECORD_PK = "TOKEN#";

function sha256(str) {
  return crypto.createHash("sha256").update(str).digest("hex");
}

function parseApiToken(raw) {
  if (!raw || !raw.startsWith(TOKEN_PREFIX)) return null;
  const body = raw.slice(TOKEN_PREFIX.length);
  const sep = body.indexOf("_");
  if (sep <= 0) return null;
  const tokenId = body.slice(0, sep);
  const secret = body.slice(sep + 1);
  if (!tokenId || !secret) return null;
  return { tokenId, secret };
}

function buildTokenRecordKey(tokenId) {
  return `${TOKEN_RECORD_PK}${tokenId}`;
}

function buildPublicApiToken(record) {
  return {
    id: record.tokenId,
    name: record.name || "",
    prefix: record.displayPrefix || "",
    scopes: record.scopes || DEFAULT_SCOPES,
    createdAt: record.createdAt || null,
    expiresAt: record.expiresAt || null,
    lastUsedAt: record.lastUsedAt || null,
    // Provenance, so the token screen can say which app holds this credential. null for tokens the
    // user created themselves.
    clientId: record.clientId || null,
    clientName: record.clientName || null,
    grantType: record.grantType || null,
    consentedAt: record.consentedAt || null,
    // The relay app's connection token (IST-62). The token screen warns before revoking it: the app
    // gets a new one while the computer stays connected, so revoking is not how access ends.
    relayDeviceId: record.relayDeviceId || null,
  };
}

// The catalogue lives in config/scopes so the OAuth client registry can validate against it without
// depending on this service; re-exported below for the existing callers.
const { ALL_SCOPES, DEFAULT_SCOPES } = require("../config/scopes");

// meta (optional) records where the token came from when it was minted by an OAuth grant rather
// than by its owner in the token screen: which client, which grant type, when consent was given.
// Without it a device-flow token is indistinguishable from a hand-made one and cannot be judged.
async function createApiToken(userId, { name, expiresAt, scopes, meta, extra }) {
  const user = await requireUser(userId);
  const tokenId = crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(24).toString("hex");
  const rawToken = `${TOKEN_PREFIX}${tokenId}_${secret}`;
  const displayPrefix = rawToken.slice(0, TOKEN_PREFIX.length + 8);
  const nowStr = new Date().toISOString();

  // Validate before building values, so a bad expiresAt yields 400 rather than 500.
  if (expiresAt && expiresAt !== "never" && Number.isNaN(new Date(expiresAt).getTime())) {
    throw createAppError("errors.auth.invalid_expires_at", 400, "INVALID_EXPIRES_AT");
  }
  const expires = (expiresAt && expiresAt !== "never") ? new Date(expiresAt).toISOString() : null;

  const finalScopes = Array.isArray(scopes) && scopes.length
    ? scopes.filter(s => ALL_SCOPES.includes(s))
    : DEFAULT_SCOPES;

  const record = {
    UserID: buildTokenRecordKey(tokenId),
    tokenId,
    userId,
    name: name || "",
    displayPrefix,
    hash: sha256(secret),
    scopes: finalScopes,
    createdAt: nowStr,
    expiresAt: expires,
    lastUsedAt: null,
    // Snapshot of the user's tokenVersion at issue time. When a password change or logout-all bumps it,
    // verifyApiToken rejects this token on mismatch, so session invalidation covers API tokens too.
    tokenVersion: user.tokenVersion || 0,
  };

  // Fields the caller needs stored on the record itself rather than derived. Both backends keep
  // unknown token keys verbatim (dynamo attributes, postgres `data` jsonb), so this stays generic.
  if (extra && typeof extra === "object") Object.assign(record, extra);

  if (meta && typeof meta === "object") {
    record.clientId = meta.clientId || null;
    record.clientName = meta.clientName || null;
    record.grantType = meta.grantType || null;
    record.consentedAt = meta.consentedAt || null;
  }

  await userRepo().createToken(record);

  return {
    token: rawToken,
    info: buildPublicApiToken(record),
  };
}

// The credential one agent job runs under (docs/design-personal-triggers.md §2).
//
// Identity has to live in the token rather than in a header: the MCP hop (/api/mcp → apiClient)
// re-sends only the Bearer token, so a header saying "this is a trigger job" is gone by the time
// the write lands — and a rule that ignores a missing header would let a stripped request pass as
// a person and walk straight past the bypassPermissions restriction.
//
// Not created through createApiToken's `meta`, because these fields are not provenance: they are
// read on every request to decide whether the token is still live at all.
async function createAgentJobToken(userId, { jobId, orgId, scopes, expiresAt }) {
  if (!jobId || !orgId) throw createAppError("errors.auth.invalid_api_token", 400, "INVALID_API_TOKEN");
  return createApiToken(userId, {
    name: `agent job ${jobId}`,
    expiresAt,
    scopes,
    extra: { agentJobId: jobId, agentJobOrgId: orgId },
  });
}

// Server-side revocation — the job is over, or its lease expired, and nobody is around to ask the
// owner. Unlike deleteApiToken this takes no owner argument, because the caller is the server.
async function revokeApiTokenById(tokenId) {
  if (!tokenId) return;
  try {
    await userRepo().deleteToken(tokenId);
  } catch (err) {
    // A token that outlives its job is refused by the job-state check in authMiddleware anyway,
    // so a failed delete degrades to "cleaned up late" rather than "still usable".
    console.error("agent job token 폐기 실패(무시):", err?.message || err);
  }
}

async function listApiTokens(userId) {
  const records = await userRepo().listTokensByUser(userId);
  // Newest first — neither backend returns a stable order, so a new token could land anywhere.
  return records
    .map(buildPublicApiToken)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

// Deletes the given tokens of this user in one call. Ownership comes from listing the caller's own
// tokens, so an id belonging to someone else (or already gone) is skipped rather than deleted.
// Returns the ids actually deleted, for the audit entries.
async function deleteApiTokens(userId, tokenIds) {
  const wanted = new Set(tokenIds);
  const records = await userRepo().listTokensByUser(userId);
  const mine = records.filter(r => wanted.has(r.tokenId));
  for (const r of mine) await userRepo().deleteToken(r.tokenId);
  return mine.map(r => r.tokenId);
}

// Changes an existing token's scopes in place — the token string itself does not change, so a
// narrowed token keeps working with less reach instead of forcing a revoke-and-reissue.
//
// A token minted through an OAuth grant may only be narrowed. Its scopes are the record of what the
// user was shown and agreed to on the consent screen; adding to them afterwards would hand the app
// reach it never asked for and the user never approved. Removing is partial revocation, which is
// always the user's to do.
async function updateApiTokenScopes(userId, tokenId, scopes) {
  const record = await userRepo().getToken(tokenId);
  if (!record) throw createAppError("errors.auth.token_not_found", 404, "TOKEN_NOT_FOUND");
  if (record.userId !== userId) throw createAppError("errors.auth.token_forbidden", 403, "TOKEN_FORBIDDEN");

  const requested = Array.isArray(scopes) ? [...new Set(scopes.map(s => String(s || "").trim()).filter(Boolean))] : [];
  if (!requested.length) throw createAppError("errors.auth.token_scope_required", 400, "TOKEN_SCOPE_REQUIRED");
  const unknown = requested.filter(s => !ALL_SCOPES.includes(s));
  if (unknown.length) throw createAppError("errors.auth.token_scope_unknown", 400, "TOKEN_SCOPE_UNKNOWN", { scopes: unknown.join(", ") });

  if (record.grantType) {
    const granted = record.scopes || [];
    const added = requested.filter(s => !granted.includes(s));
    if (added.length) {
      throw createAppError("errors.auth.token_scope_consent_bound", 400, "TOKEN_SCOPE_CONSENT_BOUND", { scopes: added.join(", ") });
    }
  }

  const updated = await userRepo().updateTokenScopes(tokenId, requested);
  return buildPublicApiToken(updated || { ...record, scopes: requested });
}

async function deleteApiToken(userId, tokenId) {
  const record = await userRepo().getToken(tokenId);
  if (!record) throw createAppError("errors.auth.token_not_found", 404, "TOKEN_NOT_FOUND");
  if (record.userId !== userId) throw createAppError("errors.auth.token_forbidden", 403, "TOKEN_FORBIDDEN");
  await userRepo().deleteToken(tokenId);
}

async function verifyApiToken(rawToken) {
  const parsed = parseApiToken(rawToken);
  if (!parsed) return null;
  const record = await userRepo().getToken(parsed.tokenId);
  if (!record) return null;
  if (record.hash !== sha256(parsed.secret)) return null;
  if (record.expiresAt && new Date(record.expiresAt).getTime() < Date.now()) return null;
  const user = await findUserById(record.userId);
  if (!user) return null;
  if (user.approved !== true) return null;
  if (user.disabled === true) return null;
  if (user.withdrawn === true) return null;
  // Sessions invalidated by a password change or logout-all reject API tokens as well.
  // Legacy tokens without a tokenVersion count as 0 — still valid while the user is at 0, discarded once it changes.
  if ((record.tokenVersion || 0) !== (user.tokenVersion || 0)) return null;

  // ignore failure when updating lastUsedAt
  userRepo().touchTokenLastUsed(parsed.tokenId).catch(() => {});

  return { user, tokenRecord: record };
}

// ─── Agents (bot users) ───
const AGENT_PREFIX = "agent_";

async function createAgent({ name, ownerUserId, vendor, model, projectIds, allProjects, orgId, scopes, expiresAt }) {
  const trimmed = name && String(name).trim();
  if (!trimmed) throw createAppError("errors.auth.agent_name_required", 400, "AGENT_NAME_REQUIRED");

  // An agent always belongs to the active org of its creator (the token owner). Org-less agents are
  // rejected by every org-scoped API (softOrgContext/requireMembership), so they are never created.
  const orgService = require("./orgService");
  if (!orgId) throw createAppError("errors.auth.no_active_org", 400, "NO_ACTIVE_ORG");
  const org = await orgService.getOrgById(orgId);
  if (!org) throw createAppError("errors.auth.org_not_found", 400, "ORG_NOT_FOUND");
  if (orgService.isSystemOrg(org)) throw createAppError("errors.org.system_org", 403, "SYSTEM_ORG");

  if (ownerUserId) {
    const owner = await findUserById(ownerUserId);
    if (!owner) throw createAppError("errors.auth.agent_owner_not_found", 400, "AGENT_OWNER_NOT_FOUND");
  }

  // A picked list is a snapshot — projects created later would silently be out of reach — so
  // "every project" is a flag rather than an expanded list, and the two are exclusive.
  const grantAll = allProjects === true;
  const cleanProjectIds = !grantAll && Array.isArray(projectIds)
    ? [...new Set(projectIds.filter(p => typeof p === "string" && p.length))]
    : [];

  const agentId = AGENT_PREFIX + crypto.randomBytes(6).toString("hex");
  const now = new Date().toISOString();
  const userItem = {
    UserID: agentId,
    name: trimmed,
    actorType: "agent",
    agentMeta: {
      // No default vendor: the management screen no longer asks for one, and stamping every
      // agent "claude" would put a vendor on its card that nobody chose and that may be wrong.
      vendor: vendor || null,
      model: model || null,
      ownerUserId: ownerUserId || null,
    },
    approved: true,
    disabled: false,
    userRole: "agent",
    projectIds: cleanProjectIds,
    tokenVersion: 0,
    lastActiveOrgId: orgId,
    createdAt: now,
    updatedAt: now,
  };
  await userRepo().create(userItem, { ifNotExists: true });

  // Grants membership in the creator's active org. The membership userRole is also 'agent' so the
  // per-org override in getAllUsers (m.userRole) does not label the agent as a plain member.
  const membership = await orgService.addMembership({
    userId: agentId, orgId, slug: org.slug,
    orgRole: "member", userRole: "agent",
    projectIds: cleanProjectIds, allProjects: grantAll, teamId: null,
  });
  userItem.memberships = [membership];

  // issue one default token. raw token exposed only in the response; further tokens are issued
  // through createAgentToken, since an agent has no password and can never log in to mint its own.
  const tokenRes = await createApiToken(agentId, { name: `${trimmed} 기본 토큰`, expiresAt: expiresAt === undefined ? null : expiresAt, scopes });

  return {
    agent: await buildPublicUser(userItem),
    token: tokenRes.token,
    tokenInfo: tokenRes.info,
  };
}

async function listAgents(orgId) {
  let items = await userRepo().listAgents();
  // Org scope: keeps agents from other orgs out of the list. Without orgId the query is global (legacy).
  // Archived memberships do not count — an agent removed from this org is not this org's agent
  // any more, and listing it here is what put it back within reach of token management (SEC-03).
  if (orgId) {
    items = items.filter((u) => !!findActiveMembership(u, orgId));
  }
  // One tally for every owner, not one query per agent — see countTokensByOwner.
  const counts = await userRepo().countTokensByOwner();
  return Promise.all(items.map(async (u) => {
    const pub = await buildPublicUser(u);
    pub.tokenCount = counts[u.UserID] || 0;
    if (orgId) {
      const m = findActiveMembership(u, orgId);
      if (m) pub.allProjects = m.allProjects === true;
    }
    return pub;
  }));
}

// Every agent-scoped operation answers the same two questions first: is this actually an agent,
// and does it belong to the org the caller is acting in. Without the second check a master of one
// org could mint a token for another org's agent.
async function requireOrgAgent(agentUserId, orgId) {
  const user = await requireUser(agentUserId);
  if (user.actorType !== "agent") {
    throw createAppError("errors.auth.not_an_agent", 400, "NOT_AN_AGENT");
  }
  if (orgId) {
    // Active membership only. Comparing orgId alone let a master of org A list, mint and revoke
    // tokens for an agent that had been removed from A but still belonged to B — those tokens then
    // carry B's access. Cross-org credential theft, not merely stale bookkeeping (SEC-03).
    if (!findActiveMembership(user, orgId)) {
      throw createAppError("errors.auth.not_org_agent", 403, "NO_MEMBERSHIP");
    }
  }
  return user;
}

async function disableAgent(agentUserId, orgId) {
  const user = await requireOrgAgent(agentUserId, orgId);
  const nextTokenVersion = (user.tokenVersion || 0) + 1;
  await userRepo().update(agentUserId, { disabled: true, tokenVersion: nextTokenVersion });
}

// ── Agent tokens ───────────────────────────────────────────────────────────
// An agent authenticates with an itk_ token and nothing else, so the one issued at creation used
// to be the only one it would ever have: lose it and the agent had to be recreated. These three
// let a master hold several — one per service, revoked one at a time.

async function listAgentTokens(agentUserId, orgId) {
  await requireOrgAgent(agentUserId, orgId);
  return listApiTokens(agentUserId);
}

async function createAgentToken(agentUserId, orgId, { name, expiresAt, scopes }) {
  await requireOrgAgent(agentUserId, orgId);
  return createApiToken(agentUserId, { name, expiresAt, scopes });
}

async function deleteAgentToken(agentUserId, orgId, tokenId) {
  await requireOrgAgent(agentUserId, orgId);
  return deleteApiToken(agentUserId, tokenId);
}

module.exports = {
  createArchivedAccount,
  findUserById,
  signup,
  adminCreateUser,
  login,
  googleLogin,
  googleCodeLogin,
  slackLogin,
  isFirstUserSignup,
  getSignupPolicy,
  describeInvite,
  resolveSignupTarget,
  consumeInvite,
  findUserByEmail,
  adminResetPassword,
  adminSendResetLink,
  getMyProfile,
  updateMyProfile,
  changeMyPassword,
  requestPasswordReset,
  resetPassword,
  sendOrgInvite,
  createInviteLink,
  generatePasswordResetLink,
  logoutCurrentToken,
  logoutAllDevices,
  deleteMyAccount,
  checkDynamoDbConnection,
  approveUser,
  deactivateUser,
  setUserWithdrawn,
  changeUserRole,
  setPlatformRole,
  updateUser,
  getAllUsers,
  getUserChattoConfig,
  searchUsers,
  deleteUser,
  createApiToken,
  createAgentJobToken,
  revokeApiTokenById,
  listApiTokens,
  updateApiTokenScopes,
  deleteApiToken,
  deleteApiTokens,
  verifyApiToken,
  generateAvatarUploadUrl,
  assertOwnAvatarUpload,
  buildAvatarUrl,
  setMyPhoto,
  deleteMyPhoto,
  createAgent,
  listAgents,
  disableAgent,
  listAgentTokens,
  createAgentToken,
  deleteAgentToken,
  ALL_SCOPES,
  DEFAULT_SCOPES,
  TOKEN_PREFIX,
  AGENT_PREFIX,
  signAccessToken,
  bumpAllTokenVersions,
};
