// @vitest-environment happy-dom
//
// The agent settings screen in a browser: one card whose job is "is the app running, and if so
// connect this computer".
//
// Two things this pins, both from a user looking at the screen. There is no target picker on it —
// with nothing to choose it was a control with one option. And "not running" is a message with a
// way forward, not a connect button that opens a dialog and waits on an app that is not there.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

vi.mock('@/api/client', () => ({
  get: vi.fn(async (path: string) =>
    path === '/agent/manifest' ? { relay: { enabled: true, protocolVersions: [2], deploymentOrigin: 'http://localhost:3000' } } : {},
  ),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))
vi.mock('@/utils/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/tauri')>()),
  isTauri: () => false,
}))

const fetchMock = vi.fn()

async function mountCard(): Promise<VueWrapper> {
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
  vi.spyOn(useAgentTargetStore(), 'refresh').mockResolvedValue(undefined)
  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

  const wrapper = mount(LocalAgentSettings, {
    global: {
      plugins: [i18n],
      stubs: {
        BaseModal: true,
        RelayConnectDialog: true,
        RouterLink: { template: '<a class="router-link"><slot /></a>', props: ['to'] },
      },
    },
  })
  // Manifest, then the health check it triggers.
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

function buttonTexts(wrapper: VueWrapper): string[] {
  return wrapper.findAll('button').map((b) => b.text())
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the browser agent card', () => {
  it('shows no target picker', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const wrapper = await mountCard()

    expect(wrapper.find('.la-browser').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'AgentTargetPicker' }).exists()).toBe(false)
    expect(wrapper.find('select').exists()).toBe(false)
  })

  it('offers to connect once the app answers', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const wrapper = await mountCard()

    expect(wrapper.get('[data-test="relay-app-state"]').text()).toContain('앱 실행 중')
    expect(buttonTexts(wrapper)).toContain('이 컴퓨터 연결')
    expect(wrapper.find('[data-test="relay-app-stopped"]').exists()).toBe(false)
  })

  it('says the app is not running, and does not offer to connect', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const wrapper = await mountCard()

    expect(wrapper.get('[data-test="relay-app-state"]').text()).toContain('앱 실행 안 됨')
    expect(wrapper.get('[data-test="relay-app-stopped"]').text()).toContain('실행되고 있지 않습니다')
    expect(buttonTexts(wrapper)).not.toContain('이 컴퓨터 연결')
    expect(buttonTexts(wrapper)).toContain('다시 확인')
    expect(wrapper.find('.router-link').text()).toBe('앱 다운로드')
  })

  /**
   * RLY-5-46. The app is up and refuses to open a session for a browser that holds a pairing —
   * which is what an app that dropped its own enrolment looks like from here. That record can never
   * work again, so it is discarded rather than left on screen claiming 연결됨, and the card says so
   * once. Re-pairing stays manual: it asks the user to compare a code on the app.
   */
  it('clears a registration the app no longer honours, and says it did', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const wrapper = await mountCard()

    const relay = useRelayPairingStore()
    relay.paired = { deploymentId: 'http://localhost:3000', deviceId: 'dev_1', loopbackPort: 27411 } as never
    relay.dropStalePairing('http://localhost:3000')
    await wrapper.vm.$nextTick()

    expect(relay.paired).toBeNull()
    expect(wrapper.get('[data-test="relay-stale-cleared"]').text()).toContain('해제했습니다')
    // Back to a first connection, not a 다시 연결 to something that no longer exists.
    expect(buttonTexts(wrapper)).toContain('이 컴퓨터 연결')
  })

  it('says nothing about a stale registration when none was cleared', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const wrapper = await mountCard()

    expect(wrapper.find('[data-test="relay-stale-cleared"]').exists()).toBe(false)
  })

  it('turns into the connect button when "다시 확인" finds the app started', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const wrapper = await mountCard()

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    await wrapper.findAll('button').find((b) => b.text() === '다시 확인')!.trigger('click')
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0))

    expect(buttonTexts(wrapper)).toContain('이 컴퓨터 연결')
  })
})

