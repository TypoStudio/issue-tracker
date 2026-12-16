// @vitest-environment happy-dom
//
// 빠른 검색 conversations belong in 에이전트 관리 (RLY-5-68).
//
// Over the relay the palette's conversation is recorded as `kind: 'quick'` with **no issue code**,
// and the list scoped every row to the active organization by its project prefix. There is no
// prefix on a quick chat, so it was dropped — but only once `issueStore.projects` had loaded,
// because an empty prefix set admits everything. That is why it appeared and then vanished.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { AgentSession } from '@/agent/transport'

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

// `onThisServer` compares against `location.origin`, so the rows have to claim the window's own
// origin or the store hands out none of them — which is the *other* filter and not what is under
// test here.
const ORIGIN = window.location.origin

function session(id: string, issueCode: string, title: string): AgentSession {
  return {
    id,
    issueCode,
    title,
    runnerId: 'rnr_1',
    model: 'claude-opus-5',
    status: 'idle',
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    server: ORIGIN,
  }
}

/** A relayed 빠른 검색: no issue code, started as `quick` (`LocalRelayTransport` reads `context.kind`). */
function quick(id: string, title: string): AgentSession {
  return { ...session(id, '', title), contextKind: 'quick' }
}

/** A trigger's job with no issue (an operations check): no issue code and no context at all. */
function check(id: string, title: string): AgentSession {
  return { ...session(id, '', title), status: 'exited' }
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  // The palette store rehydrates its thread — `relayConversationId` included — from here.
  sessionStorage.clear()
  fake.caps = capabilitiesWith({})
  fake.sessions = []
})

/** The screen, with the org's projects already loaded — which is the state the rows vanished in. */
async function mountView(sessions: AgentSession[]) {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const { useIssueStore } = await import('@/stores/issueStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const AgentSessionsView = (await import('@/views/AgentSessionsView.vue')).default

  const target = useAgentTargetStore()
  target.pairing = {
    deploymentId: ORIGIN,
    deviceId: 'dev_1',
    pairingId: 'pair_1',
    loopbackPort: 27411,
  } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = capabilitiesWith({})
  target.relayReachable = true

  // The screen refreshes the target on mount, which would go out over the real loopback client and
  // then find no stored pairing — taking the one set above with it.
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

  // The org filter's authority. With this empty every row is admitted, which is the transient
  // state the bug hid behind.
  useIssueStore().projects = [{ id: 'p1', prefix: 'FON', name: '폰트' }] as never

  fake.sessions = sessions
  await useAgentSessionStore().init()

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()

  return mount(AgentSessionsView, {
    global: {
      plugins: [i18n, router],
      stubs: { AgentTargetPicker: true, ProgressChips: true, LoadingInline: true },
    },
  })
}

describe('에이전트 관리 with an active organization', () => {
  it('keeps a 빠른 검색 conversation that carries no issue code', async () => {
    const wrapper = await mountView([
      quick('conv_quick', '커밋 안된 파일 보여줘'),
      session('conv_issue', 'FON-2', '로그인 만료'),
    ])
    await wrapper.vm.$nextTick()

    const rows = wrapper.findAll('.ag-row')
    expect(rows).toHaveLength(2)
    // Named by the question that started it, and badged as the feature it belongs to.
    expect(wrapper.text()).toContain('커밋 안된 파일 보여줘')
    expect(wrapper.find('.ag-code-palette').exists()).toBe(true)
    // Not drawn as another organization's issue, which is what an empty code used to render as.
    expect(wrapper.find('.ar-code-plain').exists()).toBe(false)
  })

  it('still hides another organization’s issue', async () => {
    // The negative control: the org filter has to keep doing what it is for.
    const wrapper = await mountView([session('conv_other', 'ZZZ-9', '남의 조직 이슈')])
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('.ag-row')).toHaveLength(0)
  })
})

