// Work-day calendar (IST-65). A date is a work day when the user's weekly pattern says so, unless an
// org holiday falls on it; a per-date override (leave or an extra shift) beats both.

// off = full-day leave, half = half-day (4h), quarter = quarter-day (2h), work = extra work day.
export type WorkDayOverride = 'off' | 'half' | 'quarter' | 'work'

// Leave the profile calendar cycles through on a work day, in click order.
export const LEAVE_CYCLE: WorkDayOverride[] = ['off', 'half', 'quarter']

export interface WorkCalendarInput {
  weekdays: number[]
  overrides: Record<string, WorkDayOverride>
  holidays: Map<string, string>
}

export type WorkDayKind = 'work' | 'weekend' | 'holiday'

// The day before any override: what the weekly pattern and the org holidays say.
export const baseDayKind = (date: string, cal: WorkCalendarInput): WorkDayKind => {
  if (cal.holidays.has(date)) return 'holiday'
  const dow = new Date(`${date}T00:00:00`).getDay()
  return cal.weekdays.includes(dow) ? 'work' : 'weekend'
}

// Share of the daily quota the user works that day: 1 full, 0.5 after half-day leave, 0.75 after
// quarter-day leave, 0 on a day off.
export const workFraction = (date: string, cal: WorkCalendarInput): number => {
  switch (cal.overrides[date]) {
    case 'work': return 1
    case 'off': return 0
    case 'half': return 0.5
    case 'quarter': return 0.75
    default: return baseDayKind(date, cal) === 'work' ? 1 : 0
  }
}

export const isWorkDay = (date: string, cal: WorkCalendarInput): boolean => workFraction(date, cal) > 0

// Local-time YYYY-MM-DD (toISOString would shift the day in timezones east of UTC).
export const toYmd = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// IST-102: where an issue with neither a start nor a due date is drawn when the timeline/calendar
// is asked to place it by creation date — from that day for as many days as its work time takes
// (8h a day, rounded up, at least one). This is not a schedule, so callers mark such bars apart.
export const createdSpan = (i: { startDate?: string | null; endDate?: string | null; createdAt?: string | null; workMinutes?: number | null }): [string, string] | null => {
  if (i.startDate || i.endDate || !i.createdAt) return null
  const d = new Date(i.createdAt)
  if (Number.isNaN(d.getTime())) return null
  const start = toYmd(d)
  d.setDate(d.getDate() + Math.max(1, Math.ceil((i.workMinutes || 0) / 480)) - 1)
  return [start, toYmd(d)]
}
