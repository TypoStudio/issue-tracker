// Issue-level history + point-in-time revert (option A: built on the delta activity log).
//
// Using the activity log (before/after delta) that updateIssue writes in an atomic
// transaction:
//  - getHistory: returns an issue's change history newest-first, annotated with whether
//    each entry can be reverted to (revertable)
//  - revertToEvent: restores the issue to the "resulting state" of the selected event
//    (the version with that change applied)
//
// How "restore to this version" works: only the events **after** (newer than) the selected
// one are undone. Taking each field's "earliest before" across that newer range rebuilds the
// field values as they were right after the selected event. The selected event and everything
// older is left untouched, so the change it introduced is preserved.
const issueSvc = require("./issueManagerService");
const { t } = require("../i18n");

// Revertable eventTypes (simple matrix, same view as runService.REVERSIBLE).
const REVERTABLE = new Set(["created", "updated", "status_changed", "assigned", "release_linked", "deferred", "resumed"]);

// Keys excluded from a revert patch (identifiers, system metadata, heavy fields).
// Protects the issue record's invariants.
const REVERT_OMIT = new Set([
  "PK", "SK", "version", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK",
  "createdAt", "updatedAt", "id", "code", "projectId", "orgId",
  "activities", "comments",
]);

// Collect an issue's activity log newest-first and return it with revert metadata.
async function getHistory(projectId, issueId, { limit = 200 } = {}) {
  const events = [];
  let cursor;
  do {
    const page = await issueSvc.getIssueActivity(projectId, issueId, { limit: 50, cursor });
    events.push(...(page.items || []));
    cursor = page.nextCursor;
  } while (cursor && events.length < limit);

  return events.map(e => ({
    eventId: e.eventId,
    ts: e.createdAt,
    eventType: e.eventType,
    actorId: e.actorId || null,
    actorType: e.actorType || "human",
    before: e.before || null,
    after: e.after || null,
    // Whether "restore to this version" is possible: we revert to the event's resulting
    // state, so it does not depend on before being present. Any event that represents a
    // field state (REVERTABLE, including created) is a valid restore target.
    revertable: REVERTABLE.has(e.eventType),
  }));
}

// Build the patch (changed fields only) that restores the selected event's resulting state.
function buildRevertPatch(history, targetEventId, oldData) {
  // history is newest-first. Only events newer than the selected one are undone → index 0..idx-1.
  // The selected event (idx) itself is kept, so its change survives ("to this version").
  const idx = history.findIndex(h => h.eventId === targetEventId);
  if (idx === -1) return { notFound: true };
  const range = history.slice(0, idx); // newest … the event right after the selected one (exclusive)
  const patch = {};
  // Walk the range oldest-first (starting from the target) and take each field's earliest before.
  for (const ev of range.slice().reverse()) {
    if (!ev.before || typeof ev.before !== "object") continue;
    for (const [k, v] of Object.entries(ev.before)) {
      if (REVERT_OMIT.has(k)) continue;
      if (!(k in patch)) patch[k] = v;
    }
  }
  // Keep only fields that actually differ from the current value (avoids pointless writes
  // and false-positive activity log entries).
  const effective = {};
  for (const [k, v] of Object.entries(patch)) {
    if (JSON.stringify(v ?? null) !== JSON.stringify(oldData[k] ?? null)) effective[k] = v;
  }
  return { patch: effective };
}

// Restore the issue to the state at the selected event. With dryRun=true only the plan
// (the patch) is returned.
async function revertToEvent(projectId, issueId, eventId, { dryRun = false, actor } = {}) {
  const oldData = await issueSvc.getIssue(projectId, issueId);
  if (!oldData) {
    const e = new Error(t("errors.issue.not_found")); e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e;
  }
  const history = await getHistory(projectId, issueId, { limit: 500 });
  const { patch, notFound } = buildRevertPatch(history, eventId, oldData);
  if (notFound) {
    const e = new Error(t("errors.run.not_found", undefined, { runId: eventId }) || "event not found");
    e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e;
  }
  const fields = Object.keys(patch);
  if (dryRun) return { dryRun: true, targetEventId: eventId, patch, fields, applied: false };
  if (!fields.length) return { dryRun: false, targetEventId: eventId, patch: {}, fields: [], applied: false, reason: "no_diff" };

  const revertActor = { ...(actor || {}), type: actor?.type || "human" };
  const updatedBy = actor?.userName || actor?.name || actor?.userId || null;
  const issue = await issueSvc.updateIssue(projectId, issueId, patch, oldData, updatedBy, revertActor);
  return { dryRun: false, targetEventId: eventId, patch, fields, applied: true, issue };
}

module.exports = { getHistory, revertToEvent, REVERTABLE };
