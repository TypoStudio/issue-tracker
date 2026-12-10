const svc = require("../services/notificationService");
const { t, resolveRequestLocale } = require("../i18n");

// Org-scoped when an active org (req.activeOrgId) is present, otherwise legacy global — the case
// for single-tenant mode or an unconfigured org.
// The branch is handled inside the service: a falsy orgId falls back to legacy.

exports.getNotifications = async (req, res, next) => {
  try {
    const userId = req.user.sub;
    const notifications = await svc.getNotifications(req.activeOrgId, userId);
    res.json({ success: true, data: notifications });
  } catch (e) { next(e); }
};

exports.getUnreadCount = async (req, res, next) => {
  try {
    const userId = req.user.sub;
    const count = await svc.getUnreadCount(req.activeOrgId, userId);
    res.json({ success: true, data: { count } });
  } catch (e) { next(e); }
};

exports.markAsRead = async (req, res, next) => {
  try {
    const userId = req.user.sub;
    const { notificationId } = req.params;
    const result = await svc.markAsRead(req.activeOrgId, userId, notificationId);
    if (!result) {
      const e = new Error(t("errors.notification.not_found", resolveRequestLocale(req)));
      e.statusCode = 404;
      throw e;
    }
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

exports.markAllAsRead = async (req, res, next) => {
  try {
    const userId = req.user.sub;
    const result = await svc.markAllAsRead(req.activeOrgId, userId);
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};
