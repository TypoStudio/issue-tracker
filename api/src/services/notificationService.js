// notificationService — org-scoped user notifications, with a legacy global fallback.
// Database access is delegated to getRepos().notificationRepo.
// Orchestration — sending email and fanning out across orgs — stays here.
//
// PK patterns (internal to the repo):
//   org-scoped: PK=ORG#<orgId>#NOTIFY#<recipientUserId>, SK=NOTI#<ts>#<id>
//   legacy global: PK=NOTIFY#<recipientUserId>,           SK=NOTI#<ts>#<id>
//
// A user who belongs to several orgs keeps a separate notification stream per org.
// With an orgId the org-scoped path is used; without one — single-tenant, or resolution failed — the legacy global path is.
// `getNotificationsAcrossOrgs` fans out across every active org.

const crypto = require("crypto");
const { getRepos } = require("../repositories");

const FRONT_URL = process.env.FRONT_URL || "http://localhost:5173";

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

// Escapes user input such as comment text before it enters the HTML mail body. Line breaks survive through pre-wrap.
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Front-end link prefix for an org: the org-scoped path when the org has a slug, the global path
// otherwise. One copy of the rule — anything else that builds a link into the app (the CRM
// escalation body, for instance) goes through here rather than reimplementing it.
async function frontLinkPrefix(orgId) {
  let slug = "";
  try {
    const org = await require("./orgService").getOrgById(orgId);
    if (org && org.slug) slug = org.slug;
  } catch { /* enriches the link — on failure use the global path */ }
  const base = FRONT_URL.replace(/\/+$/, "");
  return { base, prefix: `${base}/${slug ? encodeURIComponent(slug) + "/" : ""}` };
}

// Absolute link to an issue by code, for mail bodies and stored text.
async function issueLinkFor(orgId, issueCode) {
  const { base, prefix } = await frontLinkPrefix(orgId);
  return issueCode ? `${prefix}issue/${encodeURIComponent(issueCode)}` : base;
}

// Maps an in-app notification type to an issue mail template key. Types with no mapping send no mail and stay in-app only.
// updated covers issue edits in general, status changes included — the status, field and participant events from updateIssue.
const ISSUE_EMAIL_TEMPLATE = {
  assigned: "issue.assigned",
  mentioned: "issue.mentioned",
  commented: "issue.commented",
  updated: "issue.updated",
  doc_commented: "doc.commented",
  doc_mentioned: "doc.mentioned",
};

// A document notification is still a comment or a mention as far as the recipient's per-event
// switches go — those only carry the four base events (authService.NOTIFY_EVENT_TYPES), and the
// personal cards resolve them the same way.
const NOTIFY_EVENT_OF = { doc_commented: "commented", doc_mentioned: "mentioned" };

