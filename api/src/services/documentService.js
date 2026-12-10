// documentService — document orchestration (Confluence-like).
// Data access is delegated to documentRepo (backend abstraction). This layer owns:
//   - space access (spaceId 'org' = whole org, otherwise a projectId of the active org)
//   - page visibility ('org' | 'team' | 'private') — same concept as issueVisibility
//   - version snapshots on content change + restore
//   - forward-link extraction from the body → backlink index
const crypto = require("crypto");
const { getRepos } = require("../repositories");
const { t } = require("../i18n");
const { effectiveRole, isOrgManager, activeTeamId } = require("../middleware/roleMiddleware");

const documentRepo = () => getRepos().documentRepo;

const ORG_SPACE = "org";
// Pseudo space id for "docs across every space I can see" (listDocs query only, never stored).
const ALL_SPACES = "all";
// Doc code prefix for org-space docs (project spaces use the project's prefix).
const ORG_CODE_PREFIX = "ORG";
const VISIBILITIES = new Set(["org", "team", "private"]);
const MAX_TAGS = 20;

function badRequest(key, params) { const e = new Error(t(key, undefined, params)); e.statusCode = 400; return e; }
function forbidden(key) { const e = new Error(t(key)); e.statusCode = 403; return e; }
function notFound(key) { const e = new Error(t(key)); e.statusCode = 404; return e; }

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const norm = (s) => (s || "").trim();

// teamIds[] is canonical; legacy single teamId inputs/records are folded in.
function normTeamIds(teamIds, teamId) {
  const arr = Array.isArray(teamIds) ? teamIds : teamId !== undefined && teamId !== null ? [teamId] : [];
  return [...new Set(arr.map((v) => norm(String(v))).filter(Boolean))];
}

function docTeamIds(doc) {
  return normTeamIds(doc && doc.teamIds, doc && doc.teamId);
}

function normTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((v) => norm(String(v))).filter(Boolean))].slice(0, MAX_TAGS);
}

// ── viewer / visibility ─────────────────────────────────────────────────────

// req → doc viewer. Managers (master/org owner/admin/platform_admin) see everything.
// Server-enforced; client-side filtering is UX only.
function buildDocViewer(req) {
  const userId = (req.currentUser && (req.currentUser.userId || req.currentUser.UserID)) || (req.user && req.user.sub) || null;
  return {
    userId,
    userName: (req.currentUser && (req.currentUser.name || req.currentUser.userName)) || null,
    isManager: isOrgManager(req) || effectiveRole(req) === "master",
    teamId: (req.currentUser && req.currentUser.teamId) || activeTeamId(req) || "",
  };
}

function canView(doc, viewer) {
  if (!doc) return false;
  if (!viewer) return false;
  if (viewer.isManager) return true;
  if (doc.createdBy && doc.createdBy === viewer.userId) return true;
  const vis = doc.visibility || "org";
  if (vis === "org") return true;
  if (vis === "team") return !!viewer.teamId && docTeamIds(doc).includes(viewer.teamId);
  return false; // private: creator/manager only
}

// Edit follows view for org/team pages (open by default); private stays creator/manager.
function canEdit(doc, viewer) {
  return canView(doc, viewer);
}

function canDelete(doc, viewer) {
  if (!viewer) return false;
  return viewer.isManager || (doc.createdBy && doc.createdBy === viewer.userId);
}

function filterDocs(docs, viewer) {
  return (docs || []).filter((d) => canView(d, viewer));
}

// ── link extraction ──────────────────────────────────────────────────────────

