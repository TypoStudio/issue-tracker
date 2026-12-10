// Daily workload cap planner (IST-65). Pure: no I/O, so the preview and the apply path compute the
// same plan from the same input, and the rules in the issue's examples are pinned by unit tests.
//
// Model
// - A day's capacity is the daily quota × the user's work fraction for that date (weekly pattern,
//   org holidays, per-date leave: full / half / quarter day).
// - Issue hours are placed into days, never stored per day: single-day issues first, then issues
//   spanning several days fill the remaining capacity front-first. Within each group the issue that
//   ranks higher (see keepRank) is placed first.
// - When an issue cannot fit, the lowest-ranked movable issue among those competing for the short
//   days is moved: it keeps its start date when that day still has room and only its end date grows,
//   otherwise both dates move to the next day with room. Its total hours never change. Moving can
//   overfill later days, so the loop repeats (the chain in example 6).
// - In progress / in review / done issues are never moved; `blocked` is movable (D12).

const PRIORITY_RANK = { urgent: 5, critical: 4, high: 3, medium: 2, low: 1 };
const DAY_MS = 86400000;
const HORIZON_DAYS = 366;
const MAX_ROUNDS = 500;

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// Share of the quota the user works that day — mirrors web/src/utils/workCalendar.ts.
function workFraction(date, cal) {
  switch ((cal.overrides || {})[date]) {
    case "work": return 1;
    case "off": return 0;
    case "half": return 0.5;
    case "quarter": return 0.75;
    default: {
      if (cal.holidays && cal.holidays.has(date)) return 0;
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
      return (cal.weekdays || [1, 2, 3, 4, 5]).includes(dow) ? 1 : 0;
    }
  }
}

// Higher ranks are placed first and moved last: priority, then the later assignment (D1 — the
// issue being assigned now ranks above every existing issue of the same priority).
function keepRank(a, b) {
  const p = (PRIORITY_RANK[b.priority] || 0) - (PRIORITY_RANK[a.priority] || 0);
  if (p) return p;
  if (a.isTarget !== b.isTarget) return a.isTarget ? -1 : 1;
  return String(b.assignedAt || "").localeCompare(String(a.assignedAt || ""));
}

// issues: [{ id, code, priority, startDate, endDate, workMinutes, movable, assignedAt, isTarget }]
// cal: { weekdays, overrides, holidays: Map|Set of dates }, quotaMinutes, today (YYYY-MM-DD).
// Returns { moves: [{ id, code, from, to }], overloadedDays: [{ date, capacity, load }], unresolved: [id] }.
function planWorkload({ issues, cal, quotaMinutes = 480, today }) {
  const capCache = new Map();
  const capacity = (d) => {
    if (!capCache.has(d)) capCache.set(d, Math.round(quotaMinutes * workFraction(d, cal)));
    return capCache.get(d);
  };

  // Only work from today on counts; issues that already ended are history.
  const items = issues
    .filter((i) => i && (i.workMinutes || 0) > 0 && (i.startDate || i.endDate))
    .map((i) => {
      const startDate = i.startDate || i.endDate;
      const endDate = i.endDate && i.endDate >= startDate ? i.endDate : startDate;
      return { ...i, startDate, endDate, orig: { startDate, endDate } };
    })
    .filter((i) => i.endDate >= today);

  const winStart = (i) => (i.startDate < today ? today : i.startDate);

  // Places every item; returns per-item shortfall (minutes that did not fit) and per-day load.
  function allocate() {
    const used = new Map();
    const short = new Map();
    const single = items.filter((i) => winStart(i) === i.endDate).sort(keepRank);
    const multi = items.filter((i) => winStart(i) !== i.endDate).sort(keepRank);
    for (const i of [...single, ...multi]) {
      let left = i.workMinutes;
      for (let d = winStart(i); d <= i.endDate && left > 0; d = addDays(d, 1)) {
        const room = capacity(d) - (used.get(d) || 0);
        const take = Math.max(0, Math.min(room, left));
        if (take) used.set(d, (used.get(d) || 0) + take);
        left -= take;
      }
      // Whatever did not fit still lands on its last day, so the overload is visible per day.
      if (left > 0) {
        short.set(i.id, left);
        used.set(i.endDate, (used.get(i.endDate) || 0) + left);
      }
    }
    return { used, short };
  }

  // Re-places one item after the issues that outrank it: same start if that day has room, else the next day
  // with room; then the end date is wherever its hours run out (never earlier than before).
  function reschedule(item, usedWithoutItem) {
    const room = (d) => capacity(d) - (usedWithoutItem.get(d) || 0);
    let start = winStart(item);
    let guard = 0;
    while (room(start) <= 0 && guard++ < HORIZON_DAYS) start = addDays(start, 1);
    let left = item.workMinutes;
    let end = start;
    for (let d = start; left > 0 && guard++ < HORIZON_DAYS * 2; d = addDays(d, 1)) {
      left -= Math.max(0, Math.min(room(d), left));
      end = d;
    }
    // A start in the past stays as it was — only what is still ahead is rescheduled.
    item.startDate = item.startDate < today ? item.startDate : start;
    item.endDate = end > item.orig.endDate ? end : item.orig.endDate;
  }

  const unresolved = new Set();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { short } = allocate();
    const shortIds = [...short.keys()].filter((id) => !unresolved.has(id));
    if (!shortIds.length) break;

    // Competitors: every item whose window overlaps a short item's window.
    const shortItems = items.filter((i) => shortIds.includes(i.id));
    const overlaps = (a, b) => winStart(a) <= b.endDate && winStart(b) <= a.endDate;
    const candidates = items
      .filter((i) => i.movable && shortItems.some((s) => overlaps(i, s)))
      .sort(keepRank);
    const victim = candidates[candidates.length - 1];
    if (!victim) {
      shortIds.forEach((id) => unresolved.add(id));
      continue;
    }

    // Room is what fixed and higher-ranked issues leave free; lower-ranked ones on those days get
    // pushed in a later round, which is how the chain in example 6 forms.
    const without = items.filter((i) => i !== victim && (!i.movable || keepRank(i, victim) < 0));
    const saved = items.splice(0, items.length, ...without);
    const { used } = allocate();
    items.splice(0, items.length, ...saved);
    const before = `${victim.startDate}~${victim.endDate}`;
    reschedule(victim, used);
    // Nothing changed means there is no room ahead within the horizon — stop chasing it.
    if (`${victim.startDate}~${victim.endDate}` === before) {
      shortIds.forEach((id) => unresolved.add(id));
    }
  }

  const { used } = allocate();
  const overloadedDays = [...used.entries()]
    .filter(([d, load]) => load > capacity(d))
    .map(([date, load]) => ({ date, capacity: capacity(date), load }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const moves = items
    .filter((i) => i.startDate !== i.orig.startDate || i.endDate !== i.orig.endDate)
    .map((i) => ({ id: i.id, code: i.code || null, isTarget: !!i.isTarget, from: i.orig, to: { startDate: i.startDate, endDate: i.endDate } }));

  return { moves, overloadedDays, unresolved: [...unresolved] };
}

module.exports = { planWorkload, workFraction, keepRank, addDays, PRIORITY_RANK };
