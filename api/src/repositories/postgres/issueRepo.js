// issueRepo (PostgreSQL implementation) — access to the issues and issue_assignees tables only.
// The same contract as Phase 1's dynamo/issueRepo.js: identical methods, signatures and returned domain objects.
// Inputs and outputs are camelCase domain objects with no storage-internal keys (PK/SK/GSI).
//
// issues columns → domain mapping:
//   first-class column (snake_case)  domain field (camelCase)
//   ──────────────────────────  ─────────────────────────
//   id                          id
//   org_id                      orgId
//   project_id                  projectId
//   code                        code
//   parent_id                   parentId        (FK issues; empty → NULL)
//   title                       title
//   status                      status
//   type                        type
//   priority                    priority
//   assignee_id                 assigneeId      (FK users; empty → NULL — formerly GSI1)
//   release_id                  releaseId       (FK releases; empty → NULL)
//   start_date / end_date       startDate / endDate  (text 'YYYY-MM-DD')
//   sub_seq                     subSeq
//   created_at / updated_at     createdAt / updatedAt (ISO strings)
//   tags  (text[])              tags            (dedicated column)
//   custom (jsonb)              customFields    (dedicated column holding custom field values)
//   data  (jsonb)              every remaining domain field (description, attachments,
//                               activities, comments, assigneeIds and so on)
//
// Secondary assignees (assigneeIds[1..]) live in the issue_assignees join table, the equivalent of Dynamo's ASSIGN# references.

const knex = require("./pool");
// Reused by the updateWithActivity transaction for the activity-log INSERT (a reference within the same backend, no cycle).
const activityRepo = require("./activityRepo");

// Not changeable through a partial patch, matching dynamo's IMMUTABLE set. In PG the GSIs and PK are plain indexes, so nothing is derived.
const IMMUTABLE = new Set(["id", "orgId", "projectId", "createdAt", "updatedAt"]);

// FK columns with SET NULL — an empty string would violate the constraint, so it is coerced to NULL.
function nullIfEmpty(v) {
  return v === "" || v === undefined ? null : v;
}

function toIso(val) {
  if (!val) return val;
  return val instanceof Date ? val.toISOString() : val;
}

// DB row → domain object: spread the data jsonb first, then overwrite with the first-class and dedicated columns, which win.
function rowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    code: row.code,
    parentId: row.parent_id,
    title: row.title,
    status: row.status,
    type: row.type,
    priority: row.priority,
    assigneeId: row.assignee_id,
    releaseId: row.release_id,
    startDate: row.start_date,
    endDate: row.end_date,
    subSeq: row.sub_seq,
    tags: row.tags || [],
    // IST-91: older rows hold a validation result ([] or [{ key, code }]) here instead of values.
    customFields: row.custom && typeof row.custom === "object" && !Array.isArray(row.custom) ? row.custom : {},
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain object → { cols, custom, tags, extra }.
//   cols: the first-class issues columns (snake_case)  /  custom: custom field values  /  tags: the tag array
//   extra: everything else, stored in the data jsonb
function splitDomain(domain) {
  const cols = {};
  let custom;
  let tags;
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    switch (k) {
      case "id": cols.id = v; break;
      case "orgId": cols.org_id = v; break;
      case "projectId": cols.project_id = v; break;
      case "code": cols.code = v; break;
      case "parentId": cols.parent_id = nullIfEmpty(v); break;
      case "title": cols.title = v; break;
      case "status": cols.status = v; break;
      case "type": cols.type = v; break;
      case "priority": cols.priority = v; break;
      case "assigneeId": cols.assignee_id = nullIfEmpty(v); break;
      case "releaseId": cols.release_id = nullIfEmpty(v); break;
      case "startDate": cols.start_date = v; break;
      case "endDate": cols.end_date = v; break;
      case "subSeq": cols.sub_seq = v; break;
      case "tags": tags = Array.isArray(v) ? v : []; break;
      case "customFields": custom = v || {}; break;
      // On create, an explicit domain timestamp is preserved, exactly as dynamo stored createdAt verbatim.
      // Without one the DB default (now()) applies. The update path does not use splitDomain and handles IMMUTABLE itself.
      case "createdAt": if (v !== undefined) cols.created_at = v; break;
      case "updatedAt": if (v !== undefined) cols.updated_at = v; break;
      default: extra[k] = v;
    }
  }
  return { cols, custom, tags, extra };
}

// Opaque base64 keyset cursor { ts, id }, following the same convention as activityRepo.
function decodeCursor(cursor) {
  if (!cursor) return undefined;
  try {
    const obj = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
    return obj && obj.id ? obj : undefined;
  } catch {
    return undefined;
  }
}
function encodeCursor(row) {
  if (!row) return null;
  // The column's full text: a Date drops microseconds, and the next page would start at the same row.
  return Buffer.from(JSON.stringify({ ts: row.cursor_ts, id: row.id })).toString("base64");
}

