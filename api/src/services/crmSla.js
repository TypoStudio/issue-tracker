// crmSla.js — SLA facts and evaluation for CRM tickets (IST-10). Pure functions, no I/O.
//
// Two halves, deliberately kept apart from issueManagerService so both are unit-testable:
//   1. applyStatusTransition — the reducer. A status change produces the next issue.sla, the
//      server-owned record { firstRespondedAt, holdSince, holdMinutes, reopenCount }. A client
//      never writes it (the service strips a supplied `sla`, as it does for `widget`).
//   2. evaluate — reads those facts against the targets configured on the reception type and
//      answers "how long has this taken, how much is left, was the target met".
//
// Two rules are never hard-coded here:
//   - the status category (todo/doing/done) comes in as `categoryOf`, so deriveCategory in
//     issueManagerService stays the single definition of what "done" means;
//   - "on hold" is the `pausesSla` flag on the status option, never a status key — the same way
//     the KPIs read isFault / isTransfer instead of naming taxonomy keys.

"use strict";

const MS_PER_MINUTE = 60000;

// Whole minutes between two ISO timestamps. Null when either end is missing or unparseable, so a
// caller can tell "no data" from "zero minutes". The result is signed on purpose: a resolvedAt
// hand-corrected to before the intake, or a first response recorded after the ticket closed, is
// data the evaluator must refuse to judge rather than round up to zero.
function minutesBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / MS_PER_MINUTE);
}

// A stored sla object, with every field present and of the right type. Tickets that predate this
// feature have none at all, which is what keeps them out of the first-response aggregates.
function normalizeSla(sla) {
  const s = sla && typeof sla === "object" ? sla : {};
  return {
    firstRespondedAt: s.firstRespondedAt || null,
    holdSince: s.holdSince || null,
    holdMinutes: Number.isFinite(s.holdMinutes) ? s.holdMinutes : 0,
    reopenCount: Number.isFinite(s.reopenCount) ? s.reopenCount : 0,
  };
}

// Does landing in this status pause the SLA clock? Read off the option, so an org can move the
// flag to a status of its own and remove it from the seeded one.
function pausesSla(statusKey, statusOptions) {
  if (!statusKey) return false;
  const opt = (statusOptions || []).find((s) => s && s.key === statusKey);
  return !!opt && opt.pausesSla === true;
}

// The reducer. `at` is the transition timestamp (ISO); creation is the same shape with no
// oldStatus, so a ticket filed straight into a working status counts as answered on arrival and
// one filed on hold starts the clock already paused.
function applyStatusTransition(prevSla, { oldStatus, newStatus, statusOptions, categoryOf, at } = {}) {
  const next = normalizeSla(prevSla);
  if (!newStatus || newStatus === oldStatus) return next;
  const cat = (key) => (typeof categoryOf === "function" ? categoryOf(key) : null);
  const oldCategory = cat(oldStatus);
  const newCategory = cat(newStatus);

  // First response: the first time the ticket is no longer sitting in intake (todo). With no
  // customer-reply feature this is the only first-response fact the server actually owns.
  if (!next.firstRespondedAt && newCategory && newCategory !== "todo") next.firstRespondedAt = at;

  // Hold: entering a pausing status opens a span, leaving it banks the elapsed minutes.
  const wasOnHold = pausesSla(oldStatus, statusOptions);
  const isOnHold = pausesSla(newStatus, statusOptions);
  if (isOnHold && !wasOnHold) {
    next.holdSince = at;
  } else if (!isOnHold && wasOnHold) {
    // Clamped: a span that measures negative (a clock that went backwards) banks nothing.
    next.holdMinutes += Math.max(0, minutesBetween(next.holdSince, at) || 0);
    next.holdSince = null;
  }

  // Reopen: back out of a done status. Also what disqualifies a ticket from first-call resolution.
  if (oldCategory === "done" && newCategory !== "done") next.reopenCount += 1;

  return next;
}

// "Received" is the intake time the CRM screens show, falling back to creation — the same rule
// computeCrmStats uses, so the badge and the dashboard measure from the same instant.
function receivedAtOf(issue) {
  return (issue && (issue.crm?.receivedAt || issue.createdAt)) || null;
}

