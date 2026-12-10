// @vitest-environment happy-dom
//
// The 작업상황 chip in 이슈관리 (IST-115-4) opens the conversation the issue already has — even one
// whose process has ended — and only without one, the work window. AgentActions makes the choice
// (`openExisting`), the same one its own buttons offer.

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

const ORIGIN = window.location.origin

function session(id: string, issueCode: string, extra: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    issueCode,
    title: issueCode,
    runnerId: 'rnr_1',
    model: 'claude-opus-5',
    status: 'idle',
    createdAt: 1,
    lastActivityAt: 1,
    server: ORIGIN,
    ...extra,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
  fake.caps = capabilitiesWith({})
  fake.sessions = []
})

async function mountActions(issue: { id: string; code: string; title: string; parentId?: string }, sessions: AgentSession[]) {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const target = useAgentTargetStore()
  target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = capabilitiesWith({})
  target.relayReachable = true
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

  fake.sessions = sessions
  const store = useAgentSessionStore()
  await store.init()
  const opened = vi.spyOn(store, 'open').mockReturnValue(undefined as never)

  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
  await router.push('/')
  await router.isReady()

  const AgentActions = (await import('@/components/AgentActions.vue')).default
  const wrapper = mount(AgentActions, {
    props: { issue, headless: true },
    global: { plugins: [i18n, router], stubs: { LoadingInline: true, BaseModal: true } },
  })
  const openExisting = (wrapper.vm as unknown as { openExisting: () => unknown }).openExisting
  return { wrapper, opened, openExisting }
}

describe('openExisting', () => {
  it('opens the issue’s conversation even after its process ended', async () => {
    const { opened, openExisting } = await mountActions(
      { id: 'i1', code: 'FON-1', title: 'a' },
      [session('conv_old', 'FON-1', { status: 'exited' })],
    )
    await openExisting()
    expect(opened).toHaveBeenCalledWith('conv_old')
  })

  it('prefers the running conversation over an older ended one', async () => {
    const { opened, openExisting } = await mountActions(
      { id: 'i1', code: 'FON-1', title: 'a' },
      [session('conv_old', 'FON-1', { status: 'exited' }), session('conv_live', 'FON-1', { status: 'running' })],
    )
    await openExisting()
    expect(opened).toHaveBeenCalledWith('conv_live')
  })

  it('falls back to the parent issue’s conversation for a sub-issue with none', async () => {
    const { opened, openExisting } = await mountActions(
      { id: 'i2', code: 'FON-1-2', title: 'sub', parentId: 'i1' },
      [session('conv_parent', 'FON-1', { status: 'idle' })],
    )
    await openExisting()
    expect(opened).toHaveBeenCalledWith('conv_parent')
  })

  it('opens no conversation when the issue has none', async () => {
    const { opened, openExisting } = await mountActions(
      { id: 'i3', code: 'FON-3', title: 'c' },
      [session('conv_other', 'FON-9')],
    )
    await openExisting()
    expect(opened).not.toHaveBeenCalled()
  })
})
