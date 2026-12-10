const svc = require("../services/suggestionService");
const { t, resolveRequestLocale } = require("../i18n");

exports.createSuggestion = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { targetField, proposedValue, rationale } = req.body || {};
    if (!targetField) { const e = new Error(t("errors.suggestion.target_field_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    if (proposedValue === undefined) { const e = new Error(t("errors.suggestion.proposed_value_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const item = await svc.createSuggestion(projectId, issueId, { targetField, proposedValue, rationale }, req.actor);
    return res.status(201).json({ success: true, data: item });
  } catch (e) { next(e); }
};

exports.listSuggestions = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { status } = req.query;
    const items = await svc.listSuggestions(projectId, issueId, { status });
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.acceptSuggestion = async (req, res, next) => {
  try {
    const { projectId, issueId, sid } = req.params;
    const updated = await svc.decideSuggestion(projectId, issueId, sid, "accept", req.actor);
    return res.json({ success: true, data: updated });
  } catch (e) { next(e); }
};

exports.rejectSuggestion = async (req, res, next) => {
  try {
    const { projectId, issueId, sid } = req.params;
    const updated = await svc.decideSuggestion(projectId, issueId, sid, "reject", req.actor);
    return res.json({ success: true, data: updated });
  } catch (e) { next(e); }
};
