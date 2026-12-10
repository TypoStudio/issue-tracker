// User audit log — records non-issue activity: login, profile changes, token issuance etc.
//
// Storage access is delegated to auditRepo (dynamo or postgres per DB_BACKEND). Only orchestration —
// building the payload and extracting the request context — stays here. The dynamo implementation keeps its
// original keys: PK=`USER#<userId>`, SK=`AUDIT#<isoTs>#<eventId>` in the shared activity table.

const { randomUUID } = require("crypto");
const { getRepos } = require("../repositories");

const auditRepo = () => getRepos().auditRepo;
const userRepo = () => getRepos().userRepo;

function nowIso() { return new Date().toISOString(); }

/**
 * Extract auditing context from an Express request (best-effort).
 * - ip: prefers req.ip, which honours the trusted-proxy setting and resists spoofing, falling back to XFF or the socket
 * - userAgent: the User-Agent header
 */
function extractCtxFromReq(req) {
  if (!req) return { ip: null, userAgent: null };
  // app.set("trust proxy") is configured, so req.ip is the real IP as judged by the trusted proxies and is preferred.
  // Previously the first XFF entry was used, which a client could forge, allowing audit-log IP spoofing.
  const xfwd = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return {
    ip: req.ip || xfwd || req.connection?.remoteAddress || null,
    userAgent: req.headers?.["user-agent"] || null,
  };
}

// Shared helper that pulls the actor, org and context out of an Express request and records an audit event. Fire-and-forget.
// opts: { meta, targetUserId, before, after, orgId }
//  - Without an explicit orgId it uses req.activeOrgId, then the X-Org-Id header. An explicit value wins — for instance the new orgId at org creation.
//  - Without a targetUserId the event is recorded on the actor's own history (USER#actor).
function recordFromReq(req, eventType, opts = {}) {
  const user = (req && req.currentUser) || {};
  const actorId = user.userId || user.UserID || (req && req.user && req.user.sub);
  const subjectId = opts.targetUserId || actorId;
  if (!subjectId) return Promise.resolve();
  const ctx = extractCtxFromReq(req);
  const orgId = opts.orgId !== undefined
    ? opts.orgId
    : ((req && (req.activeOrgId || req.headers["x-org-id"])) || null);
  const write = recordAudit(subjectId, {
    eventType,
    actorUserId: actorId,
    actorName: user.name || (req && req.user && req.user.name) || null,
    orgId,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    meta: opts.meta || null,
    before: opts.before || null,
    after: opts.after || null,
  });
  // `strict` is for records the action may not proceed without: the caller sees the failure.
  return opts.strict ? write : write.catch(() => { /* ignore audit failures */ });
}

/**
 * Records one audit event against a userId. Fire-and-forget, so a failure never affects the caller.
 *
 * @param {string} userId
 * @param {object} args
 * @param {string} args.eventType  e.g. "user.login", "user.profile_update"
 * @param {string} [args.actorUserId] the actor, usually their own userId
 * @param {string} [args.actorName]
 * @param {string} [args.ip]
 * @param {string} [args.userAgent]
 * @param {object} [args.before]   the value before the change (optional)
 * @param {object} [args.after]    the value after the change (optional)
 * @param {object} [args.meta]     any additional metadata
 */
async function recordAudit(userId, args = {}) {
  if (!userId) return;
  const eventId = randomUUID();
  const ts = nowIso();
  const entry = {
    eventId,
    userId,
    eventType: args.eventType || "user.unknown",
    // The org the event happened in. Global or account-level events with no org context, such as login, are null.
    orgId: args.orgId || null,
    actor: {
      userId: args.actorUserId || userId,
      name: args.actorName || null,
      type: "human",
    },
    ip: args.ip || null,
    userAgent: args.userAgent || null,
    before: args.before || null,
    after: args.after || null,
    meta: args.meta || null,
    createdAt: ts,
  };
  try {
    await auditRepo().record(entry);
  } catch (err) {
    console.error("recordAudit 실패(무시):", err?.message || err);
  }
  // persist lastSeenAt on the user record — for "last activity" display in user management UI.
  // For a nonexistent user — say the input to user.login_failed — the update is rejected with 404. That is correct
  // behavior and is swallowed. This update used to be an upsert, which created phantom accounts and led to an authentication bypass.
  userRepo()
    .update(userId, { lastSeenAt: ts, lastSeenEventType: args.eventType || null })
    .catch(err => {
      if (err?.errorCode === "USER_NOT_FOUND") return;
      console.error("lastSeenAt 영속화 실패(무시):", err?.message || err);
    });
}

/**
 * Paginates the audit log across every user, newest first.
 * Org isolation (orgId and allowedUserIds) plus sorting and paging are handled by auditRepo.listAll.
 */
async function listAllAudit({ limit = 100, cursor, allowedUserIds, orgId } = {}) {
  return auditRepo().listAll({ limit, cursor, allowedUserIds, orgId });
}

/**
 * Reads one user's audit history, newest first.
 * @param {string} userId
 * @param {object} [opts]
 * @param {number} [opts.limit=50]
 * @param {string} [opts.cursor]  an opaque page token whose format depends on the backend
 */
async function listAuditByUser(userId, { limit = 50, cursor } = {}) {
  return auditRepo().listByUser(userId, { limit, cursor });
}

module.exports = { recordAudit, recordFromReq, listAuditByUser, listAllAudit, extractCtxFromReq };
