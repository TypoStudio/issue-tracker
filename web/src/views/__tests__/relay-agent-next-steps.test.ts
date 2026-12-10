// @vitest-environment happy-dom
//
// 에이전트 관리 next steps (IST-115-2). A step is an instruction sent to the one session it is on;
// release asks first and is never part of a batch.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { AgentSession, IssueStage } from '@/agent/transport'

const fake = new FakeAgentTransport()

vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))
vi.mock('@/utils/localAgent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/localAgent')>()),
  listRunners: async () => [],
}))

// The git stage each issue is at — what puts a session in 미배포 or 배포됨. The real composable asks
// the target computer's git; here the test says.
const stages: Record<string, IssueStage> = {}
const statuses: Record<string, string> = {}
vi.mock('@/composables/useIssueProgress', () => ({
  useIssueProgress: () => ({
    request: () => {},
    statusOf: (c: string) => statuses[c] || '',
    setStatus: () => {},
    refreshStatuses: async () => {},
    stageOf: (c: string) => stages[c]?.stage || '',
    stageDetail: () => '',
    stageEntry: (c: string) => stages[c] || null,
    rescan: async () => {},
  }),
}))

const ORIGIN = window.location.origin
const SEEN = 1 // older than this browser's first look at the lanes: not 확인 필요

function session(id: string, issueCode: string, extra: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    issueCode,
    title: issueCode,
    runnerId: 'rnr_1',
    model: 'claude-opus-5',
    status: 'idle',
    createdAt: SEEN,
    lastActivityAt: SEEN,
    server: ORIGIN,
    ...extra,
  }
}

function stage(code: string, s: 'merged' | 'released'): IssueStage {
  return s === 'released'
    ? { code, stage: 'released', repos: [{ name: 'r', stage: 'released', mergedDevelop: true, branches: [] }] }
    : { code, stage: 'working', repos: [{ name: 'r', stage: 'working', mergedDevelop: true, branches: [] }] }
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
  fake.caps = capabilitiesWith({})
  fake.sessions = []
  fake.prompts.length = 0
  fake.resumed.length = 0
  for (const k of Object.keys(stages)) delete stages[k]
  for (const k of Object.keys(statuses)) delete statuses[k]
})

