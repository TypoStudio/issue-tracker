// Daily workload cap (IST-65): loads what the planner needs for an issue draft and applies a plan.
// The planner itself (workloadPlanner.js) is pure; this file is the I/O around it.
const svc = require("./issueManagerService");
const authSvc = require("./authService");
const orgService = require("./orgService");
const notiSvc = require("./notificationService");
const { planWorkload } = require("./workloadPlanner");
const { t } = require("../i18n");

const DEFAULT_QUOTA_HOURS = 8;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function appError(message, statusCode, errorCode, vars) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  if (vars) err.messageVars = vars;
  return err;
}

const seoulToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
const assigneesOf = (i) => (Array.isArray(i.assigneeIds) && i.assigneeIds.length ? i.assigneeIds : (i.assigneeId ? [i.assigneeId] : []));

// draft: the issue as it will be saved — { id?, projectId, priority, status, startDate, endDate, workMinutes, assigneeIds }.
// userIds: whose days to check (defaults to every assignee of the draft).
// Returns { quotaMinutes, users: [{ userId, name, overloadedDays, unresolved }], moves: [...] }.
async function planForIssue({ orgId, draft, userIds, today, canSee }) {
  if (!draft || typeof draft !== "object") throw appError("errors.workload.draft_required", 400, "WORKLOAD_DRAFT_REQUIRED");
  const day = DATE_RE.test(String(today || "")) ? today : seoulToday();

  const [org, users, statusOpts, projects] = await Promise.all([
    orgService.getOrgById(orgId),
    authSvc.getAllUsers(orgId),
    svc.getStatusOptions(orgId),
    svc.getProjects(orgId),
  ]);
  const quotaMinutes = Math.round((Number(org && org.dailyQuotaHours) || DEFAULT_QUOTA_HOURS) * 60);
  const holidays = new Set((org && org.holidays || []).map((h) => h.date));
  const projectIds = new Set(projects.map((p) => p.id));
  const getCategory = svc.categoryResolver(statusOpts);
  // In progress / in review stay put; blocked is movable (D12).
  const movable = (status) => status === "blocked" || getCategory(status) !== "doing";
  const byId = new Map(users.map((u) => [u.userId, u]));

  const targetId = draft.id || "__draft__";
  const ids = [...new Set((userIds && userIds.length ? userIds : assigneesOf(draft)).filter((id) => byId.has(id)))];
  const lists = await Promise.all(ids.map((uid) => svc.getIssuesByAssignee(uid, orgId)));

  const meta = new Map(); // id → issue, for codes/titles/projects in the response
  const moves = new Map();
  const result = ids.map((userId, idx) => {
    const user = byId.get(userId);
    const own = (lists[idx] || []).filter((i) => i && projectIds.has(i.projectId) && i.id !== targetId && getCategory(i.status) !== "done");
    // A parent's hours are the sum of its sub-issues' — count only the leaves the user holds.
    const parents = new Set(own.map((i) => i.parentId).filter(Boolean));
    const items = own.filter((i) => !parents.has(i.id)).map((i) => {
      meta.set(i.id, i);
      return {
        id: i.id, code: i.code, priority: i.priority, startDate: i.startDate || null, endDate: i.endDate || null,
        workMinutes: Number(i.workMinutes) || 0, movable: movable(i.status), assignedAt: i.createdAt || "",
      };
    });
    items.push({
      id: targetId, code: draft.code || null, priority: draft.priority, startDate: draft.startDate || null, endDate: draft.endDate || null,
      workMinutes: Number(draft.workMinutes) || 0, movable: movable(draft.status), assignedAt: "", isTarget: true,
    });
    const cal = { weekdays: user.workWeekdays, overrides: user.workDayOverrides, holidays };
    const plan = planWorkload({ issues: items, cal, quotaMinutes, today: day });
    for (const m of plan.moves) {
      // An issue held by two people may be pushed by both plans — the later dates win.
      const prev = moves.get(m.id);
      if (!prev || m.to.endDate > prev.to.endDate) moves.set(m.id, m);
    }
    return { userId, name: user.name, overloadedDays: plan.overloadedDays, unresolved: plan.unresolved };
  });

  const out = [...moves.values()].map((m) => {
    const i = meta.get(m.id);
    const visible = m.isTarget || !canSee || (i && canSee(i));
    return {
      issueId: m.isTarget ? (draft.id || null) : m.id,
      isTarget: m.isTarget,
      projectId: m.isTarget ? draft.projectId || null : i.projectId,
      code: m.isTarget ? draft.code || null : i.code,
      title: m.isTarget ? draft.title || null : (visible ? i.title : null),
      priority: m.isTarget ? draft.priority : i.priority,
      assigneeIds: m.isTarget ? assigneesOf(draft) : assigneesOf(i),
      from: m.from,
      to: m.to,
    };
  });
  return { today: day, quotaMinutes, users: result, moves: out };
}

// Applies the moves of a plan to existing issues (the draft's own dates are saved by the caller with
// the rest of the form). Dates only move forward — a stale or forged plan cannot pull work earlier.
// Each move records activity through updateIssue and tells the issue's people in-app.
// Work days (Mon–Fri, minus org holidays) after `from` up to and including `to` — how far an issue moved.
function workDaysBetween(from, to, holidays) {
  let n = 0;
  for (let d = from; d < to;) {
    d = new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6 && !holidays.has(d)) n++;
  }
  return n;
}

