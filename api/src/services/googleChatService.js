/**
 * Google Chat Webhook — mini Card V2 (compact, no header)
 */

const FRONT_URL = process.env.FRONT_URL || "http://localhost:5173";

// Google Chat cards render some HTML. Escape user-supplied strings (title, project name,
// user name, detail) before putting them in card HTML fields to prevent link spoofing and
// markup injection (#13).
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// For the plain-text field at the top of the card. Google Chat interprets markup such as
// <url|label> links and <b> inside text, so angle brackets are removed to prevent link
// spoofing and formatting injection (card HTML fields use escapeHtml instead).
function plainText(s) {
  return String(s == null ? "" : s).replace(/[<>]/g, "");
}

const ACTION_CONFIG = {
  created:            { emoji: "📋", label: "이슈 생성" },
  deleted:            { emoji: "🗑️", label: "이슈 삭제" },
  assigned:           { emoji: "👤", label: "담당자 변경" },
  status_changed:     { emoji: "🔄", label: "상태 변경" },
  updated:            { emoji: "✏️", label: "이슈 수정" },
  commented:          { emoji: "💬", label: "새 댓글" },
  release_linked:     { emoji: "🚀", label: "배포 연결" },
  release_unlinked:   { emoji: "↩️", label: "배포 해제" },
  attachment_added:   { emoji: "📎", label: "첨부 추가" },
  attachment_removed: { emoji: "📎", label: "첨부 삭제" },
};

// Built-in status keys that have a `status.<key>` dictionary entry. Anything else (an org's own
// status option) is shown as-is.
const BUILTIN_STATUSES = new Set(["backlog", "planned", "in_progress", "review", "done", "blocked"]);

// Look up a dictionary entry, falling back to `fallback` when the key is missing or untranslated.
function tr(key, locale, fallback) {
  try {
    const { t } = require("../i18n");
    const translated = t(key, locale);
    if (translated && translated !== key) return translated;
  } catch (e) { /* keep fallback */ }
  return fallback;
}

function statusLabel(status, locale) {
  if (!BUILTIN_STATUSES.has(status)) return status;
  return tr(`status.${status}`, locale, status);
}

function buildCard({ action, issueCode, issueTitle, userName, detail, projectName, locale, orgSlug, linkKind }) {
  const fallback = ACTION_CONFIG[action] || { emoji: "ℹ️", label: action };
  const label = tr(`notify.action.${action}`, locale, fallback.label);
  // Externally shared links are path-only, no query string (same as the frontend copy-link:
  // /<slug>/issue/<code>). Embedding the slug makes cross-org shares open the right org's
  // screen. (A slug-less link is resolved against the viewer's active slug and can open the
  // wrong org.)
  const slugPrefix = orgSlug ? `/${orgSlug}` : "";
  // linkKind 'doc' opens the doc share link (/<slug>/docs/<code>) instead of the issue view.
  const pathSeg = linkKind === "doc" ? "docs" : "issue";
  const issueUrl = `${FRONT_URL}${slugPrefix}/${pathSeg}/${encodeURIComponent(issueCode)}`;

  // Translate detail text (backward compat — if detail is 'A → B' with status keys, replace with labels)
  let detailText = "";
  if (detail) {
    if (action === "status_changed" && /^[a-z_]+\s*→\s*[a-z_]+$/.test(detail)) {
      detailText = detail.replace(/(\S+)\s*→\s*(\S+)/, (_, from, to) => `${statusLabel(from, locale)} → ${statusLabel(to, locale)}`);
    } else if (action === "commented") {
      detailText = detail.length > 80 ? detail.slice(0, 80) + "..." : detail;
    } else {
      detailText = detail;
    }
  }

  // One-line summary text
  let line = `${fallback.emoji} <b>${escapeHtml(projectName)}</b> · ${label} · ${escapeHtml(userName)}`;
  if (detailText) line += `\n${escapeHtml(detailText)}`;

  return {
    text: `${plainText(issueCode)} ${plainText(issueTitle)}`,
    cardsV2: [{
      cardId: `n-${Date.now()}`,
      card: {
        sections: [{
          widgets: [{
            columns: {
              columnItems: [
                {
                  horizontalSizeStyle: "FILL_AVAILABLE_SPACE",
                  horizontalAlignment: "START",
                  verticalAlignment: "CENTER",
                  widgets: [{
                    decoratedText: {
                      topLabel: `<a href="${issueUrl}">${escapeHtml(issueCode)}</a>  ${escapeHtml(issueTitle)}`,
                      text: line,
                      wrapText: true,
                    },
                  }],
                },
                {
                  horizontalSizeStyle: "FILL_MINIMUM_SPACE",
                  horizontalAlignment: "END",
                  verticalAlignment: "CENTER",
                  widgets: [{
                    buttonList: {
                      buttons: [{
                        text: tr("notify.view", locale, "보기"),
                        onClick: { openLink: { url: issueUrl } },
                      }],
                    },
                  }],
                },
              ],
            },
          }],
        }],
      },
    }],
  };
}

