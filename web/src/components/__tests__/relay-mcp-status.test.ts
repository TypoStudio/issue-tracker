// @vitest-environment happy-dom
//
// The MCP row of the settings screen against a relay target (RLY-3-8).
//
// The credential an agent gets is the **target computer's**, obtained by a device-code login that
// finishes in that computer's own browser (design §3: "새 앱 계정에 묶인 제한된 자격 증명"). So this
// page has two jobs and neither of them is issuing a token: say where the token comes from, and
// say whether there is one. A screen that offered a "connect" button here would be offering
// something no browser can do, and a screen that said nothing would leave "the agent has no issue
// tools" looking like "the agent is broken".

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { AgentCapabilities, SessionSettings } from '@/agent/transport'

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

/** Mounts the screen against a relay target whose `settings.get` answers `settings`. */
async function mountRelay(
  settings: SessionSettings,
  caps: AgentCapabilities = capabilitiesWith({}),
): Promise<VueWrapper> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

  const target = useAgentTargetStore()
  target.pairing = {
    deploymentId: ORIGIN,
    deviceId: 'dev_test',
    pairingId: 'pair_test',
    loopbackPort: 27411,
  } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = caps
  target.relayReachable = true
  fake.caps = caps
  fake.sessionSettings = settings
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

  const wrapper = mount(LocalAgentSettings, {
    global: {
      plugins: [i18n],
      stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true },
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

describe('the MCP credential row on a relay target', () => {
  it('says the target computer gets the token from the server, and never offers to issue one', async () => {
    const wrapper = await mountRelay({
      idleTimeoutMin: 30,
      connectMcp: true,
      mcpConfigured: true,
    })

    expect(wrapper.find('[data-test="mcp-target-note"]').text()).toBe(
      'MCP 토큰은 대상 컴퓨터가 서버에서 발급받습니다. 이 화면에서는 발급하지 않습니다.',
    )
    // No control: a page cannot sign the target computer in, so it must not look as though it can.
    expect(
      wrapper.findAll('button').find((b) => /로그인/.test(b.text())),
    ).toBeUndefined()
  })

  it('reports 설정됨 when the target computer holds a credential', async () => {
    const wrapper = await mountRelay({
      idleTimeoutMin: 30,
      connectMcp: true,
      mcpConfigured: true,
    })

    expect(wrapper.find('[data-test="mcp-status"]').text()).toBe('MCP 자격 증명: 설정됨')
  })

  it('sends the user to the target computer when there is no credential', async () => {
    // The honest answer, and the whole instruction: `connectMcp` is on, but nothing will come of it
    // until that computer is connected again. RLY-4-10 changed what the instruction *is* — there is
    // no sign-in in the app any more, so telling somebody to go and find one would send them
    // looking for a screen that does not exist. Silence here would read as a working setup.
    const wrapper = await mountRelay({
      idleTimeoutMin: 30,
      connectMcp: true,
      mcpConfigured: false,
    })

    expect(wrapper.find('[data-test="mcp-status"]').text()).toBe(
      'MCP 자격 증명: 없음 — 이 컴퓨터를 다시 연결하면 발급됩니다. Simple Issue Tracker 앱에서 따로 로그인할 필요는 없습니다.',
    )
  })

  it('says 확인 중 rather than guessing when the field is absent', async () => {
    // An older relay build answers `settings.get` without an `mcp` block. "Not configured" would
    // be a claim about that machine this page has no basis for.
    const wrapper = await mountRelay({ idleTimeoutMin: 30, connectMcp: true })

    expect(wrapper.find('[data-test="mcp-status"]').text()).toBe('MCP 자격 증명: 확인 중')
  })

  it('draws neither line in the desktop shell, whose MCP token this page\'s own login produced', async () => {
    const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

    const target = useAgentTargetStore()
    const caps = capabilitiesWith({})
    target.selectedId = 'tauri'
    target.relayCapabilities = caps
    fake.caps = caps
    fake.sessionSettings = { idleTimeoutMin: 30, connectMcp: true }
    vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

    const wrapper = mount(LocalAgentSettings, {
      global: {
        plugins: [i18n],
        stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="mcp-target-note"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mcp-status"]').exists()).toBe(false)
  })
})
