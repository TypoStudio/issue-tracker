// IST-89-1: REST surface of the `.itk` transfer. The work is in issueTransferService; here is only
// reading the request and turning error codes into the requester's language.
const transfer = require("../services/issueTransferService");
const privacy = require("../services/privacyAudit");
const { t, resolveRequestLocale } = require("../i18n");

function flag(v) {
  return v === "1" || v === "true" || v === true;
}

function localize(e, req) {
  if (e && typeof e.errorCode === "string" && e.errorCode.startsWith("ITK_")) {
    e.message = t(`errors.itk.${e.errorCode}`, resolveRequestLocale(req), { detail: e.detail || "" });
  }
  return e;
}

exports.exportIssue = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const include = {
      attachments: flag(req.query.attachments),
      subIssues: flag(req.query.subIssues),
      comments: flag(req.query.comments),
    };
    // The reason is taken here, where the data leaves, so no client can skip it. The record is awaited:
    // if it cannot be written, the export fails instead of going out unrecorded.
    const reason = privacy.requireReason(req.query.reason, resolveRequestLocale(req));
    const scope = req.query.format === "pdf" ? "issue_pdf" : "issue_itk";
    const data = await transfer.buildIssueExport(req, projectId, issueId, include);
    await privacy.recordAccessStrict(req, "privacy.exported", {
      reason, scope, rowCount: data.issues.length,
      filters: { projectId, issueId, issueCode: data.issues[0]?.code || null, include },
    });
    // Carries presigned URLs, which a cached response would hand back after they expire.
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (e) { next(localize(e, req)); }
};

exports.importContext = async (req, res, next) => {
  try {
    const { projectId, exportId } = req.body || {};
    res.json({ success: true, data: await transfer.importContext(req, { projectId, exportId }) });
  } catch (e) { next(localize(e, req)); }
};

exports.previewImport = async (req, res, next) => {
  try {
    const { projectId, payload } = req.body || {};
    res.json({ success: true, data: await transfer.previewImport(req, { projectId, payload }) });
  } catch (e) { next(localize(e, req)); }
};

exports.prepareUploads = async (req, res, next) => {
  try {
    const { projectId, token, files } = req.body || {};
    res.json({ success: true, data: await transfer.prepareUploads(req, { projectId, token, files }) });
  } catch (e) { next(localize(e, req)); }
};

exports.commitImport = async (req, res, next) => {
  try {
    const { projectId, token, payload, mapping, confirmDuplicate, personalData } = req.body || {};
    const data = await transfer.commitImport(req, { projectId, token, payload, mapping, confirmDuplicate, personalData });
    res.status(201).json({ success: true, data });
  } catch (e) { next(localize(e, req)); }
};
