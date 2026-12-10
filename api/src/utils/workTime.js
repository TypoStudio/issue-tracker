// Issue work time (IST-64). Stored as integer minutes in `workMinutes`; entered and shown as
// "1d 4h 30m". One day is a working day of 8 hours, not 24.
// Keep in sync with web/src/utils/workTime.ts — both sides parse the same input.

const { t } = require("../i18n");

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 8 * MINUTES_PER_HOUR;
const DEFAULT_WORK_MINUTES = MINUTES_PER_DAY;
// Upper bound guards against typos like "1000d"; a year of working days is already generous.
const MAX_WORK_MINUTES = 365 * MINUTES_PER_DAY;

const UNIT_MINUTES = { d: MINUTES_PER_DAY, h: MINUTES_PER_HOUR, m: 1 };
const TOKEN = /(\d+(?:\.\d+)?|\.\d+)\s*([dhm])/gy;

// "1d 4h", "0.5h", "10m" → minutes. Returns null for anything that is not entirely unit tokens.
function parseWorkTime(input) {
  const s = String(input ?? "").trim().toLowerCase();
  if (!s) return null;
  let total = 0;
  let pos = 0;
  TOKEN.lastIndex = 0;
  while (pos < s.length) {
    while (s[pos] === " ") pos++;
    if (pos >= s.length) break;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(s);
    if (!m) return null;
    total += Number(m[1]) * UNIT_MINUTES[m[2]];
    pos = TOKEN.lastIndex;
  }
  return Math.round(total);
}

// minutes → "1d 4h 30m" (zero parts omitted; 0 → "0m").
function formatWorkTime(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n < 0) return "";
  const total = Math.round(n);
  const d = Math.floor(total / MINUTES_PER_DAY);
  const h = Math.floor((total % MINUTES_PER_DAY) / MINUTES_PER_HOUR);
  const m = total % MINUTES_PER_HOUR;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  return parts.length ? parts.join(" ") : "0m";
}

function invalid() {
  const e = new Error(t("errors.issue.invalid_work_time"));
  e.statusCode = 400;
  e.errorCode = "INVALID_WORK_TIME";
  return e;
}

// Normalize a client value in place on `data.workMinutes`:
//   number → minutes, string → parsed ("1d 4h"), "" / null → null (cleared), undefined → untouched.
// Throws 400 INVALID_WORK_TIME when the value cannot be read or is out of range.
function normalizeWorkMinutes(data) {
  if (!data || !("workMinutes" in data) || data.workMinutes === undefined) return;
  const v = data.workMinutes;
  if (v === null || v === "") { data.workMinutes = null; return; }
  let minutes;
  if (typeof v === "number") minutes = Number.isFinite(v) ? Math.round(v) : NaN;
  else if (typeof v === "string") minutes = /^\d+$/.test(v.trim()) ? Number(v.trim()) : parseWorkTime(v);
  else minutes = NaN;
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0 || minutes > MAX_WORK_MINUTES) throw invalid();
  data.workMinutes = minutes;
}

module.exports = {
  MINUTES_PER_DAY,
  DEFAULT_WORK_MINUTES,
  MAX_WORK_MINUTES,
  parseWorkTime,
  formatWorkTime,
  normalizeWorkMinutes,
};