// RLY-5-103 sent a relayed 빠른 검색 to the palette, pointed at the conversation through the old quick
// thread (`relayConversationId`). The palette draws every conversation in the work dialog now, so
// that left the dialog on an empty new conversation. The row opens the way the sidebar and the
// palette's own 이전 대화 do: as the palette's work session, on the runner it was started with.
describe('opening a row', () => {
  it('opens a relayed 빠른 검색 in the palette, on that conversation', async () => {
    const wrapper = await mountView([quick('conv_quick', '커밋 안된 파일 보여줘')])
    await wrapper.vm.$nextTick()
    const { useAgentAskStore } = await import('@/stores/agentAskStore')
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const opened = vi.spyOn(useAgentSessionStore(), 'open').mockResolvedValue(undefined as never)

    await wrapper.find('.ag-row').trigger('click')
    await new Promise((r) => setTimeout(r, 0))

    const ask = useAgentAskStore()
    expect(ask.workSessionId).toBe('conv_quick')
    expect(ask.selectedRunnerId).toBe('rnr_1')
    expect(ask.conversing).toBe(true)
    // Not the old quick thread, which the work dialog does not draw.
    expect(ask.relayConversationId).toBeNull()
    expect(opened).not.toHaveBeenCalled()
  })

  it('counts opening a 빠른 검색 as reading it', async () => {
    const { seenAtOf } = await import('@/utils/agentSeen')
    const later = Date.now() + 3_600_000
    const wrapper = await mountView([{ ...quick('conv_quick', '빠른 질문'), lastActivityAt: later }])
    await wrapper.vm.$nextTick()
    const before = Date.now()

    await wrapper.find('.ag-row').trigger('click')

    expect(seenAtOf('conv_quick')).toBeGreaterThanOrEqual(before)
  })

  // An operations check runs with no issue, so its conversation has no code either. It was listed
  // as a 빠른 검색 and opened in the palette, which showed an empty 에이전트에게 묻기.
  it('opens a trigger job with no issue in the work dialog, not in the palette', async () => {
    const wrapper = await mountView([check('conv_check', '[운영] 야간 점검')])
    await wrapper.vm.$nextTick()
    const { useAgentAskStore } = await import('@/stores/agentAskStore')
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const opened = vi.spyOn(useAgentSessionStore(), 'open').mockResolvedValue(undefined as never)

    // Ended work starts folded.
    await wrapper.find('.ag-group-toggle').trigger('click')
    expect(wrapper.text()).toContain('[운영] 야간 점검')
    expect(wrapper.find('.ag-code-palette').exists()).toBe(false)

    await wrapper.find('.ag-row').trigger('click')

    expect(opened).toHaveBeenCalledWith('conv_check')
    const ask = useAgentAskStore()
    expect(ask.workSessionId).toBeNull()
    expect(ask.relayConversationId).toBeNull()
  })

  it('still opens an issue conversation in the work dialog', async () => {
    // The negative control: the dialog is where issue work belongs.
    const wrapper = await mountView([session('conv_issue', 'FON-2', '로그인 만료')])
    await wrapper.vm.$nextTick()
    const { useAgentAskStore } = await import('@/stores/agentAskStore')
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const opened = vi.spyOn(useAgentSessionStore(), 'open').mockResolvedValue(undefined as never)

    await wrapper.find('.ag-row').trigger('click')

    expect(opened).toHaveBeenCalledWith('conv_issue')
    expect(useAgentAskStore().relayConversationId).toBeNull()
  })
})

// IST-100. One list, grouped by what the user has to do: work waiting on nobody sits above
// finished work, and the finished group starts folded with its count on the heading.
describe('grouping', () => {
  it('puts live sessions above ended ones and folds the ended group', async () => {
    const ended = { ...session('conv_old', 'FON-1', '끝난 작업'), status: 'exited' as const, lastActivityAt: Date.now() }
    const wrapper = await mountView([ended, session('conv_live', 'FON-2', '대기 중 작업')])
    await wrapper.vm.$nextTick()

    const heads = wrapper.findAll('.ag-group-toggle').map((h) => h.text())
    expect(heads[0]).toContain('대기')
    expect(heads[1]).toContain('종료됨')
    expect(heads[1]).toContain('1')
    // Folded: only the live row is drawn until the ended group is opened.
    expect(wrapper.findAll('.ag-row')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('끝난 작업')

    await wrapper.findAll('.ag-group-toggle')[1]!.trigger('click')
    expect(wrapper.findAll('.ag-row')).toHaveLength(2)
    expect(wrapper.text()).toContain('끝난 작업')
  })
})

// IST-115-1. Each session counts in exactly one lane tile, and a tile narrows the list to its lane.
describe('에이전트 관리 lane tiles', () => {
  it('counts each session in one lane and filters the list by it', async () => {
    const running = { ...session('conv_run', 'FON-3', '실행 중'), status: 'running' as const }
    const ended = { ...session('conv_done', 'FON-2', '끝난 턴'), lastActivityAt: Date.now() + 3_600_000 }
    // Older than this browser's first look at the lanes, so it counts as already seen: 대기.
    const quiet = { ...quick('conv_quick', '빠른 질문'), createdAt: 1, lastActivityAt: 1 }
    const wrapper = await mountView([running, ended, quiet])
    await wrapper.vm.$nextTick()

    const tile = (lane: string) => wrapper.find(`[data-test="agents-lanes"] [data-lane="${lane}"]`)
    const count = (lane: string) => Number(tile(lane).find('.ag-lane-n').text())
    expect(count('running')).toBe(1)
    // A finished turn nobody opened since is waiting to be read.
    expect(count('check')).toBe(1)
    expect(count('idle')).toBe(1)
    expect(['answer', 'running', 'check', 'undeployed', 'deployed', 'idle'].reduce((n, l) => n + count(l), 0)).toBe(3)

    await tile('check').trigger('click')
    expect(wrapper.findAll('.ag-row')).toHaveLength(1)
    expect(wrapper.find('.ag-row').text()).toContain('끝난 턴')

    // Pressing it again lets go.
    await tile('check').trigger('click')
    expect(wrapper.findAll('.ag-row')).toHaveLength(3)
  })
})
