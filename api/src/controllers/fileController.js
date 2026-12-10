const fileSvc = require("../services/fileService");
const issueSvc = require("../services/issueManagerService");
const triggerSvc = require("../services/triggerService");
const { t, resolveRequestLocale } = require("../i18n");

// Fire-and-forget: derive the org from projectId, then dispatch an org-scoped
// trigger via triggerService. Errors are swallowed (non-critical path).
function fireTrigger(projectId, eventType, data, actor) {
  issueSvc.getProjectOrgId(projectId)
    .then(orgId => orgId && triggerSvc.dispatch(orgId, projectId, eventType, data, actor))
    .catch(err => console.error("trigger dispatch 실패(무시):", err?.message || err));
}

exports.getUploadUrls = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { files } = req.body;
    if (!Array.isArray(files) || !files.length) {
      const e = new Error(t("errors.file.list_required", resolveRequestLocale(req))); e.statusCode = 400; throw e;
    }

    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const existingCount = (issue.attachments || []).length;

    const project = await issueSvc.getProject(projectId);
    const results = await fileSvc.generateUploadUrls(projectId, issueId, files, existingCount, fileSvc.resolveMaxFileSize(project));
    const userName = req.currentUser?.name || req.user?.name || "";
    const now = new Date().toISOString();

    // save metadata to issue
    const newAttachments = results.map(r => ({
      id: r.id,
      fileName: r.fileName,
      fileSize: r.fileSize,
      contentType: r.contentType,
      s3Key: r.s3Key,
      uploadedBy: userName,
      uploadedAt: now,
    }));

    const attachments = [...(issue.attachments || []), ...newAttachments];
    await issueSvc.updateIssueRaw(projectId, issueId, { attachments, updatedAt: now });

    // fire attachment.added to org-scoped trigger (once per attachment)
    for (const att of newAttachments) {
      fireTrigger(
        projectId,
        "attachment.added",
        {
          issue: { id: issueId, code: issue.code, title: issue.title, projectId },
          attachment: {
            id: att.id,
            name: att.fileName,
            mime: att.contentType,
            sizeBytes: att.fileSize,
            addedBy: att.uploadedBy,
          },
        },
        { userId: req.user?.sub, type: "human" }
      );
    }

    // return only uploadUrl to client
    // contentType is signed into uploadUrl — the PUT must send exactly this value.
    const response = results.map(r => ({ id: r.id, fileName: r.fileName, contentType: r.contentType, uploadUrl: r.uploadUrl }));
    res.json({ success: true, data: response });
  } catch (e) { next(e); }
};

// Direct multipart upload: client posts file bytes as form-data (field "files"),
// server PUTs them to S3 and appends metadata to the issue. Unlike getUploadUrls
// (presigned 2-step), no client-side S3 PUT is needed.
exports.uploadAttachments = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const files = req.files;
    if (!Array.isArray(files) || !files.length) {
      const e = new Error(t("errors.file.list_required", resolveRequestLocale(req))); e.statusCode = 400; throw e;
    }

    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const existingCount = (issue.attachments || []).length;

    const project = await issueSvc.getProject(projectId);
    const results = await fileSvc.uploadAttachmentsDirect(projectId, issueId, files, existingCount, fileSvc.resolveMaxFileSize(project));
    const userName = req.currentUser?.name || req.user?.name || "";
    const now = new Date().toISOString();

    const newAttachments = results.map(r => ({
      id: r.id,
      fileName: r.fileName,
      fileSize: r.fileSize,
      contentType: r.contentType,
      s3Key: r.s3Key,
      uploadedBy: userName,
      uploadedAt: now,
    }));

    const attachments = [...(issue.attachments || []), ...newAttachments];
    await issueSvc.updateIssueRaw(projectId, issueId, { attachments, updatedAt: now });

    for (const att of newAttachments) {
      fireTrigger(
        projectId,
        "attachment.added",
        {
          issue: { id: issueId, code: issue.code, title: issue.title, projectId },
          attachment: {
            id: att.id,
            name: att.fileName,
            mime: att.contentType,
            sizeBytes: att.fileSize,
            addedBy: att.uploadedBy,
          },
        },
        { userId: req.user?.sub, type: "human" }
      );
    }

    // bytes already stored — return full metadata (no uploadUrl needed)
    res.json({ success: true, data: newAttachments });
  } catch (e) { next(e); }
};

