// IST-11 — escalating a CRM support ticket into a development issue, and feeding the completion back.
//
// Privacy (docs/crm-improvement-dev-plan.md §3, CLAUDE.md "개인정보"): the contact's name, phone and
// email never reach the development issue — not in the body, not in a field. The customer is
// identified by the account name and the ticket code alone. The ticket's own free text is a
// different matter: phone agents routinely type "홍길동 님(010-…)" into it, and the development
// project has a different audience, so it is copied only when the caller ticks includeDescription.
//
// The development issue is created through the ordinary createIssue service path, so code
// numbering, the activity log and the issue.created trigger behave as for any other issue, and the
// ticket is moved through updateIssue for the same reason.

const { t } = require("../i18n");
const linkSvc = require("./issueLinkService");
const notiSvc = require("./notificationService");
const authSvc = require("./authService");
// Held as a module rather than destructured so the personal-card fan-out is observable in tests.
const chatSvc = require("./googleChatService");

// Lazy require: issueManagerService requires this module back (the done-transition hook).
const issueSvc = () => require("./issueManagerService");

// The status the ticket lands in once it has been handed to development. Seeded by crmDefaults;
// an org that removed it simply keeps the ticket where it was.
const TRANSFERRED_STATUS = "crm_transferred";

// The ticket waits on the development issue, so the development issue "blocks" the ticket. That is
// also what makes the existing blocked/unblocked machinery see the pair.
const ESCALATION_RELATION = "blocks";

// Same cap the client enforces, applied server-side so an API caller cannot store a longer one.
const MAX_TITLE = 200;

function httpError(key, statusCode, errorCode, locale) {
  const e = new Error(t(key, locale));
  e.statusCode = statusCode;
  if (errorCode) e.errorCode = errorCode;
  return e;
}

// Taxonomy label in the requested language ({ ko, en } or a plain string).
function labelOf(node, lang) {
  if (!node) return "";
  const l = node.label;
  if (!l) return node.key || "";
  return typeof l === "string" ? l : (l[lang] || l.ko || l.en || node.key || "");
}

// Depth-first lookup of an item key inside one taxonomy tree.
function findTaxItem(taxonomy, itemKey) {
  if (!taxonomy || !itemKey) return null;
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (n.key === itemKey) return n;
      const hit = walk(n.children);
      if (hit) return hit;
    }
    return null;
  };
  return walk(taxonomy.items);
}

// "2026-09-19T04:05:00.000Z" → "2026-09-19 04:05". Locale-free on purpose: the string is stored.
const shortTime = (iso) => (typeof iso === "string" ? iso.slice(0, 16).replace("T", " ") : "");

// The stored body of the development issue, rendered in the org language (the project's
// language-precedence rule: stored strings follow the organization, not the viewer).
function buildBody(lang, { ticket, ticketLink, accountName, receptionType, category, serviceType, includeDescription }) {
  const lines = [];
  const add = (key, value) => { if (value) lines.push(`${t(`crm.escalate.body.${key}`, lang)}: ${value}`); };
  add("ticket", `${ticket.code} (${ticketLink})`);
  add("account", accountName);
  add("receptionType", receptionType);
  add("category", category);
  add("serviceType", serviceType);
  add("receivedAt", shortTime(ticket.crm?.receivedAt || ticket.createdAt));
  const desc = String(ticket.description || "").trim();
  if (includeDescription && desc) lines.push("", `${t("crm.escalate.body.description", lang)}:`, desc);
  return lines.join("\n");
}

// Mirrors the code numbering in issueController.createIssue — the service layer has none, and
// createIssueWithSetup reproduces it the same way.
function nextTopLevelCode(existingIssues, prefix, orgCodes) {
  const topCodes = existingIssues
    .filter(i => !i.parentId && i.code?.startsWith(prefix + "-"))
    .map(i => { const n = parseInt(i.code.replace(prefix + "-", ""), 10); return isNaN(n) ? 0 : n; });
  const maxNum = topCodes.length ? Math.max(...topCodes) : 0;
  return issueSvc().nextUniqueCode(orgCodes, prefix, maxNum + 1);
}

