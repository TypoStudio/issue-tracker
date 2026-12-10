// @vitest-environment happy-dom
//
// 에이전트 설정 > 대화형 세션 > 기본 작업 폴더 (RLY-5-122).
//
// The 찾아보기 button was gated on `nativeReady('folderPick')` — "this window can put up a dialog
// and hand a path to it" — which only the desktop shell can. On a relay target it stayed disabled
// for good, because `settings.put` cannot carry a path (design §5) and there was no other road. The
// app now opens the dialog itself (`settings.pick-default-cwd`) and saves what was chosen, the same
// way a project's checkout is registered.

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
  vi.restoreAllMocks()
  fake.sessionSettings = { idleTimeoutMin: 0, connectMcp: true, defaultCwd: '' }
  fake.pickedDefaultCwd = '/Users/me/work'
})

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
}

/** The settings screen on a relay target that is this computer (`relay-local`). */
async function mountOnThisComputer(): Promise<VueWrapper> {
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
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
  fake.caps = caps
  fake.runners = []
  fake.candidates = []

  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true } },
  })
  await settle(wrapper)
  return wrapper
}

const browse = (w: VueWrapper) => w.find('[data-test="default-cwd-browse"]')
const field = (w: VueWrapper) => browse(w).element.previousElementSibling as HTMLInputElement

describe('the default working folder on a relay target', () => {
  it('can be chosen: the dialog is on this computer and the field shows what was picked', async () => {
    const wrapper = await mountOnThisComputer()
    expect(browse(wrapper).exists()).toBe(true)
    expect(browse(wrapper).attributes('disabled')).toBeUndefined()

    const asked = vi.spyOn(fake, 'pickDefaultCwd')
    await browse(wrapper).trigger('click')
    await settle(wrapper)

    expect(asked).toHaveBeenCalledWith({})
    expect(field(wrapper).value).toBe('/Users/me/work')
  })

  it('can be cleared without a dialog', async () => {
    fake.sessionSettings = { idleTimeoutMin: 0, connectMcp: true, defaultCwd: '/Users/me/old' }
    // happy-dom forwards a click on a button inside a <label> to the label's input, which opens the
    // chooser too; a browser does not (a button is interactive content, so the label stands down).
    // A chooser that would be cancelled keeps that artefact from writing a folder back.
    fake.pickedDefaultCwd = null
    const wrapper = await mountOnThisComputer()
    expect(field(wrapper).value).toBe('/Users/me/old')

    const asked = vi.spyOn(fake, 'pickDefaultCwd')
    const clear = wrapper.find('[data-test="default-cwd-clear"]')
    expect(clear.exists(), 'a clear button beside the field').toBe(true)
    await clear.trigger('click')
    await settle(wrapper)

    expect(asked.mock.calls[0]).toEqual([{ clear: true }])
    expect(field(wrapper).value).toBe('')
  })

  it('treats a closed dialog as a cancel, not an error', async () => {
    fake.sessionSettings = { idleTimeoutMin: 0, connectMcp: true, defaultCwd: '/Users/me/old' }
    fake.pickedDefaultCwd = null
    const wrapper = await mountOnThisComputer()

    await browse(wrapper).trigger('click')
    await settle(wrapper)

    expect(field(wrapper).value).toBe('/Users/me/old')
    expect(wrapper.text()).not.toContain('cancelled')
  })
})
