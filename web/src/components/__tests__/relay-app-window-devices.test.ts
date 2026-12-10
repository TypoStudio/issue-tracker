// @vitest-environment happy-dom
//
// A window of the desktop app does not offer to disconnect the app itself (IST-96).
//
// Pressing 연결 해제 on the app's own row revoked the device, the app answered the 410 by turning its
// auto-connect for this server off for good (IST-86-4 U3), and from then on every app window showed
// `auto_connect_off` with only a 다시 확인 that could not undo it. The row is marked as this app and
// has no button. Since IST-122 T3 the reason card's own 연결 turns auto-connect back on (the app still
// asks in its own dialog), and the app's connection is ended from the app-window card instead.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport } from '@/agent/transport/fakeTransport'
import type { PairedDevice } from '@/agent/relay/tracker/pairing'
import type { RelayDeviceRow } from '@/stores/agentTargetStore'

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

function row(deviceId: string, deviceName: string): RelayDeviceRow {
  return {
    deviceId,
    deviceName,
    devicePublicKey: {} as RelayDeviceRow['devicePublicKey'],
    protocolVersions: [2],
    loopbackPort: null,
    lastSeenAt: null,
    revokedAt: null,
    browsers: [],
  }
}

function pairedWith(deviceId: string): PairedDevice {
  return { deviceId } as PairedDevice
}

/** The device list over two devices, `dev_app` and `dev_other`. */
async function mountList(opts: { appWindow: boolean }): Promise<VueWrapper> {
  const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const RelayDeviceList = (await import('@/components/RelayDeviceList.vue')).default

  const relay = useRelayPairingStore()
  relay.relay = { enabled: true, protocolVersions: [2], deploymentOrigin: ORIGIN } as never
  vi.spyOn(relay, 'loadManifest').mockResolvedValue(undefined)

  const target = useAgentTargetStore()
  if (opts.appWindow) {
    target.appWindow = 'yes'
    target.pairing = pairedWith('dev_app')
  } else {
    // A browser paired with `dev_app`: the same row, but this is a browser, not the app.
    target.appWindow = 'no'
    relay.paired = pairedWith('dev_app')
  }
  vi.spyOn(target, 'loadDevices').mockImplementation(async () => {
    target.devices = [row('dev_app', 'My Mac'), row('dev_other', 'Office PC')]
  })

  const wrapper = mount(RelayDeviceList, { global: { plugins: [i18n] } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

function rowOf(wrapper: VueWrapper, name: string) {
  const found = wrapper.findAll('tbody tr').find((tr) => tr.text().includes(name))
  if (!found) throw new Error(`no row for ${name}`)
  return found
}

describe('connected computers in an app window', () => {
  it('marks the app own row as this app and offers no disconnect on it', async () => {
    const wrapper = await mountList({ appWindow: true })

    const own = rowOf(wrapper, 'My Mac')
    expect(own.find('[data-test="relay-device-this-app"]').text()).toBe('이 앱')
    expect(own.find('[data-test="relay-device-revoke"]').exists()).toBe(false)
    expect(own.text()).not.toContain('이 컴퓨터')
  })

  it('still offers disconnect on the other devices', async () => {
    const wrapper = await mountList({ appWindow: true })

    const other = rowOf(wrapper, 'Office PC')
    expect(other.find('[data-test="relay-device-revoke"]').exists()).toBe(true)
    expect(other.find('[data-test="relay-device-this-app"]').exists()).toBe(false)
  })

  it('keeps disconnect on every row in a browser, its own computer included', async () => {
    const wrapper = await mountList({ appWindow: false })

    const own = rowOf(wrapper, 'My Mac')
    expect(own.text()).toContain('이 컴퓨터')
    expect(own.find('[data-test="relay-device-this-app"]').exists()).toBe(false)
    expect(own.find('[data-test="relay-device-revoke"]').exists()).toBe(true)
    expect(rowOf(wrapper, 'Office PC').find('[data-test="relay-device-revoke"]').exists()).toBe(true)
  })
})

describe('the auto_connect_off reason card', () => {
  async function mountWithReason(reason: 'auto_connect_off' | 'reauth_required') {
    const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

    const target = useAgentTargetStore()
    target.appWindow = 'yes'
    target.appWindowReason = reason
    vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
    const retried = vi.fn(async () => true)
    target.appWindowRetrier = retried
    const relay = useRelayPairingStore()
    vi.spyOn(relay, 'loadManifest').mockResolvedValue(undefined)

    const wrapper = mount(LocalAgentSettings, {
      global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true } },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    return { wrapper, retried }
  }

  // IST-122 T3: the app has no auto-connect toggle in its settings any more; the person's own
  // 연결 on the page turns it back on, and the app's own dialog is still the one that allows it.
  it('says the page’s connect turns it back on, and that button asks the app again', async () => {
    const { wrapper, retried } = await mountWithReason('auto_connect_off')
    const card = wrapper.find('[data-test="app-window-reason"]')
    expect(card.exists()).toBe(true)
    for (const words of ['연결을 해제', '‘이 컴퓨터 연결’', '확인 창']) {
      expect(card.text(), words).toContain(words)
    }
    const button = wrapper.find('[data-test="app-window-agent"] .la-browser-actions button')
    expect(button.text()).toBe('이 컴퓨터 연결')
    await button.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(retried).toHaveBeenCalledTimes(1)
  })

  it('reads a revocation on the server as 다시 인증 필요, with the same connect', async () => {
    const { wrapper, retried } = await mountWithReason('reauth_required')
    expect(wrapper.find('[data-test="app-window-reason"]').text()).toContain('다시 인증 필요')
    const button = wrapper.find('[data-test="app-window-agent"] .la-browser-actions button')
    expect(button.text()).toBe('이 컴퓨터 연결')
    await button.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(retried).toHaveBeenCalledTimes(1)
  })
})