exports.getDownloadUrl = async (req, res, next) => {
  try {
    const { projectId, issueId, attachmentId } = req.params;
    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }

    const att = (issue.attachments || []).find(a => a.id === attachmentId);
    // A record written before bodies were filtered can name another project's object.
    if (!att || !(await fileSvc.isIssueFile(att.s3Key, { projectId, issueId }))) { const e = new Error(t("errors.file.attachment_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }

    const url = fileSvc.publicAttachmentUrl(att.s3Key)
      || await fileSvc.generateDownloadUrl(att.s3Key, att.fileName);
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
};

exports.getEditorImageUrl = async (req, res, next) => {
  try {
    const { fileName, contentType } = req.body;
    if (!fileName) { const e = new Error(t("errors.file.filename_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const result = await fileSvc.generateEditorImageUrl(fileName, contentType || 'image/png', { userId: req.user?.sub, orgId: req.activeOrgId });
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

exports.getCommentUploadUrls = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { commentId, files } = req.body;
    if (!commentId) { const e = new Error(t("errors.file.comment_id_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    if (!Array.isArray(files) || !files.length) { const e = new Error(t("errors.file.list_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const project = await issueSvc.getProject(projectId);
    const results = await fileSvc.generateCommentUploadUrls(projectId, issueId, commentId, files, fileSvc.resolveMaxFileSize(project));
    const userName = req.currentUser?.name || req.user?.name || "";
    const now = new Date().toISOString();
    // return metadata (excluding uploadUrl)
    const meta = results.map(r => ({
      id: r.id, fileName: r.fileName, fileSize: r.fileSize, contentType: r.contentType,
      s3Key: r.s3Key, uploadedBy: userName, uploadedAt: now,
    }));
    const response = results.map((r, i) => ({ ...meta[i], uploadUrl: r.uploadUrl }));
    res.json({ success: true, data: response });
  } catch (e) { next(e); }
};

exports.getCommentDownloadUrl = async (req, res, next) => {
  try {
    const { projectId, issueId, commentId, attachmentId } = req.params;
    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const comment = (issue.comments || []).find(c => c.id === commentId);
    if (!comment) { const e = new Error(t("errors.comment.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const att = (comment.attachments || []).find(a => a.id === attachmentId);
    if (!att || !(await fileSvc.isIssueFile(att.s3Key, { projectId, issueId, commentId }))) { const e = new Error(t("errors.file.attachment_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const url = fileSvc.publicAttachmentUrl(att.s3Key)
      || await fileSvc.generateDownloadUrl(att.s3Key, att.fileName);
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
};

exports.deleteAttachment = async (req, res, next) => {
  try {
    const { projectId, issueId, attachmentId } = req.params;
    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }

    const attachments = issue.attachments || [];
    const idx = attachments.findIndex(a => a.id === attachmentId);
    if (idx === -1) { const e = new Error(t("errors.file.attachment_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }

    const [removed] = attachments.splice(idx, 1);
    // remove metadata even if S3 delete fails; a forged older record must not delete a foreign object
    if (await fileSvc.isIssueFile(removed.s3Key, { projectId, issueId })) fileSvc.deleteFiles([removed.s3Key]).catch(err => console.error("S3 삭제 실패 (무시):", err));
    await issueSvc.updateIssueRaw(projectId, issueId, { attachments, updatedAt: new Date().toISOString() });

    fireTrigger(
      projectId,
      "attachment.removed",
      {
        issue: { id: issueId, code: issue.code, title: issue.title, projectId },
        attachment: {
          id: removed.id,
          name: removed.fileName,
          mime: removed.contentType,
          sizeBytes: removed.fileSize,
        },
      },
      { userId: req.user?.sub, type: "human" }
    );

    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};
