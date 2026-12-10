// @vitest-environment happy-dom
//
// Personal-trigger jobs announce their state changes as in-app cards (IST-28).
//
// The job usually runs in the relay app on another computer, so the only thing this page sees is
// the server's job list changing between polls. What matters is that each change produces exactly
// one card: not on reload, not again on the next poll, not once per tab.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const jobsResponse: { jobs: any[] } = { jobs: [] }
const triggersResponse: any[] = [{ id: 'trg_1' }]

vi.mock('@/api/client', () => ({
  get: vi.fn(async (path: string) => (path.startsWith('/manage/triggers/me/jobs') ? jobsResponse : triggersResponse)),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  getActiveOrgId: () => 'org_1',
  pendingRequests: { value: 0 },
}))
vi.mock('@/router', () => ({ default: { push: vi.fn(async () => {}) } }))

import {
  claimAnnouncement,
  createJobPhaseTracker,
  refreshTriggerJobs,
  startTriggerJobWatch,
  stopTriggerJobWatch,
} from '@/composables/useTriggerJobWatch'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { setLocale } from '@/i18n'
import { useAgentSessionStore } from '@/stores/agentSessionStore'

function job(status: string, over: Record<string, unknown> = {}) {
  return {
    id: 'j1', triggerId: 'trg_1', triggerName: '자동 구현', eventType: 'issue.updated',
    projectId: 'p1', subjectCode: 'FON-1', subjectTitle: '제목', contextHidden: false,
    status, sessionId: null, error: null, createdAt: '2026-10-01T00:00:00Z',
    ...over,
  } as any
}

describe('phase tracker', () => {
  it('announces nothing on the baseline look', () => {
    const tr = createJobPhaseTracker()
    expect(tr.observe([job('running')], true)).toEqual([])
    expect(tr.observe([job('running')])).toEqual([])
  })

  it('claimed and running are one "started" phase', () => {
    const tr = createJobPhaseTracker()
    tr.observe([job('queued')], true)
    expect(tr.observe([job('claimed')]).map((a) => a.phase)).toEqual(['started'])
    expect(tr.observe([job('running')])).toEqual([])
  })

  it('resuming after a permission prompt is not a second start', () => {
    const tr = createJobPhaseTracker()
    tr.observe([], true)
    expect(tr.observe([job('waiting_permission')]).map((a) => a.phase)).toEqual(['waiting_permission'])
    expect(tr.observe([job('running')])).toEqual([])
    expect(tr.observe([job('done')]).map((a) => a.phase)).toEqual(['done'])
  })

  it('a job first seen after the baseline announces its current phase only', () => {
    const tr = createJobPhaseTracker()
    tr.observe([], true)
    expect(tr.observe([job('done')]).map((a) => a.phase)).toEqual(['done'])
  })

  it('cancelling is not announced; the confirmed cancel is', () => {
    const tr = createJobPhaseTracker()
    tr.observe([job('running')], true)
    expect(tr.observe([job('cancelling')])).toEqual([])
    expect(tr.observe([job('cancelled')]).map((a) => a.phase)).toEqual(['cancelled'])
  })
})

describe('cross-tab claim', () => {
  beforeEach(() => localStorage.clear())

  it('only the first ask for a key wins', () => {
    expect(claimAnnouncement('org_1:j1:done')).toBe(true)
    expect(claimAnnouncement('org_1:j1:done')).toBe(false)
    expect(claimAnnouncement('org_1:j1:failed')).toBe(true)
  })

  it('forgets claims past the job lifetime', () => {
    const old = Date.now() - 9 * 24 * 3600 * 1000
    claimAnnouncement('org_1:old:done', old)
    claimAnnouncement('org_1:new:done')
    expect(JSON.parse(localStorage.getItem('it-agent-job-toasts') || '{}')).not.toHaveProperty('org_1:old:done')
  })
})

