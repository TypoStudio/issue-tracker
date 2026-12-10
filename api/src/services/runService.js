// Run tracking + Revert
//
// Groups changes (IssueActivity records) made by a single agent run under a runId,
// then applies the inverse of reversible ops as a new run.
//
// Lookup delegates to activityRepo.listByRunId (dynamo: Scan+filter, postgres: payload JSONB query).

const { getRepos } = require("../repositories");
const issueSvc = require("./issueManagerService");
const { t } = require("../i18n");

// Which eventTypes are reversible (simple matrix)
const REVERSIBLE = new Set(["created", "updated", "status_changed", "assigned", "release_linked", "deferred", "resumed"]);

// AIW-2-9: why an event cannot be undone.
//
// The UI used to show a single "되돌리기" affordance for a whole run, which is a promise the
// revert path cannot keep — it only inverts field changes on issues that still exist. A user who
// approves a change believing they can undo it, and then finds the comment still posted and the
// email still sent, has been misled by the interface rather than by the agent.
const IRREVERSIBLE_REASON = {
  commented: "댓글은 되돌릴 수 없습니다 — 직접 삭제해야 합니다",
  comment_added: "댓글은 되돌릴 수 없습니다 — 직접 삭제해야 합니다",
  deleted: "삭제된 이슈는 복구할 수 없습니다",
  notified: "발송된 알림은 취소할 수 없습니다",
  webhook_sent: "외부로 전송된 웹훅은 취소할 수 없습니다",
  file_changed: "파일 변경은 이 화면에서 되돌릴 수 없습니다 — 로컬에서 git 으로 복구하세요",
};

function irreversibleReason(event) {
  if (IRREVERSIBLE_REASON[event.eventType]) return IRREVERSIBLE_REASON[event.eventType];
  if (!REVERSIBLE.has(event.eventType)) return `'${event.eventType}' 는 되돌리기를 지원하지 않습니다`;
  if (event.before === null || event.before === undefined) {
    return "변경 전 값이 기록되지 않아 되돌릴 수 없습니다";
  }
  return null;
}

async function getRun(runId) {
  const events = await getRepos().activityRepo.listByRunId(runId);
  if (!events.length) return null;
  const projects = new Set();
  const issues = new Set();
  for (const e of events) {
    if (e.projectId) projects.add(e.projectId);
    if (e.issueId) issues.add(`${e.projectId}/${e.issueId}`);
  }
  return {
    runId,
    eventCount: events.length,
    startedAt: events[0]?.createdAt,
    finishedAt: events[events.length - 1]?.createdAt,
    actorId: events[0]?.actorId,
    actorType: events[0]?.actorType,
    parentRunId: events[0]?.actorParentRunId || null,
    affectedProjects: [...projects],
    affectedIssues: [...issues],
    events: events.map(e => {
      const reason = irreversibleReason(e);
      return {
        eventId: e.eventId,
        ts: e.createdAt,
        eventType: e.eventType,
        projectId: e.projectId,
        issueId: e.issueId,
        before: e.before || null,
        after: e.after || null,
        reversible: !reason,
        irreversibleReason: reason,
      };
    }),
  };
}

// The run record (status, tool calls, approvals, token spend) merged with the change events the
// revert path works from.
//
// Two sources on purpose: the run record covers what the agent did, including the states that
// changed nothing — planning, awaiting_approval — while the activity log covers what changed and
// is what revert inverts. Runs created before AIW-2-4 have no record, so a missing one falls back
// to the derived view rather than 404ing on history that is still perfectly readable.
async function getRunDetail(orgId, runId) {
  const agentRunService = require("./agentRunService");

  const [record, derived] = await Promise.all([
    orgId
      ? agentRunService.getWithEvents(orgId, runId).catch(() => null)
      : Promise.resolve(null),
    getRun(runId),
  ]);

  if (!record && !derived) return null;

  return {
    runId,
    // Present for runs the agent opened; absent for legacy ones reconstructed from activity.
    record: record
      ? {
          status: record.status,
          question: record.question,
          intent: record.intent,
          actorId: record.actorId,
          actorType: record.actorType,
          createdAt: record.createdAt,
          finishedAt: record.finishedAt,
          tokenUsage: record.tokenUsage || null,
          events: record.events || [],
        }
      : null,
    changes: derived
      ? {
          eventCount: derived.eventCount,
          affectedProjects: derived.affectedProjects,
          affectedIssues: derived.affectedIssues,
          events: derived.events,
          reversibleCount: derived.events.filter(e => e.reversible).length,
          irreversibleCount: derived.events.filter(e => !e.reversible).length,
        }
      : { eventCount: 0, affectedProjects: [], affectedIssues: [], events: [], reversibleCount: 0, irreversibleCount: 0 },
  };
}

// dryRun=true returns the plan only; false applies the inverse (recorded under a new runId)
async function revertRun(runId, { dryRun = true, actor } = {}) {
  const run = await getRun(runId);
  if (!run) {
    const e = new Error(t("errors.run.not_found", undefined, { runId })); e.statusCode = 404; e.errorCode = "NOT_FOUND";
    throw e;
  }
  const reversible = run.events.filter(e => e.reversible);
  const irreversible = run.events.filter(e => !e.reversible);

  // If multiple events share the same (projectId, issueId), restore once using the earliest before snapshot
  const planMap = new Map();
  for (const ev of reversible) {
    const k = `${ev.projectId}/${ev.issueId || "_"}`;
    if (!planMap.has(k)) planMap.set(k, { projectId: ev.projectId, issueId: ev.issueId, before: ev.before, eventTypes: [ev.eventType] });
    else planMap.get(k).eventTypes.push(ev.eventType);
  }
  const plan = [...planMap.values()];

  if (dryRun) {
    return { runId, dryRun: true, plan, reversibleCount: reversible.length, irreversibleCount: irreversible.length, irreversibleEventTypes: [...new Set(irreversible.map(e => e.eventType))] };
  }

  // Apply for real — new runId
  const newRunId = `revert-${runId}-${Date.now()}`;
  const revertActor = { ...(actor || {}), runId: newRunId, parentRunId: runId };
  const applied = [];
  for (const step of plan) {
    if (!step.issueId || !step.before || typeof step.before !== "object") continue;
    try {
      const oldData = await issueSvc.getIssue(step.projectId, step.issueId);
      if (!oldData) { applied.push({ ...step, status: "skipped:not_found" }); continue; }
      // Pick only fields from the before snapshot for the patch (exclude internal PK/SK/version etc.)
      const patch = {};
      for (const k of Object.keys(step.before)) {
        if (k === "PK" || k === "SK" || k === "version" || k === "GSI1PK" || k === "GSI1SK" || k === "createdAt" || k === "updatedAt") continue;
        patch[k] = step.before[k];
      }
      if (!Object.keys(patch).length) { applied.push({ ...step, status: "skipped:empty_diff" }); continue; }
      await issueSvc.updateIssue(step.projectId, step.issueId, patch, oldData, revertActor.userId, revertActor);
      applied.push({ ...step, status: "applied" });
    } catch (e) {
      applied.push({ ...step, status: `error:${e?.message || e}` });
    }
  }
  return { runId, dryRun: false, newRunId, applied, irreversibleCount: irreversible.length };
}

module.exports = { getRun, getRunDetail, revertRun, REVERSIBLE, irreversibleReason };