function buildReleaseCard({ action, releaseCode, releaseTitle, scheduledDate, userName, projectName, locale, orgSlug, projectPrefix }) {
  const emojis = { created: "📦", completed: "🚀", deleted: "🗑️" };
  const labels = { created: "배포 등록", completed: "배포 완료", deleted: "배포 삭제" };
  const emoji = emojis[action] || "📦";
  const label = tr(`notify.release.${action}`, locale, labels[action] || action);

  let line = `${emoji} <b>${escapeHtml(projectName)}</b> · ${label} · ${escapeHtml(userName)}`;
  if (scheduledDate) line += `\n${tr("notify.scheduled_date", locale, "예정일")}: ${scheduledDate}`;

  // Externally shared links are path-only, no query string (same as the frontend copy-link:
  // /<slug>/release/<prefix>/<code>). Embedding the slug makes cross-org shares open the
  // right org's screen.
  const slugPrefix = orgSlug ? `/${orgSlug}` : "";
  const releaseUrl = projectPrefix
    ? `${FRONT_URL}${slugPrefix}/release/${encodeURIComponent(projectPrefix)}/${encodeURIComponent(releaseCode)}`
    : `${FRONT_URL}${slugPrefix}/release/${encodeURIComponent(releaseCode)}`;

  const widgets = [{
    decoratedText: {
      topLabel: `<a href="${releaseUrl}">${escapeHtml(releaseCode)}</a>  ${escapeHtml(releaseTitle)}`,
      text: line,
      wrapText: true,
    },
  }];
  // Deletion notifications have nothing left to open, so no button is attached.
  if (action !== "deleted") {
    widgets.push({
      buttonList: { buttons: [{ text: tr("notify.view", locale, "보기"), onClick: { openLink: { url: releaseUrl } } }] },
    });
  }

  return {
    cardsV2: [{
      cardId: `r-${Date.now()}`,
      card: {
        sections: [{ widgets }],
      },
    }],
  };
}

async function sendGoogleChat(webhookUrl, payload) {
  if (!webhookUrl) return;
  try {
    const { safeFetch } = require("../utils/outboundGuard");
    // SSRF: validate the personal webhook URL and follow redirects manually (re-validating every hop)
    const res = await safeFetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.error(`Google Chat webhook failed (${res.status}):`, await res.text());
    }
  } catch (err) {
    console.error("Google Chat webhook error:", err.message);
  }
}

// Project lookup helper — org-aware when orgId is provided, else V1 global.
// Lazy require to avoid circular deps. getProjects(orgId) is repo-backed and
// filters by orgId when provided, returns all (legacy global) when falsy.
async function resolveProject(projectId, orgId) {
  const svc = require("./issueManagerService");
  const projects = await svc.getProjects(orgId);
  return projects.find(p => p.id === projectId);
}

// orgId → display language. Used only as the fallback when the recipient has no locale of their
// own: for anything shown or sent, the personal setting wins over the org setting.
async function resolveOrgLang(orgId) {
  if (!orgId) return undefined;
  try {
    return await require("./issueManagerService").resolveOrgLang(orgId);
  } catch (e) {
    return undefined;
  }
}

// orgId → slug. The notification must go out even on failure, so it falls back to null
// silently (slug-less link).
async function resolveOrgSlug(orgId) {
  if (!orgId) return null;
  try {
    const org = await require("./orgService").getOrgById(orgId);
    return org?.slug || null;
  } catch (e) {
    return null;
  }
}

// Whether Slack DM is available — slackUserId present and user has not explicitly disabled it
function _shouldSendSlack(u) {
  return !!(u && u.slackUserId && u.slackNotifyEnabled !== false);
}

// Whether personal Chatto is available. Public records only expose whether a token exists
// (chattoTokenSet); the token itself is read server-side via getUserChattoConfig only, so the
// credential is never exposed.
function _shouldSendChatto(u) {
  return !!(u && u.chattoTokenSet && u.chattoServerUrl && u.chattoRoomId && u.chattoNotifyEnabled !== false);
}