// cause: the issue whose assignment or change pushed these ({ issueId, code, title }) — saved first,
// so its code is known and lands in each pushed issue's history and marker.
async function applyMoves({ orgId, moves, cause, actor, actorName, actorId }) {
  if (!Array.isArray(moves) || !moves.length) return { applied: [] };
  const [projects, users, org] = await Promise.all([svc.getProjects(orgId), authSvc.getAllUsers(orgId), orgService.getOrgById(orgId)]);
  const projectIds = new Set(projects.map((p) => p.id));
  const holidays = new Set(((org && org.holidays) || []).map((h) => h.date));
  const applied = [];
  for (const m of moves) {
    if (!m || !m.issueId || !m.projectId || !m.to || !DATE_RE.test(m.to.startDate) || !DATE_RE.test(m.to.endDate)) {
      throw appError("errors.workload.invalid_move", 400, "WORKLOAD_INVALID_MOVE");
    }
    if (!projectIds.has(m.projectId)) throw appError("errors.workload.invalid_move", 400, "WORKLOAD_INVALID_MOVE");
    const old = await svc.getIssue(m.projectId, m.issueId);
    if (!old) throw appError("errors.workload.invalid_move", 400, "WORKLOAD_INVALID_MOVE");
    const fromStart = old.startDate || old.endDate || "";
    const fromEnd = old.endDate || old.startDate || "";
    if (m.to.startDate < fromStart || m.to.endDate < fromEnd || m.to.endDate < m.to.startDate) {
      throw appError("errors.workload.move_backwards", 400, "WORKLOAD_MOVE_BACKWARDS", { code: old.code });
    }
    const days = workDaysBetween(fromEnd, m.to.endDate, holidays);
    const prevDays = (old.scheduleDelay && Number(old.scheduleDelay.totalDays)) || 0;
    const scheduleDelay = {
      days, totalDays: prevDays + days, from: `${fromStart} ~ ${fromEnd}`, to: `${m.to.startDate} ~ ${m.to.endDate}`,
      causeId: (cause && cause.issueId) || null, causeCode: (cause && cause.code) || null, causeTitle: (cause && cause.title) || null,
      at: new Date().toISOString(),
    };
    await svc.updateIssue(m.projectId, m.issueId, { startDate: m.to.startDate, endDate: m.to.endDate }, old, actorName, actor, { scheduleDelay });
    applied.push({ issueId: m.issueId, code: old.code, from: { startDate: fromStart, endDate: fromEnd }, to: m.to, days });

    const recipients = new Set([...assigneesOf(old), old.reporterId].filter(Boolean));
    recipients.delete(actorId);
    for (const recipientId of recipients) {
      const u = users.find((x) => x.userId === recipientId);
      const vars = { by: actorName, code: old.code, title: old.title, from: `${fromStart} ~ ${fromEnd}`, to: `${m.to.startDate} ~ ${m.to.endDate}`, cause: (cause && (cause.code || cause.title)) || "-" };
      notiSvc.createNotification({
        recipientId, type: "updated", message: t("notify.center.workload_rescheduled", u && u.locale, vars), detail: "",
        issueId: m.issueId, projectId: m.projectId, issueCode: old.code, senderId: actorId, senderName: actorName,
      }).catch((err) => console.error("[workload] notification failed:", err));
    }
  }
  return { applied };
}

// ── Paths without a confirm dialog: REST with an API token, MCP, triggers (IST-65 D11) ──
// A change that would overfill someone's day is not saved on the first request. The caller gets 409
// WORKLOAD_CONFIRM_REQUIRED with the plan, and sends the same request again with
// workloadConfirm: "apply" (push the others as planned, possibly moving this issue too) or "keep"
// (save as asked and stay over). Browser sessions (JWT) are not gated — their screens confirm in
// their own dialog before saving.
const LOAD_KEYS = ["startDate", "endDate", "status", "priority", "workMinutes", "assigneeId", "assigneeIds"];
const CONFIRM_VALUES = ["apply", "keep"];

const planSummary = (plan) => plan.moves
  .map((m) => `${m.isTarget ? "(this issue)" : m.code} ${m.from.startDate}~${m.from.endDate} → ${m.to.startDate}~${m.to.endDate}`)
  .concat(plan.users.filter((u) => u.overloadedDays.length).map((u) => `${u.name}: over on ${u.overloadedDays.map((d) => d.date).join(", ")}`))
  .join("; ");

// draft: the issue as it would be saved. changedKeys: the fields the request touches (update), or
// omitted for a create. Returns null (save as asked) or { dates, after(cause) } to apply the plan.
async function gateForApi({ orgId, actor, draft, changedKeys, confirm, canSee, actorName }) {
  if (!actor || !actor.tokenId) return null;
  if (confirm !== undefined && confirm !== null && !CONFIRM_VALUES.includes(confirm)) {
    throw appError("errors.workload.confirm_invalid", 400, "WORKLOAD_CONFIRM_INVALID");
  }
  if (changedKeys && !changedKeys.some((k) => LOAD_KEYS.includes(k))) return null;
  if (confirm === "keep") return null;
  const plan = await planForIssue({ orgId, draft, canSee });
  const over = plan.users.some((u) => u.overloadedDays.length);
  if (!plan.moves.length && !over) return null;
  if (!confirm) {
    const err = appError("errors.workload.confirm_required", 409, "WORKLOAD_CONFIRM_REQUIRED", { summary: planSummary(plan) });
    err.data = { workload: plan, confirmWith: { workloadConfirm: CONFIRM_VALUES } };
    throw err;
  }
  const self = plan.moves.find((m) => m.isTarget);
  const others = plan.moves.filter((m) => !m.isTarget && m.issueId);
  return {
    dates: self ? { ...self.to } : null,
    after: (cause) => (others.length
      ? applyMoves({ orgId, moves: others.map((m) => ({ issueId: m.issueId, projectId: m.projectId, to: m.to })), cause, actor, actorName, actorId: actor.userId })
      : null),
  };
}

module.exports = { planForIssue, applyMoves, gateForApi, workDaysBetween, DEFAULT_QUOTA_HOURS };
