// Watches the issue work agents and reports the moment one finishes.
//
// A watcher rather than a call inside the stores: a session ends for several reasons — the turn
// completed, the user stopped it, the process died — and they arrive through the event stream
// rather than through one function anyone could hook. Comparing statuses is the only place that
// sees all of them, and it keeps the stores unaware that notifications exist.
//
// Registered once, from App.vue.

import { watch } from 'vue'
import { useAgentSessionStore } from '@/stores/agentSessionStore'
import { useAgentJobsStore } from '@/stores/agentJobsStore'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { useAgentAskStore } from '@/stores/agentAskStore'
import { usePaletteOpen, openPalette } from '@/composables/useCommandPalette'
import { useIssueOrgScope } from '@/composables/useIssueOrgScope'
import { onThisServer } from '@/utils/windowSession'

/** Statuses that mean the work is over, per store's vocabulary. */
const SESSION_DONE = new Set(['idle', 'exited', 'failed'])
const JOB_DONE = new Set(['succeeded', 'failed', 'cancelled'])

export function registerAgentCompletionWatch() {
  const sessions = useAgentSessionStore()
  const jobs = useAgentJobsStore()
  const notify = useAgentNotifyStore()
  // The sidecar broadcasts to every window, so this one also sees work belonging to other
  // organizations — another window's work, which its user must not be interrupted about. Other
  // servers are already out: the stores only hand out work started against this window's.
  const { inActiveOrg } = useIssueOrgScope()

  // Only a running → finished edge counts. Without the previous status, every poll of an
  // already-idle session would look like a fresh completion.
  const lastSession = new Map<string, string>()
  const lastJob = new Map<string, string>()
  const announcedAsks = new Set<string>()

  watch(
    () => sessions.list.map((s: any) => `${s.id}:${s.status}`).join('|'),
    () => {
      const paletteSession = useAgentAskStore().localSessionId
      for (const s of sessions.list as any[]) {
        const prev = lastSession.get(s.id)
        lastSession.set(s.id, s.status)
        // The palette's own session is reported by the palette, which knows the question that was
        // asked and whether its window is open. Letting this watcher speak for it too produced two
        // cards for one turn — and the second one measured "visible" against a dialog that has
        // nothing to do with the palette, so it appeared even while the user was reading the answer.
        if (s.id === paletteSession) continue
        if (!inActiveOrg(s.issueCode)) continue
        if (prev === undefined || prev === s.status) continue
        if (prev !== 'running' && prev !== 'starting') continue
        if (!SESSION_DONE.has(s.status)) continue

        const failed = s.status === 'failed'
        notify.agentFinished({
          source: 'session',
          title: failed
            ? `${s.issueCode} 에이전트 실행 실패`
            : `${s.issueCode} 에이전트 작업 완료`,
          body: failed ? String(s.error || '') : s.issueTitle || '',
          failed,
          // The live dialog for THIS session. Another session's dialog being open is not the
          // user looking at this one.
          visible: sessions.isOpen(s.id),
          action: () => sessions.open(s.id),
          issueCode: s.issueCode || undefined,
        })
      }
    },
  )

  watch(
    () => jobs.list.map((j: any) => `${j.id}:${j.status}`).join('|'),
    () => {
      for (const j of jobs.list as any[]) {
        const prev = lastJob.get(j.id)
        lastJob.set(j.id, j.status)
        if (!inActiveOrg(j.issueCode)) continue
        if (prev === undefined || prev === j.status) continue
        if (prev !== 'running' && prev !== 'queued') continue
        if (!JOB_DONE.has(j.status)) continue

        // Cancelling is something the user just did on purpose; telling them about it is noise.
        if (j.status === 'cancelled') continue

        const failed = j.status === 'failed'
        notify.agentFinished({
          source: 'job',
          title: failed ? `${j.issueCode} 작업 실패` : `${j.issueCode} 작업 완료`,
          body: failed ? String(j.error || '') : String(j.output || '').slice(0, 160),
          failed,
          visible: jobs.isChatOpen(j.id),
          action: () => jobs.openChat(j.id),
          issueCode: j.issueCode || undefined,
        })
      }
    },
  )

  // A permission request blocks the run until it is answered, so it needs the same reach as a
  // completion — more, arguably: a finished turn leaves a result to come back to, this leaves the
  // agent stopped mid-task.
  //
  // Keyed by session+request so re-rendering the same pending list does not re-announce it. The
  // set is never pruned: a session's requests are few, and forgetting one would mean announcing
  // it twice.
  watch(
    () =>
      [...sessions.permissions.entries()]
        .flatMap(([sid, list]: [string, any[]]) => list.map((r) => `${sid}:${String(r.requestId)}`))
        .join('|'),
    (nowPending) => {
      // Answered — here or in another window, which is the same thing to the reader. The card
      // offering that decision has to go; leaving it up invites a second answer to a settled
      // question.
      const pending = new Set(nowPending ? nowPending.split('|') : [])
      for (const key of announcedAsks) {
        if (!pending.has(key)) notify.dismissByKey(key)
      }
      const ask = useAgentAskStore()
      for (const [sid, list] of sessions.permissions.entries() as any) {
        for (const req of list as any[]) {
          const key = `${sid}:${String(req.requestId)}`
          if (announcedAsks.has(key)) continue

          // The palette session carries no issue code; everything else is scoped like the
          // completions above. Looked up in `allList` rather than `list` on purpose: an unknown
          // owner still announces, which is the lenient case, but a known one belonging to
          // another server must not — and in `list` those two look the same.
          const inPaletteSession = ask.localSessionId === sid
          const owner = (sessions.allList as any[]).find((s) => s.id === sid)
          if (!inPaletteSession && owner && !onThisServer(owner.server)) continue
          if (!inPaletteSession && owner && !inActiveOrg(owner.issueCode)) continue

          announcedAsks.add(key)

          // The palette conversation runs in its own session; anything else is an issue work
          // session, whose dialog is the surface that shows the request.
          const inPalette = inPaletteSession
          notify.agentAsks({
            source: inPalette ? 'palette' : 'session',
            title: '에이전트가 승인을 기다립니다',
            body: req?.params?.toolCall?.title || '',
            visible: inPalette ? usePaletteOpen().value : sessions.isOpen(sid),
            action: inPalette ? () => openPalette() : () => sessions.open(sid),
            key,
            issueCode: inPalette ? undefined : owner?.issueCode || undefined,
          })
        }
      }
    },
  )
}
