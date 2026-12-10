/*
 * Shared definitions for date-range selection — the preset list and closed-interval math.
 *
 * Shared by PeriodPicker (the team header filter) and CsvRangeModal (activity/audit log CSV).
 * Preset labels use the shared `views.dateFilter.*` i18n keys — don't mint new keys per screen.
 *
 * Every interval here is a **closed interval** (from and to both inclusive, YYYY-MM-DD).
 * DateHeaderFilter (the issue list column filter) means the half-open `[after, before)` instead and
 * follows its own rules.
 */

export type PeriodPresetKey = 'today' | 'lastWeek' | 'last7' | 'last30' | 'thisMonth' | 'last90'

export const PERIOD_PRESETS: { key: PeriodPresetKey; i18n: string }[] = [
  { key: 'today', i18n: 'views.dateFilter.today' },
  { key: 'lastWeek', i18n: 'views.dateFilter.lastWeek' },
  { key: 'last7', i18n: 'views.dateFilter.last7' },
  { key: 'last30', i18n: 'views.dateFilter.last30' },
  { key: 'thisMonth', i18n: 'views.dateFilter.thisMonth' },
  { key: 'last90', i18n: 'views.dateFilter.last90' },
]

// ── Date helpers (UTC-based) ──
export const ymd = (d: Date) => d.toISOString().slice(0, 10)
export const today = () => ymd(new Date())
export const addDays = (s: string, n: number) => {
  const d = new Date(s + 'T00:00:00.000Z')
  d.setUTCDate(d.getUTCDate() + n)
  return ymd(d)
}
// Monday of the current week
const thisMonday = () => {
  const t0 = today()
  const dow = new Date(t0 + 'T00:00:00.000Z').getUTCDay() // 0=Sun … 6=Sat
  return addDays(t0, -((dow + 6) % 7))
}
const monthBounds = () => {
  const d = new Date(today() + 'T00:00:00.000Z')
  const start = ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)))
  const end = ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)))
  return { start, end }
}

/** Preset → closed interval (YYYY-MM-DD, both ends inclusive). */
export function presetRange(key: PeriodPresetKey): { from: string; to: string } {
  const t0 = today()
  switch (key) {
    case 'today': return { from: t0, to: t0 }
    case 'lastWeek': {
      const mon = thisMonday()
      return { from: addDays(mon, -7), to: addDays(mon, -1) } // last week, Mon–Sun
    }
    case 'last7': return { from: addDays(t0, -6), to: t0 }
    case 'last30': return { from: addDays(t0, -29), to: t0 }
    case 'last90': return { from: addDays(t0, -89), to: t0 }
    case 'thisMonth': { const { start, end } = monthBounds(); return { from: start, to: end } }
  }
}

/** Which preset the current from/to matches exactly (null if none) — used to show the selection. */
export function matchPreset(from: string, to: string): PeriodPresetKey | null {
  if (!from && !to) return null
  for (const p of PERIOD_PRESETS) {
    const r = presetRange(p.key)
    if (r.from === from && r.to === to) return p.key
  }
  return null
}

/**
 * Closed date interval → ISO timestamp range: start day 00:00:00.000 through end day 23:59:59.999,
 * in local time. An empty string means no bound (null).
 */
export function toIsoRange(from: string, to: string): { since: string | null; until: string | null } {
  return {
    since: from ? new Date(`${from}T00:00:00.000`).toISOString() : null,
    until: to ? new Date(`${to}T23:59:59.999`).toISOString() : null,
  }
}

/* ── Date filter modes (after / before / on / between) ──
 * The half-open `[after, before)` model from the column header filter (DateHeaderFilter), made
 * shareable. DateRangeControl exposes this model as UI, and each screen adapts it to its own
 * contract with the conversion functions below.
 *   - after/before : half-open (before is exclusive), YYYY-MM-DD or '' (no bound) — canonical
 *   - closed       : closed interval from~to (both inclusive) — PeriodPicker
 *   - iso          : since~until ISO timestamps — CSV download
 */
export type DateFilterMode = 'after' | 'before' | 'on' | 'between'
export const DATE_FILTER_MODES: DateFilterMode[] = ['after', 'before', 'on', 'between']

export type HalfOpen = { after: string; before: string }

/** Mode + input dates (d1, d2) → half-open [after, before). An empty d1 means no bound. */
export function modeToHalfOpen(mode: DateFilterMode, d1: string, d2: string): HalfOpen {
  if (!d1 && mode !== 'between') return { after: '', before: '' }
  switch (mode) {
    case 'after': return { after: d1, before: '' }
    case 'before': return { after: '', before: d1 ? addDays(d1, 1) : '' } // d1 included
    case 'on': return { after: d1, before: d1 ? addDays(d1, 1) : '' }
    case 'between': return { after: d1, before: d2 ? addDays(d2, 1) : '' }
  }
}

/** Half-open [after, before) → mode + input dates. Restores the draft when the popup reopens. */
export function halfOpenToMode(after: string, before: string): { mode: DateFilterMode; d1: string; d2: string } {
  if (after && before) {
    return before === addDays(after, 1)
      ? { mode: 'on', d1: after, d2: '' }
      : { mode: 'between', d1: after, d2: addDays(before, -1) }
  }
  if (after) return { mode: 'after', d1: after, d2: '' }
  if (before) return { mode: 'before', d1: addDays(before, -1), d2: '' }
  // No bounds: don't invent a date (filling in today would resurrect an empty range as today).
  return { mode: 'after', d1: '', d2: '' }
}

/** Preset → half-open range (derived from the closed preset; before = to + 1 day). */
export function presetHalfOpen(key: PeriodPresetKey): HalfOpen {
  const { from, to } = presetRange(key)
  return { after: from, before: addDays(to, 1) }
}

/** Half-open range → closed interval from~to (both ends inclusive). */
export function halfOpenToClosed(after: string, before: string): { from: string; to: string } {
  return { from: after, to: before ? addDays(before, -1) : '' }
}

/** Closed interval from~to → half-open [after, before). */
export function closedToHalfOpen(from: string, to: string): HalfOpen {
  return { after: from, before: to ? addDays(to, 1) : '' }
}

/** Half-open range → ISO timestamp range. until is the millisecond just before before (exclusive). */
export function halfOpenToIso(after: string, before: string): { since: string | null; until: string | null } {
  return {
    since: after ? new Date(`${after}T00:00:00.000`).toISOString() : null,
    until: before ? new Date(new Date(`${before}T00:00:00.000`).getTime() - 1).toISOString() : null,
  }
}
