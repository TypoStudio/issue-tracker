// Phase 4-2: Suggestion API
// Agents (or humans) register change proposals rather than applying them directly → approve/reject workflow.
// Storage delegated to suggestionRepo (dynamo: ORG#<orgId>#PROJECT#<projectId> / postgres: suggestions table).

"use strict";

const { getRepos } = require("../repositories");
const crypto = require("crypto");
const issueSvc = require("./issueManagerService");
const { t } = require("../i18n");

const suggestionRepo = () => getRepos().suggestionRepo;

// Whitelist of fields that may be proposed — restricted for safety
const ALLOWED_FIELDS = new Set([
  "status", "priority", "assigneeId", "assigneeIds", "type",
  "title", "description", "resolutionNote", "resolution", "releaseId", "startDate", "endDate", "estimatePoints", "workMinutes",
  "tags", "parentId",
]);

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

function buildPublic(item) {
  if (!item) return null;
  return {
    id: item.id,
    projectId: item.projectId,
    issueId: item.issueId,
    actorId: item.actorId,
    actorType: item.actorType,
    targetField: item.targetField,
    currentValue: item.currentValue,
    proposedValue: item.proposedValue,
    rationale: item.rationale || null,
    status: item.status,
    createdAt: item.createdAt,
    decidedAt: item.decidedAt || null,
    decidedBy: item.decidedBy || null,
  };
}

async function createSuggestion(projectId, issueId, { targetField, proposedValue, rationale }, actor) {
  if (!ALLOWED_FIELDS.has(targetField)) {
    const e = new Error(t("errors.suggestion.field_not_allowed", undefined, { field: targetField })); e.statusCode = 400; e.errorCode = "SUGGESTION_FIELD_NOT_ALLOWED"; throw e;
  }
  const issue = await issueSvc.getIssue(projectId, issueId);
  if (!issue) { const e = new Error(t("errors.issue.not_found")); e.statusCode = 404; throw e; }

  const orgId = await issueSvc.getProjectOrgId(projectId);
  const id = uuid();
  const domainItem = {
    id, projectId, issueId,
    actorId: actor?.userId || null,
    actorType: actor?.type || "human",
    targetField,
    currentValue: issue[targetField] === undefined ? null : issue[targetField],
    proposedValue,
    rationale: rationale || null,
    status: "pending",
    createdAt: nowIso(),
  };
  const created = await suggestionRepo().create(orgId, projectId, issueId, domainItem);
  return buildPublic(created);
}

async function listSuggestions(projectId, issueId, { status } = {}) {
  const orgId = await issueSvc.getProjectOrgId(projectId);
  const items = await suggestionRepo().listByIssue(orgId, projectId, issueId, { status });
  const result = items.map(buildPublic);
  // newest first
  result.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return result;
}

async function decideSuggestion(projectId, issueId, sid, decision, decidedBy) {
  const orgId = await issueSvc.getProjectOrgId(projectId);
  const item = await suggestionRepo().getById(orgId, projectId, issueId, sid);
  if (!item) { const e = new Error(t("errors.suggestion.not_found")); e.statusCode = 404; throw e; }
  if (item.status !== "pending") {
    const e = new Error(t("errors.suggestion.already_decided", undefined, { status: item.status })); e.statusCode = 409; e.errorCode = "SUGGESTION_ALREADY_DECIDED"; throw e;
  }
  const now = nowIso();

  if (decision === "accept") {
    // 1) apply to issue — orchestration stays in issueManagerService (already repo-wired)
    const oldData = await issueSvc.getIssue(projectId, issueId);
    if (!oldData) { const e = new Error(t("errors.issue.not_found")); e.statusCode = 404; throw e; }
    const updates = { [item.targetField]: item.proposedValue };
    await issueSvc.updateIssue(projectId, issueId, updates, oldData, decidedBy?.userId || null, decidedBy);
  }

  // 2) update suggestion status via repo
  const updated = await suggestionRepo().update(orgId, projectId, issueId, sid, {
    status: decision === "accept" ? "accepted" : "rejected",
    decidedAt: now,
    decidedBy: decidedBy?.userId || null,
  });

  // 3) separate Activity Log event (suggestion_accepted / suggestion_rejected)
  await issueSvc.recordActivity(projectId, {
    issueId,
    eventType: decision === "accept" ? "suggestion_accepted" : "suggestion_rejected",
    actor: decidedBy || { type: "human" },
    before: { suggestionId: sid, targetField: item.targetField, currentValue: item.currentValue },
    after: { proposedValue: item.proposedValue },
  });

  return buildPublic(updated);
}

module.exports = {
  ALLOWED_FIELDS,
  createSuggestion,
  listSuggestions,
  decideSuggestion,
};
