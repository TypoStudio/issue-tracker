// Discord Incoming Webhook format (uses `content` field).
const slack = require("./slack");

function render(eventType, payload, trigger) {
  // reuse Slack summary → single content line
  const slackOut = slack.render(eventType, payload, trigger);
  let text = "";
  try {
    text = JSON.parse(slackOut.body).text || "";
  } catch { /* ignore */ }
  const body = JSON.stringify({ content: text });
  return { body, headers: slackOut.headers };
}

module.exports = { render };