// Sends the issue mail at the same moment as the in-app notification, to opted-in recipients only. Best-effort.
// Gates: (1) a mapped template exists, (2) the recipient is not the sender, (3) the recipient has emailNotify === true,
// (4) the recipient has an email address, (5) the template is enabled. Failing any one of these skips it silently.
async function maybeSendIssueEmail(orgId, item) {
  try {
    const key = ISSUE_EMAIL_TEMPLATE[item.type];
    if (!key) return;
    if (item.senderId && item.senderId === item.recipientId) return;

    const authService = require("./authService");
    const recipient = await authService.findUserById(item.recipientId);
    if (!recipient || !recipient.email || recipient.emailNotify !== true) return;
    const eventType = NOTIFY_EVENT_OF[item.type] || item.type;
    if (Array.isArray(recipient.notifyEvents) && !recipient.notifyEvents.includes(eventType)) return;

    // Link — the org-scoped path when an org slug is available, the global path otherwise. Document
    // notifications carry a docCode instead of an issueCode and open under /docs.
    const { base, prefix } = await frontLinkPrefix(orgId);
    const issueLink = item.issueCode ? `${prefix}issue/${encodeURIComponent(item.issueCode)}` : base;
    const docLink = item.docCode ? `${prefix}docs/${encodeURIComponent(item.docCode)}` : base;

    // The issue title for the body; when the notification payload lacks it the issue is re-read (best-effort).
    let issueTitle = item.issueTitle || "";
    if (!issueTitle && item.projectId && item.issueId) {
      try {
        const issue = await require("./issueManagerService").getIssue(item.projectId, item.issueId);
        if (issue && issue.title) issueTitle = issue.title;
      } catch { /* leave the title empty if it can't be enriched */ }
    }

    // Change details and comment text: the plain-text part uses the raw value ({{detail}}), the HTML part an escaped box ({{detailBlock}}).
    // With no detail the box is emptied so no blank frame shows — for instance when an assignee is set at issue creation.
    const detailRaw = item.detail || "";
    const detailBlock = detailRaw
      ? `<div style="white-space:pre-wrap;background:#f6f8fa;border:1px solid #e5e7eb;border-radius:6px;padding:10px 12px;margin:8px 0;color:#374151;">${escapeHtml(detailRaw)}</div>`
      : "";
    const auditService = require("./auditService");
    try {
      // Successful sends are not audited — notification mail is voluminous per issue and would drown the activity record.
      // Only failures are logged, for diagnosis.
      await require("./emailTemplateService").sendTemplated({
        orgId, key, to: recipient.email, recipientLang: recipient.locale,
        vars: {
          actorName: item.senderName || "",
          issueCode: item.issueCode || "",
          issueTitle,
          message: item.message || "",
          detail: detailRaw,
          detailBlock,
          issueLink,
          docCode: item.docCode || "",
          docTitle: item.docTitle || "",
          docLink,
        },
      });
    } catch (sendErr) {
      auditService.recordAudit(item.recipientId, {
        eventType: "issueEmail.failed",
        orgId,
        actorUserId: item.senderId || null,
        actorName: item.senderName || null,
        meta: { to: recipient.email, template: key, issueCode: item.issueCode || null, error: sendErr?.message || String(sendErr) },
      });
      throw sendErr;
    }
  } catch (e) {
    console.warn("[notify] issue email failed:", e?.message || e);
  }
}

// Org-scoped creation under PK=ORG#<orgId>#NOTIFY#<userId>. The issue mail is asynchronous and best-effort.
async function createOrgScoped(orgId, { recipientId, type, message, detail, issueId, projectId, issueCode, docCode, docTitle, senderId, senderName }) {
  if (!recipientId || !type) return null;
  const ts = nowIso();
  const id = uuid();
  const notiData = {
    id,
    orgId,
    recipientId,
    type,
    message: message || "",
    detail: detail || "",
    issueId: issueId || null,
    projectId: projectId || null,
    issueCode: issueCode || null,
    docCode: docCode || null, // doc notifications navigate by doc code (no issueCode)
    docTitle: docTitle || null, // shown in the doc mail body, as issueTitle is for issues
    senderId: senderId || null,
    senderName: senderName || null,
    read: false,
    createdAt: ts,
  };
  const result = await getRepos().notificationRepo.create(orgId, recipientId, notiData);
  // The issue mail is asynchronous and best-effort, so it never blocks notification creation or the issue flow.
  maybeSendIssueEmail(orgId, notiData);
  return result;
}

// Legacy global creation under PK=NOTIFY#<userId>, used as the fallback when no orgId can be resolved.
async function createLegacy({ recipientId, type, message, issueId, projectId, issueCode, senderId, senderName }) {
  const id = uuid();
  const ts = nowIso();
  const notiData = {
    id,
    type,
    message: message || "",
    issueId: issueId || "",
    projectId: projectId || "",
    issueCode: issueCode || "",
    senderId: senderId || "",
    senderName: senderName || "",
    read: false,
    createdAt: ts,
  };
  return getRepos().notificationRepo.createLegacy(recipientId, notiData);
}

// ─── Create notification ───
// Resolves the org from projectId to route org-scoped, falling back to legacy global when that fails.
async function createNotification(payload) {
  const { projectId } = payload;
  if (projectId) {
    try {
      const orgId = await require("./issueManagerService").getProjectOrgId(projectId);
      if (orgId) return createOrgScoped(orgId, payload);
    } catch (e) { /* fall through to legacy global */ }
  }
  return createLegacy(payload);
}