// One target: elapsed vs target minutes. Null means there is no verdict — either no target is
// configured or the fact needed to judge it is missing or contradictory. Callers therefore have a
// single check, and an unjudgeable ticket never lands in the met/breached counters.
function against(targetMin, elapsedMin, settled) {
  const target = Number(targetMin);
  if (!Number.isFinite(target) || target <= 0) return null;
  if (elapsedMin == null) return null;
  return {
    targetMin: target,
    elapsedMin,
    remainingMin: Math.max(0, target - elapsedMin),
    overdueMin: Math.max(0, elapsedMin - target),
    // Met is only claimable once the clock has stopped; an open ticket inside its target is
    // simply not breached yet.
    met: !!settled && elapsedMin <= target,
    breached: elapsedMin > target,
  };
}

// Evaluates one ticket. `targets` is the reception-type taxonomy item ({ slaFirstResponseMin,
// slaResolveMin }; either may be absent). `nowIso` is the reference instant for an unfinished
// ticket. Returns null values rather than zeros wherever the fact is missing.
function evaluate(issue, targets, nowIso) {
  const sla = normalizeSla(issue && issue.sla);
  const hasFacts = !!(issue && issue.sla && typeof issue.sla === "object");
  const receivedAt = receivedAtOf(issue);
  const resolvedAt = (issue && issue.resolvedAt) || null;
  const until = resolvedAt || nowIso;

  // An open hold span counts too — a ticket parked for three days must not look like three days
  // of handling. A hold still open when the ticket was resolved ends at resolvedAt.
  const openHold = Math.max(0, sla.holdSince ? (minutesBetween(sla.holdSince, until) || 0) : 0);
  const rawHold = Math.max(0, sla.holdMinutes) + openHold;

  // The window must run forwards to mean anything. A resolvedAt corrected to before the intake
  // gives a negative one: report "no figure" instead of a floored zero, which would otherwise be
  // averaged in as a perfectly fast ticket.
  const windowMinutes = minutesBetween(receivedAt, until);
  const measurable = windowMinutes != null && windowMinutes >= 0;
  // Hold can never exceed the window it is subtracted from, so the deduction is clamped to it.
  // When the clamp bites, the record contradicts itself — a hold outliving a resolvedAt that was
  // corrected backwards — and clamping alone would still read as zero handling time and a met
  // target. Such a ticket gets no figure at all, like a backwards window.
  const contradicted = measurable && rawHold > windowMinutes;
  const holdMinutes = measurable ? Math.min(rawHold, windowMinutes) : rawHold;
  const handlingMinutes = measurable && !contradicted ? windowMinutes - holdMinutes : null;

  // First response has to sit between intake and resolution. Anything else is an artefact —
  // an import that files a finished ticket today and back-dates only resolvedAt leaves exactly
  // that — and is reported as "no record" rather than as a months-long response.
  const answeredMinutes = sla.firstRespondedAt ? minutesBetween(receivedAt, sla.firstRespondedAt) : null;
  const answeredAfterResolve = !!sla.firstRespondedAt && !!resolvedAt
    && (minutesBetween(sla.firstRespondedAt, resolvedAt) || 0) < 0;
  const firstResponseMinutes = answeredMinutes == null || answeredMinutes < 0 || answeredAfterResolve ? null : answeredMinutes;

  const t = targets || {};
  return {
    receivedAt,
    resolvedAt,
    resolved: !!resolvedAt,
    onHold: !!sla.holdSince,
    hasFacts,
    holdMinutes,
    handlingMinutes,
    firstResponseMinutes,
    // The first-response target is measured against wall time: nothing is on hold before anyone
    // has looked at the ticket.
    firstResponse: against(t.slaFirstResponseMin, firstResponseMinutes, !!sla.firstRespondedAt),
    resolve: against(t.slaResolveMin, handlingMinutes, !!resolvedAt),
  };
}

module.exports = { applyStatusTransition, evaluate, minutesBetween, normalizeSla, pausesSla, receivedAtOf };
