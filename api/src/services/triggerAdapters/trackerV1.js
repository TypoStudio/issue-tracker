// `tracker-v1` adapter — the standard envelope defined by this service.
// Default format most easily consumed by EC2/sidecar receivers. Includes HMAC signature header.
//
// body: { id, type, occurredAt, projectId, actor, data }
// headers:
//   Content-Type: application/json
//   X-Tracker-Delivery-Id: <uuid>
//   X-Tracker-Timestamp:   <iso>
//   X-Event-Type:          <eventType>
//   X-Signature:           sha256=<hex>   (HMAC-SHA256(secret, body))
//
// X-Signature header is omitted when no secret is configured.

const crypto = require("crypto");

function sign(secret, body) {
  return "sha256=" + crypto.createHmac("sha256", String(secret)).update(body).digest("hex");
}

function render(eventType, payload, trigger) {
  const body = JSON.stringify(payload);
  const headers = {
    "Content-Type": "application/json",
    "X-Tracker-Delivery-Id": payload?.id || crypto.randomUUID(),
    "X-Tracker-Timestamp": payload?.occurredAt || new Date().toISOString(),
    "X-Event-Type": eventType || "",
  };
  if (trigger?.secret) headers["X-Signature"] = sign(trigger.secret, body);
  // merge operator-defined headers (e.g. additional auth secrets)
  if (trigger?.delivery?.headers && typeof trigger.delivery.headers === "object") {
    for (const [k, v] of Object.entries(trigger.delivery.headers)) {
      if (typeof v === "string" || typeof v === "number") headers[k] = String(v);
    }
  }
  return { body, headers };
}

module.exports = { render, sign };
