// runRepo (PostgreSQL implementation) — same contract as dynamo/runRepo.
//
// Tables: agent_runs · agent_run_events (migration 20260814010000_agent_runs.js)
//   First-class columns are the ones queried or ordered on; the variable body of a run lives in
//   `data`, and an event's in `payload`, so a new field on either does not need a migration.
//
// Interface contract: column names never leak. Inputs and outputs are camelCase domain objects
// identical to the dynamo implementation's.

"use strict";

const knex = require("./pool");

// Columns promoted out of `data`. Everything else round-trips through the jsonb blob.
const RUN_COLUMNS = new Set([
  "runId",
  "orgId",
  "actorId",
  "actorType",
  "status",
  "intent",
  "question",
  "createdAt",
  "updatedAt",
  "finishedAt",
]);

const COLUMN_OF = {
  runId: "run_id",
  orgId: "org_id",
  actorId: "actor_id",
  actorType: "actor_type",
  status: "status",
  intent: "intent",
  question: "question",
  createdAt: "created_at",
  updatedAt: "updated_at",
  finishedAt: "finished_at",
};

function toIso(v) {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function clampLimit(limit, def = 20, max = 100) {
  return Math.min(Math.max(parseInt(limit, 10) || def, 1), max);
}

// domain run → { row, data }
function splitRun(run) {
  const row = {};
  const data = {};
  for (const [k, v] of Object.entries(run)) {
    if (RUN_COLUMNS.has(k)) row[COLUMN_OF[k]] = v;
    else data[k] = v;
  }
  return { row, data };
}

// row → domain run (the dynamo item shape)
function rebuildRun(row) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    runId: row.run_id,
    orgId: row.org_id,
    actorId: row.actor_id,
    actorType: row.actor_type,
    status: row.status,
    intent: row.intent,
    question: row.question,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    finishedAt: toIso(row.finished_at),
  };
}

function rebuildEvent(row) {
  if (!row) return null;
  return {
    ...(row.payload || {}),
    seq: row.seq,
    type: row.type,
    createdAt: toIso(row.created_at),
  };
}

// ── Runs ───────────────────────────────────────────────────────────────────

async function createRun(run) {
  const { row, data } = splitRun(run);
  const [inserted] = await knex("agent_runs")
    .insert({ ...row, data })
    .returning("*");
  return rebuildRun(inserted);
}

async function getRun(orgId, runId) {
  const row = await knex("agent_runs").where({ run_id: runId, org_id: orgId }).first();
  return rebuildRun(row);
}

async function updateRun(orgId, runId, patch) {
  const { row, data } = splitRun(patch);
  const update = { ...row, updated_at: knex.fn.now() };
  // The jsonb body is merged rather than replaced, so a caller patching one field does not have
  // to read the run first and send the whole blob back.
  if (Object.keys(data).length) {
    update.data = knex.raw("COALESCE(agent_runs.data, '{}'::jsonb) || ?::jsonb", [
      JSON.stringify(data),
    ]);
  }
  const [updated] = await knex("agent_runs")
    .where({ run_id: runId, org_id: orgId })
    .update(update)
    .returning("*");
  return rebuildRun(updated);
}

async function listRuns(orgId, { limit = 20, cursor, actorId } = {}) {
  const take = clampLimit(limit);
  let q = knex("agent_runs")
    .where({ org_id: orgId })
    .orderBy("created_at", "desc")
    .orderBy("run_id", "desc")
    .limit(take + 1); // one extra row answers "is there a next page" without a second query
  if (actorId) q = q.where({ actor_id: actorId });

  // Keyset cursor rather than OFFSET: runs are appended constantly while the panel is open, and
  // an offset page would skip or repeat rows as they arrive.
  if (cursor) {
    try {
      const { ts, id } = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
      if (ts) {
        q = q.whereRaw("(created_at, run_id) < (?, ?)", [ts, id || ""]);
      }
    } catch { /* a malformed cursor just starts from the top */ }
  }

  const rows = await q;
  const page = rows.slice(0, take);
  const last = page[page.length - 1];
  return {
    items: page.map(rebuildRun),
    nextCursor:
      rows.length > take && last
        ? Buffer.from(
            JSON.stringify({ ts: toIso(last.created_at), id: last.run_id })
          ).toString("base64")
        : null,
  };
}

// ── Run events ─────────────────────────────────────────────────────────────

async function appendEvent(orgId, runId, event) {
  const { seq, type, createdAt, ...payload } = event;
  const [inserted] = await knex("agent_run_events")
    .insert({
      run_id: runId,
      seq,
      type,
      payload,
      ...(createdAt ? { created_at: createdAt } : {}),
    })
    .returning("*");
  return rebuildEvent(inserted);
}

async function listEvents(orgId, runId, { limit = 200 } = {}) {
  const rows = await knex("agent_run_events")
    .where({ run_id: runId })
    .orderBy("seq", "asc")
    .limit(clampLimit(limit, 200, 1000));
  return rows.map(rebuildEvent);
}

async function deleteRun(orgId, runId) {
  // agent_run_events cascades on the FK.
  const deleted = await knex("agent_runs").where({ run_id: runId, org_id: orgId }).del();
  return { deleted };
}

module.exports = {
  createRun,
  getRun,
  updateRun,
  listRuns,
  appendEvent,
  listEvents,
  deleteRun,
};
