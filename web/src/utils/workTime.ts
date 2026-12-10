// Issue work time (IST-64). Stored as integer minutes in `workMinutes`; entered and shown as
// "1d 4h 30m". One day is a working day of 8 hours, not 24.
// Keep in sync with api/src/utils/workTime.js — the server re-parses whatever the form sends.

export const MINUTES_PER_DAY = 8 * 60
export const DEFAULT_WORK_MINUTES = MINUTES_PER_DAY
export const MAX_WORK_MINUTES = 365 * MINUTES_PER_DAY

const UNIT_MINUTES: Record<string, number> = { d: MINUTES_PER_DAY, h: 60, m: 1 }
const TOKEN = /(\d+(?:\.\d+)?|\.\d+)\s*([dhm])/y

/** "1d 4h", "0.5h", "10m" → minutes. null when the text is not entirely unit tokens. */
export function parseWorkTime(input: string | null | undefined): number | null {
  const s = String(input ?? '').trim().toLowerCase()
  if (!s) return null
  let total = 0
  let pos = 0
  while (pos < s.length) {
    while (s[pos] === ' ') pos++
    if (pos >= s.length) break
    TOKEN.lastIndex = pos
    const m = TOKEN.exec(s)
    if (!m) return null
    total += Number(m[1]) * UNIT_MINUTES[m[2]!]!
    pos = TOKEN.lastIndex
  }
  return Math.round(total)
}

/** minutes → "1d 4h 30m" (zero parts omitted; 0 → "0m"; missing → ""). */
export function formatWorkTime(minutes: number | null | undefined): string {
  if (minutes == null) return ''
  const n = Number(minutes)
  if (!Number.isFinite(n) || n < 0) return ''
  const total = Math.round(n)
  const d = Math.floor(total / MINUTES_PER_DAY)
  const h = Math.floor((total % MINUTES_PER_DAY) / 60)
  const m = total % 60
  const parts: string[] = []
  if (d) parts.push(`${d}d`)
  if (h) parts.push(`${h}h`)
  if (m) parts.push(`${m}m`)
  return parts.length ? parts.join(' ') : '0m'
}