// In-app notification per recipient, rendered in that recipient's own language (display language:
// personal setting first). Best-effort — a failed notification never fails the surrounding action.
// `users` is an optional already-loaded roster, so the common case costs no extra lookup.
async function notifyUsers(recipientIds, { type, messageKey, vars, issue, projectId, senderId, senderName, users }) {
  for (const recipientId of new Set((recipientIds || []).filter(Boolean))) {
    if (recipientId === senderId) continue;
    const u = (users || []).find(x => x.userId === recipientId)
      || await authSvc.findUserById(recipientId).catch(() => null);
    await notiSvc.createNotification({
      recipientId,
      type,
      message: t(messageKey, u?.locale, vars),
      issueId: issue.id,
      projectId,
      issueCode: issue.code,
      senderId: senderId || null,
      senderName: senderName || null,
    }).catch(err => console.error("알림 생성 실패(무시):", err?.message || err));
  }
}

const assigneesOf = (issue) => (Array.isArray(issue?.assigneeIds) && issue.assigneeIds.length
  ? issue.assigneeIds
  : (issue?.assigneeId ? [issue.assigneeId] : []));

// ─── Escalate: ticket → development issue ───
// Returns { issue, ticket, warnings }. Once the issue exists the call succeeds: a failure in the
// link or status step is reported through `warnings` rather than thrown, because a 5xx has its
// message replaced by "Internal server error" on the way out (middleware/errorHandler.js) — the
// user would retry and mint a second orphan issue. `warnings` are transient text for the
// requester, so they follow the request locale; the stored body follows the org language.
async function escalateTicket({ orgId, projectId, issueId, targetProjectId, title, assigneeId, includeDescription, createdBy, actor, locale }) {
  const svc = issueSvc();

  const ticket = await svc.getIssue(projectId, issueId);
  if (!ticket) throw httpError("errors.issue.not_found", 404, undefined, locale);

  const sourceProject = await svc.getProject(projectId);
  if (sourceProject?.template !== "crm") throw httpError("errors.crm.escalate_source_not_crm", 400, "ESCALATE_SOURCE_NOT_CRM", locale);

  if (!targetProjectId) throw httpError("errors.crm.escalate_target_required", 400, "ESCALATE_TARGET_REQUIRED", locale);
  const targetProject = await svc.getProject(targetProjectId);
  if (!targetProject) throw httpError("errors.crm.escalate_target_not_found", 404, "ESCALATE_TARGET_NOT_FOUND", locale);
  if (targetProject.template === "crm") throw httpError("errors.crm.escalate_target_is_crm", 400, "ESCALATE_TARGET_IS_CRM", locale);

  const statusOpts = (await svc.getStatusOptions(orgId)) || [];
  if (svc.deriveCategory(ticket.status, statusOpts) === "done") {
    throw httpError("errors.crm.escalate_already_done", 409, "ESCALATE_TICKET_DONE", locale);
  }

  // ── Body, in the org language ──
  const lang = await svc.resolveOrgLang(orgId);
  const taxonomies = await svc.getTaxonomies(orgId).catch(() => []);
  const tax = (key) => (taxonomies || []).find(x => x.key === key);
  const taxLabel = (key, itemKey) => labelOf(findTaxItem(tax(key), itemKey), lang);
  let accountName = "";
  if (ticket.accountId) {
    const account = await require("./accountService").getAccount(orgId, ticket.accountId).catch(() => null);
    accountName = account?.name || "";
  }
  const cat = ticket.crm?.category || {};
  const body = buildBody(lang, {
    ticket,
    // Built by notificationService so the org-slug rule lives in exactly one place.
    ticketLink: await notiSvc.issueLinkFor(orgId, ticket.code),
    accountName,
    receptionType: taxLabel("reception_type", ticket.crm?.receptionType),
    serviceType: taxLabel("service_type", ticket.crm?.serviceType),
    category: [cat.major, cat.mid, cat.request].filter(Boolean).map(k => taxLabel("category", k)).join(" › "),
    includeDescription: includeDescription === true,
  });

  // ── Create the development issue ──
  const [existingIssues, orgCodes] = await Promise.all([
    svc.getIssuesByProject(targetProjectId),
    svc.getOrgIssueCodeSet(orgId),
  ]);
  const issueData = {
    code: nextTopLevelCode(existingIssues, targetProject.prefix || "OPS", orgCodes),
    title: String(title || ticket.title || "").trim().slice(0, MAX_TITLE) || ticket.title,
    description: body,
    priority: ticket.priority || undefined,
    reporterId: actor?.userId || undefined,
  };
  if (assigneeId) { issueData.assigneeId = assigneeId; issueData.assigneeIds = [assigneeId]; }
  // Same rule as the create controller: an unassigned issue in an auto-triage project starts in triage.
  else if (targetProject.autoTriage) issueData.status = "triage";
  for (const k of Object.keys(issueData)) if (issueData[k] === undefined) delete issueData[k];

  const issue = await svc.createIssue(targetProjectId, issueData, createdBy, actor);

  const allUsers = await authSvc.getAllUsers(orgId).catch(() => []);
  const newAssignees = assigneesOf(issue);
  await notifyUsers(newAssignees, {
    type: "assigned",
    messageKey: "notify.center.created",
    vars: { by: createdBy, code: issue.code, title: issue.title },
    issue, projectId: targetProjectId, users: allUsers,
    senderId: actor?.userId || null, senderName: createdBy,
  });
  // Personal channel card (Google Chat / Slack DM / Chatto), as the ordinary create path sends.
  await chatSvc.notifyPersonalCard(allUsers, newAssignees.filter(id => id !== actor?.userId), {
    projectId: targetProjectId, action: "created", issueCode: issue.code, issueTitle: issue.title,
    userName: createdBy, type: "assigned",
  }).catch(err => console.error("개인 webhook 실패(무시):", err?.message || err));

  const warnings = [];

  // ── Link the two ──
  let linked = true;
  try {
    await linkSvc.createLink(targetProjectId, issue.id, {
      relation: ESCALATION_RELATION,
      targetProjectId: projectId,
      targetIssueId: ticket.id,
      targetCode: ticket.code,
      sourceCode: issue.code,
    }, createdBy);
  } catch (err) {
    linked = false;
    console.error("이관 링크 생성 실패:", err?.message || err);
    warnings.push(t("crm.escalate.warn_link_failed", locale, { code: issue.code }));
  }

  // ── Move the ticket to the transferred status, through the ordinary update path ──
  // Skipped when the link failed: a ticket marked as handed over with nothing recording where it
  // went is worse than one that still looks open.
  let updatedTicket = ticket;
  if (!linked) {
    // already reported above
  } else if (!statusOpts.some(s => s?.key === TRANSFERRED_STATUS)) {
    warnings.push(t("crm.escalate.warn_no_transferred_status", locale));
  } else if (ticket.status !== TRANSFERRED_STATUS) {
    try {
      updatedTicket = await svc.updateIssue(
        projectId, issueId, { status: TRANSFERRED_STATUS }, ticket, createdBy, actor,
      ) || ticket;
      await notifyUsers(assigneesOf(ticket).concat(ticket.reporterId || []), {
        type: "updated",
        messageKey: "notify.center.escalated",
        vars: { by: createdBy, code: ticket.code, title: ticket.title, devCode: issue.code },
        issue: ticket, projectId, users: allUsers,
        senderId: actor?.userId || null, senderName: createdBy,
      });
    } catch (err) {
      // The exception text can name tables and SDK internals, so it stays in the log; the client
      // gets a fixed sentence (a 201 does not pass through the 5xx sanitizer).
      console.error("이관 상태 변경 실패:", err?.message || err);
      warnings.push(t("crm.escalate.warn_status_failed", locale));
    }
  }

  return { issue, ticket: updatedTicket, warnings };
}

