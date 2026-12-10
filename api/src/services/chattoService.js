/**
 * Chatto (chatto.run) personal notifications — ConnectRPC MessageService/CreateMessage.
 * Chatto exposes ConnectRPC (JSON over HTTP POST) rather than a Slack-style incoming webhook.
 *   POST <serverUrl>/api/connect/chatto.api.v1.MessageService/CreateMessage
 *   Authorization: Bearer <bot or service integration token>
 *   body: { room_id, body }
 * The token is a credential, so it stays server-side (getUserChattoConfig) and is never exposed
 * to the client.
 */

const CREATE_MESSAGE_PATH = "/api/connect/chatto.api.v1.MessageService/CreateMessage";

const ACTION_LABEL = {
  created: "이슈 생성", deleted: "이슈 삭제", assigned: "담당자 변경",
  status_changed: "상태 변경", updated: "이슈 수정", commented: "새 댓글",
  release_linked: "배포 연결", release_unlinked: "배포 해제",
  attachment_added: "첨부 추가", attachment_removed: "첨부 삭제",
};

// Renders the same information as the personal notification card into the single plain-text
// line Chatto expects.
function buildChattoText({ action, issueCode, issueTitle, userName, detail, projectName, locale }) {
  let label = ACTION_LABEL[action] || action;
  if (locale) {
    try {
      const { t } = require("../i18n");
      const translated = t(`notify.action.${action}`, locale);
      if (translated && translated !== `notify.action.${action}`) label = translated;
    } catch { /* keep fallback */ }
  }
  const head = [issueCode, issueTitle].filter(Boolean).join(" ");
  const meta = [projectName, label, userName].filter(Boolean).join(" · ");
  let text = [head, meta].filter(Boolean).join("\n");
  if (detail) text += `\n${detail}`;
  return text;
}

async function sendChattoMessage({ serverUrl, token, roomId, text }) {
  if (!serverUrl || !token || !roomId || !text) return;
  const base = String(serverUrl).trim().replace(/\/+$/, "");
  const url = base + CREATE_MESSAGE_PATH;
  try {
    const { safeFetch } = require("../utils/outboundGuard");
    // SSRF: validate the personal server URL and follow redirects manually (re-validating every hop)
    const res = await safeFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({ room_id: roomId, body: text }),
    });
    if (!res.ok) {
      console.error(`Chatto CreateMessage failed (${res.status}):`, await res.text().catch(() => ""));
    }
  } catch (err) {
    console.error("Chatto message error:", err.message);
  }
}

module.exports = { sendChattoMessage, buildChattoText };
