// documentController — document HTTP handlers. Response format { success, data?, ... }.
// Auth/org context/rate-limit come from router middleware; project-space membership
// is asserted here (spaceId doubles as projectId for project spaces).
const svc = require("../services/documentService");
const auditSvc = require("../services/auditService");
const { assertProjectAccess } = require("../middleware/roleMiddleware");

// Non-org spaces are project spaces: enforce project membership + active-org
// containment (assertSpace inside the service re-checks org containment; the
// membership check here is what requireProjectAccess does on issue routes).
function assertSpaceAccess(req, spaceId) {
  if (!spaceId || spaceId === svc.ORG_SPACE) return;
  assertProjectAccess(req, spaceId);
}

// Space membership as a predicate, for the all-spaces listing (inaccessible spaces drop out
// instead of failing the whole request).
function canAccessSpace(req, spaceId) {
  try {
    assertSpaceAccess(req, spaceId);
    return true;
  } catch {
    return false;
  }
}

exports.listDocs = async (req, res, next) => {
  try {
    const spaceId = req.query.spaceId || svc.ORG_SPACE;
    if (spaceId === svc.ALL_SPACES) {
      // spaceIds carries the client's project scope (my projects vs. every project).
      const only = String(req.query.spaceIds || "").split(",").map((s) => s.trim()).filter(Boolean);
      const all = await svc.listAllDocs(req.activeOrgId, svc.buildDocViewer(req), (sid) => canAccessSpace(req, sid), only);
      return res.json({ success: true, data: all });
    }
    assertSpaceAccess(req, spaceId);
    const data = await svc.listDocs(req.activeOrgId, spaceId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.searchDocs = async (req, res, next) => {
  try {
    const data = await svc.searchDocs(req.activeOrgId, svc.buildDocViewer(req), req.query.keyword, req.query.limit, (sid) =>
      canAccessSpace(req, sid)
    );
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.getDoc = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.getDoc(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// Share-link lookup by doc code (e.g. DEV-1). Space is resolved from the code,
// so project membership is asserted after resolution.
exports.getDocByCode = async (req, res, next) => {
  try {
    const data = await svc.getDocByCode(req.activeOrgId, req.params.code, svc.buildDocViewer(req));
    assertSpaceAccess(req, data.spaceId);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.listDocsByUser = async (req, res, next) => {
  try {
    const data = await svc.listDocsByUser(req.activeOrgId, svc.buildDocViewer(req), req.params.userId);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.listTags = async (req, res, next) => {
  try {
    const data = await svc.listTags(req.activeOrgId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.spaceCounts = async (req, res, next) => {
  try {
    const data = await svc.spaceCounts(req.activeOrgId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.createDoc = async (req, res, next) => {
  try {
    const { spaceId, title, summary, bodyHtml, bodyFormat, parentId, order, visibility, teamId, teamIds, tags } = req.body;
    assertSpaceAccess(req, spaceId || svc.ORG_SPACE);
    const data = await svc.createDoc(req.activeOrgId, svc.buildDocViewer(req), {
      spaceId: spaceId || svc.ORG_SPACE, title, summary, bodyHtml, bodyFormat, parentId, order, visibility, teamId, teamIds, tags,
    });
    auditSvc.recordFromReq(req, "doc.created", { meta: { id: data.id, spaceId: data.spaceId, title: data.title } });
    res.status(201).json({ success: true, data });
  } catch (e) { next(e); }
};

exports.updateDoc = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const { title, summary, bodyHtml, bodyFormat, parentId, order, visibility, teamId, teamIds, tags } = req.body;
    const updates = {};
    if (title !== undefined) updates.title = title;
    if (summary !== undefined) updates.summary = summary;
    if (bodyHtml !== undefined) updates.bodyHtml = bodyHtml;
    if (bodyFormat !== undefined) updates.bodyFormat = bodyFormat;
    if (parentId !== undefined) updates.parentId = parentId;
    if (order !== undefined) updates.order = order;
    if (visibility !== undefined) updates.visibility = visibility;
    if (teamId !== undefined) updates.teamId = teamId;
    if (teamIds !== undefined) updates.teamIds = teamIds;
    if (tags !== undefined) updates.tags = tags;
    const data = await svc.updateDoc(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), updates);
    auditSvc.recordFromReq(req, "doc.updated", { meta: { id: req.params.docId, spaceId: req.params.spaceId } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.deleteDoc = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    await svc.deleteDoc(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req));
    auditSvc.recordFromReq(req, "doc.deleted", { meta: { id: req.params.docId, spaceId: req.params.spaceId } });
    res.json({ success: true });
  } catch (e) { next(e); }
};

// Moves a doc (and its subtree) to another space; membership is asserted on both.
exports.moveDoc = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const targetSpaceId = req.body.targetSpaceId || svc.ORG_SPACE;
    assertSpaceAccess(req, targetSpaceId);
    const data = await svc.moveDoc(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), targetSpaceId);
    auditSvc.recordFromReq(req, "doc.moved", { meta: { id: req.params.docId, from: req.params.spaceId, to: targetSpaceId } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.reorderDocs = async (req, res, next) => {
  try {
    const { spaceId, items } = req.body;
    assertSpaceAccess(req, spaceId || svc.ORG_SPACE);
    const data = await svc.reorderDocs(req.activeOrgId, spaceId || svc.ORG_SPACE, svc.buildDocViewer(req), items);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.listVersions = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.listVersions(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.getVersion = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.getVersion(req.activeOrgId, req.params.spaceId, req.params.docId, req.params.ts, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.restoreVersion = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.restoreVersion(req.activeOrgId, req.params.spaceId, req.params.docId, req.body.ts, svc.buildDocViewer(req));
    auditSvc.recordFromReq(req, "doc.restored", { meta: { id: req.params.docId, ts: req.body.ts } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.listBacklinks = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.listBacklinks(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.listComments = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.listComments(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.addComment = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const { body, id, attachments } = req.body;
    const data = await svc.addComment(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), { body, id, attachments });
    res.status(201).json({ success: true, data });
  } catch (e) { next(e); }
};

exports.updateComment = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const { body, attachments } = req.body;
    const data = await svc.updateComment(req.activeOrgId, req.params.spaceId, req.params.docId, req.params.commentId, svc.buildDocViewer(req), { body, attachments });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// ── attachments ──

exports.addDocAttachments = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.addDocAttachments(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), req.body.files);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.removeDocAttachment = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    await svc.removeDocAttachment(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), req.params.attachmentId);
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

exports.getDocAttachmentUrl = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const url = await svc.getDocAttachmentUrl(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), req.params.attachmentId);
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
};

exports.getCommentUploadUrls = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const { commentId, files } = req.body;
    const data = await svc.getCommentUploadUrls(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), commentId, files);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.getCommentAttachmentUrl = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const url = await svc.getCommentAttachmentUrl(req.activeOrgId, req.params.spaceId, req.params.docId, req.params.commentId, req.params.attachmentId, svc.buildDocViewer(req));
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
};

exports.deleteComment = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    await svc.deleteComment(req.activeOrgId, req.params.spaceId, req.params.docId, req.params.commentId, svc.buildDocViewer(req));
    res.json({ success: true });
  } catch (e) { next(e); }
};

exports.getReactions = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const data = await svc.getReactions(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req));
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.setReaction = async (req, res, next) => {
  try {
    assertSpaceAccess(req, req.params.spaceId);
    const value = req.body.value === undefined ? null : req.body.value;
    const data = await svc.setReaction(req.activeOrgId, req.params.spaceId, req.params.docId, svc.buildDocViewer(req), value);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};
