// Personal triggers and the agent-job queue they feed (docs/design-personal-triggers.md).
//
// Two halves live here because they are two views of one thing:
//   - the settings screen's CRUD over the rules the user wrote, and
//   - the desktop's runner loop, which takes the jobs those rules produced and starts sessions.
//
// The runner loop belongs to **the Tauri shell and nothing else**. Anywhere else this store is the
// settings half: the queue is still listed (so a user can see what is waiting for a machine they
// have not opened yet) but nothing is ever claimed. RLY-3-7 moved the loop for a relay target into
// the relay app, which pre-approves each definition on the target computer before claiming — so a
// page whose execution target is a relay must not also claim, or one job runs twice.
//
// Where the rules actually live: the server decides everything that matters — whether a job may be
// claimed, how long its lease runs, whether it is stale. Nothing here re-derives any of that from
// the browser clock, because two desktops with two clocks would otherwise disagree about which
// jobs are safe to start on their own.
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { get, post, patch, del } from '@/api/client'
import { invoke, isTauri, listen } from '@/utils/tauri'
import { listProjectMappings, mappingTarget, type ProjectMapping } from '@/utils/localAgent'
import { getAgentTransport } from '@/agent/transport'
import type { TriggerSkippedJob, TriggerState } from '@/agent/transport'
import { useAgentSessionStore } from '@/stores/agentSessionStore'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useIssueStore } from '@/stores/issueStore'

export type PermissionMode = 'plan' | 'acceptEdits' | 'dontAsk' | 'bypassPermissions'

export interface AgentDelivery {
  target: 'local'
  prompt: string
  runnerId: string | null
  model: string | null
  permissionMode: PermissionMode
  cooldownHours: number
  staleAfterHours: number
  continueSession?: boolean
}

export interface PersonalTrigger {
  id: string
  name: string
  enabled: boolean
  projectIds: string[]
  events: string[]
  filter: unknown
  subjectKind: 'issue' | 'release'
  ownerUserId: string | null
  delivery: { kind: string; agent: AgentDelivery | null }
  lastDeliveryAt?: string | null
  lastStatus?: string | null
  lastError?: string | null
  createdAt?: string
}

export type TriggerJobStatus =
  | 'queued' | 'claimed' | 'running' | 'waiting_permission'
  | 'done' | 'failed' | 'cancelling' | 'cancelled' | 'skipped'

export interface TriggerJob {
  id: string
  triggerId: string
  triggerName: string
  eventType: string
  projectId: string
  subjectCode: string | null
  subjectTitle: string | null
  contextHidden: boolean
  runnerId: string | null
  model: string | null
  permissionMode: PermissionMode
  chainDepth: number
  status: TriggerJobStatus
  stale: boolean
  expired: boolean
  truncated: boolean
  issuesHidden: number
  claimedBy: string | null
  leaseUntil: string | null
  sessionId: string | null
  /** The session's id as the browser lists it (relay conversation id). */
  conversationId?: string | null
  error: string | null
  createdAt: string
  expiresAt: string
}

interface ClaimResponse {
  job: {
    id: string
    triggerId: string
    triggerName: string
    projectId: string
    subjectCode: string | null
    sessionTitle?: string
    prompt: string
    runnerId: string | null
    model: string | null
    permissionMode: PermissionMode
    chainDepth: number
    truncated: boolean
  }
  jobToken: string
  serverNow: string
  leaseUntil: string
}

const POLL_MS = 60_000
const OPEN: TriggerJobStatus[] = ['queued', 'claimed', 'running', 'waiting_permission', 'cancelling']

/**
 * A fresh empty state — the state before anything has been asked, and the reset on failure.
 *
 * `workerActive: false` is the honest default (RLY-3-11): nothing has answered yet, so "nothing is
 * held up" has not been established. A target that answers replaces this wholesale.
 */
function emptyTriggerState(): TriggerState {
  return { running: [], skipped: [], workerActive: false }
}

/**
 * Whether the loop below is this page's to run.
 *
 * `isTauri()` used to answer this, and it answered the wrong question twice: a browser paired with
 * the relay app is not a Tauri shell yet does have somewhere to run, and a Tauri shell whose
 * selected target is a relay must not claim either — the relay app is claiming over there. The
 * question is which execution target is selected, so that is what is
 * asked. A `tauri` selection implies `isTauri()`, because the picker only offers it there, so
 * every `invoke` below still runs where `invoke` exists.
 */
function runsHere(): boolean {
  return useAgentTargetStore().selected?.kind === 'tauri'
}

