// @vitest-environment happy-dom
//
// The settings screen against a slow relay app (RLY-5-123).
//
// "릴레이앱에서 응답이 느리면 매핑 목록, 찾아보기 창 열림 등이 한참 있다가 뜬다." Two things went
// wrong while waiting. The lists showed "none registered" — a claim about the target computer that
// nobody had checked yet. And every control stayed live: a second 찾아보기 queued a second dialog
// behind the first, and a second 저장 sent the mapping twice.
//
// Every call here is held open with a deferred promise, which is what a slow app looks like from
// this side, and released by the test.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { ProjectMapping, Runner, SessionSettings } from '@/agent/transport/AgentTransport'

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

/** A promise the test resolves when it decides the app has answered. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.restoreAllMocks()
  fake.sessionSettings = { idleTimeoutMin: 0, connectMcp: true, defaultCwd: '' }
  fake.pickedDefaultCwd = '/Users/me/work'
  fake.projectMappings = []
})

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
}

async function mountSettings(
  opts: { refresh?: Promise<void>; onError?: (error: unknown) => void } = {},
): Promise<VueWrapper> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useOrgStore } = await import('@/stores/orgStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

  useOrgStore().activeOrgId = 'org_1'
  const caps = capabilitiesWith({ projects: 'direct', settings: 'direct', folderPick: 'native' })
  const target = useAgentTargetStore()
  target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = caps
  target.relayReachable = true
  if (opts.refresh) vi.spyOn(target, 'refresh').mockReturnValue(opts.refresh)
  else vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
  fake.caps = caps
  fake.runners = []
  fake.candidates = []

  const wrapper = mount(LocalAgentSettings, {
    global: {
      plugins: [i18n],
      stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true },
      ...(opts.onError ? { config: { errorHandler: opts.onError } } : {}),
    },
  })
  await settle(wrapper)
  return wrapper
}

const MAPPING: ProjectMapping = { prefix: 'DEV', orgId: 'org_1', workspaceId: 'wks_1', hasRoot: true }

describe('a slow relay app', () => {
  it('says the lists are loading instead of saying there are none', async () => {
    const runners = deferred<Runner[]>()
    const mappings = deferred<ProjectMapping[]>()
    vi.spyOn(fake, 'listRunners').mockReturnValue(runners.promise)
    vi.spyOn(fake, 'listProjectMappings').mockReturnValue(mappings.promise)

    const wrapper = await mountSettings()

    expect(wrapper.find('[data-test="runners-loading"]').exists()).toBe(true)
    // The runner card, not the 자동 탐지 panel beside it: that one has its own 탐지 중 state and
    // here it has honestly finished and found nothing.
    const runnerCard = wrapper.findAll('section.la-section')[0]!
    expect(runnerCard.text()).not.toContain('등록된 runner가 없습니다')
    // And the mappings, which are asked for only after the runners answer, do not claim "none"
    // about a list nobody has asked for yet.
    expect(wrapper.find('[data-test="mappings-loading"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('매핑이 없습니다')

    runners.resolve([])
    await settle(wrapper)
    expect(wrapper.find('[data-test="runners-loading"]').exists()).toBe(false)
    // Mappings are asked for after the runners, so they are still on their way.
    expect(wrapper.find('[data-test="mappings-loading"]').exists()).toBe(true)

    mappings.resolve([MAPPING])
    await settle(wrapper)
    expect(wrapper.find('[data-test="mappings-loading"]').exists()).toBe(false)
    expect(wrapper.find('.la-mapping').exists()).toBe(true)
  })

  it('says so while it is still asking the target what it supports', async () => {
    // The first round trip is not a list at all: the screen asks the target for its capabilities
    // and draws the cards from the last answer meanwhile. Those cards said "none" for the whole of
    // it, because the loading flags went up only once the lists themselves were asked for.
    const refresh = deferred<void>()
    fake.projectMappings = [MAPPING]
    const wrapper = await mountSettings({ refresh: refresh.promise })

    expect(wrapper.find('[data-test="mappings-loading"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="runners-loading"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('매핑이 없습니다')

    refresh.resolve()
    await settle(wrapper)
    expect(wrapper.find('[data-test="mappings-loading"]').exists()).toBe(false)
    expect(wrapper.find('.la-mapping').exists()).toBe(true)
  })

  it('does not spin for ever when that question fails, and still reports the failure', async () => {
    // Made before the screen awaits it, so mark it handled here; the screen still sees it fail.
    const failed = Promise.reject(new Error('unreachable'))
    failed.catch(() => undefined)
    const reported: unknown[] = []
    const wrapper = await mountSettings({ refresh: failed, onError: (e) => reported.push(e) })
    await settle(wrapper)

    expect(wrapper.find('[data-test="mappings-loading"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="runners-loading"]').exists()).toBe(false)
    // Taking the spinner down is not the same as swallowing the error.
    expect(reported.map(String)).toEqual(['Error: unreachable'])
  })

  it('asks for one chooser at a time and says which one it is waiting for', async () => {
    fake.projectMappings = [MAPPING]
    const answer = deferred<SessionSettings>()
    const asked = vi.spyOn(fake, 'pickDefaultCwd').mockReturnValue(answer.promise)
    const registered = vi.spyOn(fake, 'registerProjectRoot')
    const wrapper = await mountSettings()

    const cwd = wrapper.find('[data-test="default-cwd-browse"]')
    await cwd.trigger('click')
    await settle(wrapper)
    expect(cwd.attributes('disabled')).toBeDefined()
    expect(cwd.text()).toContain('대상 컴퓨터에서 선택 중')

    // The second click on the same button, and a click on another row's chooser, both wait.
    await cwd.trigger('click')
    const mappingBrowse = wrapper.findAll('button.la-browse')[0]!
    expect(mappingBrowse.attributes('disabled')).toBeDefined()
    await mappingBrowse.trigger('click')
    await settle(wrapper)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(registered).not.toHaveBeenCalled()

    answer.resolve({ ...fake.sessionSettings, defaultCwd: '/Users/me/work' })
    await settle(wrapper)
    expect(cwd.attributes('disabled')).toBeUndefined()
    expect(cwd.text()).not.toContain('대상 컴퓨터에서 선택 중')
    expect(mappingBrowse.attributes('disabled')).toBeUndefined()
  })

  it('sends a mapping once however often 저장 is clicked while it is on its way', async () => {
    fake.projectMappings = [MAPPING]
    const answer = deferred<ProjectMapping>()
    const saved = vi.spyOn(fake, 'setProjectMapping').mockReturnValue(answer.promise)
    const wrapper = await mountSettings()

    const save = wrapper.find('.la-mapping-actions .btn-primary')
    await save.trigger('click')
    await save.trigger('click')
    await settle(wrapper)
    expect(saved).toHaveBeenCalledTimes(1)
    expect(save.attributes('disabled')).toBeDefined()

    answer.resolve(MAPPING)
    await settle(wrapper)
    // The saved row replaces the one that was sent (a new object, so a new element): look again.
    expect(wrapper.find('.la-mapping-actions .btn-primary').attributes('disabled')).toBeUndefined()
  })
})
