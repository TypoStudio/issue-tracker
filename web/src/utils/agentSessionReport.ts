import { get, post } from '@/api/client'
import { useIssueStore } from '@/stores/issueStore'

// IST-50 — an issue's history lists the agent sessions opened on it. The server never sees a
// session (it lives in the relay app), so the browser that starts one reports the start, and
// whichever window sees it end reports the end. The server keeps one line per session id, so a
// report sent twice is harmless, and it ignores an end for a session it never logged starting —
// which is what keeps quick-chat and trigger-job sessions out of this path.

interface IssueRef {
  projectId: string
  id: string
}

async function resolveIssue(code: string): Promise<IssueRef | null> {
  const cached = useIssueStore().issues.find((i) => i.code === code)
  if (cached?.projectId && cached.id) return { projectId: cached.projectId, id: cached.id }
  const found = await get<IssueRef>(`/issues/${encodeURIComponent(code)}`, { silent: true })
  return found?.projectId && found.id ? { projectId: found.projectId, id: found.id } : null
}

async function send(issueCode: string, body: Record<string, unknown>): Promise<void> {
  const ref = await resolveIssue(issueCode)
  if (!ref) return
  await post(`/manage/issues/${ref.projectId}/${ref.id}/agent-events`, body, { silent: true })
}

/** In-flight start reports, so an end that comes quickly cannot reach the server before its start. */
const starts = new Map<string, Promise<void>>()

export function reportSessionStarted(
  issueCode: string,
  s: { sessionId: string; runner?: string; model?: string; permissionMode?: string },
): Promise<void> {
  const p = send(issueCode, { event: 'started', ...s }).catch(() => {})
  starts.set(s.sessionId, p)
  return p
}

// Late ends already reported from this browser. A window opened after a session ended still sees it
// end for the first time, and without this every reload would send it again.
const REPORTED_KEY = 'agent-session-ends-reported'
const REPORTED_MAX = 300
/** Ends being sent from this window right now — the same session can be upserted again meanwhile. */
const inFlight = new Set<string>()

function reportedIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(REPORTED_KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/** An ended session the app started again (a person wrote into it). */
export function reportSessionRestarted(issueCode: string, sessionId: string): void {
  void send(issueCode, { event: 'restarted', sessionId }).catch(() => {})
}

/**
 * `late` is an end this window did not see happen — it was closed at the time — and `endedAt` is
 * then the session's last activity, which the server uses for the duration. A late end is
 * remembered per (session, last activity), so reloads do not send it again while a session that
 * was restarted and ended once more still reports its second end.
 */
export function reportSessionEnded(
  issueCode: string,
  sessionId: string,
  reason: 'exited' | 'failed' | 'stopped',
  endedAt: number,
  late = false,
): void {
  const memo = `${sessionId}@${endedAt}`
  if (inFlight.has(sessionId) || (late && reportedIds().includes(memo))) return
  inFlight.add(sessionId)
  void (async () => {
    await starts.get(sessionId)
    starts.delete(sessionId)
    await send(issueCode, { event: 'ended', sessionId, reason, endedAt })
    // Remembered only once the server has it, so a failed send is tried again on the next load.
    if (late) {
      try {
        localStorage.setItem(REPORTED_KEY, JSON.stringify([...reportedIds(), memo].slice(-REPORTED_MAX)))
      } catch { /* storage full or blocked: the server still dedupes */ }
    }
  })()
    .catch(() => {})
    .finally(() => inFlight.delete(sessionId))
}
