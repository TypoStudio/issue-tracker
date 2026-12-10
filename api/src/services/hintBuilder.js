// Agent envelope hint builder
//
// Extract hints from the response body (already-loaded data) only. No additional DB calls.
// Be conservative — an empty object is better than a wrong recommendation.

const ISO_DATE_RX = /^\d{4}-\d{2}-\d{2}/;

function todayISO() { return new Date().toISOString().slice(0, 10); }

function isOverdue(endDate) {
  if (!endDate || typeof endDate !== "string") return false;
  if (!ISO_DATE_RX.test(endDate)) return false;
  return endDate.slice(0, 10) < todayISO();
}

function isDueSoon(endDate, days = 3) {
  if (!endDate || typeof endDate !== "string") return false;
  if (!ISO_DATE_RX.test(endDate)) return false;
  const today = new Date(todayISO());
  const due = new Date(endDate.slice(0, 10));
  const diffDays = Math.round((due - today) / 86400000);
  return diffDays >= 0 && diffDays <= days;
}

function buildIssueHint(issue) {
  const next = [];
  const warnings = [];
  const related = [];

  if (!issue || typeof issue !== "object") return null;

  // No assignee
  const hasAssignee = !!(issue.assigneeId || (Array.isArray(issue.assigneeIds) && issue.assigneeIds.length));
  if (!hasAssignee && issue.status !== "done") {
    next.push({ intent: "assign", reason: "담당자가 지정되지 않았습니다" });
  }

  // No priority
  if (!issue.priority && issue.status !== "done") {
    next.push({ intent: "set_priority", reason: "우선순위가 비어있습니다" });
  }

  // Due date warning
  if (issue.endDate && issue.status !== "done") {
    if (isOverdue(issue.endDate)) {
      warnings.push(`마감일(${issue.endDate}) 경과`);
    } else if (isDueSoon(issue.endDate, 3)) {
      warnings.push(`마감일(${issue.endDate}) 임박(3일 이내)`);
    }
  }

  // Blocked
  if (issue.isBlocked) {
    warnings.push("차단됨 (선행 이슈 미완료)");
  }

  // Related issues — parent / sub references
  if (issue.parentId) related.push(issue.parentId);

  return { nextActions: next, warnings, relatedIssueIds: related };
}

function buildHint({ data, route }) {
  // Single-issue response: treat as issue if data is an object with issueId/code
  if (data && typeof data === "object" && !Array.isArray(data) && (data.code || data.id) && (data.title !== undefined || data.status !== undefined)) {
    return buildIssueHint(data);
  }
  return null;
}

module.exports = { buildHint, buildIssueHint, isOverdue, isDueSoon };