describe('watch', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    setLocale('ko')
    localStorage.clear()
    vi.useFakeTimers()
    jobsResponse.jobs = []
  })
  afterEach(() => {
    stopTriggerJobWatch()
    vi.useRealTimers()
  })

  async function poll() {
    await vi.advanceTimersByTimeAsync(30_000)
  }

  it('turns queued → running → done into cards, one per job, replacing the previous one', async () => {
    const notify = useAgentNotifyStore()
    startTriggerJobWatch()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify.toasts).toHaveLength(0)

    jobsResponse.jobs = [job('queued')]
    await poll()
    expect(notify.toasts.map((t) => t.title)).toEqual(['FON-1 작업이 대기열에 추가됨'])
    expect(notify.toasts[0]!.body).toBe('자동 구현')

    await poll() // same state again
    expect(notify.toasts).toHaveLength(1)

    jobsResponse.jobs = [job('running')]
    await poll()
    expect(notify.toasts.map((t) => t.title)).toEqual(['FON-1 작업 시작'])

    jobsResponse.jobs = [job('done')]
    await poll()
    expect(notify.toasts.map((t) => t.title)).toEqual(['FON-1 작업 완료'])
    expect(notify.toasts[0]!.failed).toBe(false)
  })

  it('a failure is styled as one and carries the reason', async () => {
    const notify = useAgentNotifyStore()
    jobsResponse.jobs = [job('running')]
    startTriggerJobWatch()
    await vi.advanceTimersByTimeAsync(0)

    jobsResponse.jobs = [job('failed', { error: 'lease_expired' })]
    await poll()
    expect(notify.toasts).toHaveLength(1)
    expect(notify.toasts[0]!.failed).toBe(true)
    expect(notify.toasts[0]!.body).toBe('자동 구현 — 앱 응답이 끊겨 종료됨')
  })

  it('another tab that already showed the change keeps this one quiet', async () => {
    const notify = useAgentNotifyStore()
    startTriggerJobWatch()
    await vi.advanceTimersByTimeAsync(0)

    claimAnnouncement('org_1:j1:queued') // the other tab got there first
    jobsResponse.jobs = [job('queued')]
    await poll()
    expect(notify.toasts).toHaveLength(0)
  })

  it('stays quiet on a page without a shell and announces the change once back (IST-77)', async () => {
    const notify = useAgentNotifyStore()
    let paused = false
    jobsResponse.jobs = [job('running')]
    startTriggerJobWatch({ paused: () => paused })
    await vi.advanceTimersByTimeAsync(0)

    paused = true // e.g. /signup
    jobsResponse.jobs = [job('done')]
    await poll()
    expect(notify.toasts).toHaveLength(0)
    // Not claimed either, so a tab that does have a shell can still show it.
    expect(claimAnnouncement('org_1:j1:done')).toBe(true)
    localStorage.clear()

    paused = false
    refreshTriggerJobs()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify.toasts.map((t) => t.title)).toEqual(['FON-1 작업 완료'])
  })

  it('re-reads the session list when the relay starts a job\'s conversation, and not on a quiet poll', async () => {
    const sessions = useAgentSessionStore()
    const refreshList = vi.spyOn(sessions, 'refreshList').mockResolvedValue()
    jobsResponse.jobs = [job('claimed')]
    startTriggerJobWatch()
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshList).not.toHaveBeenCalled() // baseline

    jobsResponse.jobs = [job('running', { sessionId: 'conv_t' })]
    await poll()
    expect(refreshList).toHaveBeenCalledTimes(1)

    await poll()
    expect(refreshList).toHaveBeenCalledTimes(1)
  })

  it('no card while that job\'s conversation is already open', async () => {
    const notify = useAgentNotifyStore()
    const sessions = useAgentSessionStore()
    sessions.sessions.set('s1', {
      id: 's1', issueCode: 'FON-1', runnerId: 'claude', model: '', status: 'running',
      createdAt: 0, lastActivityAt: 0, server: window.location.origin,
    } as any)
    sessions.open('s1')
    jobsResponse.jobs = [job('running', { sessionId: 's1' })]
    startTriggerJobWatch()
    await vi.advanceTimersByTimeAsync(0)

    jobsResponse.jobs = [job('done', { sessionId: 's1' })]
    await poll()
    expect(notify.toasts).toHaveLength(0)
  })
})
