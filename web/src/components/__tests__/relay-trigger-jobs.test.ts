// @vitest-environment happy-dom
//
// `triggerJobStore`'s execution loop against each execution target (RLY-3-7).
//
// The loop in that store is the **Tauri shell's**: it claims a job from the server and starts the
// session itself. On a relay target the relay app does that on the target computer instead, behind
// a native pre-approval this browser cannot give — so a page whose target is a relay must list the
// queue and claim nothing. One job claimed twice is the failure this guards against, and it is
// invisible until two agents are editing the same checkout.
//
// It sits with the other `relay-*` tests because that is the glob vitest.config.ts runs; the
// subject is a store rather than a component, hence the mounted-free setup.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeAgentTransport } from '@/agent/transport/fakeTransport'
import type { TriggerSkippedJob } from '@/agent/transport/AgentTransport'

const ORIGIN = 'http://localhost:3000'

const fake = new FakeAgentTransport()
/** Every path the store POSTed, which is where a claim would show up. */
const posted: string[] = []
/** Flipped per test: the shell is what `isTauri()` answers for, the target is what the store asks. */
const shell = { isTauri: false }

const queuedJob = {
  id: 'job_1',
  triggerId: 'trg_1',
  triggerName: '진행 중이 되면 구현 시작',
  eventType: 'issue.status_changed',
  projectId: 'prj_1',
  subjectCode: 'DEV-1',
  subjectTitle: '로그인 만료 처리',
  contextHidden: false,
  runnerId: 'rnr_1',
  model: 'claude-opus-5',
  permissionMode: 'plan',
  chainDepth: 0,
  status: 'queued',
  stale: false,
  expired: false,
  truncated: false,
  issuesHidden: 0,
  claimedBy: null,
  leaseUntil: null,
  sessionId: null,
  error: null,
  createdAt: '2026-09-12T00:00:00.000Z',
  expiresAt: '2026-09-19T00:00:00.000Z',
}

vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/utils/tauri', () => ({
  isTauri: () => shell.isTauri,
  invoke: vi.fn(async (command: string) => (command === 'agent_job_device_id' ? 'dev_this' : [])),
  listen: vi.fn(async () => () => {}),
}))
vi.mock('@/utils/localAgent', () => ({
  listProjectMappings: vi.fn(async () => [{ prefix: 'DEV', sourcePath: '/Users/me/src/tracker' }]),
  // RLY-3-11 — the store asks the mapping what *this* target calls a checkout rather than reading
  // `sourcePath` directly, because a relay answers a `wks_` id and never a path. The real helpers are
  // one-liners over the mapping; mocking the module means mocking them too.
  mappingTarget: (m?: { workspaceId?: string; sourcePath?: string } | null) =>
    m?.workspaceId || m?.sourcePath || '',
  mappingIsReady: (m?: { workspaceId?: string; sourcePath?: string; hasRoot?: boolean } | null) =>
    m?.workspaceId ? m.hasRoot !== false : !!m?.sourcePath,
}))
vi.mock('@/stores/issueStore', () => ({
  useIssueStore: () => ({ projects: [{ id: 'prj_1', prefix: 'DEV' }] }),
}))
vi.mock('@/stores/agentSessionStore', () => ({
  useAgentSessionStore: () => ({
    sessions: new Map(),
    permissionsOf: () => [],
    start: vi.fn(async () => ({ id: 'conv_1', status: 'idle' })),
    send: vi.fn(async () => {}),
  }),
}))
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({ jobs: [queuedJob], serverNow: '2026-09-12T00:00:10.000Z' })),
  post: vi.fn(async (path: string) => {
    posted.push(path)
    if (!path.endsWith('/claim')) return {}
    return {
      job: { ...queuedJob, prompt: '{{project.sourcePath}} 에서 DEV-1 을 구현하세요.' },
      jobToken: 'jbt_1',
      serverNow: '2026-09-12T00:00:10.000Z',
      leaseUntil: '2026-09-12T00:05:10.000Z',
    }
  }),
  patch: vi.fn(async () => ({
    status: 'running',
    leaseUntil: '2026-09-12T00:05:10.000Z',
    serverNow: '2026-09-12T00:00:11.000Z',
  })),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const SKIPPED: TriggerSkippedJob = {
  jobId: 'job_1',
  triggerId: 'trg_1',
  reason: 'no_mapping',
  prefix: 'FON',
}

