// @vitest-environment happy-dom
//
// An app that is running but has forgotten this server still offers the connect button (RLY-5-86).
//
// `forgotten` is the answer to `GET /v1/health` with `knowsYou: false` — the app is up and says it
// holds no registration for this deployment. RLY-5-52 added the state and taught the status label
// about it; this card's branches were left as `running` / `stopped`, so the state fell through all
// of them: 앱 실행 중 in the corner and **no button anywhere**, which is what the screenshot showed.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'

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

const ORIGIN = 'http://localhost:3000'

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

/** The settings screen with the relay available and the app in `state`. */
async function mountCard(
  state: 'running' | 'forgotten' | 'stopped' | 'checking' | 'unknown',
): Promise<VueWrapper> {
  const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

  const target = useAgentTargetStore()
  target.relayCapabilities = capabilitiesWith({})
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

  const relay = useRelayPairingStore()
  relay.relay = { enabled: true, protocolVersions: [2], deploymentOrigin: ORIGIN } as never
  relay.appState = state
  vi.spyOn(relay, 'loadManifest').mockResolvedValue(undefined)
  vi.spyOn(relay, 'checkApp').mockResolvedValue(state)

  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true } },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

function connectButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((b) => b.text() === '이 컴퓨터 연결')
}

describe('the connect card', () => {
  it('offers the button when the app is running and knows nothing about this server', async () => {
    const wrapper = await mountCard('forgotten')

    const badge = wrapper.find('[data-test="relay-app-state"]')
    expect(badge.text()).toBe('앱 실행 중')
    // Green, like the state it shares its words with (RLY-5-88). It used to carry a class nothing
    // styled, so the badge read 앱 실행 중 in plain grey.
    expect(badge.classes()).toContain('is-forgotten')
    expect(connectButton(wrapper), '이 컴퓨터 연결 is the whole point of this card').toBeDefined()
    // And it says why there is nothing connected, rather than leaving the empty list to imply it.
    expect(wrapper.find('[data-test="relay-app-forgotten"]').exists()).toBe(true)
  })

  it('still offers it when the app knows this server', async () => {
    const wrapper = await mountCard('running')

    expect(wrapper.find('[data-test="relay-app-state"]').classes()).toContain('is-running')
    expect(connectButton(wrapper)).toBeDefined()
    expect(wrapper.find('[data-test="relay-app-forgotten"]').exists()).toBe(false)
  })

  it('offers it while the probe has not answered yet', async () => {
    // RLY-5-93. `checking` and `unknown` had no branch either, so the card was blank for as long as
    // the probe took — and blank on any state added later. Connecting is the way forward from all
    // of them; only a known-stopped app gets a different answer.
    for (const state of ['checking', 'unknown'] as const) {
      const wrapper = await mountCard(state)
      expect(connectButton(wrapper), state).toBeDefined()
    }
  })

  it('offers the way out rather than the button when the app is not running', async () => {
    // The negative control: connecting cannot work against an app that is not there, and the card
    // says so instead — 다시 확인 and the download link.
    const wrapper = await mountCard('stopped')

    expect(connectButton(wrapper)).toBeUndefined()
    expect(wrapper.find('[data-test="relay-app-stopped"]').exists()).toBe(true)
  })
})
