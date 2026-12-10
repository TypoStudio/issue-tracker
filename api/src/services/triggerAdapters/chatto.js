// Chatto (chatto.run) ConnectRPC MessageService/CreateMessage adapter.
// Chatto exposes ConnectRPC (JSON over HTTP POST) rather than a simple incoming webhook.
//   delivery.url                   = https://<host>/api/connect/chatto.api.v1.MessageService/CreateMessage
//   delivery.headers.Authorization = "Bearer <bot/service token>"  (a bot integration token, not a JWT)
//   delivery.roomId                = the target room_id (required by this format)
// Body: { room_id, body } — the human-readable one-line summary reuses the Slack adapter's text.
const slack = require("./slack");

function render(eventType, payload, trigger) {
  let text = "";
  try {
    text = JSON.parse(slack.render(eventType, payload, trigger).body).text || "";
  } catch { /* ignore */ }

  const roomId = trigger?.delivery?.roomId || "";
  const body = JSON.stringify({ room_id: roomId, body: text });

  const headers = { "Content-Type": "application/json" };
  if (trigger?.delivery?.headers && typeof trigger.delivery.headers === "object") {
    for (const [k, v] of Object.entries(trigger.delivery.headers)) {
      if (typeof v === "string" || typeof v === "number") headers[k] = String(v);
    }
  }
  return { body, headers };
}

module.exports = { render };
