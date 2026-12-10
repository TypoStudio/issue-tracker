// Phase 6-3: search DSL parser
// Input:  q="status:open AND assignee:me priority:high updated:>7d blocked:true keyword"
// Output: { keyword, status, assigneeId, priority, tag, releaseId, since, createdAfter, blocked, deferred }
// Duplicate keys are joined with commas to match the multi-value format expected by applyIssueFilters.

const KEYS = new Set([
  "status", "assignee", "priority", "type", "tag", "release",
  "created", "updated", "due",
  "blocked", "deferred",
]);

// Converts a single token — relative ("7d"/"12h"/"30m" = N days/hours/minutes ago) or absolute
// (an ISO date) — into an ISO timestamp. It accepts values without a comparison sign (<, >);
// the direction is decided by the caller.
function toIso(raw, base = Date.now()) {
  if (!raw) return null;
  // ISO string passed through as-is
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw;
  const m = String(raw).match(/^([0-9]+)([dhm])$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const unit = m[2];
  const ms = unit === "d" ? n * 86400e3 : unit === "h" ? n * 3600e3 : n * 60e3;
  return new Date(base - ms).toISOString();
}

function parseQ(q, ctx = {}) {
  const out = {};
  if (!q) return out;
  // tokenize: quote handling simplified. AND/and ignored (default conjunction).
  const tokens = String(q).match(/(?:"[^"]*"|\S+)/g) || [];
  const keywords = [];
  const multi = {};

  for (let raw of tokens) {
    if (raw === "AND" || raw === "and") continue;
    const stripped = raw.replace(/^"|"$/g, "");
    const idx = stripped.indexOf(":");
    if (idx <= 0) {
      keywords.push(stripped);
      continue;
    }
    const key = stripped.slice(0, idx);
    const val = stripped.slice(idx + 1);
    if (!KEYS.has(key)) {
      keywords.push(stripped);
      continue;
    }
    switch (key) {
      case "assignee": {
        const v = val === "me" ? (ctx.currentUserId || "") : val;
        if (!v) break;
        if (multi.assigneeId) multi.assigneeId += "," + v; else multi.assigneeId = v;
        break;
      }
      case "status":
        if (multi.status) multi.status += "," + val; else multi.status = val;
        break;
      case "priority":
        if (multi.priority) multi.priority += "," + val; else multi.priority = val;
        break;
      case "type":
        if (multi.type) multi.type += "," + val; else multi.type = val;
        break;
      case "tag":
        if (multi.tag) multi.tag += "," + val; else multi.tag = val;
        break;
      case "release":
        out.releaseId = val;
        break;
      // created/updated compare timestamps. ">Nd" means after N days ago (= within the last N
      // days) and "<Nd" means before N days ago (= older than N days). A missing sign is treated
      // as ">" for backward compatibility.
      case "created": {
        if (val.startsWith("<")) { const t = toIso(val.slice(1)); if (t) out.createdBefore = t; }
        else { const t = toIso(val.replace(/^>/, "")); if (t) out.createdAfter = t; }
        break;
      }
      case "updated": {
        if (val.startsWith("<")) { const t = toIso(val.slice(1)); if (t) out.updatedBefore = t; }
        else { const t = toIso(val.replace(/^>/, "")); if (t) out.since = t; }
        break;
      }
      case "due": {
        if (val.startsWith(">")) out.endAfter = toIso(val.slice(1)) || val.slice(1);
        else if (val.startsWith("<")) out.endBefore = toIso(val.slice(1)) || val.slice(1);
        else out.endBefore = toIso(val) || val;
        break;
      }
      case "blocked":
        out.blocked = val === "true";
        break;
      case "deferred":
        out.deferred = val === "true";
        break;
    }
  }
  Object.assign(out, multi);
  if (keywords.length) out.keyword = keywords.join(" ");
  return out;
}

module.exports = { parseQ };
