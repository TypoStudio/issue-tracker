// A small CSV build-and-download utility. A UTF-8 BOM is prepended so Excel reads non-ASCII correctly.

// The maximum rows exported when downloading an activity CSV, capping runaway queries and file sizes.
export const CSV_MAX_ROWS = 1000

type Cell = string | number | null | undefined

// Formats an ISO timestamp as `YYYY-MM-DD HH:MM:SS` in the local timezone, for CSV.
export function toLocalTimestamp(ts: string | number | Date | null | undefined): string {
  if (ts == null) return ''
  const d = new Date(ts)
  if (isNaN(d.getTime())) return String(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

// A spreadsheet runs a cell starting with one of these as a formula, and titles and names come from
// other people, or from an imported file. Numbers are left alone: a negative number is just that.
export function csvSafeText(v: Cell): string {
  const s = v == null ? '' : String(v)
  return typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
}

export function escapeCell(v: Cell): string {
  const s = csvSafeText(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// The result of picking a range for an activity CSV. since/until are ISO and inclusive; suffix goes on
// the filename; reason is the mandatory personal-data download reason, recorded in the audit log.
export type CsvRange = { since: string | null; until: string | null; suffix: string; reason: string }

/*
 * Collects only the in-range items from a cursor-paginated API.
 *
 * The audit log API has no date filter but does guarantee newest-first ordering, so:
 *   - items newer than until are skipped (the range hasn't been reached yet),
 *   - the moment an item older than since appears there's nothing left to see, so paging stops.
 * If max cut it short before the older records arrived, truncated=true — the caller must tell the user.
 */
export async function collectPagedInRange<T extends { createdAt: string }>(
  fetchPage: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>,
  range: { since: string | null; until: string | null },
  max: number = CSV_MAX_ROWS,
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = []
  let cursor: string | null = null
  let reachedRangeStart = false
  do {
    const res = await fetchPage(cursor)
    for (const ev of res.items || []) {
      const ts = String(ev.createdAt || '')
      if (range.until && ts > range.until) continue
      if (range.since && ts < range.since) { reachedRangeStart = true; break }
      items.push(ev)
    }
    cursor = reachedRangeStart ? null : (res.nextCursor || null)
  } while (cursor && items.length < max)
  return { items: items.slice(0, max), truncated: !!cursor && items.length >= max }
}

export function downloadCsv(filename: string, headers: string[], rows: Cell[][]): void {
  const lines = [headers, ...rows].map((r) => r.map(escapeCell).join(','))
  const csv = '﻿' + lines.join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