describe('the connect dialog when it fails', () => {
  async function dialogAfterFailure(failure: unknown) {
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const RelayConnectDialog = (await import('@/components/RelayConnectDialog.vue')).default
    const store = useRelayPairingStore()
    store.failure = failure as never
    store.failedStep = 'enrolling'
    const wrapper = mount(RelayConnectDialog, {
      global: { plugins: [i18n], stubs: { BaseModal: { template: '<div><slot /></div>' }, LoadingInline: true } },
    })
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('shows what actually went wrong, not just "연결에 실패했습니다"', async () => {
    // The catch-all: anything without a code of its own arrives as SERVER carrying the real
    // message. Printing only the fixed sentence left nothing to act on and nothing to report.
    const { PairingFailure } = await import('@/agent/relay/tracker/pairing')
    const wrapper = await dialogAfterFailure(new PairingFailure('SERVER', 'POST /devices/pairings → 500'))

    const text = wrapper.text()
    expect(text).toContain('POST /devices/pairings → 500')
    expect(text).toContain('enrolling')
  })

  it('keeps the written explanation for codes that have one', async () => {
    const { PairingFailure } = await import('@/agent/relay/tracker/pairing')
    const wrapper = await dialogAfterFailure(
      new PairingFailure('ORIGIN_MISMATCH', 'this page is not the deployment origin', {
        origin: 'http://localhost:5173',
        deploymentOrigin: 'http://my-mac.local:5173',
      }),
    )

    // Both addresses, because the fix is to open the other one.
    expect(wrapper.text()).toContain('http://localhost:5173')
    expect(wrapper.text()).toContain('http://my-mac.local:5173')
  })
})

describe('a failure whose message is an i18n key', () => {
  it('reads it as a sentence, not as the key itself', async () => {
    // `RelayError` puts an i18n key in `message` on purpose, and the store folds it into `SERVER`.
    // Untranslated the user saw the literal `agent.relay.unsupportedEnvironment`.
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const { PairingFailure } = await import('@/agent/relay/tracker/pairing')
    const RelayConnectDialog = (await import('@/components/RelayConnectDialog.vue')).default

    const store = useRelayPairingStore()
    store.failure = new PairingFailure('SERVER', 'agent.relay.unsupportedEnvironment') as never
    const wrapper = mount(RelayConnectDialog, {
      global: { plugins: [i18n], stubs: { BaseModal: { template: '<div><slot /></div>' }, LoadingInline: true } },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).not.toContain('agent.relay.unsupportedEnvironment')
    expect(wrapper.text()).toContain('암호화를 쓸 수 없어')
  })
})

describe('a page without WebCrypto', () => {
  it('says the address is the problem instead of offering a button that cannot work', async () => {
    // Only a secure context gets `crypto.subtle`; over http that is localhost alone. Offering
    // "이 컴퓨터 연결" here produced a failure at the first step, every time.
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const realCrypto = globalThis.crypto
    vi.stubGlobal('crypto', { ...realCrypto, subtle: undefined })
    try {
      const wrapper = await mountCard()

      expect(wrapper.find('[data-test="relay-no-crypto"]').exists()).toBe(true)
      expect(buttonTexts(wrapper)).not.toContain('이 컴퓨터 연결')
    } finally {
      vi.stubGlobal('crypto', realCrypto)
    }
  })

  it('still offers it where the crypto is there', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const wrapper = await mountCard()

    expect(wrapper.find('[data-test="relay-no-crypto"]').exists()).toBe(false)
    expect(buttonTexts(wrapper)).toContain('이 컴퓨터 연결')
  })
})

describe('the connected computers list (RLY-5-26)', () => {
  it('lists the registered computers and marks the one in front of the user', async () => {
    // There was no screen for this at all: the sidebar's 에이전트 entry led to a connect button and
    // nothing else, so a device could be registered but never seen or taken off.
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const { get } = await import('@/api/client')
    ;(get as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) =>
      path === '/agent/manifest'
        ? { relay: { enabled: true, protocolVersions: [2], deploymentOrigin: 'http://localhost:3000' } }
        : path === '/agent/devices'
          ? [
              { deviceId: 'dev_mine', deviceName: '작업용 맥북', lastSeenAt: null, revokedAt: null, browsers: [{ browserKeyId: 'brw_1' }] },
              { deviceId: 'dev_old', deviceName: '옛 컴퓨터', lastSeenAt: null, revokedAt: '2026-09-01T00:00:00Z', browsers: [] },
            ]
          : {},
    )
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')

    const wrapper = await mountCard()
    useRelayPairingStore().paired = { deviceId: 'dev_mine' } as never
    await wrapper.vm.$nextTick()

    const table = wrapper.get('[data-test="relay-devices"]')
    expect(table.text()).toContain('작업용 맥북')
    // A revoked device's only honest action is nothing, so it is not offered a row.
    expect(table.text()).not.toContain('옛 컴퓨터')
    expect(table.text()).toContain('이 컴퓨터')
  })
})


