// Agent job state store for jobs executed by the agent host.
//
// - Subscribes to the `job/update` stream to maintain the jobs map
// - Subscribes to `job/stream` for incremental stdout while a job runs
// - On dispatch: calls the transport's dispatchJob and immediately adds the result card
// - All operations are no-ops in non-Tauri environments

import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { agentCan } from '@/stores/agentTargetStore'
import { i18n } from '@/i18n'
import { getAgentTransport } from '@/agent/transport'
import type { Job, JobLogStream, DispatchArgs } from '@/agent/transport'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { onThisServer } from '@/utils/windowSession'

// The wire types this store used to define now belong to the transport contract. Re-exported
// here so every component that imports them from this store keeps working.
export type {
  ChatMessage,
  DispatchArgs,
  Job,
  JobLogStream,
  JobMode,
  JobStatus,
} from '@/agent/transport'

/** Per-job cap for the live stream buffer. Older text is dropped from the front —
 *  the complete output stays on disk and is reachable through readLog(). */
const STREAM_MAX_CHARS = 200_000

export const useAgentJobsStore = defineStore('agentJobs', () => {
  const jobs = ref<Map<string, Job>>(new Map())
  /** jobId → stdout accumulated live while the job runs. */
  const streams = ref<Map<string, string>>(new Map())
  const initialized = ref(false)
  /**
   * Conversation windows, oldest first — one per job (IST-57). `win` is the window's own key, so a
   * window handed to a follow-up job keeps its component (and the draft in it).
   */
  const openJobWindows = ref<{ win: number; id: string }[]>([])
  let windowSeq = 0
  let stopListener: (() => void) | null = null
  let stopStreamListener: (() => void) | null = null

  /** Every job on this machine, whichever server it was dispatched from. Only the 에이전트 관리
   *  screen's 전체 scope wants this — everything else reads `list`. */
  const allList = computed(() => {
    const arr = Array.from(jobs.value.values())
    arr.sort((a, b) => b.createdAt - a.createdAt)
    return arr
  })

  /** Jobs dispatched from this window's server. See `onThisServer`. */
  const list = computed(() => allList.value.filter((j) => onThisServer(j.server)))

  const active = computed(() =>
    list.value.filter((j) => j.status === 'queued' || j.status === 'running'),
  )

  function upsert(job: Job) {
    jobs.value.set(job.id, job)
  }

  async function init() {
    if (initialized.value || !agentCan('jobs')) return
    initialized.value = true
    try {
      const existing = await getAgentTransport().listJobs()
      for (const j of existing) upsert(j)
    } catch (e) {
      // Sidecar not running / communication error — ignore (will retry on next dispatch).
      // On a relay target this is `job.list`, and the same applies: a target that is not up yet
      // is not a reason to leave the screen without its other state.
      console.warn('list_jobs 실패', e)
    }
    try {
      stopListener = await getAgentTransport().subscribe('job/update', null, (payload) => {
        if (payload && typeof payload === 'object') {
          if (!isOurs(payload as { server?: string | null })) return
          upsert(payload as Job)
        }
      })
    } catch (e) {
      console.warn('agent://job/update listen 실패', e)
    }
    try {
      stopStreamListener = await getAgentTransport().subscribe('job/stream', null, (payload) => {
        const p = payload as { jobId?: string; chunk?: string; server?: string | null } | null
        if (!p?.jobId || !p.chunk) return
        if (!isOurs(p)) return
        appendStream(p.jobId, p.chunk)
      })
    } catch (e) {
      console.warn('agent://job/stream listen 실패', e)
    }
  }

  /**
   * Whether an event belongs to the server this window is on.
   *
   * The shell already addresses these to the windows of one server, but a Tauri `listen()`
   * registers with the `Any` target, so a second check here is what actually guarantees that two
   * windows on two servers never see each other's work. Mirrors the widget bridge's
   * `trackerOrigin` check.
   */
  function isOurs(p: { server?: string | null } | null): boolean {
    return !!p?.server && p.server === window.location.origin
  }

  function appendStream(jobId: string, chunk: string) {
    const next = (streams.value.get(jobId) || '') + chunk
    streams.value.set(
      jobId,
      next.length > STREAM_MAX_CHARS ? next.slice(next.length - STREAM_MAX_CHARS) : next,
    )
  }

  function streamOf(jobId: string): string {
    return streams.value.get(jobId) || ''
  }

  function clearStream(jobId: string) {
    streams.value.delete(jobId)
  }

  function dispose() {
    if (stopListener) {
      stopListener()
      stopListener = null
    }
    if (stopStreamListener) {
      stopStreamListener()
      stopStreamListener = null
    }
    jobs.value.clear()
    streams.value.clear()
    initialized.value = false
  }

  /**
   * Starts a job on the active target.
   *
   * `args.cwd` is the desktop target's way of saying where to run. A relay target is never given a
   * path and may not supply one (design §5), so pass `args.workspaceId` instead when the caller
   * knows it; when it does not, the relay transport resolves the issue code's project prefix
   * through the workspace registry. Either way what goes on the wire is an id.
   */
  async function dispatch(args: DispatchArgs): Promise<Job> {
    if (!agentCan('jobs')) {
      throw new Error(i18n.global.t('agent.target.unsupported'))
    }
    const job = await getAgentTransport().dispatchJob(args)
    upsert(job)
    return job
  }

  async function cancel(jobId: string) {
    if (!agentCan('jobs')) return
    await getAgentTransport().cancelJob(jobId)
  }

  /** Reads a portion of the stdout/stderr log redirected by the CLI child process.
   *  Returns the full content when tail is not specified. Callable even in detached state.
   *
   *  On a relay target this is `job.log`: the file's path stays on that computer, `tailBytes` is
   *  a request the app caps at 256 KiB, and a job that only ever streamed answers from what the
   *  progress events carried. */
  async function readLog(
    jobId: string,
    stream: JobLogStream,
    tailBytes?: number,
  ): Promise<string> {
    if (!agentCan('jobs')) return ''
    return await getAgentTransport().readJobLog(jobId, stream, tailBytes)
  }

  /** Force-refresh a single job from the sidecar store. Polling fallback for missed events. */
  async function refresh(jobId: string): Promise<Job | null> {
    if (!agentCan('jobs')) return null
    const j = await getAgentTransport().getJob(jobId)
    if (j) upsert(j)
    return j
  }

  async function dismiss(jobId: string) {
    const j = jobs.value.get(jobId)
    if (!j) return
    // Cancel first if still in progress
    if (j.status === 'queued' || j.status === 'running') {
      try {
        await cancel(jobId)
      } catch (e) {
        console.warn('dismiss: cancel 실패', e)
      }
    }
    jobs.value.delete(jobId)
    streams.value.delete(jobId)
  }

  function clearFinished() {
    for (const [id, j] of Array.from(jobs.value.entries())) {
      if (j.status === 'succeeded' || j.status === 'failed' || j.status === 'cancelled') {
        jobs.value.delete(id)
        streams.value.delete(id)
      }
    }
  }

  function hasActiveFor(issueCode: string): boolean {
    return active.value.some((j) => j.issueCode === issueCode)
  }

  /**
   * Opens the job's window, or brings it forward when it is already open.
   *
   * `replace` hands an open window over to this job — a follow-up message dispatches a new job for
   * the same conversation, and it stays in the window that sent it.
   */
  function openChat(jobId: string, opts?: { replace?: string }) {
    const list = openJobWindows.value
    if (!list.some((w) => w.id === jobId)) {
      const at = opts?.replace ? list.findIndex((w) => w.id === opts.replace) : -1
      openJobWindows.value =
        at >= 0
          ? list.map((w, i) => (i === at ? { win: w.win, id: jobId } : w))
          : [...list, { win: ++windowSeq, id: jobId }]
    }
    // Re-opening an already-open dialog must still raise it above the others,
    // otherwise the click looks like it did nothing.
    useIssueViewStore().bringToFront('agent', `job:${jobId}`)
  }

  function closeChat(jobId: string) {
    openJobWindows.value = openJobWindows.value.filter((w) => w.id !== jobId)
  }

  function isChatOpen(jobId: string): boolean {
    return openJobWindows.value.some((w) => w.id === jobId)
  }

  /** The open windows and their jobs. A job dropped from the list (dismissed, cleared) closes its window. */
  const openJobs = computed<{ win: number; job: Job }[]>(() =>
    openJobWindows.value.flatMap((w) => {
      const job = jobs.value.get(w.id)
      return job ? [{ win: w.win, job }] : []
    }),
  )

  return {
    jobs,
    streams,
    streamOf,
    clearStream,
    list,
    allList,
    active,
    init,
    dispose,
    dispatch,
    cancel,
    dismiss,
    clearFinished,
    hasActiveFor,
    openJobWindows,
    openJobs,
    openChat,
    closeChat,
    isChatOpen,
    readLog,
    refresh,
  }
})
