// Email adapter — renders a trigger delivery as an outbound mail instead of an HTTP request.
// Unlike the other adapters it does not return { body, headers }: triggerService branches on
// delivery.kind === "email" and hands the result to emailService.sendMail.
//
// Template substitution reuses the custom adapter's `{{a.b.c}}` dot-path engine, so the operator
// writes the same variable syntax used by the custom webhook template. On top of the raw payload
// these convenience variables are injected: event, code, title, link, actorName, occurredAt.

const { substitute } = require("./custom");

const FRONT_URL = process.env.FRONT_URL || "http://localhost:5173";

// Used when the operator leaves subject/body empty. Also returned to the settings screen so the
// form can show them as placeholders — this file is the single source of those defaults.
const DEFAULT_SUBJECT = "[{{projectName}}] {{event}} · {{code}} {{title}}";
const DEFAULT_HTML =
  "<p><b>{{code}}</b> {{title}}</p>"
  + "<ul>"
  + "<li>event: {{event}}</li>"
  + "<li>project: {{projectName}}</li>"
  + "<li>actor: {{actorName}}</li>"
  + "<li>time: {{occurredAt}}</li>"
  + "</ul>"
  + "<p><a href=\"{{link}}\">{{link}}</a></p>";
const DEFAULT_TEXT =
  "{{code}} {{title}}\n"
  + "event: {{event}}\n"
  + "project: {{projectName}}\n"
  + "actor: {{actorName}}\n"
  + "time: {{occurredAt}}\n"
  + "{{link}}";

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]
  ));
}

// Convenience variables layered on top of payload.data, so `{{code}}` works regardless of
// whether the dispatcher passed `code`, `issue.code` or `release.code`.
function withExtras(eventType, payload) {
  const data = payload?.data || {};
  const code = data.code || data.issue?.code || data.releaseCode || data.release?.code || "";
  const title = data.title || data.issue?.title || data.releaseTitle || data.release?.title || "";
  const actor = payload?.actor || {};
  const slugPrefix = payload?.orgSlug ? `/${payload.orgSlug}` : "";
  // Release codes have no shareable route, so only issues get a link.
  const link = code && !String(eventType).startsWith("release.")
    ? `${FRONT_URL}${slugPrefix}/issue/${encodeURIComponent(code)}`
    : "";
  return {
    ...payload,
    data: {
      ...data,
      code,
      title,
      link,
      actorName: actor.userName || actor.name || actor.userId || "",
      occurredAt: payload?.occurredAt || "",
      projectName: data.projectName || payload?.projectName || "",
    },
  };
}

// Returns { to, cc, from, subject, html, text } or null when the trigger has no recipients
// (nothing to send — triggerService logs it as skipped and does not retry).
//
// orgTemplate: the org's own mail template for this event, already rendered by
// emailTemplateService (triggerService resolves it). It replaces the built-in default body, so a
// trigger that was never given its own subject/body sends what the org set up in 메일 설정. A
// subject or body written on the trigger is more specific and still wins.
function render(eventType, payload, trigger, orgTemplate) {
  const cfg = trigger?.delivery?.email || {};
  const to = Array.isArray(cfg.to) ? cfg.to.filter(Boolean) : [];
  if (!to.length) return null;

  const recipients = {
    to,
    cc: Array.isArray(cfg.cc) ? cfg.cc.filter(Boolean) : [],
    from: cfg.from || null,
  };
  if (orgTemplate && !cfg.subject && !cfg.body) {
    return {
      ...recipients,
      subject: orgTemplate.subject || eventType,
      ...(cfg.bodyFormat === "text"
        ? { text: orgTemplate.text || "" }
        : { html: orgTemplate.html || "", text: orgTemplate.text || undefined }),
    };
  }

  const vars = withExtras(eventType, payload);
  const isText = cfg.bodyFormat === "text";
  const bodyTpl = cfg.body || (isText ? DEFAULT_TEXT : DEFAULT_HTML);
  const subject = substitute(cfg.subject || DEFAULT_SUBJECT, vars).trim();
  // HTML bodies substitute escaped values so a title containing markup cannot break the mail.
  const rendered = isText
    ? substitute(bodyTpl, vars)
    : substitute(bodyTpl, vars, escapeHtml);

  return {
    ...recipients,
    subject: subject || eventType,
    ...(isText ? { text: rendered } : { html: rendered }),
  };
}

// The convenience variables (code, title, link, actorName…) on their own, so triggerService can
// fill the org template's variables from the same values the adapter would have used.
function extrasOf(eventType, payload) {
  return withExtras(eventType, payload).data;
}

module.exports = { render, extrasOf, escapeHtml, DEFAULT_SUBJECT, DEFAULT_HTML, DEFAULT_TEXT };
