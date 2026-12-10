// documentRepo (PostgreSQL implementation) — documents/versions access only.
// Same contract as dynamo/documentRepo.js: I/O is domain objects without PK/SK.
//
// documents table columns → domain mapping:
//   column (snake_case)        domain field (camelCase)
//   ─────────────────────────  ──────────────────────
//   id                         id
//   org_id                     orgId
//   space_id                   spaceId
//   parent_id                  parentId
//   title                      title
//   body_html                  bodyHtml
//   visibility                 visibility
//   created_at (timestamptz)   createdAt (ISO string)
//   updated_at (timestamptz)   updatedAt (ISO string)
//   data (jsonb)               everything else (bodyFormat/order/teamId/links/createdBy/...)
//
// Link index: forward links live in data.links (jsonb string array) written by
// the service before create/update; listBacklinks queries with jsonb containment,
// so replaceLinks is a no-op here (kept for contract parity with dynamo).

const knex = require("./pool");

// Immutable keys on update (same as dynamo IMMUTABLE).
const IMMUTABLE = new Set(["id", "orgId", "spaceId", "createdAt", "createdBy"]);

function toIso(val) {
  if (!val) return val;
  return val instanceof Date ? val.toISOString() : val;
}

function rowToDomain(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id: row.id,
    orgId: row.org_id,
    spaceId: row.space_id,
    parentId: row.parent_id,
    title: row.title,
    bodyHtml: row.body_html,
    visibility: row.visibility,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Domain object → { cols, extra }: first-class columns vs data jsonb.
function splitDomain(domain) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(domain)) {
    if (k === "id") cols.id = v;
    else if (k === "orgId") cols.org_id = v;
    else if (k === "spaceId") cols.space_id = v;
    else if (k === "parentId") cols.parent_id = v ?? null;
    else if (k === "title") cols.title = v;
    else if (k === "bodyHtml") cols.body_html = v;
    else if (k === "visibility") cols.visibility = v;
    else if (k === "createdAt") {
      // Kept as given, so a document moved from elsewhere keeps its dates. Absent means the DB default.
      if (v) cols.created_at = v;
    } else if (k === "updatedAt") {
      if (v) cols.updated_at = v;
    } else {
      extra[k] = v;
    }
  }
  return { cols, extra };
}

async function listBySpace(orgId, spaceId) {
  const rows = await knex("documents")
    .where({ org_id: orgId, space_id: spaceId })
    .orderBy("created_at", "asc");
  return rows.map(rowToDomain);
}

async function getById(orgId, spaceId, docId) {
  const row = await knex("documents")
    .where({ id: docId, org_id: orgId, space_id: spaceId })
    .first();
  return rowToDomain(row || null);
}

// One page of a space's documents, continued through a keyset cursor on (created_at, id). The cursor
// holds the column's full text: a Date drops the microseconds a DB default has, and the next page
// would then start at the same row.
async function listPage(orgId, spaceId, { limit, cursor } = {}) {
  let q = knex("documents").select("*", knex.raw("created_at::text as cursor_ts")).where({ org_id: orgId, space_id: spaceId }).orderBy([{ column: "created_at", order: "asc" }, { column: "id", order: "asc" }]);
  if (cursor) {
    const { ts, id } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    q = q.whereRaw("(created_at, id) > (?::timestamptz, ?)", [ts, id]);
  }
  if (limit) q = q.limit(limit + 1);
  const rows = await q;
  const hasMore = !!limit && rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  return { items: page.map(rowToDomain), nextCursor: hasMore ? Buffer.from(JSON.stringify({ ts: last.cursor_ts, id: last.id })).toString("base64url") : null };
}

// The tree only: ids, parents, codes and order, without the bodies.
async function listTree(orgId, spaceId) {
  const rows = await knex("documents").where({ org_id: orgId, space_id: spaceId }).select("id", "parent_id", knex.raw("data->>'code' as code"), knex.raw("data->'order' as ord"));
  return rows.map((r) => ({ id: r.id, parentId: r.parent_id || null, code: r.code || "", order: Number(r.ord) || 0 }));
}

async function create(orgId, spaceId, doc) {
  const domain = { ...doc, orgId, spaceId };
  const { cols, extra } = splitDomain(domain);
  const [row] = await knex("documents")
    .insert({ ...cols, data: JSON.stringify(extra) })
    .returning("*");
  return rowToDomain(row);
}