// Sends an in-app notification to every org manager (owner or master), for org-level events such as a member
// joining or leaving that carry no project context. createNotification resolves the org from a projectId,
// so this uses the org-scoped path directly. Best-effort — it never blocks the caller.
// messageKey and vars are rendered per recipient locale, following the same rule as issue notifications.
async function notifyOrgManagers(orgId, { type, messageKey, vars, detail, senderId, senderName, excludeUserId } = {}) {
  if (!orgId || !type || !messageKey) return;
  try {
    const { t } = require("../i18n");
    const orgService = require("./orgService");
    let managers = await orgService.getOrgManagers(orgId);
    // An org nobody manages yet (a platform_admin created it with no members) is run by the
    // platform_admins standing in as its master, so the notice goes to them.
    if (!managers.length && await orgService.isOrgMasterless(orgId)) managers = await orgService.getPlatformAdmins();
    await Promise.all(
      managers
        .filter((m) => m.userId !== excludeUserId)
        .map((m) =>
          createOrgScoped(orgId, {
            recipientId: m.userId,
            type,
            message: t(messageKey, m.locale, vars || {}),
            detail,
            senderId,
            senderName,
          }).catch((e) => console.warn("[notify] org manager noti failed:", e?.message || e))
        )
    );
  } catch (e) {
    console.warn("[notify] org manager lookup failed:", e?.message || e);
  }
}

// ─── List my notifications (newest first) ───
async function getNotifications(orgId, userId, limit = 50) {
  if (orgId) return getRepos().notificationRepo.list(orgId, userId, limit);
  return getRepos().notificationRepo.listLegacy(userId, limit);
}

// ─── Unread notification count ───
async function getUnreadCount(orgId, userId) {
  if (orgId) return getRepos().notificationRepo.getUnreadCount(orgId, userId);
  return getRepos().notificationRepo.getUnreadCountLegacy(userId);
}

// ─── Mark single notification as read ───
async function markAsRead(orgId, userId, idOrSortKey) {
  if (orgId) {
    // The frontend sends noti.id (a uuid), which is passed straight to markRead.
    // A full SK (NOTI#<ts>#<uuid>) is also accepted; the uuid is extracted for compatibility.
    let notificationId = idOrSortKey;
    if (typeof idOrSortKey === "string" && idOrSortKey.startsWith("NOTI#")) {
      // SK format: NOTI#<ts>#<uuid>, where the third segment is the uuid.
      notificationId = idOrSortKey.split("#").slice(2).join("#");
    }
    return getRepos().notificationRepo.markRead(orgId, userId, notificationId);
  }
  return getRepos().notificationRepo.markReadLegacy(userId, idOrSortKey);
}

// ─── Mark all notifications as read ───
async function markAllAsRead(orgId, userId) {
  if (orgId) return getRepos().notificationRepo.markAllRead(orgId, userId);
  const repo = getRepos().notificationRepo;
  const all = await repo.listLegacy(userId, 200);
  const unreadCount = all.filter((n) => !n.read).length;
  await repo.markAllReadLegacy(userId);
  return { updated: unreadCount };
}

// Gathers every notification for a user who belongs to several orgs.
// Used by cross-org surfaces such as the notification belt at the top of the screen.
async function getNotificationsAcrossOrgs(orgIds, userId, limit = 50) {
  const lists = await Promise.all(
    orgIds.map((orgId) => getRepos().notificationRepo.list(orgId, userId, limit).catch(() => []))
  );
  const merged = lists.flat();
  merged.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return merged.slice(0, limit);
}

module.exports = {
  createNotification,
  issueLinkFor,
  // Org-scoped direct path for callers that already know the orgId (e.g. docs —
  // docs have no projectId to derive the org from).
  createOrgNotification: createOrgScoped,
  notifyOrgManagers,
  getNotifications,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  getNotificationsAcrossOrgs,
};