async function mountView(sessions: AgentSession[]) {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const { useIssueStore } = await import('@/stores/issueStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const AgentSessionsView = (await import('@/views/AgentSessionsView.vue')).default

  const target = useAgentTargetStore()
  target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = capabilitiesWith({})
  target.relayReachable = true
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
  useIssueStore().projects = [{ id: 'p1', prefix: 'FON', name: '폰트' }] as never

  fake.sessions = sessions
  await useAgentSessionStore().init()

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()

  const wrapper = mount(AgentSessionsView, {
    global: {
      plugins: [i18n, router],
      stubs: { AgentTargetPicker: true, ProgressChips: true, LoadingInline: true },
    },
  })
  await wrapper.vm.$nextTick()
  return wrapper
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}

async function confirmWith(answer: boolean) {
  const { useDialogStore } = await import('@/stores/dialogStore')
  return vi.spyOn(useDialogStore(), 'confirm').mockResolvedValue(answer)
}

describe('next-step button', () => {
  it('sends the lane’s instruction to that session only', async () => {
    // Far ahead of the seen baseline, which is taken when the view first loads — on a busy run
    // that can be well after this line.
    const unseen = Date.now() + 3_600_000
    const wrapper = await mountView([
      session('conv_a', 'FON-1', { lastActivityAt: unseen }),
      session('conv_b', 'FON-2', { lastActivityAt: unseen }),
    ])

    const btn = wrapper.find('[data-next="mergeDevelop"]')
    expect(wrapper.findAll('[data-next="mergeDevelop"]')).toHaveLength(2)
    await btn.trigger('click')
    await settle()

    expect(fake.prompts).toHaveLength(1)
    expect(fake.prompts[0]!.sessionId).toBe('conv_a')
    expect(fake.prompts[0]!.text).toContain('FON-1')
    expect(fake.prompts[0]!.text).toContain('develop')
  })

  it('uses the instruction edited in settings', async () => {
    localStorage.setItem('agent-next-step-templates', JSON.stringify({ cleanup: '{code} 정리만 해' }))
    stages['FON-4'] = stage('FON-4', 'released')
    const wrapper = await mountView([session('conv_d', 'FON-4')])

    await wrapper.find('[data-next="cleanup"]').trigger('click')
    await settle()

    expect(fake.prompts).toEqual([{ sessionId: 'conv_d', text: 'FON-4 정리만 해' }])
  })

  it('resumes an ended session before sending', async () => {
    stages['FON-4'] = stage('FON-4', 'released')
    const wrapper = await mountView([session('conv_d', 'FON-4', { status: 'exited', nativeSessionId: 'n1' })])

    // Through the lane tile, the way an ended session is reached where finished work starts folded.
    await wrapper.find('[data-test="agents-lanes"] [data-lane="deployed"]').trigger('click')
    await wrapper.find('[data-next="cleanup"]').trigger('click')
    await settle()

    expect(fake.resumed).toEqual(['conv_d'])
    expect(fake.prompts.map((p) => p.sessionId)).toEqual(['conv_d'])
  })

  it('asks before a release and sends nothing when declined', async () => {
    stages['FON-3'] = stage('FON-3', 'merged')
    const wrapper = await mountView([session('conv_c', 'FON-3')])
    const confirm = await confirmWith(false)

    await wrapper.find('[data-next="release"]').trigger('click')
    await settle()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(fake.prompts).toHaveLength(0)

    confirm.mockResolvedValue(true)
    await wrapper.find('[data-next="release"]').trigger('click')
    await settle()
    expect(fake.prompts.map((p) => p.sessionId)).toEqual(['conv_c'])
    expect(fake.prompts[0]!.text).toContain('main')
  })
})

describe('bulk instruction', () => {
  it('sends to every session in the chosen lane and nothing else', async () => {
    // Far ahead of the seen baseline, which is taken when the view first loads — on a busy run
    // that can be well after this line.
    const unseen = Date.now() + 3_600_000
    stages['FON-3'] = stage('FON-3', 'merged')
    const wrapper = await mountView([
      session('conv_a', 'FON-1', { lastActivityAt: unseen }),
      session('conv_b', 'FON-2', { lastActivityAt: unseen }),
      session('conv_c', 'FON-3'),
    ])
    await confirmWith(true)

    expect(wrapper.find('[data-test="agents-bulk"]').exists()).toBe(false)
    await wrapper.find('[data-test="agents-lanes"] [data-lane="check"]').trigger('click')
    await wrapper.find('[data-test="agents-bulk"] button').trigger('click')
    await settle()

    expect(fake.prompts.map((p) => p.sessionId).sort()).toEqual(['conv_a', 'conv_b'])
    expect(fake.prompts.find((p) => p.sessionId === 'conv_b')!.text).toContain('FON-2')
  })

  it('offers no bulk send for release', async () => {
    stages['FON-3'] = stage('FON-3', 'merged')
    stages['FON-5'] = stage('FON-5', 'merged')
    const wrapper = await mountView([session('conv_c', 'FON-3'), session('conv_e', 'FON-5')])

    await wrapper.find('[data-test="agents-lanes"] [data-lane="undeployed"]').trigger('click')
    expect(wrapper.findAll('.ag-row')).toHaveLength(2)
    expect(wrapper.find('[data-test="agents-bulk"]').exists()).toBe(false)
  })
})

// IST-115-4. Judged by issue status instead of git — per project, the rest on the default.
describe('deploy rule by issue status', () => {
  it('puts a project judged by status in the deploy lanes by its issue status, whatever git says', async () => {
    const { saveDeploySettings } = await import('@/utils/deployRule')
    const { statusCategoryMap } = await import('@/utils/issue')
    Object.assign(statusCategoryMap, { review: 'doing', done: 'done' })
    saveDeploySettings({ default: { by: 'git', releaseBranches: [] }, projects: { p1: { by: 'status', releaseBranches: [] } } })
    try {
      statuses['FON-3'] = 'done'
      statuses['FON-5'] = 'review'
      stages['FON-5'] = stage('FON-5', 'released') // git would call it deployed
      const wrapper = await mountView([session('conv_c', 'FON-3'), session('conv_e', 'FON-5')])

      const count = (lane: string) =>
        Number(wrapper.find(`[data-test="agents-lanes"] [data-lane="${lane}"] .ag-lane-n`).text())
      expect(count('deployed')).toBe(1)
      expect(count('undeployed')).toBe(1)
      // The review one is the one offered a release; the done one gets the clean-up.
      expect(wrapper.findAll('[data-next="release"]')).toHaveLength(1)
      expect(wrapper.findAll('[data-next="cleanup"]')).toHaveLength(1)
    } finally {
      saveDeploySettings({ default: { by: 'git', releaseBranches: [] }, projects: {} })
    }
  })

  it('leaves a project without its own rule on the default', async () => {
    const { saveDeploySettings } = await import('@/utils/deployRule')
    saveDeploySettings({ default: { by: 'git', releaseBranches: [] }, projects: { p_other: { by: 'status', releaseBranches: [] } } })
    try {
      statuses['FON-5'] = 'review'
      stages['FON-5'] = stage('FON-5', 'released')
      const wrapper = await mountView([session('conv_e', 'FON-5')])
      expect(Number(wrapper.find('[data-test="agents-lanes"] [data-lane="deployed"] .ag-lane-n').text())).toBe(1)
    } finally {
      saveDeploySettings({ default: { by: 'git', releaseBranches: [] }, projects: {} })
    }
  })
})
