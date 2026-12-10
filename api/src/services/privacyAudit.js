// Audit trail for personal-data access — the reveal and download side of the masking policy.
//
// Anything that hands raw personal data to a user (unmasking a contact list, exporting a file that
// carries names, phone numbers, e-mail addresses or IPs) has to say why. The reason is mandatory
// and is stored with the event, so a later review can tell a legitimate support lookup from a bulk
// harvest. Events land in the ordinary user audit log (auditService), which is what the audit
// screens and the audit CSV already read.

const { t } = require("../i18n");
const auditSvc = require("./auditService");

const REASON_MIN = 2;
const REASON_MAX = 500;

/**
 * Validates the mandatory reason and returns it trimmed. Throws 400 when it is missing or too short,
 * so an empty string can never buy a silent unmask.
 */
function requireReason(reason, locale) {
  const s = String(reason == null ? "" : reason).trim();
  if (s.length < REASON_MIN) {
    const e = new Error(t("errors.privacy.reason_required", locale));
    e.statusCode = 400;
    e.errorCode = "PRIVACY_REASON_REQUIRED";
    throw e;
  }
  return s.slice(0, REASON_MAX);
}

/**
 * Records one personal-data access event. Fire-and-forget, like the rest of auditService.
 *
 * @param {object} req      the Express request (actor, org, IP and user agent come from it)
 * @param {string} eventType e.g. "privacy.contacts_revealed", "privacy.exported"
 * @param {object} meta     reason plus whatever identifies the scope (record count, filters, target ids)
 */
function recordAccess(req, eventType, meta = {}) {
  return auditSvc.recordFromReq(req, eventType, { meta });
}

/** As recordAccess, but rejects when the event could not be written, so the data can be withheld. */
function recordAccessStrict(req, eventType, meta = {}) {
  return auditSvc.recordFromReq(req, eventType, { meta, strict: true });
}

module.exports = { requireReason, recordAccess, recordAccessStrict, REASON_MIN, REASON_MAX };
