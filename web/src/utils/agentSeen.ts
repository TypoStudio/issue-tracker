// When this user last looked at each agent conversation (IST-115-1).
//
// Drives the board's 확인 필요 lane: a turn that ended after this moment has not been read yet.
// Stage 1 keeps it in localStorage — per browser, not per user across devices; the design leaves
// moving it to the server for later.

import { reactive } from 'vue'

const KEY = 'agent-session-seen'
/** Entries kept at most; the oldest go first. Sessions are deleted without telling this map. */
const MAX = 500

function load(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

const seen = reactive<Record<string, number>>(typeof localStorage === 'undefined' ? {} : load())

/**
 * The first time this browser ran the board. Everything that ended before it counts as seen —
 * otherwise the first visit would mark every old session 확인 필요 and the badge would mean nothing.
 */
const BASE_KEY = 'agent-session-seen-since'
const baseline = (() => {
  if (typeof localStorage === 'undefined') return 0
  const stored = Number(localStorage.getItem(BASE_KEY))
  if (stored > 0) return stored
  const now = Date.now()
  try {
    localStorage.setItem(BASE_KEY, String(now))
  } catch {
    // Not persisted: the next load picks a new baseline, which errs on the quiet side.
  }
  return now
})()

export function seenAtOf(sessionId: string): number {
  return Math.max(seen[sessionId] || 0, baseline)
}

export function markSeen(sessionId: string, at = Date.now()) {
  if (!sessionId) return
  seen[sessionId] = at
  const ids = Object.keys(seen)
  if (ids.length > MAX) {
    ids.sort((a, b) => (seen[a] ?? 0) - (seen[b] ?? 0))
    for (const id of ids.slice(0, ids.length - MAX)) delete seen[id]
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(seen))
  } catch {
    // Storage full or blocked — the lane just keeps saying 확인 필요.
  }
}
