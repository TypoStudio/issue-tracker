// Slack Incoming Webhook format.
// Initial version: human-friendly single-line text + code block summary. blocks detail to be added later.

function summarize(eventType, payload) {
  const code = payload?.data?.issue?.code || payload?.data?.code || "";
  const title = payload?.data?.issue?.title || payload?.data?.title || "";
  // Every notification title uses the "code title" format; if only one of the two is present,
  // just that one is used.
  const head = [code, title].filter(Boolean).join(" ");
  switch (eventType) {
    case "issue.created":
      return `🆕 ${head} · 이슈 등록`;
    case "issue.updated":
      return `✏️ ${head} · 이슈 변경`;
    case "issue.deleted":
      return `🗑️ ${head} · 이슈 삭제`;
    case "comment.added":
      return `💬 ${head} · 댓글 추가`;
    case "release.created":
    case "release.completed":
    case "release.deleted": {
      const relCode = payload?.data?.releaseCode || payload?.data?.release?.code || payload?.data?.code || "";
      const relTitle = payload?.data?.releaseTitle || payload?.data?.release?.title || payload?.data?.title || "";
      const relLabel = { "release.created": "릴리즈 등록", "release.completed": "릴리즈 완료", "release.deleted": "릴리즈 삭제" }[eventType];
      const relEmoji = { "release.created": "📦", "release.completed": "🚀", "release.deleted": "🗑️" }[eventType];
      return `${relEmoji} ${[relCode, relTitle].filter(Boolean).join(" ")} · ${relLabel}`;
    }
    case "attachment.added": {
      const name = payload?.data?.attachment?.name || "";
      const mime = payload?.data?.attachment?.mime || "";
      return `📎 ${head} · 첨부 추가: ${name} (${mime})`;
    }
    case "attachment.removed":
      return `📎 ${head} · 첨부 제거`;
    default:
      return `${head ? head + " · " : ""}${eventType}`;
  }
}

function render(eventType, payload, trigger) {
  const text = summarize(eventType, payload);
  const body = JSON.stringify({ text });
  const headers = { "Content-Type": "application/json" };
  if (trigger?.delivery?.headers && typeof trigger.delivery.headers === "object") {
    for (const [k, v] of Object.entries(trigger.delivery.headers)) {
      if (typeof v === "string" || typeof v === "number") headers[k] = String(v);
    }
  }
  return { body, headers };
}

module.exports = { render };