/** Selects the relay target of this page, the way the picker would have. */
async function selectRelay(): Promise<void> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const target = useAgentTargetStore()
  target.pairing = {
    deploymentId: ORIGIN,
    deviceId: 'dev_relay',
    pairingId: 'pair_1',
    loopbackPort: 27411,
  } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  posted.length = 0
  shell.isTauri = false
  fake.triggerState = { running: [], skipped: [], workerActive: true }
})

describe('triggerJobStore on a relay target', () => {
  it('lists the queue and claims nothing — the relay app claims over there', async () => {
    // A desktop shell *and* a relay selected: the worst case, because `isTauri()` alone would have
    // said yes and both sides would have claimed the same job.
    shell.isTauri = true
    await selectRelay()
    const { useTriggerJobStore } = await import('@/stores/triggerJobStore')
    const store = useTriggerJobStore()

    await store.startRunner()
    await store.poll()

    expect(posted.filter((path) => path.endsWith('/claim'))).toEqual([])
    expect(store.running).toBeNull()
    // The queue itself is still readable — the point is to show what is waiting, not to hide it.
    await store.loadJobs()
    expect(store.jobs).toHaveLength(1)
  })

  it('surfaces why the target computer left a job queued (IST-23)', async () => {
    await selectRelay()
    fake.triggerState = { running: [], skipped: [SKIPPED], workerActive: true }
    const { useTriggerJobStore } = await import('@/stores/triggerJobStore')
    const store = useTriggerJobStore()

    await store.loadTriggerState()

    expect(store.skipReasonOf('job_1')).toEqual({ reason: 'no_mapping', prefix: 'FON' })
    expect(store.skipReasonOf('job_other')).toBeNull()
  })

  it('leaves the state empty when the target cannot answer, rather than throwing', async () => {
    await selectRelay()
    fake.listTriggerState = async () => {
      throw new Error('relay app is not running')
    }
    const { useTriggerJobStore } = await import('@/stores/triggerJobStore')
    const store = useTriggerJobStore()

    await store.loadTriggerState()

    expect(store.triggerState.skipped).toEqual([])
    // RLY-3-11 / D-9 — and it says so. An unanswered question used to be indistinguishable from
    // an empty answer, which is what the screen then drew.
    expect(store.triggerWorkerActive).toBe(false)
  })

  it('reports the worker as inactive when the relay app has one but it is not running', async () => {
    await selectRelay()
    // What the app answers before it holds a lease for this server: the read succeeds, the lists are
    // empty, and `workerActive` is the whole difference (RLY-3-11).
    fake.triggerState = { running: [], skipped: [], workerActive: false }
    const { useTriggerJobStore } = await import('@/stores/triggerJobStore')
    const store = useTriggerJobStore()

    await store.loadTriggerState()

    expect(store.triggerState.skipped).toEqual([])
    expect(store.triggerWorkerActive).toBe(false)
  })
})

describe('triggerJobStore on the Tauri target', () => {
  it('still claims the job itself, exactly as it did before', async () => {
    shell.isTauri = true
    const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
    // The shell's own target is the first one offered, so no selection is needed — this is the
    // path a desktop user has always been on.
    expect(useAgentTargetStore().selected?.kind).toBe('tauri')
    const { useTriggerJobStore } = await import('@/stores/triggerJobStore')
    const store = useTriggerJobStore()

    await store.poll()

    expect(posted).toContain('/manage/triggers/me/jobs/job_1/claim')
    expect(store.running).toMatchObject({ jobId: 'job_1', sessionId: 'conv_1' })
  })

  it('reports no skipped jobs of its own — the shell loop fills `unmapped` itself', async () => {
    shell.isTauri = true
    const { useTriggerJobStore } = await import('@/stores/triggerJobStore')
    const store = useTriggerJobStore()

    await store.loadTriggerState()

    expect(store.triggerState.skipped).toEqual([])
  })
})