export const useTriggerJobStore = defineStore('triggerJob', () => {
  const triggers = ref<PersonalTrigger[]>([])
  const jobs = ref<TriggerJob[]>([])
  const loading = ref(false)
  const jobsLoading = ref(false)
  const lastError = ref<string | null>(null)

  // Jobs this computer has no project mapping for. Not a server state: another machine may well
  // have the checkout, so the job stays queued and simply is not ours to take.
  const unmapped = ref<Set<string>>(new Set())

  // The job this computer is running, if any. One at a time — this desktop poller never takes a
  // second while one runs (the relay app's limit, IST-29, does not apply here).
  const running = ref<{ jobId: string; sessionId: string | null; claimedBy: string } | null>(null)

  /**
   * Why this computer is not picking work up, in words the screen can show.
   *
   * A job that simply sits at "waiting" with no reason is the worst outcome this feature has:
   * the trigger fired, the row appeared, and nothing says whether the desktop is too old, has no
   * folder mapping, or never tried. `outdatedApp` is called out separately because it is the one
   * cause the user cannot fix from inside the app.
   */
  const runnerError = ref<string | null>(null)
  const outdatedApp = ref(false)

  // Tauri answers an unknown command with "not found"/"not allowed" rather than anything typed, so
  // this is matched on the message. It means the running binary predates these commands — the web
  // assets updated, the Rust side did not.
  function noteRunnerFailure(e: unknown) {
    const msg = String((e as any)?.message || e || '')
    if (/not found|not allowed|unknown command|missing.*command/i.test(msg) && /agent_job/i.test(msg)) {
      outdatedApp.value = true
      runnerError.value = msg
      return
    }
    runnerError.value = msg
  }

  let pollTimer: ReturnType<typeof setInterval> | null = null
  let leaseTimer: ReturnType<typeof setInterval> | null = null
  let unlisten: Array<() => void> = []
  let deviceId: string | null = null
  let claiming = false

  const queuedCount = computed(() => jobs.value.filter((j) => j.status === 'queued').length)
  const staleCount = computed(() => jobs.value.filter((j) => j.status === 'queued' && j.stale).length)
  const waitingPermissionCount = computed(() => jobs.value.filter((j) => j.status === 'waiting_permission').length)
  const openJobs = computed(() => jobs.value.filter((j) => OPEN.includes(j.status)))

  // ── Settings-screen CRUD ────────────────────────────────────────────────

  /** `silent` is the panel's background refresh: no spinner, no top progress bar. */
  async function loadTriggers(silent = false) {
    if (!silent) loading.value = true
    try {
      triggers.value = await get<PersonalTrigger[]>('/manage/triggers/me', silent ? { silent } : undefined)
      lastError.value = null
    } catch (e: any) {
      lastError.value = e?.message || String(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function createTrigger(body: Record<string, unknown>) {
    const created = await post<PersonalTrigger>('/manage/triggers/me', body)
    triggers.value = [...triggers.value, created]
    return created
  }

  async function updateTrigger(id: string, body: Record<string, unknown>) {
    const updated = await patch<PersonalTrigger>(`/manage/triggers/me/${id}`, body)
    triggers.value = triggers.value.map((tr) => (tr.id === id ? updated : tr))
    return updated
  }

  async function deleteTrigger(id: string) {
    await del(`/manage/triggers/me/${id}`)
    triggers.value = triggers.value.filter((tr) => tr.id !== id)
  }

  /** Renders the prompt without enqueueing anything — see the server's testMyTrigger. */
  async function previewPrompt(id: string, body: Record<string, unknown>) {
    return post<{ prompt: string; truncated: boolean; unresolved: string[]; permissionMode: string; runnerId: string; model: string | null }>(
      `/manage/triggers/me/${id}/test`,
      body,
    )
  }

  async function loadDeliveries(id: string, limit = 20) {
    return get<any[]>(`/manage/triggers/me/${id}/deliveries?limit=${limit}`)
  }

  // ── The queue ───────────────────────────────────────────────────────────

  async function loadJobs(silent = false) {
    if (!silent) jobsLoading.value = true
    try {
      const res = await get<{ jobs: TriggerJob[]; serverNow: string }>(
        '/manage/triggers/me/jobs',
        silent ? { silent } : undefined,
      )
      jobs.value = res.jobs || []
      return res
    } finally {
      jobsLoading.value = false
    }
  }

  async function cancelJob(jobId: string) {
    await post(`/manage/triggers/me/jobs/${jobId}/cancel`, {})
    if (running.value?.jobId === jobId && isTauri()) {
      // The server has already killed the token; stopping the process is this side's part.
      await invoke('agent_job_abort', { jobId, reason: 'cancelled' }).catch(() => {})
    }
    await loadJobs().catch(() => {})
  }

  // ── What the target computer is doing with the queue ────────────────────

  /**
   * The execution target's own trigger state (RLY-3-7, IST-23): what it is running and which
   * queued jobs it skipped and why. Empty until asked.
   */
  const triggerState = ref<TriggerState>(emptyTriggerState())

  async function loadTriggerState() {
    try {
      triggerState.value = await getAgentTransport().listTriggerState()
    } catch {
      // No transport at all, or a target with no command for it. Not thrown: a screen that cannot
      // draw skip reasons is not a screen that should stop working. But it is **not** reported as
      // an empty queue either — `workerActive: false` is what says the question went unanswered
      // (RLY-3-10, D-9).
      triggerState.value = emptyTriggerState()
    }
  }

  /**
   * Whether the target computer could actually answer about triggers (RLY-3-11).
   *
   * `false` in two cases, and both mean the same thing to a user: no worker is installed over there
   * (the relay app builds one only once it holds a lease for this server — i.e. once it is signed
   * in), or nothing answered at all. The screen shows 트리거 워커 비활성(이 컴퓨터 연결 필요), because
   * "nothing is held up" and "nobody was asked" are different facts.
   */
  const triggerWorkerActive = computed(() => triggerState.value.workerActive)

  /**
   * Why the target computer left one queued job alone, or null (IST-23). The relay reports it in
   * `trigger.list`; the Tauri shell's own loop fills `unmapped`.
   */
  function skipReasonOf(jobId: string): Pick<TriggerSkippedJob, 'reason' | 'prefix'> | null {
    const skipped = triggerState.value.skipped.find((s) => s.jobId === jobId)
    if (skipped) return { reason: skipped.reason, prefix: skipped.prefix }
    return unmapped.value.has(jobId) ? { reason: 'no_mapping', prefix: null } : null
  }

  // ── The desktop runner loop ─────────────────────────────────────────────

  async function myDeviceId(): Promise<string> {
    if (deviceId) return deviceId
    try {
      deviceId = await invoke<string>('agent_job_device_id')
    } catch (e) {
      noteRunnerFailure(e)
      throw e
    }
    return deviceId
  }

  function mappingFor(mappings: ProjectMapping[], projectId: string): ProjectMapping | null {
    const project = useIssueStore().projects.find((p: any) => p.id === projectId)
    const prefix = project?.prefix
    if (!prefix) return null
    return mappings.find((m) => m.prefix === prefix) || null
  }

  /**
   * One poll: refresh the queue, then take at most one job.
   *
   * A stale job is deliberately not claimed — the server refuses it anyway. Opening a laptop
   * should not set an agent loose on an issue that was assigned three days ago; the person starts
   * that one deliberately, from the list.
   */
  async function poll() {
    if (!runsHere()) return
    let res
    try {
      res = await loadJobs()
    } catch {
      return // a failed poll is not a reason to do anything; the next one tries again
    }
    if (running.value) return
    if (claiming) return

    const candidates = (res.jobs || []).filter((j) => j.status === 'queued' && !j.stale && !j.expired)
    if (!candidates.length) return

    let mappings: ProjectMapping[] = []
    try {
      mappings = await listProjectMappings()
    } catch {
      return
    }

    const nextUnmapped = new Set<string>()
    let target: TriggerJob | null = null
    let targetMapping: ProjectMapping | null = null
    // Oldest first: the queue is a queue.
    for (const job of [...candidates].reverse()) {
      const mapping = mappingFor(mappings, job.projectId)
      if (!mapping) {
        // Not closed, only skipped. Closing it here would stop the machine that *does* have the
        // checkout from ever running it.
        nextUnmapped.add(job.id)
        continue
      }
      if (!target) { target = job; targetMapping = mapping }
    }
    unmapped.value = nextUnmapped
    if (target && targetMapping) {
      await runJob(target, targetMapping)
    } else if (nextUnmapped.size) {
      // Not an error: another of the owner's computers may well have the checkout. But this one
      // should say so rather than leave the row sitting at "waiting" with no explanation.
      runnerError.value = null
    }
  }

  /** Claims a job and starts the session for it. `force` is the user starting a stale one by hand. */
  async function runJob(job: TriggerJob, mapping: ProjectMapping, force = false) {
    if (claiming || running.value) return
    claiming = true
    try {
      const claimedBy = await myDeviceId()
      // Captured before the request, not after: the round trip is time already spent out of the
      // lease, and the desktop's own abort deadline has to account for it.
      const requestStartedMs = Date.now()
      const claim = await post<ClaimResponse>(`/manage/triggers/me/jobs/${job.id}/claim`, { claimedBy, force })

      const jobLease = {
        jobId: job.id,
        claimedBy,
        requestStartedMs,
        serverNow: claim.serverNow,
        leaseUntil: claim.leaseUntil,
      }
      running.value = { jobId: job.id, sessionId: null, claimedBy }

      let session
      try {
        session = await useAgentSessionStore().start({
          issueCode: claim.job.subjectCode || claim.job.triggerName,
          title: claim.job.sessionTitle || claim.job.triggerName,
          runnerId: claim.job.runnerId || mapping.defaultRunnerId || '',
          model: claim.job.model || mapping.defaultModel || '',
          cwd: mappingTarget(mapping) || undefined,
          permissionMode: claim.job.permissionMode,
          jobToken: claim.jobToken,
          jobLease,
        })
      } catch (e: any) {
        // The supervisor refuses to start a session whose deadline has already passed, and so does
        // a missing checkout. Either way the job is reported failed rather than left holding the
        // owner's lock until its lease runs out.
        await report(job.id, claimedBy, { status: 'failed', error: String(e?.message || e).slice(0, 500) })
        running.value = null
        return
      }

      running.value = { jobId: job.id, sessionId: session.id, claimedBy }
      runnerError.value = null
      outdatedApp.value = false
      await report(job.id, claimedBy, { status: 'running', sessionId: session.id })
      // The prompt is a separate step because start_session does not take one — the CLI is up and
      // idle until something arrives on stdin.
      await useAgentSessionStore().send(session.id, withLocalPath(claim.job.prompt, mapping))
    } catch (e: any) {
      running.value = null
      lastError.value = e?.message || String(e)
      noteRunnerFailure(e)
    } finally {
      claiming = false
      await loadJobs().catch(() => {})
    }
  }

  /**
   * Fills in the one variable the server deliberately left alone.
   *
   * A project's path is a mapping on this machine; the server has never seen it, and two of the
   * owner's computers can disagree about it. A relay target has no path to fill in at all
   * (RLY-3-11) — the agent runs where the checkout is — so the placeholder is replaced with nothing
   * rather than with the string `undefined`.
   */
  function withLocalPath(prompt: string, mapping: ProjectMapping): string {
    return prompt.split('{{project.sourcePath}}').join(mapping.sourcePath ?? '')
  }

  /**
   * Reports progress and renews the lease. The server owns the new deadline; this only tells the
   * local supervisor about it, and only on a success — a timeout or a 5xx must leave the abort
   * deadline exactly where it was.
   */
  async function report(
    jobId: string,
    claimedBy: string,
    body: { status?: TriggerJobStatus; sessionId?: string; error?: string },
  ) {
    const requestStartedMs = Date.now()
    try {
      const res = await patch<{ status: string; leaseUntil: string | null; serverNow: string }>(
        `/manage/triggers/me/jobs/${jobId}`,
        { claimedBy, ...body },
      )
      if (isTauri() && res.leaseUntil) {
        await invoke('agent_job_lease_renewed', {
          jobId,
          claimedBy,
          requestStartedMs,
          serverNow: res.serverNow,
          leaseUntil: res.leaseUntil,
        }).catch(() => { /* the supervisor keeps the deadline it has */ })
      }
      return res
    } catch (e: any) {
      // The server saying no — cancelled, closed, not this runner, token dead — is final. Anything
      // else (a dropped connection) is left to the supervisor's own deadline.
      const status = e?.statusCode || e?.status
      if (status === 401 || status === 403 || status === 409) {
        if (isTauri()) await invoke('agent_job_abort', { jobId, reason: `server ${status}` }).catch(() => {})
        if (running.value?.jobId === jobId) running.value = null
      }
      throw e
    }
  }

  /** The turn is over. The job ends here; the session stays idle for the person to continue in. */
  async function finish(jobId: string, claimedBy: string) {
    try {
      await report(jobId, claimedBy, { status: 'done' })
    } catch {
      // A `done` the server never heard leaves the job claimed and its owner lock held, so this
      // side keeps both the claim and the supervisor: the lease timer will retry, and if it never
      // gets through the lease lapses and the server closes the job itself. Releasing here would
      // let the next job start against a working tree the server still thinks is busy.
      return
    }
    if (isTauri()) await invoke('agent_job_release', { jobId }).catch(() => {})
    if (running.value?.jobId === jobId) running.value = null
    await loadJobs().catch(() => {})
  }

  // A turn that stops at a permission prompt has not ended; it is waiting for a person. Saying so
  // is the whole point — an unattended run that stalls silently is the worst outcome there is.
  //
  // Registered once, at store setup, so it lives in the store's own effect scope. Creating it
  // inside startRunner would leave a watcher with no owner to dispose it.
  {
    const sessions = useAgentSessionStore()
    watch(
      () => {
        const r = running.value
        if (!r?.sessionId) return null
        const s = sessions.sessions.get(r.sessionId)
        return s ? { status: s.status, pending: sessions.permissionsOf(r.sessionId).length } : null
      },
      async (now, before) => {
        const r = running.value
        if (!r?.sessionId || !now) return
        if (now.pending > 0 && (!before || before.pending === 0)) {
          await report(r.jobId, r.claimedBy, { status: 'waiting_permission' }).catch(() => {})
          return
        }
        if (now.pending === 0 && before && before.pending > 0) {
          await report(r.jobId, r.claimedBy, { status: 'running' }).catch(() => {})
          return
        }
        // running → idle with nothing pending is the end of the first turn.
        if (before && before.status === 'running' && now.status === 'idle' && now.pending === 0) {
          await finish(r.jobId, r.claimedBy)
        }
        if (now.status === 'failed' || now.status === 'exited') {
          await report(r.jobId, r.claimedBy, { status: 'failed', error: `session ${now.status}` }).catch(() => {})
          running.value = null
          await loadJobs().catch(() => {})
        }
      },
      { deep: false },
    )
  }

  /**
   * Starts the desktop side. Safe to call more than once, and a no-op in a browser.
   *
   * Recovery comes first: after a reload — or an app restart — the supervisor may already be
   * holding a job, and sending it a second prompt would run the same work twice.
   */
  async function startRunner() {
    if (!runsHere() || pollTimer) return
    try {
      const active = await invoke<Array<{ jobId: string; sessionId: string; claimedBy: string }>>('agent_job_active')
      // There is only ever one — this poller never takes a second — so the first is the one.
      const held = active?.[0]
      if (held) {
        running.value = { jobId: held.jobId, sessionId: held.sessionId, claimedBy: held.claimedBy }
      }
    } catch { /* nothing supervised */ }

    unlisten.push(
      await listen('agent-job-aborted', async (payload: any) => {
        const jobId = payload?.jobId
        if (!jobId) return
        const claimedBy = running.value?.claimedBy || (await myDeviceId().catch(() => null))
        if (claimedBy) {
          await report(jobId, claimedBy, { status: 'failed', error: String(payload?.reason || 'aborted') }).catch(() => {})
        }
        if (running.value?.jobId === jobId) running.value = null
        await loadJobs().catch(() => {})
      }),
    )
    unlisten.push(
      await listen('agent-job-session-removed', async (payload: any) => {
        // The person threw the session away. The job goes with it, and the server revokes its token.
        if (payload?.jobId) await cancelJob(payload.jobId).catch(() => {})
      }),
    )

    // The lease is five minutes and the server refuses a renewal that arrives late, so a minute is
    // the interval with room for one failure in it.
    leaseTimer = setInterval(() => {
      const r = running.value
      if (!r) return
      report(r.jobId, r.claimedBy, {}).catch(() => { /* the supervisor's deadline handles it */ })
    }, POLL_MS)
    pollTimer = setInterval(() => { poll().catch(() => {}) }, POLL_MS)
    await poll().catch(() => {})
  }

  function stopRunner() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (leaseTimer) { clearInterval(leaseTimer); leaseTimer = null }
    for (const off of unlisten) { try { off() } catch { /* ignore */ } }
    unlisten = []
  }

  /** The list's "start it anyway" button for a job that waited too long to start by itself. */
  async function startManually(job: TriggerJob) {
    if (!runsHere()) throw new Error('데스크탑 앱에서만 실행할 수 있습니다')
    const mappings = await listProjectMappings()
    const mapping = mappingFor(mappings, job.projectId)
    if (!mapping) throw new Error('이 컴퓨터에 이 프로젝트의 폴더 매핑이 없습니다')
    await runJob(job, mapping, true)
  }

  return {
    triggers, jobs, loading, jobsLoading, lastError, unmapped, running,
    runnerError, outdatedApp,
    queuedCount, staleCount, waitingPermissionCount, openJobs,
    triggerState, triggerWorkerActive, loadTriggerState, skipReasonOf,
    loadTriggers, createTrigger, updateTrigger, deleteTrigger, previewPrompt, loadDeliveries,
    loadJobs, cancelJob, startManually,
    startRunner, stopRunner, poll,
  }
})
