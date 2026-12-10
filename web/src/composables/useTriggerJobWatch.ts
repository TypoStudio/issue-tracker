// Announces personal-trigger jobs changing state as in-app cards (IST-28).
//
// The job runs wherever the relay app is — often another computer — so nothing local sees it
// happen. The server's job list is the only place every transition shows up, so this polls it and
// compares against what it saw last time. The inbox gets the same moments from the server; this is
// the channel for someone who is looking at the screen rather than at the inbox.
//
// One card per (job, phase), however many times it is observed:
//   - the first poll after load is a baseline and announces nothing, so a reload does not replay
//     the queue;
//   - a phase implies every phase before it, so a job that resumes after a permission prompt does
//     not announce "started" a second time;
//   - every tab polls, and the first to claim a (job, phase) in localStorage is the one that shows
//     it.
//
// Registered once, from App.vue, after login.

import { computed, ref, watch } from 'vue'
import { get, getActiveOrgId } from '@/api/client'
import { i18n } from '@/i18n'
import router from '@/router'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { useAgentSessionStore } from '@/stores/agentSessionStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useTriggerJobStore, type TriggerJob, type TriggerJobStatus } from '@/stores/triggerJobStore'

export type JobPhase = 'queued' | 'started' | 'waiting_permission' | 'done' | 'failed' | 'cancelled' | 'skipped'

const PHASE_OF: Partial<Record<TriggerJobStatus, JobPhase>> = {
  queued: 'queued',
  claimed: 'started',
  running: 'started',
  waiting_permission: 'waiting_permission',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  skipped: 'skipped',
  // cancelling: the owner just asked for it; the card comes when the runner confirms.
}

const RANK: Record<JobPhase, number> = {
  queued: 0, started: 1, waiting_permission: 2, done: 3, failed: 3, cancelled: 3, skipped: 3,
}
const ALL_PHASES = Object.keys(RANK) as JobPhase[]

export function jobPhase(status: TriggerJobStatus): JobPhase | null {
  return PHASE_OF[status] || null
}

/**
 * Remembers which phases each job has been seen in and reports the ones that are new.
 * Pure, so the dedupe rules can be tested without timers or a server.
 */
export function createJobPhaseTracker() {
  const seen = new Map<string, Set<JobPhase>>()

  function mark(id: string, phase: JobPhase) {
    const set = seen.get(id) || new Set<JobPhase>()
    for (const p of ALL_PHASES) if (RANK[p] < RANK[phase]) set.add(p)
    set.add(phase)
    seen.set(id, set)
  }

  /** @param baseline  record without announcing — the first look after load or an org switch. */
  function observe(jobs: TriggerJob[], baseline = false): Array<{ job: TriggerJob; phase: JobPhase }> {
    const out: Array<{ job: TriggerJob; phase: JobPhase }> = []
    for (const job of jobs) {
      const phase = jobPhase(job.status)
      if (!phase) continue
      const isNew = !seen.get(job.id)?.has(phase)
      mark(job.id, phase)
      if (isNew && !baseline) out.push({ job, phase })
    }
    return out
  }

  return { observe, reset: () => seen.clear() }
}

// ── Cross-tab claim ──

const CLAIM_KEY = 'it-agent-job-toasts'
// Past the job's own seven-day lifetime nothing can change state, so its entries can go.
const CLAIM_TTL_MS = 8 * 24 * 3600 * 1000

/** True for the first tab to ask about this key; false for every later ask, in any tab. */
export function claimAnnouncement(key: string, now = Date.now()): boolean {
  try {
    const map: Record<string, number> = JSON.parse(localStorage.getItem(CLAIM_KEY) || '{}')
    if (map[key]) return false
    for (const k of Object.keys(map)) if (now - map[k]! > CLAIM_TTL_MS) delete map[k]
    map[key] = now
    localStorage.setItem(CLAIM_KEY, JSON.stringify(map))
    return true
  } catch {
    // No storage (private mode, quota): showing a card twice beats never showing it.
    return true
  }
}

// ── Polling ──

const POLL_MS = 30_000
// How often to ask whether the user has any personal triggers at all. Most users have none, and
// for them the job list is a query with nothing to find.
const TRIGGER_CHECK_MS = 5 * 60_000

let timer: ReturnType<typeof setInterval> | null = null
let stopTriggersWatch: (() => void) | null = null
const tracker = createJobPhaseTracker()
let baselineOrg: string | null | undefined
let hasTriggers = false
let hasOpenJobs = false
let triggersCheckedAt = 0
let inFlight = false
// True while there is no app shell to show cards in (IST-77).
let isPaused: () => boolean = () => false
// status + sessionId per job, to notice when the relay has started (or moved) a session.
const lastJobState = new Map<string, string>()

/**
 * The jobs the last poll saw, for the sidebar list (IST-29). A job the relay has not taken yet —
 * every place is in use, or its work folder is busy — has no session, so without this it would be
 * on screen only as the "queued" card.
 */
export const watchedJobs = ref<TriggerJob[]>([])

/**
 * The ones the relay has not started. `claimed` without a session is the moment between the claim
 * and the start — still waiting. Shared by the sidebar list and the Agents page, so a job cannot
 * be on one and missing from the other.
 */
export const waitingTriggerJobs = computed(() =>
  watchedJobs.value.filter((j) => j.status === 'queued' || (j.status === 'claimed' && !j.sessionId)),
)

