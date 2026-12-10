// Google Chat Cards v2 adapter.
// Reuses googleChatService.buildCard / buildReleaseCard to produce cards identical to existing notifications.
// Payload structure at dispatch time:
//   payload = { id, type, occurredAt, projectId, actor, data }
// data is the flat object passed as-is by the caller (e.g. issueManagerService) at dispatch time.
//   issue.created  → { issueId, code, title, status }
//   issue.updated  → { issueId, code, changed, ... }
//   comment.added  → { issueId, commentId, contentPreview }
//   release.completed → { releaseId, completedIssueIds, ... }

const { buildCard, buildReleaseCard } = require("../googleChatService");
const { t } = require("../../i18n");
const { formatWorkTime } = require("../../utils/workTime");

function actionForEvent(eventType, data) {
  switch (eventType) {
    case "issue.created": return "created";
    case "issue.deleted": return "deleted";
    case "issue.updated": {
      const sub = data?.eventSubtype;
      if (sub === "status_changed") return "status_changed";
      if (sub === "assigned") return "assigned";
      if (sub === "release_linked") return "release_linked";
      const ch = Array.isArray(data?.changed) ? data.changed : [];
      if (ch.includes("status")) return "status_changed";
      if (ch.includes("assignees") || ch.includes("assigneeId")) return "assigned";
      return "updated";
    }
    case "comment.added": return "commented";
    case "issue.linked": return "release_linked";
    case "issue.unlinked": return "release_unlinked";
    case "issue.unblocked": return "updated";
    case "attachment.added": return "attachment_added";
    case "attachment.removed": return "attachment_removed";
    default: return "updated";
  }
}

function userNameOf(payload) {
  const a = payload?.actor || {};
  return a.userName || a.name || payload?.data?.userName || a.userId || "";
}

function projectNameOf(payload) {
  // extract project name from wherever available; fall back to empty string.
  return payload?.data?.projectName || payload?.data?.issue?.projectName || "";
}

// before/after field key → dictionary key. Unmapped fields are shown as the raw key.
const FIELD_KEY = {
  status: "status", assigneeId: "assigneeId", assigneeIds: "assigneeId", priority: "priority",
  type: "type", category: "category", title: "title", description: "description",
  releaseId: "releaseId", startDate: "startDate", endDate: "endDate",
  estimatePoints: "estimatePoints", workMinutes: "workMinutes",
};

// Fields whose before/after values are enum keys, and the dictionary namespace holding them.
// Anything else (free text, dates, ids) is shown verbatim.
const VALUE_NS = { status: "status", priority: "priority", type: "type" };

// Dictionary lookup that falls back to `fallback` when the key is missing or untranslated.
function tr(key, locale, fallback) {
  const translated = t(key, locale);
  return translated && translated !== key ? translated : fallback;
}

// Field label in the org language. Falls back to the raw field key.
function fieldLabel(k, locale) {
  const dictKey = FIELD_KEY[k];
  return dictKey ? tr(`field.${dictKey}`, locale, k) : k;
}

// before/after value in the org language. Enum-valued fields (status/priority/type) are
// translated; an org's own option key has no dictionary entry and stays as-is.
function valueLabel(field, value, locale) {
  // Work time is stored as minutes; show it the way it is entered ("1d 4h").
  if (field === "workMinutes" && value != null && value !== "") return formatWorkTime(value);
  const ns = VALUE_NS[field];
  if (!ns || value == null || value === "") return value;
  return tr(`${ns}.${value}`, locale, value);
}

function detailOf(eventType, data, locale) {
  if (!data) return "";
  if (eventType === "issue.updated") {
    if (Array.isArray(data.changed) && data.changed.length) {
      return data.changed.join(", ");
    }
    // status change summary (before/after)
    if (data.before && data.after) {
      const keys = Object.keys(data.after);
      const none = t("common.none", locale);
      if (keys.length) return keys.map(k => k === "description"
        ? `${fieldLabel(k, locale)}: ${t("common.changed", locale)}`
        : `${fieldLabel(k, locale)}: ${valueLabel(k, data.before[k], locale) ?? none} → ${valueLabel(k, data.after[k], locale) ?? none}`).join(", ");
    }
  }
  if (eventType === "comment.added") {
    return typeof data.contentPreview === "string" ? data.contentPreview : "";
  }
  if (eventType === "attachment.added" || eventType === "attachment.removed") {
    return data?.attachment?.name || "";
  }
  if (typeof data.detail === "string") return data.detail;
  return "";
}

function render(eventType, payload, _trigger) {
  const data = payload?.data || {};
  // This notification goes to a channel, so there is no personal setting — it renders in the org
  // language, which dispatch puts on the payload.
  const locale = payload?.orgLang;

  if (eventType.startsWith("release.")) {
    const card = buildReleaseCard({
      action: eventType.split(".")[1],
      releaseCode: data.releaseCode || data.code || "",
      releaseTitle: data.releaseTitle || data.title || "",
      scheduledDate: data.scheduledDate || "",
      userName: userNameOf(payload),
      projectName: projectNameOf(payload),
      locale,
      orgSlug: payload?.orgSlug || null,
    });
    return {
      body: JSON.stringify(card),
      headers: { "Content-Type": "application/json; charset=UTF-8" },
    };
  }

  const issueCode = data.code || data.issue?.code || "";
  const issueTitle = data.title || data.issue?.title || "";
  // With both empty the card would have no content — this happens when triggerService's issue
  // enrichment also failed. Returning null means nothing is sent.
  if (!String(issueCode).trim() && !String(issueTitle).trim()) return null;

  const card = buildCard({
    action: actionForEvent(eventType, data),
    issueCode,
    issueTitle,
    userName: userNameOf(payload),
    detail: detailOf(eventType, data, locale),
    projectName: projectNameOf(payload),
    locale,
    orgSlug: payload?.orgSlug || null,
  });

  return {
    body: JSON.stringify(card),
    headers: { "Content-Type": "application/json; charset=UTF-8" },
  };
}

module.exports = { render };
