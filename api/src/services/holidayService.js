// Org public holidays (IST-65). The org keeps its own list — imported per year from Nager.Date and
// editable afterwards (company anniversaries etc.) — so scheduling keeps working when the API is down.

// message is an i18n key; errorHandler resolves it against the request locale.
function appError(message, statusCode, errorCode, vars) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  if (vars) err.messageVars = vars;
  return err;
}

const NAGER_BASE = "https://date.nager.at/api/v3/PublicHolidays";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_HOLIDAYS = 400;
const MAX_NAME_LEN = 60;

function isValidDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Normalizes the whole list: one entry per date (last wins), sorted by date. null/empty clears it.
function validateHolidays(list) {
  if (list == null) return null;
  if (!Array.isArray(list)) throw appError("errors.org.invalid_holidays", 400, "INVALID_HOLIDAYS");
  const byDate = new Map();
  for (const h of list) {
    if (!h || !isValidDate(h.date)) throw appError("errors.org.invalid_holidays", 400, "INVALID_HOLIDAYS");
    const name = String(h.name || "").trim().slice(0, MAX_NAME_LEN);
    byDate.set(h.date, { date: h.date, name, source: h.source === "api" ? "api" : "custom" });
  }
  if (byDate.size > MAX_HOLIDAYS) {
    throw appError("errors.org.too_many_holidays", 400, "TOO_MANY_HOLIDAYS", { max: MAX_HOLIDAYS });
  }
  const out = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  return out.length ? out : null;
}

function validateHolidayCountry(code) {
  if (code == null || code === "") return null;
  const v = String(code).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(v)) throw appError("errors.org.invalid_holiday_country", 400, "INVALID_HOLIDAY_COUNTRY");
  return v;
}

async function fetchPublicHolidays(year, countryCode) {
  let res;
  try {
    res = await fetch(`${NAGER_BASE}/${year}/${countryCode}`, { signal: AbortSignal.timeout(10000) });
  } catch (_) {
    throw appError("errors.org.holiday_fetch_failed", 502, "HOLIDAY_FETCH_FAILED");
  }
  // Nager answers 404 for an unknown country and 204 (no body) for a country it has no data for.
  if (res.status === 404 || res.status === 204) {
    throw appError("errors.org.holiday_country_unsupported", 400, "HOLIDAY_COUNTRY_UNSUPPORTED", { country: countryCode });
  }
  if (!res.ok) throw appError("errors.org.holiday_fetch_failed", 502, "HOLIDAY_FETCH_FAILED");
  const rows = await res.json();
  return (Array.isArray(rows) ? rows : [])
    // Regional holidays (global=false) don't apply to the whole org.
    .filter((r) => r && r.global !== false && isValidDate(r.date))
    .map((r) => ({ date: r.date, name: String(r.localName || r.name || "").slice(0, MAX_NAME_LEN), source: "api" }));
}

// Replaces that year's imported entries with a fresh fetch. Custom entries are kept and win on a
// date clash, so a rename or an added company holiday survives a re-import.
function mergeImported(existing, year, imported) {
  const prefix = `${year}-`;
  const kept = (existing || []).filter((h) => !(h.source === "api" && h.date.startsWith(prefix)));
  const taken = new Set(kept.map((h) => h.date));
  return [...kept, ...imported.filter((h) => !taken.has(h.date))];
}

async function importHolidays(orgId, { year, countryCode } = {}) {
  const orgService = require("./orgService"); // lazy: orgService requires this module
  const y = Number(year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) {
    throw appError("errors.org.invalid_holiday_year", 400, "INVALID_HOLIDAY_YEAR");
  }
  const org = await orgService.getOrgById(orgId);
  if (!org) throw appError("errors.auth.org_not_found", 404, "ORG_NOT_FOUND");
  const country = validateHolidayCountry(countryCode) || org.holidayCountry || "KR";
  const imported = await fetchPublicHolidays(y, country);
  return orgService.updateOrg(orgId, {
    holidays: mergeImported(org.holidays, y, imported),
    holidayCountry: country,
  });
}

module.exports = { validateHolidays, validateHolidayCountry, importHolidays, mergeImported, isValidDate };
