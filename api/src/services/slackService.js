/**
 * Slack Bot DM — sends per-user DMs via chat.postMessage.
 * Requirements: SLACK_BOT_TOKEN (xoxb-…) configured + user record has slackUserId.
 */

const FRONT_URL = process.env.FRONT_URL || "";

const ACTION_CONFIG = {
  created:          { emoji: "📋", label: "이슈 생성" },
  assigned:         { emoji: "👤", label: "담당자 변경" },
  status_changed:   { emoji: "🔄", label: "상태 변경" },
  updated:          { emoji: "✏️", label: "이슈 수정" },
  commented:        { emoji: "💬", label: "새 댓글" },
  release_linked:   { emoji: "🚀", label: "배포 연결" },
  release_unlinked: { emoji: "↩️", label: "배포 해제" },
};

// Built-in status keys that have a `status.<key>` dictionary entry. An org's own status option is
// shown as-is.
const BUILTIN_STATUSES = new Set(["backlog", "planned", "in_progress", "review", "done", "blocked"]);

// Look up a dictionary entry, falling back to `fallback` when the key is missing or untranslated.
function tr(key, locale, fallback) {
  try {
    const { t } = require("../i18n");
    const translated = t(key, locale);
    if (translated && translated !== key) return translated;
  } catch { /* keep fallback */ }
  return fallback;
}

function statusLabel(status, locale) {
  if (!BUILTIN_STATUSES.has(status)) return status;
  return tr(`status.${status}`, locale, status);
}

function buildSlackBlocks({ action, issueCode, issueTitle, userName, detail, projectName, locale, linkKind }) {
  const fallback = ACTION_CONFIG[action] || { emoji: "ℹ️", label: action };
  const label = tr(`notify.action.${action}`, locale, fallback.label);
  // linkKind 'doc' opens the doc share link (/docs/<code>) instead of the issue view.
  const issueUrl = linkKind === "doc"
    ? `${FRONT_URL}/docs/${encodeURIComponent(issueCode)}`
    : `${FRONT_URL}/issues?code=${encodeURIComponent(issueCode)}`;

  let detailText = "";
  if (detail) {
    if (action === "status_changed" && /^[a-z_]+\s*→\s*[a-z_]+$/.test(detail)) {
      detailText = detail.replace(/(\S+)\s*→\s*(\S+)/, (_, from, to) => `${statusLabel(from, locale)} → ${statusLabel(to, locale)}`);
    } else if (action === "commented" && detail.length > 80) {
      detailText = detail.slice(0, 80) + "...";
    } else {
      detailText = detail;
    }
  }

  const headline = `${fallback.emoji} *${projectName}* · ${label} · ${userName}`;
  const body = detailText ? `${headline}\n${detailText}` : headline;

  return {
    text: `${issueCode} ${issueTitle}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `<${issueUrl}|*${issueCode}*>  ${issueTitle}\n${body}`,
        },
        accessory: {
          type: "button",
          text: { type: "plain_text", text: "보기" },
          url: issueUrl,
        },
      },
    ],
  };
}

async function sendSlackDM(slackUserId, payload) {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token || !slackUserId) return;
  try {
    const body = { channel: slackUserId, ...payload };
    const res = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!json.ok) {
      // common causes: not_in_channel (no DM permission), invalid_auth (bad token), channel_not_found (slackUserId workspace mismatch)
      console.error(`Slack chat.postMessage failed: ${json.error || res.status}`);
    }
  } catch (err) {
    console.error("Slack DM error:", err.message);
  }
}

module.exports = { sendSlackDM, buildSlackBlocks };