// ─── Feedback: the development issue completed ───
// Called from issueManagerService.updateIssue when an issue enters a done-category status, with the
// links that call already loaded.
//
// Only tickets sitting in TRANSFERRED_STATUS are told, and that is deliberate on two counts: a
// ticket that has been moved on (or reopened and closed again) is no longer waiting on development
// and must not be pinged twice, and a "blocks" link somebody drew by hand to a ticket that was
// never escalated is not this feature's business.
async function notifyLinkedTickets(projectId, issueId, issue, { actor, actorName, links } = {}) {
  const svc = issueSvc();
  const rows = links || await linkSvc.listLinks(projectId, issueId);
  for (const l of rows) {
    if (l.relation !== ESCALATION_RELATION || !l.targetIssueId || !l.targetProjectId) continue;
    const targetProject = await svc.getProject(l.targetProjectId).catch(() => null);
    if (targetProject?.template !== "crm") continue;
    const ticket = await svc.getIssue(l.targetProjectId, l.targetIssueId).catch(() => null);
    if (!ticket || ticket.status !== TRANSFERRED_STATUS) continue;
    await notifyUsers(assigneesOf(ticket), {
      type: "updated",
      messageKey: "notify.center.linked_issue_done",
      vars: { code: ticket.code, title: ticket.title, devCode: issue?.code || "", devTitle: issue?.title || "" },
      issue: ticket,
      projectId: l.targetProjectId,
      senderId: actor?.userId || null,
      senderName: actorName || null,
    });
  }
}

module.exports = {
  TRANSFERRED_STATUS,
  ESCALATION_RELATION,
  escalateTicket,
  notifyLinkedTickets,
};
