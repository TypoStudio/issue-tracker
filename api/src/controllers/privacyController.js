// privacyController — records the audit trail for downloads the client builds itself.
//
// Some exports (the activity/audit CSVs) are assembled in the browser from data the user is already
// allowed to read page by page, so there is no server call that represents "the download". This
// endpoint is that call: the client asks for it before writing the file, and refuses to write the
// file if it fails, so no personal-data download happens without a reason on record.
const privacy = require("../services/privacyAudit");
const { t, resolveRequestLocale } = require("../i18n");

// Known download scopes. An unknown value is rejected rather than logged, so the audit log cannot be
// filled with free-form labels that later reviews can't group.
const SCOPES = new Set(["org_activity_csv", "user_audit_csv", "issues_xlsx", "crm_accounts", "issue_itk", "docs_itk", "issue_pdf", "project_itk", "crm_itk", "org_itk"]);

exports.logExport = async (req, res, next) => {
  try {
    const locale = resolveRequestLocale(req);
    const scope = String(req.body?.scope || "");
    if (!SCOPES.has(scope)) {
      const e = new Error(t("errors.privacy.scope_invalid", locale));
      e.statusCode = 400; e.errorCode = "PRIVACY_SCOPE_INVALID";
      throw e;
    }
    const reason = privacy.requireReason(req.body?.reason, locale);
    const rowCount = Number.isFinite(Number(req.body?.rowCount)) ? Number(req.body.rowCount) : null;
    privacy.recordAccess(req, "privacy.exported", {
      reason, scope, rowCount, filters: req.body?.filters || null,
    });
    res.json({ success: true });
  } catch (e) { next(e); }
};
