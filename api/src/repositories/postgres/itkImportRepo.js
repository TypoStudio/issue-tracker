// itkImportRepo (PostgreSQL implementation) — the same contract as dynamo/itkImportRepo. Where dynamo
// uses a ConditionExpression, this uses a WHERE on the status and RETURNING: one row back means this
// caller made the transition.
const knex = require("./pool");

const JOB_KINDS = ["project", "docs"];
const toIso = (v) => (v == null ? null : (v instanceof Date ? v.toISOString() : new Date(v).toISOString()));

async function upsertOnlyIfPrepared(orgId, importId, insert, update) {
  const { rows } = await knex.raw(
    `INSERT INTO itk_imports (org_id, import_id, project_id, user_id, status, inline_keys, expires_at, created_at, updated_at)
     VALUES (:org_id, :import_id, :project_id, :user_id, :status, CAST(:inline_keys AS jsonb), :expires_at, :now, :now)
     ON CONFLICT (org_id, import_id) DO UPDATE
       SET status = :status, project_id = :project_id, user_id = :user_id, updated_at = :now ${update}
       WHERE itk_imports.status = 'prepared'
     RETURNING import_id`,
    { org_id: orgId, import_id: importId, ...insert },
  );
  return rows.length === 1;
}

// Merges, so a retried prepare cannot lose track of keys an earlier one handed out.
function upsertPrepared(orgId, { importId, projectId, userId, inlineKeys, expiresAt, now }) {
  return upsertOnlyIfPrepared(orgId, importId, {
    project_id: projectId, user_id: userId, status: "prepared",
    inline_keys: JSON.stringify(inlineKeys || []), expires_at: expiresAt, now,
  }, `, inline_keys = (SELECT COALESCE(jsonb_agg(DISTINCT e), CAST('[]' AS jsonb)) FROM jsonb_array_elements(itk_imports.inline_keys || EXCLUDED.inline_keys) e), expires_at = EXCLUDED.expires_at`);
}

function claimForCommit(orgId, { importId, projectId, userId, now }) {
  return upsertOnlyIfPrepared(orgId, importId, {
    project_id: projectId, user_id: userId, status: "committing",
    inline_keys: "[]", expires_at: now, now,
  }, "");
}

async function transition(orgId, importId, where, patch) {
  const rows = await knex("itk_imports")
    .where({ org_id: orgId, import_id: importId, ...where })
    .update(patch)
    .returning("import_id");
  return rows.length === 1;
}

const finish = (orgId, importId, status, now, issueIds = []) =>
  transition(orgId, importId, { status: "committing" }, { status, updated_at: now, issue_ids: JSON.stringify(issueIds) });
const release = (orgId, importId, now) => transition(orgId, importId, { status: "committing" }, { status: "prepared", updated_at: now });
const beginSweep = (orgId, importId, from, fromUpdatedAt, now) =>
  transition(orgId, importId, { status: from, updated_at: fromUpdatedAt }, { status: "sweeping", updated_at: now });
const endSweep = (orgId, importId, status, now, issueIds = []) =>
  transition(orgId, importId, { status: "sweeping" }, { status, updated_at: now, issue_ids: JSON.stringify(issueIds) });

const toRow = (row) => ({
  importId: row.import_id, projectId: row.project_id, userId: row.user_id, status: row.status, inlineKeys: row.inline_keys || [],
  expiresAt: toIso(row.expires_at), issueIds: row.issue_ids || [], updatedAt: toIso(row.updated_at),
  kind: row.kind || "issue", exportId: row.export_id || null, nextSeq: row.next_seq || 0, totalSeq: row.total_seq || 0,
  attempt: row.attempt || 0, commentCount: row.comment_count || 0, versionCount: row.version_count || 0, leaseUntil: toIso(row.lease_until), createdProject: row.created_project === true, abortState: row.abort_state || null,
});

async function get(orgId, importId) {
  const row = await knex("itk_imports").where({ org_id: orgId, import_id: importId }).first();
  return row ? toRow(row) : null;
}

// ── project imports ─────────────────────────────────────────────────────────────────────────────

async function createJob(orgId, { importId, projectId, userId, exportId, totalSeq, createdProject, now, status = "running", kind = "project" }) {
  const rows = await knex("itk_imports")
    .insert({ org_id: orgId, import_id: importId, project_id: projectId, user_id: userId, status, kind, export_id: exportId, next_seq: 1, total_seq: totalSeq, attempt: 0, created_project: createdProject === true, inline_keys: "[]", expires_at: now, created_at: now, updated_at: now })
    .onConflict(["org_id", "import_id"]).ignore()
    .returning("import_id");
  return rows.length === 1;
}

async function beginChunk(orgId, importId, seq, now, leaseUntil) {
  const rows = await knex("itk_imports")
    .where({ org_id: orgId, import_id: importId, status: "running", next_seq: seq })
    .where((q) => q.whereNull("lease_until").orWhere("lease_until", "<", now))
    .update({ lease_until: leaseUntil, updated_at: now, attempt: knex.raw("attempt + 1") })
    .returning("attempt");
  return rows.length === 1 ? rows[0].attempt : null;
}

function endChunk(orgId, importId, seq, now, advance, comments = 0, versions = 0) {
  return transition(orgId, importId, { status: "running", next_seq: seq }, { updated_at: now, lease_until: null, ...(advance ? { next_seq: seq + 1, attempt: 0, comment_count: knex.raw("comment_count + ?", [comments]), version_count: knex.raw("version_count + ?", [versions]) } : {}) });
}