// Read the token server-side only and send to Chatto (pushed as a fan-out task).
function _pushChattoTask(tasks, id, text) {
  if (!text) return;
  tasks.push((async () => {
    try {
      const cfg = await require("./authService").getUserChattoConfig(id);
      if (!cfg || cfg.enabled === false) return;
      const { sendChattoMessage } = require("./chattoService");
      await sendChattoMessage({ serverUrl: cfg.serverUrl, token: cfg.token, roomId: cfg.roomId, text });
    } catch (err) {
      console.error("개인 Chatto 실패:", id, err?.message || err);
    }
  })());
}

// Personal notification: fan-out to each recipient's webhookUrl (Google Chat) + Slack DM (assignee/reporter/participant etc.).
// allUsers is passed from the caller as a single pre-fetched list to avoid redundant fetches.
async function notifyPersonalWebhooks(allUsers, recipientIds, text) {
  const ids = [...new Set(recipientIds || [])].filter(Boolean);
  if (!ids.length || !text) return;
  const list = Array.isArray(allUsers) ? allUsers : [];
  const tasks = [];
  for (const id of ids) {
    const u = list.find((x) => x.userId === id);
    if (!u) continue;
    if (u.webhookUrl) {
      tasks.push(sendGoogleChat(u.webhookUrl, { text }).catch((err) =>
        console.error("개인 webhook 실패:", id, err?.message || err)
      ));
    }
    if (_shouldSendSlack(u)) {
      const { sendSlackDM } = require("./slackService");
      tasks.push(sendSlackDM(u.slackUserId, { text }).catch((err) =>
        console.error("Slack DM 실패:", id, err?.message || err)
      ));
    }
    if (_shouldSendChatto(u)) _pushChattoTask(tasks, id, text);
  }
  await Promise.allSettled(tasks);
}

// Personal notification: same card format as project notifications, body/labels formatted per recipient locale.
// Sends to both Google Chat card + Slack blocks (when each is configured/connected by the user).
// detail is a string or a (locale) => string function.
async function notifyPersonalCard(allUsers, recipientIds, { projectId, action, issueCode, issueTitle, userName, detail, orgId, type, linkKind, fallbackProjectName }) {
  const ids = [...new Set(recipientIds || [])].filter(Boolean);
  if (!ids.length) return;
  // If both code and title are empty, buildCard's text is a single space and an empty card
  // would be sent. Skip instead.
  if (!String(issueCode || "").trim() && !String(issueTitle || "").trim()) {
    console.warn("개인 알림 skip — 이슈 코드/제목 없음:", { projectId, action, type });
    return;
  }
  const project = await resolveProject(projectId, orgId);
  // fallbackProjectName: display name when there is no project (e.g. org-space docs).
  const projectName = project?.name || fallbackProjectName || "";
  const orgSlug = await resolveOrgSlug(orgId);
  const orgLang = await resolveOrgLang(orgId);
  const list = Array.isArray(allUsers) ? allUsers : [];
  const tasks = [];
  for (const id of ids) {
    const u = list.find((x) => x.userId === id);
    if (!u) continue;
    if (type && Array.isArray(u.notifyEvents) && !u.notifyEvents.includes(type)) continue;
    // The personal setting wins; without one, the org language is used.
    const locale = u?.locale || orgLang;
    const detailText = typeof detail === "function" ? detail(locale) : detail;
    if (u.webhookUrl) {
      const card = buildCard({ action, issueCode, issueTitle, userName, detail: detailText, projectName, locale, orgSlug, linkKind });
      tasks.push(sendGoogleChat(u.webhookUrl, card).catch((err) =>
        console.error("개인 webhook 실패:", id, err?.message || err)
      ));
    }
    if (_shouldSendSlack(u)) {
      const { sendSlackDM, buildSlackBlocks } = require("./slackService");
      const payload = buildSlackBlocks({ action, issueCode, issueTitle, userName, detail: detailText, projectName, locale, linkKind });
      tasks.push(sendSlackDM(u.slackUserId, payload).catch((err) =>
        console.error("Slack DM 실패:", id, err?.message || err)
      ));
    }
    if (_shouldSendChatto(u)) {
      const { buildChattoText } = require("./chattoService");
      _pushChattoTask(tasks, id, buildChattoText({ action, issueCode, issueTitle, userName, detail: detailText, projectName, locale }));
    }
  }
  await Promise.allSettled(tasks);
}

module.exports = { sendGoogleChat, notifyPersonalWebhooks, notifyPersonalCard, buildCard, buildReleaseCard };
