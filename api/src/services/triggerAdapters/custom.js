// Custom adapter — replaces `{{a.b.c}}` patterns in trigger.delivery.template with payload values.
// Handlebars sandbox to be introduced in a later phase (security reasons).
// Initial version: simple dot-path lookup, no HTML-safe escaping — intended for external HTTP body use only.
const crypto = require("crypto");

function getPath(obj, path) {
  if (!path) return "";
  if (path === "event") return obj?.type ?? "";
  const parts = path.split(".");
  let cur = obj?.data;
  for (const p of parts) {
    if (cur == null) { cur = undefined; break; }
    cur = cur[p];
  }
  if (cur === undefined) {
    cur = obj;
    for (const p of parts) {
      if (cur == null) { cur = undefined; break; }
      cur = cur[p];
    }
  }
  return cur == null ? "" : (typeof cur === "object" ? JSON.stringify(cur) : String(cur));
}

// `escape` lets a caller post-process each substituted value (the email adapter escapes HTML).
function substitute(template, payload, escape) {
  if (!template) return "";
  return String(template).replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_m, key) => {
    const v = getPath(payload, key);
    return escape ? escape(v) : v;
  });
}

function render(eventType, payload, trigger) {
  const template = trigger?.delivery?.template || "";
  const body = substitute(template, payload);
  const headers = { "Content-Type": "application/json" };
  if (trigger?.secret) {
    headers["X-Signature"] = "sha256=" + crypto.createHmac("sha256", String(trigger.secret)).update(body).digest("hex");
  }
  if (trigger?.delivery?.headers && typeof trigger.delivery.headers === "object") {
    for (const [k, v] of Object.entries(trigger.delivery.headers)) {
      if (typeof v === "string" || typeof v === "number") headers[k] = String(v);
    }
  }
  return { body, headers };
}

module.exports = { render, substitute };