// `agentCan` is the question the screens ask before offering anything that runs on a computer —
// the git column in 배포관리, the issue-progress chips, the folder pickers. It replaced a scatter of
// `isTauri()` checks (RLY-5-28), which answered "is this the desktop shell" and so hid those
// features from a browser paired with the relay app, which is the case the relay exists for.
describe('what the selected target can do', () => {
  it('says yes for a relay target that reports the capability', async () => {
    const { useAgentTargetStore, agentCan, relayTargetId } = await import('@/stores/agentTargetStore')
    const target = useAgentTargetStore()
    // The relay target is only ever offered for this page's own deployment (D8).
    const deploymentId = window.location.origin

    target.pairing = { deploymentId, deviceId: 'dev_1', loopbackPort: 27411 } as never
    target.selectedId = relayTargetId({ deploymentId })
    target.relayCapabilities = { features: { git: 'direct' } } as never

    expect(agentCan('git')).toBe(true)
  })

  it('says no when the target is the server, which runs nothing on a computer', async () => {
    const { useAgentTargetStore, agentCan } = await import('@/stores/agentTargetStore')
    const target = useAgentTargetStore()
    target.selectedId = 'server'

    expect(agentCan('git')).toBe(false)
  })
})

describe('the device list on the configured screen (RLY-5-29)', () => {
  it('is still there once a relay target can be configured', async () => {
    // The agent settings page is two screens in one: the connect card before a relay answers, the
    // runner and mapping settings after. The list was written into the first only, so it vanished
    // at the exact moment the user has computers to manage.
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
    const target = useAgentTargetStore()
    vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
    // Capabilities that make `canConfigure` true — the second screen.
    target.relayCapabilities = { features: { runners: 'direct', templates: 'direct' } } as never
    target.pairing = { deploymentId: window.location.origin, deviceId: 'dev_1', loopbackPort: 27411 } as never
    // The server still has the computer this pairing names. Left out, the device list's own refresh
    // reads the pairing as revoked and clears it (RLY-5-48) — correctly, because that is what 앱
    // 로그아웃 looks like; a fabricated pairing needs the row that would really be beside it.
    target.deviceFetcher = async () => [
      {
        deviceId: 'dev_1',
        deviceName: '업무용 Mac',
        devicePublicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
        protocolVersions: [1],
        loopbackPort: 27411,
        lastSeenAt: null,
        revokedAt: null,
        browsers: [],
      },
    ]
    const { relayTargetId } = await import('@/stores/agentTargetStore')
    target.selectedId = relayTargetId({ deploymentId: window.location.origin })

    const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default
    const wrapper = mount(LocalAgentSettings, {
      global: {
        plugins: [i18n],
        stubs: { BaseModal: true, RelayConnectDialog: true, RouterLink: true, ComboSelect: true },
      },
    })
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    // The runner settings are on screen…
    expect(wrapper.find('.la-page-grid').exists()).toBe(true)
    // …and so is the list.
    expect(wrapper.findComponent({ name: 'RelayDeviceList' }).exists()).toBe(true)

    // And above the runners: which computer is being configured comes before how it is configured.
    const html = wrapper.html()
    const runnersAt = html.indexOf('>Runner<')
    expect(runnersAt).toBeGreaterThan(-1)
    expect(html.indexOf('data-test="relay-devices"')).toBeLessThan(runnersAt)
  })
})


describe('the connect dialog while the app is deciding (RLY-5-33)', () => {
  it('waits for the app instead of asking for a second click', async () => {
    // Both screens show the same number. The person compares once, on the app's window — which is
    // the side that proves the computer is theirs. A second button here checked nothing and made
    // one comparison look like two decisions.
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const RelayConnectDialog = (await import('@/components/RelayConnectDialog.vue')).default

    const store = useRelayPairingStore()
    store.candidate = {
      proposal: { deviceKeyId: 'dk_1', deviceName: '작업용 맥북' },
      confirmCode: '338870',
      deviceFingerprint: 'z67v_Pwd',
      browserFingerprint: 'nOGFLyrZ',
    } as never

    const wrapper = mount(RelayConnectDialog, {
      global: {
        plugins: [i18n],
        stubs: { BaseModal: { template: '<div><slot /><slot name="footer" /></div>' }, LoadingInline: true },
      },
    })
    await wrapper.vm.$nextTick()

    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('같습니다 · 등록')
    // Refusing stays: a mismatch has to be stoppable from whichever screen the user is looking at.
    expect(labels.join(' ')).toContain('취소')
    expect(wrapper.get('[data-test="await-app"]').text()).toContain('허용')
  })
})
