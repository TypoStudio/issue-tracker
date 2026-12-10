// IST-89-2: REST surface of the project `.itk` transfer. The work is in projectTransferService.
const transfer = require("../services/projectTransferService");
const privacy = require("../services/privacyAudit");
const { t, resolveRequestLocale } = require("../i18n");

function localize(e, req) {
  if (e && typeof e.errorCode === "string" && e.errorCode.startsWith("ITK_")) {
    e.message = t(`errors.itk.${e.errorCode}`, resolveRequestLocale(req), { detail: e.detail || "" });
  }
  return e;
}

const flag = (v) => v === "1" || v === "true" || v === true;
const handler = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (e) { next(localize(e, req)); }
};

exports.exportPage = async (req, res, next) => {
  try {
    const { projectId } = req.params;
    const cursor = req.query.cursor;
    const include = { attachments: flag(req.query.attachments), comments: flag(req.query.comments), contacts: flag(req.query.contacts), subIssues: true };
    // Later pages are authorised by the cursor, which only an audited first page can have produced.
    const reason = cursor ? null : privacy.requireReason(req.query.reason, resolveRequestLocale(req));
    const { auditReason, ...data } = await transfer.exportProjectPage(req, projectId, { include, cursor, reason });
    // How many rows left is only known at the last page, so a longer export records it again there.
    const finished = !data.nextCursor;
    if (!cursor || finished) {
      // A CRM project carries its customers' companies, and with them their contacts' details.
      await privacy.recordAccessStrict(req, "privacy.exported", { reason: auditReason, scope: data.crm ? "crm_itk" : "project_itk", rowCount: finished ? data.count : null, filters: { projectId, exportId: data.exportId, include, ...(cursor ? { completed: true } : {}) } });
    }
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (e) { next(localize(e, req)); }
};

const docTransfer = require("../services/docTransferService");

exports.exportDocsPage = async (req, res, next) => {
  try {
    const spaceId = String(req.query.spaceId || "");
    const cursor = req.query.cursor;
    const include = { attachments: flag(req.query.attachments), comments: flag(req.query.comments), versions: flag(req.query.versions), reactions: flag(req.query.reactions) };
    const reason = cursor ? null : privacy.requireReason(req.query.reason, resolveRequestLocale(req));
    const { auditReason, ...data } = await docTransfer.exportDocsPage(req, { spaceId, rootDocId: req.query.rootDocId, include, cursor, reason });
    const finished = !data.nextCursor;
    if (!cursor || finished) {
      await privacy.recordAccessStrict(req, "privacy.exported", { reason: auditReason, scope: "docs_itk", rowCount: finished ? data.count : null, filters: { spaceId, exportId: data.exportId, include, ...(cursor ? { completed: true } : {}) } });
    }
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (e) { next(localize(e, req)); }
};

exports.docsContext = handler((req) => docTransfer.docsContext(req, req.body || {}));
exports.docsBegin = handler((req) => docTransfer.beginDocsImport(req, req.body || {}), 201);

exports.context = handler((req) => transfer.importContext(req, req.body || {}));
exports.begin = handler((req) => transfer.beginImport(req, req.body || {}), 201);
exports.resume = handler((req) => transfer.resumeImport(req, req.body || {}));
exports.prepare = handler((req) => transfer.prepareChunkFiles(req, req.body || {}));
exports.chunk = handler((req) => transfer.commitChunk(req, req.body || {}));
exports.finish = handler((req) => transfer.finishImport(req, req.body || {}));
exports.abort = handler((req) => transfer.abortImport(req, req.body || {}));

// IST-89-5: a whole org. The header comes from here; each project in it is exported, and recorded,
// through the project route above with the same reason.
const orgTransfer = require("../services/orgTransferService");

exports.exportOrg = async (req, res, next) => {
  try {
    const reason = privacy.requireReason(req.query.reason, resolveRequestLocale(req));
    const { auditReason, ...data } = await orgTransfer.exportOrgHeader(req, { reason });
    await privacy.recordAccessStrict(req, "privacy.exported", { reason: auditReason, scope: "org_itk", rowCount: data.head.users.length, filters: { exportId: data.exportId, projects: data.projects.length } });
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (e) { next(localize(e, req)); }
};

exports.orgContext = handler((req) => orgTransfer.importContext(req, req.body || {}));
exports.orgBegin = handler((req) => orgTransfer.beginImport(req, req.body || {}));
exports.orgPart = handler((req) => orgTransfer.markPart(req, req.body || {}));
exports.orgProject = handler((req) => orgTransfer.createEmptyProject(req, req.body || {}));
exports.orgFinish = handler((req) => orgTransfer.finishImport(req, req.body || {}));
exports.orgAbort = handler((req) => orgTransfer.abortImport(req, req.body || {}));
