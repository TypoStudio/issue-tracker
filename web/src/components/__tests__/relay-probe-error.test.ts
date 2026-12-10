// @vitest-environment happy-dom
//
// What the settings screen says when discovery cannot run (RLY-5-90).
//
// The screen printed `agent.settings.errors.probeFailed` — the key itself, because the string had
// never been written. And the sentence behind it would not have helped either: after the app
// revokes this browser, discovery fails *because the registration is gone*, which is a thing the
// user can act on and "찾지 못했습니다: RelayError: …" is not.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
// Imported here rather than inside a test on purpose: `agentErrorMessage` decides with `instanceof`,
// so the class the test throws has to be the same object the component's copy checks against. With
// `vi.resetModules()` in between it would not be — two registries, two classes, and a refusal that
// reads as an ordinary error.
import { RelayError } from '@/agent/relay/client'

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

/** The screen mounted against a relay target whose probe throws `failure`. */
async function mountWithProbe(
  failure: unknown,
  appState: 'running' | 'forgotten' = 'running',
): Promise<VueWrapper> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

  const caps = capabilitiesWith({})
  const target = useAgentTargetStore()
  target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = caps
  target.relayReachable = true
  fake.caps = caps
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
  vi.spyOn(fake, 'probeRunners').mockRejectedValue(failure)

  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
  const relay = useRelayPairingStore()
  relay.appState = appState
  vi.spyOn(relay, 'checkApp').mockResolvedValue(appState)

  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true } },
  })
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

function message(wrapper: VueWrapper): string {
  return wrapper.find('.la-error').exists() ? wrapper.find('.la-error').text() : wrapper.text()
}

describe('a discovery that could not run', () => {
  it('says the connection is what is missing, not that no runner was found', async () => {
    // What the app answers a browser it no longer knows.
    const wrapper = await mountWithProbe(new RelayError('NEEDS_REAUTH', 'revoked'))

    const text = message(wrapper)
    expect(text).not.toContain('agent.settings.errors')
    // The sentence names the way back rather than the state (RLY-5-92): 인증 is not a word this
    // product has — connecting is the authorisation.
    expect(text).toContain('이 컴퓨터 연결')
  })

  // RLY-5-94. A revoked browser's call can fail as `DISCONNECTED`, and that sentence sends the user
  // to check whether the app is running — which it is. The app's own answer (`forgotten`) is what
  // decides, and the sentence it picks says what to press and that nothing has to be undone first.
  it('says how to come back when the app is up and has forgotten this browser', async () => {
    const wrapper = await mountWithProbe(new RelayError('DISCONNECTED', 'no socket'), 'forgotten')

    const text = message(wrapper)
    expect(text).toContain('이 컴퓨터 연결')
    expect(text).toContain('연결 해제나 서버 삭제를 먼저 할 필요는 없습니다')
    expect(text, 'the app is running; do not send them to check that').not.toContain('메뉴바에 앱이 떠 있는지')
  })

  // RLY-5-95. The sentence promises a button "바로 아래", and on this layout there was none: the
  // connect card lives on the pairing screen, and a revoked browser does not land there — the
  // server still lists the computer, so a target stays selected and its remembered feature table
  // keeps drawing the configuration page.
  it('puts the button it names on the screen that shows the message', async () => {
    const wrapper = await mountWithProbe(new RelayError('DISCONNECTED', 'no socket'), 'forgotten')

    const button = wrapper.find('[data-test="err-connect"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toContain('이 컴퓨터 연결')
  })

  // RLY-5-95. Asking is what produces "there are none", and a disconnected browser never asked.
  it('does not claim the machine has no runners when it could not ask', async () => {
    const wrapper = await mountWithProbe(new RelayError('DISCONNECTED', 'no socket'), 'forgotten')

    expect(wrapper.text()).not.toContain('등록된 runner가 없습니다')
  })

  it('leaves the message alone when there is nothing to connect', async () => {
    // The negative control for the button: an ordinary failure on a working connection is not an
    // invitation to re-pair.
    const wrapper = await mountWithProbe(new Error('ENOENT'))

    expect(wrapper.find('[data-test="err-connect"]').exists()).toBe(false)
  })

  it('falls back to a written sentence for anything it does not recognise', async () => {
    // The negative control for the mapper: an ordinary error still reaches the user as a sentence
    // rather than as the name of a translation key.
    const wrapper = await mountWithProbe(new Error('ENOENT'))

    const text = message(wrapper)
    expect(text).not.toContain('agent.settings.errors')
    expect(text).toContain('ENOENT')
  })
})