async function reserveBytes(orgId, importId, bytes, max) {
  if (bytes > max) return false;
  const rows = await knex("itk_imports")
    .where({ org_id: orgId, import_id: importId, status: "running" })
    .where("bytes_reserved", "<=", max - bytes)
    .update({ bytes_reserved: knex.raw("bytes_reserved + ?", [bytes]) })
    .returning("import_id");
  return rows.length === 1;
}

async function putPreparedKeys(orgId, importId, seq, keys) {
  await knex("itk_import_chunks")
    .insert({ org_id: orgId, import_id: importId, seq, issue_ids: "[]", prepared_keys: JSON.stringify(keys) })
    .onConflict(["org_id", "import_id", "seq"]).merge(["prepared_keys"]);
}

async function putChunk(orgId, importId, seq, issueIds, issueRefs = {}) {
  await knex("itk_import_chunks")
    .insert({ org_id: orgId, import_id: importId, seq, issue_ids: JSON.stringify(issueIds), issue_refs: JSON.stringify(issueRefs) })
    .onConflict(["org_id", "import_id", "seq"]).merge(["issue_ids", "issue_refs"]);
}

async function getChunk(orgId, importId, seq) {
  const row = await knex("itk_import_chunks").where({ org_id: orgId, import_id: importId, seq }).first();
  return row ? { issueIds: row.issue_ids || [], issueRefs: row.issue_refs || {}, preparedKeys: row.prepared_keys || [] } : null;
}

async function deleteChunks(orgId, importId) {
  await knex("itk_import_chunks").where({ org_id: orgId, import_id: importId }).delete();
}

async function transitionJob(orgId, importId, from, to, now, abortState, { leaseFree = false } = {}) {
  let q = knex("itk_imports").where({ org_id: orgId, import_id: importId, status: from });
  if (leaseFree) q = q.where((w) => w.whereNull("lease_until").orWhere("lease_until", "<", now));
  const rows = await q
    .update({ status: to, updated_at: now, ...(abortState !== undefined ? { abort_state: JSON.stringify(abortState) } : {}) })
    .returning("import_id");
  return rows.length === 1;
}

async function findRunning(orgId, exportId, userId) {
  const row = await knex("itk_imports").where({ org_id: orgId, status: "running", export_id: exportId, user_id: userId }).whereIn("kind", JOB_KINDS).first();
  return row ? toRow(row) : null;
}

async function listCommittedByExport(orgId, exportId) {
  const rows = await knex("itk_imports").where({ org_id: orgId, status: "committed", export_id: exportId }).whereIn("kind", JOB_KINDS);
  return rows.map(toRow);
}

async function listJobsByProject(orgId, projectId) {
  const rows = await knex("itk_imports").where({ org_id: orgId, project_id: projectId }).whereIn("kind", JOB_KINDS);
  return rows.map(toRow);
}

async function listStaleJobs(orgId, runningBefore, abortingBefore, limit) {
  const rows = await knex("itk_imports").where({ org_id: orgId }).whereIn("kind", JOB_KINDS)
    .where((q) => q
      .where((a) => a.where("status", "running").where("updated_at", "<", runningBefore))
      .orWhere((b) => b.whereIn("status", ["aborting", "starting"]).where("updated_at", "<", abortingBefore)))
    .limit(limit);
  return rows.map(toRow);
}

async function listSweepable(orgId, now, staleBefore, limit) {
  const rows = await knex("itk_imports")
    .where({ org_id: orgId })
    .where((q) => q
      .where((a) => a.where("status", "prepared").where("expires_at", "<", now))
      .orWhere((b) => b.whereIn("status", ["committing", "sweeping"]).where("updated_at", "<", staleBefore)))
    .limit(limit);
  return rows.map((r) => ({ importId: r.import_id, projectId: r.project_id, inlineKeys: r.inline_keys || [], status: r.status, updatedAt: toIso(r.updated_at) }));
}

async function lockExport(orgId, { projectId, exportId, importId, now, lockedUntil }) {
  const { rows } = await knex.raw(
    `INSERT INTO itk_import_locks (org_id, project_id, export_id, import_id, locked_until)
     VALUES (:org_id, :project_id, :export_id, :import_id, :locked_until)
     ON CONFLICT (org_id, project_id, export_id) DO UPDATE
       SET import_id = EXCLUDED.import_id, locked_until = EXCLUDED.locked_until
       WHERE itk_import_locks.locked_until < :now
     RETURNING import_id`,
    { org_id: orgId, project_id: projectId, export_id: exportId, import_id: importId, locked_until: lockedUntil, now },
  );
  return rows.length === 1;
}

async function isLocked(orgId, { projectId, exportId, now }) {
  const row = await knex("itk_import_locks").where({ org_id: orgId, project_id: projectId, export_id: exportId }).where("locked_until", ">=", now).first();
  return !!row;
}

async function unlockExport(orgId, { projectId, exportId, importId }) {
  await knex("itk_import_locks").where({ org_id: orgId, project_id: projectId, export_id: exportId, import_id: importId }).delete();
}

module.exports = { upsertPrepared, claimForCommit, finish, release, beginSweep, endSweep, get, listSweepable, lockExport, isLocked, unlockExport, createJob, beginChunk, endChunk, reserveBytes, putPreparedKeys, putChunk, getChunk, deleteChunks, transitionJob, findRunning, listCommittedByExport, listJobsByProject, listStaleJobs };