// ── Single item ────────────────────────────────────────────────────────────

async function getById(orgId, projectId, issueId) {
  const row = await knex("issues")
    .where({ id: issueId, org_id: orgId, project_id: projectId })
    .first();
  return rowToDomain(row || null);
}

// issue: the domain object including id and createdAt. The orgId and projectId parameters take precedence.
async function create(orgId, projectId, issue) {
  const domain = { ...issue, orgId, projectId };
  const { cols, custom, tags, extra } = splitDomain(domain);
  const insertRow = { ...cols, data: JSON.stringify(extra) };
  if (custom !== undefined) insertRow.custom = JSON.stringify(custom);
  if (tags !== undefined) insertRow.tags = tags;
  try {
    const [row] = await knex("issues").insert(insertRow).returning("*");
    return rowToDomain(row);
  } catch (err) {
    // Two requests picked the same next number; issueManagerService.createIssue retries with another.
    if (err && err.code === "23505" && err.constraint === "issues_org_code_unique") {
      const e = new Error(`Issue code already taken: ${domain.code}`);
      e.statusCode = 409; e.errorCode = "ISSUE_CODE_TAKEN"; e.issueCode = domain.code;
      throw e;
    }
    throw err;
  }
}

// Turns a partial patch into an issues UPDATE object. Shared by update() and updateWithActivity().
function buildUpdateObj(patch) {
  const colUpdates = {};
  const extraUpdates = {};
  let customReplace;

  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    switch (k) {
      case "code": colUpdates.code = v; break;
      case "parentId": colUpdates.parent_id = nullIfEmpty(v); break;
      case "title": colUpdates.title = v; break;
      case "status": colUpdates.status = v; break;
      case "type": colUpdates.type = v; break;
      case "priority": colUpdates.priority = v; break;
      case "assigneeId": colUpdates.assignee_id = nullIfEmpty(v); break;
      case "releaseId": colUpdates.release_id = nullIfEmpty(v); break;
      case "startDate": colUpdates.start_date = v; break;
      case "endDate": colUpdates.end_date = v; break;
      case "subSeq": colUpdates.sub_seq = v; break;
      case "tags": colUpdates.tags = Array.isArray(v) ? v : []; break;
      case "customFields": customReplace = v || {}; break;
      default: extraUpdates[k] = v;
    }
  }

  colUpdates.updated_at = knex.fn.now();
  if (customReplace !== undefined) colUpdates.custom = JSON.stringify(customReplace);

  const hasExtra = Object.keys(extraUpdates).length > 0;
  return hasExtra
    ? { ...colUpdates, data: knex.raw("data || ?::jsonb", [JSON.stringify(extraUpdates)]) }
    : colUpdates;
}

// Partial patch SET: automatic updatedAt and protected immutable keys. Rebuilt from RETURNING, the equivalent of dynamo's ALL_NEW.
async function update(orgId, projectId, issueId, patch) {
  const [row] = await knex("issues")
    .where({ id: issueId, org_id: orgId, project_id: projectId })
    .update(buildUpdateObj(patch))
    .returning("*");
  return rowToDomain(row || null);
}

// Writes the issue patch and the activity event atomically in one transaction — both succeed or both roll back.
// activityOrgId feeds activity.org_id (a NOT NULL FK) and is kept separate because legacy rows may differ from the issue's orgId.
async function updateWithActivity(orgId, projectId, issueId, patch, event, activityOrgId = orgId) {
  return knex.transaction(async (trx) => {
    const [row] = await trx("issues")
      .where({ id: issueId, org_id: orgId, project_id: projectId })
      .update(buildUpdateObj(patch))
      .returning("*");
    await activityRepo.recordTx(trx, activityOrgId, projectId, event);
    return rowToDomain(row || null);
  });
}

// Deletes the issue body only; issue_assignees is cleaned up by deleteAssigneeRefs or FK CASCADE.
async function remove(orgId, projectId, issueId) {
  await knex("issues")
    .where({ id: issueId, org_id: orgId, project_id: projectId })
    .delete();
}

// ── Lists and indexes ──────────────────────────────────────────────────────

