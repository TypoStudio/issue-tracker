// @vitest-environment happy-dom
//
// "이 컴퓨터 연결" after the comparison is over (IST-94).
//
// The dialog kept the six-digit code and both fingerprints on screen after the browser had
// connected, with one green line at the bottom — which read as a step still waiting for the user.
// Once connected the body is the connected state; if the connection goes afterwards, that is what
// the dialog says, not the code of a comparison that already finished.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const CODE = '559530'
const PAIRED = {
  deploymentId: 'http://localhost:3000',
  deviceId: 'dev_oZrdaaebZsEBAoi3CuBIbA',
  loopbackPort: 58376,
  devicePublicJwk: {},
  browserKeyId: 'bk_1',
  pairingId: 'pair_1',
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

/** The dialog in the middle of a comparison: code, fingerprints and the app's proposal on screen. */
async function mountComparing() {
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
  const RelayConnectDialog = (await import('@/components/RelayConnectDialog.vue')).default
  const store = useRelayPairingStore()
  store.running = true
  store.step = 'awaiting-confirm'
  store.confirmCode = CODE
  store.browserFingerprint = 'RcVlaygm'
  store.deviceFingerprint = 'a87etnJ2'
  const wrapper = mount(RelayConnectDialog, {
    global: {
      plugins: [i18n],
      stubs: {
        BaseModal: { template: '<div><slot /><footer><slot name="footer" :close="() => {}" /></footer></div>' },
        LoadingInline: true,
      },
    },
  })
  store.candidate = {
    proposal: { deviceName: 'Studio Mac', deviceKeyId: 'dk_1' },
    confirmCode: CODE,
    browserFingerprint: 'RcVlaygm',
    deviceFingerprint: 'a87etnJ2',
  } as never
  await wrapper.vm.$nextTick()
  return { wrapper, store }
}

/** What `connect()` leaves behind on success: the code is still in the store, the run is over. */
async function connectIn(store: Awaited<ReturnType<typeof mountComparing>>['store'], wrapper: VueWrapper) {
  store.candidate = null
  store.step = null
  store.running = false
  store.paired = PAIRED as never
  store.connected = true
  await wrapper.vm.$nextTick()
}

function buttons(wrapper: VueWrapper): string[] {
  return wrapper.findAll('footer button').map((b) => b.text())
}

describe('the connect dialog once connected', () => {
  it('shows the code while the comparison is running', async () => {
    const { wrapper } = await mountComparing()

    expect(wrapper.find('[data-test="relay-code"]').text()).toContain(CODE)
    expect(wrapper.find('[data-test="relay-connected"]').exists()).toBe(false)
  })

  it('replaces the code and fingerprints with the connected state', async () => {
    const { wrapper, store } = await mountComparing()
    await connectIn(store, wrapper)

    const text = wrapper.text()
    expect(wrapper.find('[data-test="relay-connected"]').text()).toContain('연결되었습니다')
    expect(text).not.toContain(CODE)
    expect(text).not.toContain('RcVlaygm')
    expect(text).not.toContain('a87etnJ2')
    expect(text).not.toContain('앱 화면의 코드와 같은지 확인하세요')
    // The computer by the name the app proposed, and how it is connected, in words.
    expect(text).toContain('Studio Mac')
    expect(text).toContain('직접 연결')
    // Nothing left to start: the bottom bar is just 닫기.
    expect(buttons(wrapper)).toEqual(['닫기'])
  })

  it('shows a failure that comes after the connection, not the stale success', async () => {
    const { wrapper, store } = await mountComparing()
    await connectIn(store, wrapper)

    const { PairingFailure } = await import('@/agent/relay/tracker/pairing')
    store.connected = false
    store.failure = new PairingFailure('SESSION_REFUSED', 'the app refused the session') as never
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="relay-connected"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="relay-failure"]').text()).toContain('앱이 연결을 거부했습니다')
    expect(buttons(wrapper)).toContain('다시 시도')
  })

  it('says the connection was lost when it drops, instead of falling back to the old code', async () => {
    const { wrapper, store } = await mountComparing()
    await connectIn(store, wrapper)

    store.dropStalePairing(PAIRED.deploymentId)
    await wrapper.vm.$nextTick()

    const text = wrapper.text()
    expect(wrapper.find('[data-test="relay-connected"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="relay-lost"]').text()).toContain('연결이 끊어졌습니다')
    expect(text).not.toContain(CODE)
    expect(buttons(wrapper)).toContain('다시 시도')
  })
})