async function tick() {
  // Skipped rather than run silently: a poll here would claim each (job, phase) in localStorage
  // for a card nobody sees, keeping it from a tab that has a shell. The tracker is left as it was,
  // so the first poll back in the shell announces what changed in the meantime.
  if (inFlight || isPaused()) return
  inFlight = true
  try {
    const now = Date.now()
    if (now - triggersCheckedAt > TRIGGER_CHECK_MS) {
      triggersCheckedAt = now
      const list = await get<unknown[]>('/manage/triggers/me', { silent: true }).catch(() => null)
      if (list) hasTriggers = list.length > 0
    }
    // A job from a since-deleted trigger can still be running, so open jobs keep the poll alive.
    if (!hasTriggers && !hasOpenJobs) return

    const org = getActiveOrgId()
    const res = await get<{ jobs: TriggerJob[] }>('/manage/triggers/me/jobs?limit=20', { silent: true })
    const jobs = res?.jobs || []
    hasOpenJobs = jobs.some((j) => ['queued', 'claimed', 'running', 'waiting_permission', 'cancelling'].includes(j.status))

    const baseline = org !== baselineOrg
    watchedJobs.value = jobs
    if (baseline) {
      tracker.reset()
      lastJobState.clear()
      baselineOrg = org
    }
    // The relay app starts a job's conversation on its own, so this window's session list does not
    // know it exists. Any move of a job is the cue to re-read it — before announcing, so the card's
    // action can find the conversation.
    let moved = false
    for (const j of jobs) {
      const state = `${j.status}:${j.sessionId || ''}`
      if (lastJobState.get(j.id) !== state) moved = true
      lastJobState.set(j.id, state)
    }
    if (moved && !baseline) await useAgentSessionStore().refreshList()
    for (const { job, phase } of tracker.observe(jobs, baseline)) {
      if (!claimAnnouncement(`${org || '-'}:${job.id}:${phase}`)) continue
      announce(job, phase)
    }
  } catch {
    // The next tick tries again; a failed poll announces nothing.
  } finally {
    inFlight = false
  }
}

function announce(job: TriggerJob, phase: JobPhase) {
  const t = i18n.global.t
  const te = i18n.global.te
  const notify = useAgentNotifyStore()
  const sessions = useAgentSessionStore()

  const subject = job.subjectCode || job.subjectTitle || job.triggerName
  const title = t(`agent.jobToast.${phase}`, { subject })
  let body = job.triggerName
  if (phase === 'failed' && job.error) {
    const reasonKey = `views.personalTriggers.job.reasons.${job.error}`
    body = `${job.triggerName} — ${te(reasonKey) ? t(reasonKey) : job.error}`
  }
  // One card per job: the newer state replaces the older one instead of stacking up beside it.
  const key = `agent-job:${job.id}`
  notify.dismissByKey(key)

  // The job reports the runtime's session id, which is not always the conversation id this window
  // lists; the issue's latest conversation is the trigger's when it is not.
  const conversationId = () => {
    const sid = job.sessionId
    if (sid && (sessions.allList as any[]).some((s) => s.id === sid)) return sid
    if (sid && job.subjectCode && !job.contextHidden) return sessions.latestFor(job.subjectCode)?.id || null
    return null
  }
  // Already reading that job's conversation — the card would only repeat what is on screen.
  const cid = conversationId()
  const visible = !!cid && sessions.isOpen(cid)
  const action = () => {
    const id = conversationId()
    if (id) {
      sessions.open(id)
    } else if (job.subjectCode && !job.contextHidden && !job.eventType.startsWith('release.')) {
      void useIssueViewStore().openIssueByCode(job.subjectCode).catch(() => {})
    } else {
      // A release has no screen of its own to open from here; the job list is where it lives.
      router.push('/settings/triggers').catch(() => {})
    }
  }

  // A release job's subject is not an issue, so it does not share a card with one.
  const issueCode = job.eventType.startsWith('release.') ? undefined : job.subjectCode || undefined

  if (phase === 'done' || phase === 'failed') {
    notify.agentFinished({ source: 'job', title, body, failed: phase === 'failed', visible, action, key, issueCode })
  } else if (phase === 'waiting_permission') {
    notify.agentAsks({ source: 'job', title, body, visible, action, key, issueCode })
  } else if (!visible) {
    // Queued, started, cancelled, skipped: worth a card, not worth interrupting the OS.
    notify.notice({ source: 'job', title, body, action, key, issueCode })
  }
}

/** Polls now rather than at the end of the interval — after a cancel, so the row goes at once. */
export function refreshTriggerJobs() {
  void tick()
}

/** @param opts.paused  true while the current page has no shell — auth pages, popups. */
export function startTriggerJobWatch(opts: { paused?: () => boolean } = {}) {
  if (timer) return
  isPaused = opts.paused || (() => false)
  baselineOrg = undefined
  triggersCheckedAt = 0
  // Creating or deleting a trigger in settings should not wait for the next five-minute check.
  stopTriggersWatch = watch(
    () => useTriggerJobStore().triggers.length,
    (n) => { hasTriggers = n > 0 },
  )
  timer = setInterval(() => { void tick() }, POLL_MS)
  window.addEventListener('focus', onFocus)
  void tick()
}

// Coming back to the window is when a session started in the meantime is looked for.
function onFocus() {
  if (hasTriggers || hasOpenJobs) void useAgentSessionStore().refreshList()
}

export function stopTriggerJobWatch() {
  if (timer) clearInterval(timer)
  timer = null
  window.removeEventListener('focus', onFocus)
  stopTriggersWatch?.()
  stopTriggersWatch = null
  tracker.reset()
  lastJobState.clear()
  watchedJobs.value = []
  hasTriggers = false
  hasOpenJobs = false
}