// One page of a project's issue bodies via issues_project_idx, continued through a keyset cursor on (created_at, id).
// Returns { items, nextCursor } with an opaque base64 cursor round-trip. Without a limit it returns everything.
async function listByProject(orgId, projectId, { limit, cursor } = {}) {
  const lim = Number.isFinite(limit) && limit > 0 ? limit : null;
  const cur = decodeCursor(cursor);
  let q = knex("issues")
    .select("*", knex.raw("created_at::text as cursor_ts"))
    .where({ org_id: orgId, project_id: projectId })
    .orderBy([
      { column: "created_at", order: "asc" },
      { column: "id", order: "asc" },
    ]);
  if (cur) q = q.whereRaw("(created_at, id) > (?::timestamptz, ?)", [cur.ts, cur.id]);
  if (lim) q = q.limit(lim + 1);
  const rows = await q;
  if (!lim) return { items: rows.map(rowToDomain), nextCursor: null };
  const hasMore = rows.length > lim;
  const page = hasMore ? rows.slice(0, lim) : rows;
  return {
    items: page.map(rowToDomain),
    nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
  };
}

// Exact top-level issue-number lookup used by quick search. The code itself is immutable even when
// a project prefix changes, so suffix matching is safer than rebuilding candidate codes from the
// projects' current prefixes.
async function listByCodeNumber(orgId, projectIds, number) {
  let q = knex("issues")
    .where({ org_id: orgId })
    .whereRaw("code LIKE ?", [`%-${number}`]);
  if (Array.isArray(projectIds) && projectIds.length) q = q.whereIn("project_id", projectIds);
  else if (Array.isArray(projectIds)) return [];
  const rows = await q;
  return rows.map(rowToDomain);
}

// Every issue body in a project, in a single query. Feeds in-memory work such as search, tags and code lookups.
async function listAllByProject(orgId, projectId) {
  const rows = await knex("issues")
    .where({ org_id: orgId, project_id: projectId })
    .orderBy([
      { column: "created_at", order: "asc" },
      { column: "id", order: "asc" },
    ]);
  return rows.map(rowToDomain);
}

// Issues by primary assignee via issues_assignee_idx (formerly GSI1 on assignee_id). Returns issue bodies.
async function listByAssignee(orgId, userId) {
  const rows = await knex("issues")
    .where({ org_id: orgId, assignee_id: userId })
    .orderBy([
      { column: "created_at", order: "asc" },
      { column: "id", order: "asc" },
    ]);
  return rows.map(rowToDomain);
}

// Aggregate fields for every issue body in the org via issues_org_created_idx (formerly GSI2 / OrgAggIndex).
// A light projection for dashboard, sidebar and tag aggregation — just the needed columns plus data->assigneeIds.
function rowToAgg(row) {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    projectId: row.project_id,
    status: row.status,
    type: row.type,
    priority: row.priority,
    assigneeId: row.assignee_id,
    assigneeIds: Array.isArray(row.assignee_ids) ? row.assignee_ids : undefined,
    parentId: row.parent_id,
    releaseId: row.release_id,
    startDate: row.start_date,
    endDate: row.end_date,
    tags: row.tags || [],
    createdAt: toIso(row.created_at),
  };
}

async function aggregateByOrg(orgId) {
  const rows = await knex("issues")
    .where({ org_id: orgId })
    .select(
      "id", "code", "title", "project_id", "status", "type", "priority",
      "assignee_id", "parent_id", "release_id", "start_date", "end_date",
      "tags", "created_at",
      knex.raw("data -> 'assigneeIds' as assignee_ids")
    )
    .orderBy("created_at", "asc");
  return rows.map(rowToAgg);
}

// ── Secondary-assignee references (issue_assignees, formerly ASSIGN#) ──────

// Syncs the issue_assignees rows by diffing prevIds against nextIds and inserting or deleting accordingly.
async function syncAssigneeRefs(orgId, projectId, issueId, prevIds, nextIds) {
  const prev = new Set(prevIds || []);
  const next = new Set(nextIds || []);
  const toAdd = [...next].filter(x => x && !prev.has(x));
  const toDel = [...prev].filter(x => x && !next.has(x));

  if (toDel.length) {
    await knex("issue_assignees")
      .where({ issue_id: issueId })
      .whereIn("user_id", toDel)
      .delete();
  }
  if (toAdd.length) {
    await knex("issue_assignees")
      .insert(toAdd.map(uid => ({
        issue_id: issueId,
        user_id: uid,
        org_id: orgId,
        project_id: projectId,
      })))
      .onConflict(["issue_id", "user_id"])
      .ignore();
  }
}

// Clears every issue_assignees row for one issue. Used by the issue-delete cascade.
async function deleteAssigneeRefs(orgId, projectId, issueId) {
  await knex("issue_assignees").where({ issue_id: issueId }).delete();
}

// ── Participant (INVOLVED) index — the issue_participants join table, matching Dynamo's INVOLVED_REF ──
async function addInvolvedRefs(orgId, projectId, issueId, userIds) {
  const uids = [...new Set((userIds || []).filter(Boolean))];
  if (!uids.length) return;
  await knex("issue_participants")
    .insert(uids.map(uid => ({ issue_id: issueId, user_id: uid, org_id: orgId, project_id: projectId })))
    .onConflict(["issue_id", "user_id"])
    .ignore();
}