// Extracts linked doc ids from the body:
//   - href="…/docs/<spaceId>/<docId>" (internal page links)
//   - data-doc-id="<docId>" (editor-inserted references)
function extractDocLinks(bodyHtml) {
  const ids = new Set();
  const html = String(bodyHtml || "");
  const hrefRe = /\/docs\/[^/"'\s]+\/([A-Za-z0-9][A-Za-z0-9-]{7,})(?=["'#?\s]|$)/g;
  let m;
  while ((m = hrefRe.exec(html))) ids.add(m[1]);
  const attrRe = /data-doc-id="([A-Za-z0-9-]+)"/g;
  while ((m = attrRe.exec(html))) ids.add(m[1]);
  return [...ids];
}

function stripHtml(html) {
  return String(html || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

const MAX_SUMMARY_LEN = 300;
const normSummary = (s) => norm(String(s || "")).slice(0, MAX_SUMMARY_LEN);

// List/search responses carry metadata only (no body) to keep payloads small.
// Docs without an explicit summary get a body-text excerpt so lists always
// have something to show (GitHub-Docs-like description line).
function toMeta(doc) {
  if (!doc) return doc;
  const { bodyHtml, ...meta } = doc;
  if (!meta.summary) meta.summary = stripHtml(bodyHtml).slice(0, 160);
  return meta;
}

// ── validation ───────────────────────────────────────────────────────────────

function assertVisibility(visibility, teamIds) {
  if (visibility === undefined) return;
  if (!VISIBILITIES.has(visibility)) throw badRequest("errors.doc.invalid_visibility");
  if (visibility === "team" && !teamIds.length) throw badRequest("errors.doc.team_required");
}

// spaceId 'org' is always valid; anything else must be a project of the active org.
async function assertSpace(orgId, spaceId) {
  const sid = norm(spaceId);
  if (!sid) throw badRequest("errors.doc.space_required");
  if (sid === ORG_SPACE) return sid;
  const svc = require("./issueManagerService");
  const projectOrgId = await svc.getProjectOrgId(sid);
  if (!projectOrgId || projectOrgId !== orgId) throw notFound("errors.doc.space_not_found");
  return sid;
}

// ── doc code ─────────────────────────────────────────────────────────────────

async function spaceCodePrefix(orgId, spaceId) {
  if (spaceId === ORG_SPACE) return ORG_CODE_PREFIX;
  const svc = require("./issueManagerService");
  const project = await svc.getProject(spaceId);
  const prefix = norm(project && project.prefix).toUpperCase();
  return prefix || "DOC";
}

// Next code in the space: <prefix>-<max+1>. Gaps after deletes are normal (same as issue codes).
function nextCodeFrom(docs, prefix) {
  const re = new RegExp(`^${prefix}-(\\d+)$`, "i");
  let max = 0;
  for (const d of docs || []) {
    const m = re.exec(String(d.code || ""));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

// Docs created before codes existed get one on first single-doc read.
async function ensureCode(orgId, spaceId, doc) {
  if (doc.code) return doc;
  const prefix = await spaceCodePrefix(orgId, spaceId);
  const docs = await documentRepo().listBySpace(orgId, spaceId);
  return documentRepo().update(orgId, spaceId, doc.id, { code: nextCodeFrom(docs, prefix) });
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

async function listDocs(orgId, spaceId, viewer) {
  const sid = await assertSpace(orgId, spaceId);
  const docs = await documentRepo().listBySpace(orgId, sid);
  return filterDocs(docs, viewer)
    .map(toMeta)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

// Docs across every space the viewer can reach — the "all docs" list. canAccessSpace is the
// caller's project-membership predicate; visibility filtering is the same as per-space listing.
// onlySpaceIds narrows the set to what the client asked for (its my-projects/all-projects scope);
// access is still enforced, so an unreachable id in that list simply drops out.
// Returned newest-first, since tree order only means something inside one space.
async function listAllDocs(orgId, viewer, canAccessSpace, onlySpaceIds) {
  const svc = require("./issueManagerService");
  const projects = (await svc.getProjects(orgId)) || [];
  const wanted = Array.isArray(onlySpaceIds) && onlySpaceIds.length ? new Set(onlySpaceIds) : null;
  const spaceIds = [ORG_SPACE, ...projects.map((p) => p.id)]
    .filter((sid) => !wanted || wanted.has(sid))
    .filter((sid) => canAccessSpace(sid));
  const out = [];
  for (const sid of spaceIds) {
    const docs = await documentRepo().listBySpace(orgId, sid);
    out.push(...filterDocs(docs, viewer).map(toMeta));
  }
  return out.sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")));
}

// ── Anonymous (public project) reads ─────────────────────────────────────────
// A viewer with no identity: canView then passes org-visibility docs only, so team and private
// pages never reach the public routes. Codes are not lazily assigned here — an anonymous read
// must not write.
const ANON_VIEWER = { userId: null, userName: null, isManager: false, teamId: "" };

async function listPublicDocs(orgId, spaceId) {
  const docs = await documentRepo().listBySpace(orgId, spaceId);
  return filterDocs(docs, ANON_VIEWER)
    .map(toMeta)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

async function getPublicDoc(orgId, spaceId, docId) {
  const doc = await documentRepo().getById(orgId, spaceId, docId);
  return doc && canView(doc, ANON_VIEWER) ? doc : null;
}

async function getDoc(orgId, spaceId, docId, viewer) {
  const doc = await documentRepo().getById(orgId, spaceId, docId);
  if (!doc) throw notFound("errors.doc.not_found");
  if (!canView(doc, viewer)) throw forbidden("errors.doc.forbidden");
  return ensureCode(orgId, spaceId, doc);
}

// Code lookup (e.g. "DEV-1"). Prefix hints the space; falls back to all spaces
// because project prefixes are mutable (same rationale as issue code lookup).
async function getDocByCode(orgId, code, viewer) {
  const raw = norm(code).toUpperCase();
  const m = /^([A-Z0-9]+)-(\d+)$/.exec(raw);
  if (!m) throw notFound("errors.doc.not_found");
  const svc = require("./issueManagerService");
  const spaceIds = [];
  if (m[1] === ORG_CODE_PREFIX) spaceIds.push(ORG_SPACE);
  const hinted = await svc.getProjectByPrefix(m[1], orgId);
  if (hinted) spaceIds.push(hinted.id);
  const projects = (await svc.getProjects(orgId)) || [];
  for (const p of projects) if (!spaceIds.includes(p.id)) spaceIds.push(p.id);
  if (!spaceIds.includes(ORG_SPACE)) spaceIds.push(ORG_SPACE);
  for (const sid of spaceIds) {
    const docs = await documentRepo().listBySpace(orgId, sid);
    const doc = docs.find((d) => String(d.code || "").toUpperCase() === raw);
    if (doc) {
      if (!canView(doc, viewer)) throw forbidden("errors.doc.forbidden");
      return doc;
    }
  }
  throw notFound("errors.doc.not_found");
}

async function createDoc(orgId, viewer, { spaceId, title, summary, bodyHtml, bodyFormat, parentId, order, visibility, teamId, teamIds, tags } = {}) {
  const sid = await assertSpace(orgId, spaceId);
  const ttl = norm(title);
  if (!ttl) throw badRequest("errors.doc.title_required");
  const tids = normTeamIds(teamIds, teamId);
  assertVisibility(visibility, tids);
  if (parentId) {
    const parent = await documentRepo().getById(orgId, sid, parentId);
    if (!parent) throw badRequest("errors.doc.parent_not_found");
  }
  const links = extractDocLinks(bodyHtml);
  const spaceDocs = await documentRepo().listBySpace(orgId, sid);
  const doc = {
    id: uuid(),
    code: nextCodeFrom(spaceDocs, await spaceCodePrefix(orgId, sid)),
    spaceId: sid,
    orgId,
    title: ttl,
    summary: normSummary(summary),
    bodyHtml: bodyHtml || "",
    bodyFormat: bodyFormat === "markdown" ? "markdown" : "html",
    parentId: parentId || null,
    order: Number.isFinite(order) ? order : 0,
    visibility: visibility || "org",
    teamIds: visibility === "team" ? tids : [],
    teamId: null,
    tags: normTags(tags),
    links,
    createdBy: viewer.userId,
    createdByName: viewer.userName || null,
    createdAt: now(),
    updatedBy: viewer.userId,
    updatedByName: viewer.userName || null,
    updatedAt: now(),
  };
  const created = await documentRepo().create(orgId, sid, doc);
  await documentRepo().replaceLinks(orgId, sid, doc.id, links);
  return created;
}

async function updateDoc(orgId, spaceId, docId, viewer, updates = {}) {
  const cur = await getDoc(orgId, spaceId, docId, viewer);
  if (!canEdit(cur, viewer)) throw forbidden("errors.doc.forbidden");

  const patch = {};
  if (updates.title !== undefined) {
    const ttl = norm(updates.title);
    if (!ttl) throw badRequest("errors.doc.title_required");
    patch.title = ttl;
  }
  if (updates.summary !== undefined) patch.summary = normSummary(updates.summary);
  if (updates.bodyHtml !== undefined) patch.bodyHtml = updates.bodyHtml || "";
  if (updates.bodyFormat !== undefined) patch.bodyFormat = updates.bodyFormat === "markdown" ? "markdown" : "html";
  if (updates.parentId !== undefined) {
    if (updates.parentId) {
      if (updates.parentId === docId) throw badRequest("errors.doc.parent_cycle");
      const parent = await documentRepo().getById(orgId, spaceId, updates.parentId);
      if (!parent) throw badRequest("errors.doc.parent_not_found");
      // Reject cycles: walk up from the new parent; hitting docId means the
      // target is a descendant of this doc.
      let cursor = parent;
      const seen = new Set([docId]);
      while (cursor && cursor.parentId) {
        if (seen.has(cursor.parentId)) throw badRequest("errors.doc.parent_cycle");
        seen.add(cursor.id);
        cursor = await documentRepo().getById(orgId, spaceId, cursor.parentId);
      }
    }
    patch.parentId = updates.parentId || null;
  }
  if (updates.order !== undefined) patch.order = Number(updates.order) || 0;
  if (updates.tags !== undefined) patch.tags = normTags(updates.tags);
  if (updates.visibility !== undefined) {
    // Visibility changes are creator/manager only — an org member must not
    // flip someone else's page to private and lock the author out.
    if (!canDelete(cur, viewer)) throw forbidden("errors.doc.forbidden");
    const tids =
      updates.teamIds !== undefined || updates.teamId !== undefined
        ? normTeamIds(updates.teamIds, updates.teamId)
        : docTeamIds(cur);
    assertVisibility(updates.visibility, tids);
    patch.visibility = updates.visibility;
    patch.teamIds = updates.visibility === "team" ? tids : [];
    patch.teamId = null;
  } else if (updates.teamIds !== undefined || updates.teamId !== undefined) {
    // Team list change without a visibility flip follows the same guard.
    if (!canDelete(cur, viewer)) throw forbidden("errors.doc.forbidden");
    const tids = normTeamIds(updates.teamIds, updates.teamId);
    if ((cur.visibility || "org") === "team") assertVisibility("team", tids);
    patch.teamIds = tids;
    patch.teamId = null;
  }

  // Content change → snapshot the CURRENT content before overwriting (event-sourcing-ish).
  const contentChanged =
    (patch.title !== undefined && patch.title !== cur.title) ||
    (patch.bodyHtml !== undefined && patch.bodyHtml !== cur.bodyHtml);
  if (contentChanged) {
    await documentRepo().putVersion(orgId, spaceId, docId, {
      ts: now(),
      title: cur.title,
      bodyHtml: cur.bodyHtml || "",
      bodyFormat: cur.bodyFormat || "html",
      updatedBy: cur.updatedBy || cur.createdBy || null,
      updatedByName: cur.updatedByName || cur.createdByName || null,
    });
  }
  if (patch.bodyHtml !== undefined) {
    patch.links = extractDocLinks(patch.bodyHtml);
  }
  patch.updatedBy = viewer.userId;
  patch.updatedByName = viewer.userName || null;

  const updated = await documentRepo().update(orgId, spaceId, docId, patch);
  if (patch.links) await documentRepo().replaceLinks(orgId, spaceId, docId, patch.links);
  return updated;
}

// A document from an `.itk` import has no files to hand out until that import is finished.
async function importFinished(orgId, doc) {
  const importId = doc?.importedFrom?.importId;
  if (!importId) return true;
  return (await getRepos().itkImportRepo.get(orgId, importId))?.status === "committed";
}

async function assertAttachmentsReady(orgId, doc) {
  if (!(await importFinished(orgId, doc))) throw notFound("errors.file.attachment_not_found");
}

// Children are re-parented to the deleted doc's parent (subtree survives).
async function deleteDoc(orgId, spaceId, docId, viewer) {
  const cur = await getDoc(orgId, spaceId, docId, viewer);
  if (!canDelete(cur, viewer)) throw forbidden("errors.doc.forbidden");
  const siblings = await documentRepo().listBySpace(orgId, spaceId);
  for (const child of siblings.filter((d) => d.parentId === docId)) {
    await documentRepo().update(orgId, spaceId, child.id, { parentId: cur.parentId || null });
  }
  await documentRepo().delete(orgId, spaceId, docId);
  // Best-effort S3 cleanup — doc + comment attachments all live under the doc prefix.
  const fileSvc = require("./fileService");
  fileSvc.deleteByPrefix(fileSvc.docFilePrefix(orgId, spaceId, docId)).catch((e) => console.error("doc attachment S3 cleanup failed:", e));
}

// Moves a doc and its subtree to another space of the same org. Versions,
// comments and reactions travel along (repo.moveDocs); doc codes are cleared so
// ensureCode re-issues them with the target space prefix on the next read.
async function moveDoc(orgId, spaceId, docId, viewer, targetSpaceId) {
  const sid = await assertSpace(orgId, spaceId);
  const doc = await getDoc(orgId, sid, docId, viewer);
  if (!canEdit(doc, viewer)) throw forbidden("errors.doc.forbidden");
  const target = await assertSpace(orgId, targetSpaceId);
  if (target === sid) return doc;
  const all = await documentRepo().listBySpace(orgId, sid);
  const ids = [docId];
  const collect = (pid) => {
    for (const d of all.filter((x) => x.parentId === pid)) {
      ids.push(d.id);
      collect(d.id);
    }
  };
  collect(docId);
  // Undoing an import looks for its documents in the space it went to.
  const moving = new Set(ids);
  if (all.some((d) => moving.has(d.id) && d.importedFrom) && await getRepos().itkImportRepo.isLocked(orgId, { projectId: "__target__", exportId: sid, now: now() })) {
    const e = new Error(t("errors.doc.import_running"));
    e.statusCode = 409;
    throw e;
  }
  await documentRepo().moveDocs(orgId, sid, target, ids);
  for (const id of ids) await documentRepo().update(orgId, target, id, { code: null });
  // The moved root becomes a root page of the target space.
  await documentRepo().update(orgId, target, docId, { parentId: null });
  return getDoc(orgId, target, docId, viewer); // re-issues the root code
}

// Bulk tree reorder: [{ id, parentId, order }]. Only docs the viewer can edit move.
async function reorderDocs(orgId, spaceId, viewer, items = []) {
  const sid = await assertSpace(orgId, spaceId);
  if (!Array.isArray(items) || !items.length) throw badRequest("errors.doc.reorder_empty");
  const docs = await documentRepo().listBySpace(orgId, sid);
  const byId = new Map(docs.map((d) => [d.id, d]));
  for (const it of items) {
    const doc = byId.get(it.id);
    if (!doc || !canEdit(doc, viewer)) continue;
    if (it.parentId && !byId.has(it.parentId)) continue;
    if (it.parentId === it.id) continue;
    await documentRepo().update(orgId, sid, it.id, {
      parentId: it.parentId || null,
      order: Number(it.order) || 0,
    });
  }
  return listDocs(orgId, sid, viewer);
}

// ── versions ─────────────────────────────────────────────────────────────────

async function listVersions(orgId, spaceId, docId, viewer) {
  await getDoc(orgId, spaceId, docId, viewer); // view check
  return documentRepo().listVersions(orgId, spaceId, docId);
}

async function getVersion(orgId, spaceId, docId, ts, viewer) {
  await getDoc(orgId, spaceId, docId, viewer);
  const ver = await documentRepo().getVersion(orgId, spaceId, docId, ts);
  if (!ver) throw notFound("errors.doc.version_not_found");
  return ver;
}

// Restore = snapshot current content, then overwrite with the chosen version.
// The pre-restore state stays reachable as its own version (nothing is lost).
async function restoreVersion(orgId, spaceId, docId, ts, viewer) {
  const ver = await getVersion(orgId, spaceId, docId, ts, viewer);
  return updateDoc(orgId, spaceId, docId, viewer, {
    title: ver.title,
    bodyHtml: ver.bodyHtml || "",
    bodyFormat: ver.bodyFormat || "html",
  });
}

// ── comments ─────────────────────────────────────────────────────────────────

const MAX_COMMENT_LEN = 5000;

async function listComments(orgId, spaceId, docId, viewer) {
  await getDoc(orgId, spaceId, docId, viewer); // view check
  return documentRepo().listComments(orgId, spaceId, docId);
}

// Client-supplied attachment metadata (from the presign step). Keys outside this
// org+doc comment prefix are dropped so a client cannot reference foreign
// S3 objects. The space segment is not pinned — moved docs keep their old keys.
function normCommentAttachments(list, orgId, spaceId, docId) {
  if (!Array.isArray(list)) return [];
  const fileSvc = require("./fileService");
  const docSegment = `/${docId}/comments/`;
  return list
    .filter((a) => a && a.id && a.fileName && fileSvc.isDocFileKey(a.s3Key, orgId, docId) && a.s3Key.includes(docSegment))
    .map((a) => ({
      id: String(a.id),
      fileName: String(a.fileName),
      fileSize: Number(a.fileSize) || 0,
      contentType: fileSvc.uploadContentType(a.fileName, a.contentType),
      s3Key: a.s3Key,
      uploadedBy: a.uploadedBy ? String(a.uploadedBy) : null,
      uploadedAt: a.uploadedAt ? String(a.uploadedAt) : null,
    }));
}

// The uploaded bytes of comment images are first seen here, when the comment is saved.
async function assertNewCommentImages(attachments, previous) {
  const fileSvc = require("./fileService");
  const known = new Set(previous.map((a) => a.id));
  for (const a of attachments) {
    if (!known.has(a.id) && fileSvc.isInlineImageName(a.fileName)) await fileSvc.assertStoredImage(a.s3Key);
  }
}

// payload: { body, id?, attachments? } (id is client-generated so files can be
// presigned before the comment exists — same flow as issue comments).
async function addComment(orgId, spaceId, docId, viewer, payload) {
  const doc = await getDoc(orgId, spaceId, docId, viewer);
  const p = typeof payload === "string" ? { body: payload } : payload || {};
  const text = norm(String(p.body || ""));
  const attachments = normCommentAttachments(p.attachments, orgId, spaceId, docId);
  if (!text && !attachments.length) throw badRequest("errors.doc.comment_required");
  await assertNewCommentImages(attachments, []);
  const comment = await documentRepo().addComment(orgId, spaceId, docId, {
    id: p.id && /^[A-Za-z0-9-]{8,64}$/.test(String(p.id)) ? String(p.id) : uuid(),
    ts: now(),
    authorId: viewer.userId,
    authorName: viewer.userName || null,
    body: text.slice(0, MAX_COMMENT_LEN),
    attachments,
  });
  // Best-effort — notifications never block or fail the comment write.
  notifyCommentAdded(orgId, doc, comment, viewer).catch((e) => console.error("doc comment notify failed:", e));
  return comment;
}

// In-app notifications for a new doc comment: the doc author plus @mentioned
// users (self excluded, dedup, recipient must be able to view the doc).
// Messages are rendered per recipient locale, same rule as issue notifications.
async function notifyCommentAdded(orgId, doc, comment, viewer) {
  const notiSvc = require("./notificationService");
  const authSvc = require("./authService");
  const targets = new Map(); // userId → notification type
  if (doc.createdBy && doc.createdBy !== viewer.userId) targets.set(doc.createdBy, "doc_commented");
  const mentionedNames = (comment.body.match(/@(\S+)/g) || []).map((m) => m.slice(1));
  if (!targets.size && !mentionedNames.length) return;
  const allUsers = (await authSvc.getAllUsers(orgId)) || [];
  for (const name of mentionedNames) {
    const u = allUsers.find((x) => x.name === name);
    if (u && u.userId !== viewer.userId && !targets.has(u.userId)) targets.set(u.userId, "doc_mentioned");
  }
  const vars = { by: viewer.userName || "", code: doc.code || "", title: doc.title || "" };
  const detail = comment.body.slice(0, 800);
  const commentedIds = [];
  const mentionedIds = [];
  for (const [recipientId, type] of targets) {
    const u = allUsers.find((x) => x.userId === recipientId);
    // Do not notify someone the doc is hidden from (team/private visibility).
    if (!canView(doc, { userId: recipientId, teamId: (u && u.teamId) || "", isManager: false })) continue;
    const key = type === "doc_mentioned" ? "notify.center.docMentioned" : "notify.center.docCommented";
    (type === "doc_mentioned" ? mentionedIds : commentedIds).push(recipientId);
    await notiSvc.createOrgNotification(orgId, {
      recipientId,
      type,
      message: t(key, u && u.locale, vars),
      detail,
      docCode: doc.code || null,
      docTitle: doc.title || null,
      senderId: viewer.userId,
      senderName: viewer.userName || null,
    });
  }
  // Personal channels (Google Chat / Slack / Chatto) — same fan-out as issue
  // comments; the card links to the doc share URL via linkKind 'doc'.
  if (commentedIds.length || mentionedIds.length) {
    const { notifyPersonalCard } = require("./googleChatService");
    const projectId = doc.spaceId !== ORG_SPACE ? doc.spaceId : null;
    let fallbackProjectName = "";
    if (!projectId) {
      // Org-space docs have no project; show the org name in the card instead.
      try { fallbackProjectName = (await require("./orgService").getOrgById(orgId))?.name || ""; } catch { /* best effort */ }
    }
    const cardOpts = {
      projectId, orgId, action: "commented", linkKind: "doc", fallbackProjectName,
      issueCode: doc.code || "", issueTitle: doc.title || "",
      userName: viewer.userName || "", detail,
    };
    if (commentedIds.length) await notifyPersonalCard(allUsers, commentedIds, { ...cardOpts, type: "commented" });
    if (mentionedIds.length) await notifyPersonalCard(allUsers, mentionedIds, { ...cardOpts, type: "mentioned" });
  }
}

// Edit a comment — the author only, the same rule as issue comments.
// updates: { body, attachments? } — attachments replaces the list; removed files
// are deleted from S3 (issue comment rule).
async function updateComment(orgId, spaceId, docId, commentId, viewer, updates) {
  await getDoc(orgId, spaceId, docId, viewer);
  const comments = await documentRepo().listComments(orgId, spaceId, docId);
  const target = comments.find((c) => c.id === commentId);
  if (!target) throw notFound("errors.doc.comment_not_found");
  if (target.authorId !== viewer.userId) throw forbidden("errors.doc.forbidden");
  const u = typeof updates === "string" ? { body: updates } : updates || {};
  const text = norm(String(u.body || ""));
  const patch = { body: text.slice(0, MAX_COMMENT_LEN), updatedAt: now() };
  let nextAtts;
  if (u.attachments !== undefined) {
    nextAtts = normCommentAttachments(u.attachments, orgId, spaceId, docId);
    await assertNewCommentImages(nextAtts, target.attachments || []);
    const nextIds = new Set(nextAtts.map((a) => a.id));
    const fileSvc = require("./fileService");
    const removedKeys = (target.attachments || []).filter((a) => !nextIds.has(a.id)).map((a) => a.s3Key).filter((k) => fileSvc.isDocFileKey(k, orgId, docId, commentId));
    if (removedKeys.length) fileSvc.deleteFiles(removedKeys).catch((e) => console.error("doc comment S3 cleanup failed:", e));
    patch.attachments = nextAtts;
  }
  if (!text && !(nextAtts !== undefined ? nextAtts : target.attachments || []).length) throw badRequest("errors.doc.comment_required");
  return documentRepo().updateComment(orgId, spaceId, docId, commentId, patch);
}

async function deleteComment(orgId, spaceId, docId, commentId, viewer) {
  await getDoc(orgId, spaceId, docId, viewer);
  const comments = await documentRepo().listComments(orgId, spaceId, docId);
  const target = comments.find((c) => c.id === commentId);
  if (!target) throw notFound("errors.doc.comment_not_found");
  if (!viewer.isManager && target.authorId !== viewer.userId) throw forbidden("errors.doc.forbidden");
  await documentRepo().deleteComment(orgId, spaceId, docId, commentId);
  const fileSvc = require("./fileService");
  const keys = (target.attachments || []).map((a) => a.s3Key).filter((k) => fileSvc.isDocFileKey(k, orgId, docId, commentId));
  if (keys.length) fileSvc.deleteFiles(keys).catch((e) => console.error("doc comment S3 cleanup failed:", e));
}

// ── attachments (doc-level + comment presign/download) ──────────────────────

// Project-space uploads honor the project's per-file size limit, org space uses
// the default; fileService clamps to the system ceiling either way.
async function spaceMaxFileSize(spaceId) {
  const fileSvc = require("./fileService");
  if (spaceId === ORG_SPACE) return fileSvc.resolveMaxFileSize(null);
  const project = await require("./issueManagerService").getProject(spaceId).catch(() => null);
  return fileSvc.resolveMaxFileSize(project);
}

// Presigns uploads and appends metadata to the doc (issue attachment flow).
// Returns [{ id, fileName, uploadUrl }].
async function addDocAttachments(orgId, spaceId, docId, viewer, files) {
  const doc = await getDoc(orgId, spaceId, docId, viewer);
  if (!canEdit(doc, viewer)) throw forbidden("errors.doc.forbidden");
  const fileSvc = require("./fileService");
  const existing = Array.isArray(doc.attachments) ? doc.attachments : [];
  const results = await fileSvc.generateDocUploadUrls(orgId, spaceId, docId, files, existing.length, await spaceMaxFileSize(spaceId));
  const ts = now();
  const newAtts = results.map((r) => ({
    id: r.id, fileName: r.fileName, fileSize: r.fileSize, contentType: r.contentType,
    s3Key: r.s3Key, uploadedBy: viewer.userName || null, uploadedAt: ts,
  }));
  await documentRepo().update(orgId, spaceId, docId, { attachments: [...existing, ...newAtts] });
  return results.map((r) => ({ id: r.id, fileName: r.fileName, contentType: r.contentType, uploadUrl: r.uploadUrl }));
}

async function removeDocAttachment(orgId, spaceId, docId, viewer, attachmentId) {
  const doc = await getDoc(orgId, spaceId, docId, viewer);
  if (!canEdit(doc, viewer)) throw forbidden("errors.doc.forbidden");
  const atts = [...(doc.attachments || [])];
  const idx = atts.findIndex((a) => a.id === attachmentId);
  if (idx === -1) throw notFound("errors.file.attachment_not_found");
  const [removed] = atts.splice(idx, 1);
  // Metadata is removed even if the S3 delete fails (issue attachment rule).
  const fileSvc = require("./fileService");
  if (fileSvc.isDocFileKey(removed.s3Key, orgId, docId)) fileSvc.deleteFiles([removed.s3Key]).catch((e) => console.error("doc attachment S3 delete failed:", e));
  await documentRepo().update(orgId, spaceId, docId, { attachments: atts });
}

async function getDocAttachmentUrl(orgId, spaceId, docId, viewer, attachmentId) {
  const doc = await getDoc(orgId, spaceId, docId, viewer); // view check
  await assertAttachmentsReady(orgId, doc);
  const fileSvc = require("./fileService");
  const att = (doc.attachments || []).find((a) => a.id === attachmentId);
  if (!att || !fileSvc.isDocFileKey(att.s3Key, orgId, docId)) throw notFound("errors.file.attachment_not_found");
  return fileSvc.publicAttachmentUrl(att.s3Key) || fileSvc.generateDownloadUrl(att.s3Key, att.fileName);
}

// Presign only — metadata is persisted with the comment itself (add/update).
async function getCommentUploadUrls(orgId, spaceId, docId, viewer, commentId, files) {
  await getDoc(orgId, spaceId, docId, viewer); // view check (any viewer may comment)
  const fileSvc = require("./fileService");
  const results = await fileSvc.generateDocCommentUploadUrls(orgId, spaceId, docId, commentId, files, await spaceMaxFileSize(spaceId));
  const ts = now();
  return results.map((r) => ({
    id: r.id, fileName: r.fileName, fileSize: r.fileSize, contentType: r.contentType,
    s3Key: r.s3Key, uploadedBy: viewer.userName || null, uploadedAt: ts, uploadUrl: r.uploadUrl,
  }));
}

async function getCommentAttachmentUrl(orgId, spaceId, docId, commentId, attachmentId, viewer) {
  await assertAttachmentsReady(orgId, await getDoc(orgId, spaceId, docId, viewer)); // view check
  const comments = await documentRepo().listComments(orgId, spaceId, docId);
  const comment = comments.find((c) => c.id === commentId);
  if (!comment) throw notFound("errors.doc.comment_not_found");
  const fileSvc = require("./fileService");
  const att = (comment.attachments || []).find((a) => a.id === attachmentId);
  if (!att || !fileSvc.isDocFileKey(att.s3Key, orgId, docId, commentId)) throw notFound("errors.file.attachment_not_found");
  return fileSvc.publicAttachmentUrl(att.s3Key) || fileSvc.generateDownloadUrl(att.s3Key, att.fileName);
}

// ── Reactions ("was this helpful?" — like/dislike) ──────────────────────────

const REACTION_VALUES = new Set(["like", "dislike"]);

async function getReactions(orgId, spaceId, docId, viewer) {
  await getDoc(orgId, spaceId, docId, viewer);
  const rows = await documentRepo().listReactions(orgId, spaceId, docId);
  return {
    like: rows.filter((r) => r.value === "like").length,
    dislike: rows.filter((r) => r.value === "dislike").length,
    mine: rows.find((r) => r.userId === viewer.userId)?.value || null,
  };
}

// value: 'like' | 'dislike' | null (clears it). Returns the updated aggregate.
async function setReaction(orgId, spaceId, docId, viewer, value) {
  await getDoc(orgId, spaceId, docId, viewer);
  if (value !== null && !REACTION_VALUES.has(value)) throw badRequest("errors.doc.invalid_reaction");
  if (value === null) {
    await documentRepo().deleteReaction(orgId, spaceId, docId, viewer.userId);
  } else {
    await documentRepo().putReaction(orgId, spaceId, docId, { userId: viewer.userId, value, ts: now() });
  }
  const rows = await documentRepo().listReactions(orgId, spaceId, docId);
  const like = rows.filter((r) => r.value === "like").length;
  const dislike = rows.filter((r) => r.value === "dislike").length;
  // Denormalized counters on the doc so lists can show 👍/👎 without extra queries.
  await documentRepo().update(orgId, spaceId, docId, { likeCount: like, dislikeCount: dislike });
  return { like, dislike, mine: value };
}

// ── backlinks / search ───────────────────────────────────────────────────────

async function listBacklinks(orgId, spaceId, docId, viewer) {
  await getDoc(orgId, spaceId, docId, viewer);
  const sources = await documentRepo().listBacklinks(orgId, docId);
  // Backlink sources the viewer cannot read are hidden (no metadata leak).
  const visible = [];
  for (const src of sources) {
    const full = await documentRepo().getById(orgId, src.spaceId, src.id);
    if (full && canView(full, viewer)) visible.push(src);
  }
  return visible;
}

// All docs a given user authored across org + project spaces, viewer-filtered.
async function listDocsByUser(orgId, viewer, targetUserId) {
  const uid = norm(targetUserId);
  if (!uid) return [];
  const svc = require("./issueManagerService");
  const projects = (await svc.getProjects(orgId)) || [];
  const spaceIds = [ORG_SPACE, ...projects.map((p) => p.id)];
  const results = [];
  for (const sid of spaceIds) {
    const docs = await documentRepo().listBySpace(orgId, sid);
    for (const d of filterDocs(docs, viewer)) {
      if (d.createdBy === uid) results.push(toMeta(d));
    }
  }
  return results.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

// Viewer-visible doc counts per space: { org: n, [projectId]: n }.
// Feeds the sidebar project list when the docs route is active.
async function spaceCounts(orgId, viewer) {
  const svc = require("./issueManagerService");
  const projects = (await svc.getProjects(orgId)) || [];
  const counts = {};
  for (const sid of [ORG_SPACE, ...projects.map((p) => p.id)]) {
    const docs = await documentRepo().listBySpace(orgId, sid);
    counts[sid] = filterDocs(docs, viewer).length;
  }
  return counts;
}

// Unique tag list across all docs visible to the viewer.
async function listTags(orgId, viewer) {
  const svc = require("./issueManagerService");
  const projects = (await svc.getProjects(orgId)) || [];
  const spaceIds = [ORG_SPACE, ...projects.map((p) => p.id)];
  const tags = new Set();
  for (const sid of spaceIds) {
    const docs = await documentRepo().listBySpace(orgId, sid);
    for (const d of filterDocs(docs, viewer)) {
      for (const tag of d.tags || []) tags.add(tag);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

// Org-wide keyword search over title + body text. Spaces = org + active projects.
// `limit` caps the response only — the scan still walks every space, so callers that search
// per keystroke (command palette) must debounce and cache on their side.
// canAccessSpace is the caller's project-membership predicate: search only reaches spaces the
// viewer belongs to, on top of the per-doc visibility filter.
async function searchDocs(orgId, viewer, keyword, limit, canAccessSpace) {
  const kw = norm(keyword).toLowerCase();
  if (!kw) return [];
  const max = Math.min(Math.max(parseInt(limit, 10) || 0, 0), 100);
  const svc = require("./issueManagerService");
  const projects = (await svc.getProjects(orgId)) || [];
  const spaceIds = [ORG_SPACE, ...projects.map((p) => p.id)].filter((sid) => !canAccessSpace || canAccessSpace(sid));
  const results = [];
  for (const sid of spaceIds) {
    const docs = filterDocs(await documentRepo().listBySpace(orgId, sid), viewer);
    for (const d of docs) {
      const text = stripHtml(d.bodyHtml);
      const inTitle = String(d.title || "").toLowerCase().includes(kw);
      const at = text.toLowerCase().indexOf(kw);
      if (!inTitle && at < 0) continue;
      const snippet = at >= 0 ? text.slice(Math.max(0, at - 40), at + 120) : text.slice(0, 160);
      results.push({ ...toMeta(d), snippet });
    }
  }
  results.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return max ? results.slice(0, max) : results;
}

module.exports = {
  ORG_SPACE,
  ALL_SPACES,
  buildDocViewer,
  importFinished,
  canView,
  normTags,
  extractDocLinks,
  listDocs,
  listAllDocs,
  listPublicDocs,
  getPublicDoc,
  getDoc,
  getDocByCode,
  listDocsByUser,
  listTags,
  spaceCounts,
  createDoc,
  updateDoc,
  deleteDoc,
  moveDoc,
  reorderDocs,
  listVersions,
  getVersion,
  restoreVersion,
  listBacklinks,
  listComments,
  addComment,
  updateComment,
  deleteComment,
  addDocAttachments,
  removeDocAttachment,
  getDocAttachmentUrl,
  getCommentUploadUrls,
  getCommentAttachmentUrl,
  getReactions,
  setReaction,
  searchDocs,
};
