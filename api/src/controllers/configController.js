const svc = require("../services/issueManagerService");
const customFieldSvc = require("../services/customFieldService");
const emailTemplateSvc = require("../services/emailTemplateService");
const mailConfigSvc = require("../services/mailConfigService");
const auditSvc = require("../services/auditService");
const { t, resolveRequestLocale } = require("../i18n");
const { DEFAULT_MAX_FILE_MB, SYSTEM_MAX_UPLOAD_MB } = require("../services/fileService");

// Upload limit metadata — the default (3MB) and the system cap (MAX_UPLOAD_MB, 50MB by default).
// Consumed by the project settings UI.
exports.getUploadLimit = async (req, res, next) => {
  try {
    res.json({ success: true, data: { defaultMb: DEFAULT_MAX_FILE_MB, maxMb: SYSTEM_MAX_UPLOAD_MB } });
  } catch (e) { next(e); }
};

exports.getStatuses = async (req, res, next) => {
  try {
    const statuses = await svc.getStatusOptions(req.activeOrgId);
    res.json({ success: true, data: statuses });
  } catch (e) { next(e); }
};

exports.putStatus = async (req, res, next) => {
  try {
    const { key, label, color, order, category, pausesSla } = req.body;
    if (!key || !label) { const e = new Error(t("errors.config.key_and_label_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    // Omitting pausesSla keeps the stored flag (configService.putStatus); only a boolean sets it.
    const status = await svc.putStatusOption(key, label, color || "#8490a5", order, category,
      req.activeOrgId, typeof pausesSla === "boolean" ? pausesSla : undefined);
    auditSvc.recordFromReq(req, "status.upserted", { meta: { key, label } });
    res.json({ success: true, data: status });
  } catch (e) { next(e); }
};

// Bulk-add the default status and issue-type options (the "add defaults" button on the settings
// screen). Seeded with labels in the org language (emailLang).
// body: { kind: 'status' | 'type' | 'resolution' | 'all' }
exports.seedDefaults = async (req, res, next) => {
  try {
    const kind = req.body && req.body.kind;
    const k = (kind === "status" || kind === "type" || kind === "resolution") ? kind : "all";
    await svc.seedDefaultConfig(req.activeOrgId, null, k);
    auditSvc.recordFromReq(req, "config.seeded_defaults", { meta: { kind: k } });
    res.json({ success: true });
  } catch (e) { next(e); }
};

exports.reorderStatuses = async (req, res, next) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders)) { const e = new Error(t("errors.config.orders_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const statuses = await svc.getStatusOptions(req.activeOrgId);
    for (const { key, order } of orders) {
      const s = statuses.find(x => x.key === key);
      if (s) await svc.putStatusOption(key, s.label, s.color, order, s.category, req.activeOrgId, s.pausesSla);
    }
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

exports.deleteStatus = async (req, res, next) => {
  try {
    await svc.deleteStatusOption(req.params.key, req.activeOrgId);
    auditSvc.recordFromReq(req, "status.deleted", { meta: { key: req.params.key } });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// issue types (Type Options)
exports.getTypes = async (req, res, next) => {
  try {
    const types = await svc.getTypeOptions(req.activeOrgId);
    res.json({ success: true, data: types });
  } catch (e) { next(e); }
};

exports.putType = async (req, res, next) => {
  try {
    const { key, label, color, order } = req.body;
    if (!key || !label) { const e = new Error(t("errors.config.key_and_label_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const type = await svc.putTypeOption(key, label, color || "#6a748a", order, req.activeOrgId);
    auditSvc.recordFromReq(req, "issueType.upserted", { meta: { key, label } });
    res.json({ success: true, data: type });
  } catch (e) { next(e); }
};

exports.reorderTypes = async (req, res, next) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders)) { const e = new Error(t("errors.config.orders_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const types = await svc.getTypeOptions(req.activeOrgId);
    for (const { key, order } of orders) {
      const tt = types.find(x => x.key === key);
      if (tt) await svc.putTypeOption(key, tt.label, tt.color, order, req.activeOrgId);
    }
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

exports.deleteType = async (req, res, next) => {
  try {
    await svc.deleteTypeOption(req.params.key, req.activeOrgId);
    auditSvc.recordFromReq(req, "issueType.deleted", { meta: { key: req.params.key } });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// resolutions (해결상태 Options) — the "how did this end" axis, separate from status
exports.getResolutions = async (req, res, next) => {
  try {
    const resolutions = await svc.getResolutionOptions(req.activeOrgId);
    res.json({ success: true, data: resolutions });
  } catch (e) { next(e); }
};

exports.putResolution = async (req, res, next) => {
  try {
    const { key, label, color, order } = req.body;
    if (!key || !label) { const e = new Error(t("errors.config.key_and_label_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const resolution = await svc.putResolutionOption(key, label, color || "#6a748a", order, req.activeOrgId);
    auditSvc.recordFromReq(req, "resolution.upserted", { meta: { key, label } });
    res.json({ success: true, data: resolution });
  } catch (e) { next(e); }
};

exports.reorderResolutions = async (req, res, next) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders)) { const e = new Error(t("errors.config.orders_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const resolutions = await svc.getResolutionOptions(req.activeOrgId);
    for (const { key, order } of orders) {
      const r = resolutions.find(x => x.key === key);
      if (r) await svc.putResolutionOption(key, r.label, r.color, order, req.activeOrgId);
    }
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

exports.deleteResolution = async (req, res, next) => {
  try {
    await svc.deleteResolutionOption(req.params.key, req.activeOrgId);
    auditSvc.recordFromReq(req, "resolution.deleted", { meta: { key: req.params.key } });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// ─── CRM Taxonomies (org-scoped) ───
const TAX_KEY_RE = /^[a-z][a-z0-9_]{1,32}$/;
// SLA targets on a taxonomy item (reception_type), in minutes. One year is the ceiling: anything
// beyond it is a typo or a pasted timestamp, not a support policy.
const SLA_TARGET_KEYS = ["slaFirstResponseMin", "slaResolveMin"];
const MAX_SLA_TARGET_MIN = 525600;
// items tree (depth ≤ 3): every node requires key/label, children recurse. Throws when the depth
// is exceeded or a required field is missing. SLA targets are normalized to whole numbers in
// place, so what reaches the store is a number and never the string a form sent.
function validateTaxItems(items, depth, req) {
  if (items === undefined) return;
  if (!Array.isArray(items)) { const e = new Error(t("errors.config.taxonomy_invalid", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
  if (depth > 3) { const e = new Error(t("errors.config.taxonomy_depth", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
  for (const node of items) {
    if (!node || typeof node !== "object" || !node.key || !node.label) {
      const e = new Error(t("errors.config.taxonomy_invalid", resolveRequestLocale(req))); e.statusCode = 400; throw e;
    }
    for (const k of SLA_TARGET_KEYS) {
      if (node[k] === undefined || node[k] === null || node[k] === "") { delete node[k]; continue; }
      const minutes = Number(node[k]);
      if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_SLA_TARGET_MIN) {
        const e = new Error(t("errors.config.taxonomy_invalid", resolveRequestLocale(req))); e.statusCode = 400; throw e;
      }
      node[k] = Math.round(minutes);
    }
    if (node.children !== undefined) validateTaxItems(node.children, depth + 1, req);
  }
}

exports.getTaxonomies = async (req, res, next) => {
  try {
    const data = await svc.getTaxonomies(req.activeOrgId);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// Full upsert of a single taxonomy. body: { key, label, levels?, items }
exports.putTaxonomy = async (req, res, next) => {
  try {
    const { key, label, levels, items } = req.body || {};
    if (!key || !TAX_KEY_RE.test(key)) { const e = new Error(t("errors.config.taxonomy_key_invalid", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    if (!label) { const e = new Error(t("errors.config.taxonomy_invalid", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    validateTaxItems(items, 1, req);
    const data = await svc.putTaxonomy(req.activeOrgId, { key, label, levels: levels || 1, items: items || [] });
    auditSvc.recordFromReq(req, "taxonomy.upserted", { meta: { key } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.deleteTaxonomy = async (req, res, next) => {
  try {
    await svc.deleteTaxonomy(req.activeOrgId, req.params.key);
    auditSvc.recordFromReq(req, "taxonomy.deleted", { meta: { key: req.params.key } });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// Seed the default CRM taxonomies and status sets (only the ones that do not exist yet).
exports.seedCrmDefaults = async (req, res, next) => {
  try {
    const key = req.body && req.body.key ? String(req.body.key) : undefined;
    await svc.seedCrmDefaults(req.activeOrgId, key);
    auditSvc.recordFromReq(req, "taxonomy.seeded", { meta: key ? { key } : {} });
    res.json({ success: true });
  } catch (e) { next(e); }
};

// Phase 5-2: Custom Fields (org-scoped)
exports.listCustomFields = async (req, res, next) => {
  try {
    const items = await customFieldSvc.listCustomFields(req.activeOrgId);
    res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.putCustomField = async (req, res, next) => {
  try {
    const { key, label, type, options, appliesTo, required } = req.body || {};
    const item = await customFieldSvc.putCustomField(req.activeOrgId, { key, label, type, options, appliesTo, required });
    res.json({ success: true, data: item });
  } catch (e) { next(e); }
};

exports.deleteCustomField = async (req, res, next) => {
  try {
    await customFieldSvc.deleteCustomField(req.activeOrgId, req.params.key);
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// Phase 7-3: admin usage (monthly call count)
exports.getUsage = async (req, res, next) => {
  try {
    const { getRepos } = require("../repositories");
    const month = req.query.month || new Date().toISOString().slice(0, 7);
    const rows = await getRepos().userRepo.listMeterCounters(month);
    const usage = rows.map(r => ({
      userId: r.userId,
      month,
      count: r.count || 0,
      lastAt: r.lastAt || null,
    })).sort((a, b) => (b.count || 0) - (a.count || 0));
    res.json({ success: true, data: { month, usage } });
  } catch (e) { next(e); }
};

// ── Email templates (per-language outgoing mail) ───────────────────────────
// Any member may read them (they show on the settings screen); write, delete and seed are
// master only, enforced by the router.
exports.getEmailTemplates = async (req, res, next) => {
  try {
    const data = await emailTemplateSvc.listCatalog(req.activeOrgId, req.query.lang);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.putEmailTemplate = async (req, res, next) => {
  try {
    const { key, lang } = req.params;
    const { subject, html, text } = req.body || {};
    const saved = await emailTemplateSvc.putTemplate(req.activeOrgId, key, lang, { subject, html, text });
    auditSvc.recordFromReq(req, "email_template.upserted", { meta: { key, lang } });
    res.json({ success: true, data: saved });
  } catch (e) { next(e); }
};

// Delivery ON/OFF — per template (key), independent of language.
exports.setEmailTemplateEnabled = async (req, res, next) => {
  try {
    const { key } = req.params;
    const { enabled } = req.body || {};
    const result = await emailTemplateSvc.setEnabled(req.activeOrgId, key, enabled !== false);
    auditSvc.recordFromReq(req, "email_template.enabled", { meta: { key, enabled: result.enabled } });
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

exports.deleteEmailTemplate = async (req, res, next) => {
  try {
    const { key, lang } = req.params;
    await emailTemplateSvc.deleteTemplate(req.activeOrgId, key, lang);
    auditSvc.recordFromReq(req, "email_template.reset", { meta: { key, lang } });
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// Global mail delivery settings (SES/SMTP) — platform admin only (requirePlatformAdmin on the
// route). The password is never included in the response.
exports.getMailTransport = async (req, res, next) => {
  try {
    res.json({ success: true, data: await mailConfigSvc.getMailConfigPublic() });
  } catch (e) { next(e); }
};

exports.putMailTransport = async (req, res, next) => {
  try {
    const data = await mailConfigSvc.putMailConfig(req.body || {});
    auditSvc.recordFromReq(req, "mail_transport.update", { meta: { transport: data.transport } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.seedEmailTemplates = async (req, res, next) => {
  try {
    const result = await emailTemplateSvc.seedDefaults(req.activeOrgId, { overwrite: req.body?.overwrite === true });
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// Test send — delivers the chosen template to the given address immediately, ignoring the
// delivery ON/OFF flag. Returns the result only; nothing is recorded.
exports.sendTestEmail = async (req, res, next) => {
  try {
    const { key, lang, to } = req.body || {};
    const result = await emailTemplateSvc.sendTest({ orgId: req.activeOrgId, key, lang, to });
    auditSvc.recordFromReq(req, "email_template.test_sent", {
      meta: { key, lang: result.lang, to: result.to, transport: result.transport, delivered: result.delivered },
    });
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// Preview while editing — performs {{var}} substitution only, without saving.
exports.previewEmailTemplate = async (req, res, next) => {
  try {
    const { subject, html, text, vars } = req.body || {};
    const v = { siteName: process.env.SITE_NAME || "Issue Tracker", ...(vars || {}) };
    res.json({ success: true, data: {
      subject: emailTemplateSvc.render(subject, v),
      html: emailTemplateSvc.render(html, v),
      text: emailTemplateSvc.render(text, v),
    } });
  } catch (e) { next(e); }
};