// Returns issue references by participant as { projectId, issueId }; the service resolves the bodies with getIssue, keeping the contract backend-agnostic.
async function listByInvolved(orgId, userId) {
  const rows = await knex("issue_participants").where({ org_id: orgId, user_id: userId }).select("issue_id", "project_id");
  return rows.map(r => ({ issueId: r.issue_id, projectId: r.project_id }));
}

async function deleteInvolvedRefs(orgId, projectId, issueId) {
  await knex("issue_participants").where({ issue_id: issueId }).delete();
}

// ── Per-project counts and deletion (purge cascade) ────────────────────────

async function _count(table, where) {
  const row = await knex(table).where(where).count({ c: "*" }).first();
  return Number(row?.c || 0);
}

// Per-project count aggregation, same contract as dynamo's countsByProject. Sub-issues, comments, attachments and tags
// come from the body rows, while links, suggestions, webhooks, secondary assignees and mentions are COUNTed per table (scoped by org_id, or src_project_id for mentions).
async function countsByProject(orgId, projectId) {
  const rows = await knex("issues")
    .where({ org_id: orgId, project_id: projectId })
    .select(
      "parent_id",
      "tags",
      knex.raw("data -> 'comments' as comments"),
      knex.raw("data -> 'attachments' as attachments")
    );
  let issues = 0, subIssues = 0, comments = 0, attCount = 0, attBytes = 0;
  const tags = new Set();
  const addAtts = (arr) => {
    for (const a of (Array.isArray(arr) ? arr : [])) { attCount += 1; attBytes += Number(a.fileSize) || 0; }
  };
  for (const r of rows) {
    issues += 1;
    if (r.parent_id) subIssues += 1;
    for (const tg of (Array.isArray(r.tags) ? r.tags : [])) tags.add(tg);
    const cmts = Array.isArray(r.comments) ? r.comments : [];
    comments += cmts.length;
    addAtts(r.attachments);
    for (const c of cmts) addAtts(c.attachments);
  }
  const [links, suggestions, webhooks, assignRefs, mentions] = await Promise.all([
    _count("issue_links", { org_id: orgId, project_id: projectId }),
    _count("suggestions", { org_id: orgId, project_id: projectId }),
    _count("webhooks", { org_id: orgId, project_id: projectId }),
    _count("issue_assignees", { org_id: orgId, project_id: projectId }),
    _count("mentions", { org_id: orgId, src_project_id: projectId }),
  ]);
  return { issues, links, suggestions, webhooks, assignRefs, mentions, subIssues, comments, attCount, attBytes, tags: [...tags] };
}

// Deletes all of a project's issues in one DELETE. FK ON DELETE CASCADE clears issue_assignees, issue_links,
// suggestions and the mentions sourced here. No batching is needed, so it always returns { done:true }, matching dynamo's contract.
async function deleteByProjectBatch(orgId, projectId, _opts = {}) {
  // git_refs has no FK to issues, so it is cleared here: dynamo keeps GITREF items in the project partition,
  // which its deleteByProjectBatch wipes whole.
  await knex("git_refs").where({ org_id: orgId, project_id: projectId }).delete();
  const deleted = await knex("issues").where({ org_id: orgId, project_id: projectId }).delete();
  return { deleted, done: true };
}

// Deletes the mentions sourced from this project. Deleting the issues already clears them through the src_issue_id FK CASCADE,
// but an explicit DELETE keeps this idempotent (returning 0 when already empty). Same contract as dynamo.
async function deleteMentionsByProjectBatch(orgId, projectId, _opts = {}) {
  const deleted = await knex("mentions").where({ org_id: orgId, src_project_id: projectId }).delete();
  return { deleted, done: true };
}

// ── Project move ───────────────────────────────────────────────────────────

// Changes the issue body's project_id and refreshes updated_at. Returns the moved domain object, or null when absent.
async function move(orgId, oldProjectId, newProjectId, issueId) {
  const [row] = await knex("issues")
    .where({ id: issueId, org_id: orgId, project_id: oldProjectId })
    .update({ project_id: newProjectId, updated_at: knex.fn.now() })
    .returning("*");
  return rowToDomain(row || null);
}

module.exports = {
  getById,
  create,
  update,
  updateWithActivity,
  delete: remove,
  listByProject,
  listAllByProject,
  listByCodeNumber,
  listByAssignee,
  aggregateByOrg,
  syncAssigneeRefs,
  deleteAssigneeRefs,
  addInvolvedRefs,
  listByInvolved,
  deleteInvolvedRefs,
  countsByProject,
  deleteByProjectBatch,
  deleteMentionsByProjectBatch,
  move,
};