// Partial update of patch keys only. updatedAt automatic. Returns ALL_NEW (dynamo-shaped).
async function update(orgId, spaceId, docId, patch) {
  const colUpdates = {};
  const extraUpdates = {};

  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    if (k === "parentId") colUpdates.parent_id = v ?? null;
    else if (k === "title") colUpdates.title = v;
    else if (k === "bodyHtml") colUpdates.body_html = v;
    else if (k === "visibility") colUpdates.visibility = v;
    else if (k === "createdAt" || k === "updatedAt") {
      // ignored: timestamps are managed automatically
    } else {
      extraUpdates[k] = v;
    }
  }

  colUpdates.updated_at = knex.fn.now();

  const hasExtra = Object.keys(extraUpdates).length > 0;
  const updateObj = hasExtra
    ? { ...colUpdates, data: knex.raw("data || ?::jsonb", [JSON.stringify(extraUpdates)]) }
    : colUpdates;

  const [row] = await knex("documents")
    .where({ id: docId, org_id: orgId, space_id: spaceId })
    .update(updateObj)
    .returning("*");
  return rowToDomain(row || null);
}

// Moves docs (bodies + versions + comments + reactions) to another space of the
// same org. Backlinks live in data->'links' (doc ids), unaffected by the move.
async function moveDocs(orgId, fromSpaceId, toSpaceId, docIds) {
  if (!Array.isArray(docIds) || !docIds.length) return;
  await knex("documents").where({ org_id: orgId, space_id: fromSpaceId }).whereIn("id", docIds).update({ space_id: toSpaceId });
  for (const table of ["document_versions", "document_comments", "document_reactions"]) {
    await knex(table).where({ org_id: orgId, space_id: fromSpaceId }).whereIn("doc_id", docIds).update({ space_id: toSpaceId });
  }
}

async function remove(orgId, spaceId, docId) {
  // document_versions rows die via FK ON DELETE CASCADE.
  await knex("documents")
    .where({ id: docId, org_id: orgId, space_id: spaceId })
    .delete();
}

// version: { ts, title, bodyHtml, bodyFormat, updatedBy, updatedByName }
async function putVersion(orgId, spaceId, docId, version) {
  const { ts, title, bodyHtml, ...rest } = version;
  await knex("document_versions")
    .insert({
      doc_id: docId,
      org_id: orgId,
      space_id: spaceId,
      ts,
      title,
      body_html: bodyHtml,
      data: JSON.stringify(rest),
    })
    .onConflict(["doc_id", "ts"])
    .merge();
  return { ...version, docId, orgId, spaceId };
}

function versionRowToDomain(row, { withBody = true } = {}) {
  const data = row.data || {};
  const out = {
    ...data,
    docId: row.doc_id,
    orgId: row.org_id,
    spaceId: row.space_id,
    ts: row.ts,
    title: row.title,
  };
  if (withBody) out.bodyHtml = row.body_html;
  return out;
}

// Version metadata list (bodyHtml excluded), newest first.
async function listVersions(orgId, spaceId, docId) {
  const rows = await knex("document_versions")
    .where({ doc_id: docId, org_id: orgId, space_id: spaceId })
    .orderBy("ts", "desc");
  return rows.map((r) => versionRowToDomain(r, { withBody: false }));
}

async function getVersion(orgId, spaceId, docId, ts) {
  const row = await knex("document_versions")
    .where({ doc_id: docId, org_id: orgId, space_id: spaceId, ts })
    .first();
  return row ? versionRowToDomain(row) : null;
}

// No-op: forward links are persisted in data.links by the service write path.
async function replaceLinks(_orgId, _spaceId, _docId, _targetIds) {}

// Documents whose data.links array contains docId.
async function listBacklinks(orgId, docId) {
  const rows = await knex("documents")
    .where({ org_id: orgId })
    .whereRaw("data->'links' @> ?::jsonb", [JSON.stringify([docId])]);
  return rows.map((r) => ({
    id: r.id,
    spaceId: r.space_id,
    title: r.title,
    updatedAt: toIso(r.updated_at),
  }));
}

// ── comments ─────────────────────────────────────────────────────────────────
// comment: { id, ts, authorId, authorName, body }

