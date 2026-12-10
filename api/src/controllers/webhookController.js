const svc = require("../services/webhookService");
const { t, resolveRequestLocale } = require("../i18n");

exports.createWebhook = async (req, res, next) => {
  try {
    const { projectId, url, events, secret } = req.body || {};
    const created = await svc.createWebhook(projectId, { url, events, secret }, req.actor?.userId || req.user?.sub);
    return res.status(201).json({
      success: true,
      message: t("messages.webhook.created", resolveRequestLocale(req)),
      data: created,
    });
  } catch (e) { next(e); }
};

exports.listWebhooks = async (req, res, next) => {
  try {
    const { projectId } = req.params;
    const items = await svc.listWebhooks(projectId);
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.deleteWebhook = async (req, res, next) => {
  try {
    const { projectId, id } = req.params;
    await svc.deleteWebhook(projectId, id);
    return res.json({ success: true, message: t("messages.webhook.deleted", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};

exports.listSupportedEvents = async (req, res) => {
  return res.json({ success: true, data: svc.SUPPORTED_EVENTS });
};
