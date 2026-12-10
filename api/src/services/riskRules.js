// AIW-6-3 — what counts as "at risk", stated as rules rather than left to the model.
//
// The distinction this file exists to preserve: whether an issue is overdue is arithmetic, and
// whether a project is in trouble is judgment. Mixing them produces a report where the user
// cannot tell which parts they can check and which parts are a guess — and a wrong deterministic
// claim ("3 issues overdue") destroys trust in the judgment far faster than a debatable opinion
// does.
//
// Everything here is deterministic. The model reads these findings and may interpret them, but
// it never produces them.

// Deadline within this many days counts as due soon.
const DUE_SOON_DAYS = 3;
// No activity for this long, while not done, counts as stalled.
const STALE_DAYS = 14;
// A priority at or above this is expected to move; the same silence on a low-priority issue is
// not a signal.
const URGENT_PRIORITIES = new Set(["urgent", "critical"]);

const OPEN_STATUSES = new Set(["triage", "backlog", "planned", "in_progress", "review", "blocked"]);

function daysBetween(a, b) {
  return Math.floor((a - b) / 86400000);
}

function toDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Evaluate one issue. Returns an array of findings; an issue with none is not at risk.
 *
 * Each finding carries `rule` and `evidence` so the caller can show why. A risk the user cannot
 * verify is one they will learn to ignore.
 */
function evaluateIssue(issue, now = new Date()) {
  const findings = [];
  if (!issue || !OPEN_STATUSES.has(issue.status)) return findings;

  const end = toDate(issue.endDate);
  if (end) {
    const remaining = daysBetween(end, now);
    if (remaining < 0) {
      findings.push({
        rule: "overdue",
        severity: "high",
        message: `마감 ${Math.abs(remaining)}일 초과`,
        evidence: { endDate: issue.endDate, daysOverdue: Math.abs(remaining) },
      });
    } else if (remaining <= DUE_SOON_DAYS) {
      findings.push({
        rule: "due_soon",
        severity: "medium",
        message: `마감까지 ${remaining}일`,
        evidence: { endDate: issue.endDate, daysRemaining: remaining },
      });
    }
  }

  if (issue.isBlocked) {
    findings.push({
      rule: "blocked",
      severity: "high",
      message: "블로커 상태",
      evidence: { isBlocked: true },
    });
  }

  const updated = toDate(issue.updatedAt);
  if (updated) {
    const idle = daysBetween(now, updated);
    // Only counted for issues someone is expected to be moving. A backlog item sitting still is
    // the backlog working as intended, not a risk.
    const expectedToMove =
      issue.status === "in_progress" ||
      issue.status === "review" ||
      URGENT_PRIORITIES.has(issue.priority);
    if (expectedToMove && idle >= STALE_DAYS) {
      findings.push({
        rule: "stalled",
        severity: idle >= STALE_DAYS * 2 ? "high" : "medium",
        message: `${idle}일간 변경 없음`,
        evidence: { updatedAt: issue.updatedAt, idleDays: idle, status: issue.status },
      });
    }
  }

  if (URGENT_PRIORITIES.has(issue.priority) && !issue.assigneeId) {
    findings.push({
      rule: "urgent_unassigned",
      severity: "high",
      message: `${issue.priority} 이슈에 담당자 없음`,
      evidence: { priority: issue.priority },
    });
  }

  return findings;
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

/** Evaluate a list. Returns issues that produced findings, worst first. */
function evaluateAll(issues = [], now = new Date()) {
  const out = [];
  for (const issue of issues) {
    const findings = evaluateIssue(issue, now);
    if (!findings.length) continue;
    findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
    out.push({
      code: issue.code,
      title: issue.title,
      status: issue.status,
      priority: issue.priority,
      assigneeId: issue.assigneeId || null,
      projectId: issue.projectId,
      findings,
      topSeverity: findings[0].severity,
    });
  }
  out.sort(
    (a, b) =>
      SEVERITY_ORDER[a.topSeverity] - SEVERITY_ORDER[b.topSeverity] ||
      b.findings.length - a.findings.length
  );
  return out;
}

// Published so a report can state its own thresholds rather than leaving the reader to guess
// what "at risk" meant on the day it was generated.
const THRESHOLDS = Object.freeze({
  dueSoonDays: DUE_SOON_DAYS,
  staleDays: STALE_DAYS,
  urgentPriorities: [...URGENT_PRIORITIES],
});

module.exports = { evaluateIssue, evaluateAll, THRESHOLDS, OPEN_STATUSES };