function commentRowToDomain(row) {
  return {
    id: row.id,
    docId: row.doc_id,
    orgId: row.org_id,
    spaceId: row.space_id,
    ts: row.ts,
    authorId: row.author_id,
    authorName: row.author_name,
    body: row.body,
    attachments: row.attachments || [],
    updatedAt: row.updated_at || null,
    ...(row.imported_marker ? { importedMarker: true } : {}),
  };
}

async function listComments(orgId, spaceId, docId) {
  const rows = await knex("document_comments")
    .where({ doc_id: docId, org_id: orgId, space_id: spaceId })
    .orderBy("ts", "asc");
  return rows.map(commentRowToDomain);
}

async function addComment(orgId, spaceId, docId, comment) {
  await knex("document_comments").insert({
    id: comment.id,
    doc_id: docId,
    org_id: orgId,
    space_id: spaceId,
    ts: comment.ts,
    author_id: comment.authorId || null,
    author_name: comment.authorName || null,
    body: comment.body,
    attachments: comment.attachments ? JSON.stringify(comment.attachments) : null,
    imported_marker: comment.importedMarker === true,
  });
  return { ...comment, docId, orgId, spaceId };
}

// patch: { body, updatedAt, attachments? }. Returns the updated comment (null if missing).
async function updateComment(orgId, spaceId, docId, commentId, patch) {
  const updateObj = { body: patch.body, updated_at: patch.updatedAt || null };
  if (patch.attachments !== undefined) updateObj.attachments = JSON.stringify(patch.attachments);
  const [row] = await knex("document_comments")
    .where({ id: commentId, doc_id: docId, org_id: orgId, space_id: spaceId })
    .update(updateObj)
    .returning("*");
  return row ? commentRowToDomain(row) : null;
}

async function deleteComment(orgId, spaceId, docId, commentId) {
  await knex("document_comments")
    .where({ id: commentId, doc_id: docId, org_id: orgId, space_id: spaceId })
    .delete();
}

// ── reactions (one per user: like | dislike) ─────────────────────────────────

async function listReactions(orgId, spaceId, docId) {
  const rows = await knex("document_reactions")
    .where({ doc_id: docId, org_id: orgId, space_id: spaceId });
  return rows.map((r) => ({
    docId: r.doc_id,
    orgId: r.org_id,
    spaceId: r.space_id,
    userId: r.user_id,
    value: r.value,
    ts: r.ts,
  }));
}

async function putReaction(orgId, spaceId, docId, reaction) {
  await knex("document_reactions")
    .insert({
      doc_id: docId,
      org_id: orgId,
      space_id: spaceId,
      user_id: reaction.userId,
      value: reaction.value,
      ts: reaction.ts || null,
    })
    .onConflict(["doc_id", "user_id"])
    .merge();
  return { ...reaction, docId, orgId, spaceId };
}

async function deleteReaction(orgId, spaceId, docId, userId) {
  await knex("document_reactions")
    .where({ doc_id: docId, org_id: orgId, space_id: spaceId, user_id: userId })
    .delete();
}

// Full space delete in one statement — always { done: true } (same contract as dynamo).
async function deleteBySpaceBatch(orgId, spaceId, _opts = {}) {
  const deleted = await knex("documents").where({ org_id: orgId, space_id: spaceId }).delete();
  return { deleted, done: true };
}

// Space rollup for org usage (same contract as dynamo): document count plus
// attachment count/bytes over doc-level (data.attachments) and comment attachments.
async function countsBySpace(orgId, spaceId) {
  const [docRows, cmtRows] = await Promise.all([
    knex("documents").where({ org_id: orgId, space_id: spaceId }).select("data"),
    knex("document_comments").where({ org_id: orgId, space_id: spaceId }).select("attachments"),
  ]);
  let attCount = 0, attBytes = 0;
  const tally = (list) => {
    for (const a of (Array.isArray(list) ? list : [])) {
      attCount += 1;
      attBytes += Number(a.fileSize) || 0;
    }
  };
  for (const r of docRows) tally((r.data || {}).attachments);
  for (const r of cmtRows) tally(r.attachments);
  return { docs: docRows.length, attCount, attBytes };
}

module.exports = {
  listPage,
  listTree,
  listBySpace,
  getById,
  create,
  update,
  moveDocs,
  delete: remove,
  putVersion,
  listVersions,
  getVersion,
  replaceLinks,
  listBacklinks,
  listComments,
  addComment,
  updateComment,
  deleteComment,
  listReactions,
  putReaction,
  deleteReaction,
  deleteBySpaceBatch,
  countsBySpace,
};
