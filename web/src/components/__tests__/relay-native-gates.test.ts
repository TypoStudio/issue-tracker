// @vitest-environment happy-dom
//
// The settings screen against a relay target (RLY-2-10).
//
// Design §3's last line: "네이티브 폴더 선택처럼 물리적으로 대상 컴퓨터에서 해야 하는 동작도
// 조용히 실패시키지 않는다". A folder picker is the clearest case — `pickFolder` resolves to
// `null` when the user cancels, so a browser that cannot open one and returns `null` anyway is
// indistinguishable from a cancel. The button therefore has to be either absent or disabled with
// the reason on it, and never a control that swallows the click.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { AgentCapabilities } from '@/agent/transport'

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

async function mountSettings(caps: AgentCapabilities): Promise<VueWrapper> {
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
  // The screen refreshes the target on mount, which would go out over the real loopback client
  // and come back empty. The capabilities under test are the ones set above.
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

  const wrapper = mount(LocalAgentSettings, {
    global: {
      plugins: [i18n],
      stubs: {
        BaseModal: true,
        RelayConnectDialog: true,
        AgentTargetPicker: true,
      },
    },
  })
  // `onMounted` refreshes the target and loads what the target supports.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  // The double is shared by every test in the file, so a spy left on it would carry its calls into
  // the next test and let a `toHaveBeenCalled` pass on someone else's click.
  vi.restoreAllMocks()
})

describe('LocalAgentSettings on a relay target', () => {
  it('never draws a folder picker that would swallow the click', async () => {
    // What must not exist is a browse button that is enabled with nothing behind it. Every one is
    // either disabled with the reason on it, or reaches the target computer's own chooser — never
    // `pickFolder`, which this window cannot answer and would resolve to `null` like a cancel.
    //
    // Since RLY-5-122 the 기본 작업 폴더 row is the second kind on this computer's relay: the app
    // opens the dialog (`settings.pick-default-cwd`) and saves what was chosen.
    const wrapper = await mountSettings(capabilitiesWith({}))
    const picked = vi.spyOn(fake, 'pickFolder')
    const asked = vi.spyOn(fake, 'pickDefaultCwd')

    for (const button of wrapper.findAll('button.la-browse')) {
      if (button.attributes('disabled') !== undefined) {
        expect(button.attributes('title')).toBe('대상 컴퓨터의 앱에서 확인이 필요합니다.')
        continue
      }
      await button.trigger('click')
    }
    expect(picked).not.toHaveBeenCalled()
    expect(asked).toHaveBeenCalled()
    // Still the settings screen, not the pairing screen — runners and templates are reachable.
    expect(wrapper.find('.la-browser').exists()).toBe(false)
  })

  it('lets a mapping ask the target computer for its chooser, but never picks a path here', async () => {
    // RLY-5-53. `folderPick: 'native'` says the dialog belongs to the target computer — not that a
    // browser may not ask for it. The target here *is* this machine, so the mapping's 찾아보기 is
    // live and goes out as `workspace.register-root`, which carries no path.
    // A row to look at: the mapping card draws one browse button per mapping, and lists only the
    // active organization's (`isActiveOrg` is strict about it).
    const { useOrgStore } = await import('@/stores/orgStore')
    useOrgStore().activeOrgId = 'org_1'
    fake.projectMappings = [{ prefix: 'DEV', orgId: 'org_1', workspaceId: 'wks_1', hasRoot: false }]
    const wrapper = await mountSettings(
      capabilitiesWith({ projects: 'direct', folderPick: 'native' }),
    )

    const mappingBrowse = wrapper.findAll('button.la-browse')[0]!
    expect(mappingBrowse.attributes('disabled')).toBeUndefined()

    const registered = vi.spyOn(fake, 'registerProjectRoot')
    const picked = vi.spyOn(fake, 'pickFolder')
    await mappingBrowse.trigger('click')
    expect(registered).toHaveBeenCalled()
    // Never the local picker: this window owns no disk.
    expect(picked).not.toHaveBeenCalled()
  })

  it('will not send a registration for a row with no project chosen', async () => {
    // RLY-5-54. It did, and the app answered in its own words — `prefix는 필수입니다`, wrapped in an
    // error class name, at the top of the page. Nothing should have left the browser: without a
    // project there is nothing to register the folder to.
    const { useOrgStore } = await import('@/stores/orgStore')
    useOrgStore().activeOrgId = 'org_1'
    fake.projectMappings = [{ prefix: '', orgId: 'org_1', hasRoot: false }]
    const wrapper = await mountSettings(
      capabilitiesWith({ projects: 'direct', folderPick: 'native' }),
    )

    const browse = wrapper.findAll('button.la-browse')[0]!
    expect(browse.attributes('disabled')).toBeDefined()
    expect(browse.attributes('title')).toBe('프로젝트를 먼저 고르세요.')

    const registered = vi.spyOn(fake, 'registerProjectRoot')
    // The field is the other way in — clicking it must refuse for the same reason.
    await wrapper.findAll('input.la-input-grow')[0]!.trigger('click')
    expect(registered).not.toHaveBeenCalled()
  })

  it('reports a failed registration on the row, not at the top of the page', async () => {
    // A folder that could not be registered is about one mapping. A banner at the top of a long
    // settings page is far from the control and reads as a failure of the whole screen.
    const { useOrgStore } = await import('@/stores/orgStore')
    useOrgStore().activeOrgId = 'org_1'
    fake.projectMappings = [{ prefix: 'DEV', orgId: 'org_1', workspaceId: 'wks_1', hasRoot: false }]
    vi.spyOn(fake, 'registerProjectRoot').mockRejectedValue(new Error('nope'))
    const wrapper = await mountSettings(
      capabilitiesWith({ projects: 'direct', folderPick: 'native' }),
    )

    await wrapper.findAll('button.la-browse')[0]!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    const row = wrapper.find('.la-mapping-error')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('폴더를 등록하지 못했습니다')
    expect(wrapper.find('.la-err').exists()).toBe(false)
  })

  it('treats closing the chooser as a cancel, not a failure', async () => {
    // The app answers `native_confirm_required` for both "cancelled" and "no dialog could be
    // shown" — it cannot tell them apart. On this computer a dialog can be shown, so it is a
    // cancel, and a cancel has nothing to report.
    const { useOrgStore } = await import('@/stores/orgStore')
    useOrgStore().activeOrgId = 'org_1'
    fake.projectMappings = [{ prefix: 'DEV', orgId: 'org_1', workspaceId: 'wks_1', hasRoot: false }]
    const { RelayCommandRejectedError } = await import('@/agent/relay/transportShared')
    vi.spyOn(fake, 'registerProjectRoot').mockRejectedValue(
      new RelayCommandRejectedError('native_confirm_required', '대상 컴퓨터에서', false),
    )
    const wrapper = await mountSettings(
      capabilitiesWith({ projects: 'direct', folderPick: 'native' }),
    )

    await wrapper.findAll('button.la-browse')[0]!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.la-mapping-error').exists()).toBe(false)
    expect(wrapper.find('.la-err').exists()).toBe(false)
  })

  it('lets the default working folder ask the target computer for its chooser too', async () => {
    // RLY-5-122. This row used to stay shut because `settings.put` has no `defaultCwd` field and no
    // other command carried one. `settings.pick-default-cwd` is that road now — no path argument,
    // the dialog on the target computer — so the rule is the mapping's: live on this computer's
    // relay, and never the local picker.
    const wrapper = await mountSettings(
      capabilitiesWith({ projects: 'direct', settings: 'direct', folderPick: 'native' }),
    )

    const cwdBrowse = wrapper.find('[data-test="default-cwd-browse"]')
    expect(cwdBrowse.attributes('disabled')).toBeUndefined()

    const asked = vi.spyOn(fake, 'pickDefaultCwd')
    const picked = vi.spyOn(fake, 'pickFolder')
    await cwdBrowse.trigger('click')
    expect(asked).toHaveBeenCalled()
    expect(picked).not.toHaveBeenCalled()
  })

  it('keeps the default working folder shut where the target cannot put up a chooser', async () => {
    // The other half of the rule: with no dialog on the target at all there is nothing to ask for,
    // so the button is disabled with the reason rather than enabled with nothing behind it.
    const wrapper = await mountSettings(
      capabilitiesWith({ settings: 'direct', folderPick: 'unsupported' }),
    )

    const cwdBrowse = wrapper.find('[data-test="default-cwd-browse"]')
    expect(cwdBrowse.attributes('disabled')).toBeDefined()
    expect(cwdBrowse.attributes('title')).toBe('대상 컴퓨터의 앱에서 확인이 필요합니다.')
  })

  it('lets a runner be registered and says where the confirmation will appear', async () => {
    const wrapper = await mountSettings(capabilitiesWith({}))

    // Before RLY-3-1 this button was disabled: there were no `runners.add`/`update` commands, so
    // registering one could only happen in the app's own settings window. There are now, and the
    // native confirmation happens *inside* the call — on the target computer, for the definitions
    // that need one. So the form works, and the screen says in advance where the question will
    // appear rather than letting a dialog the user cannot see swallow the request.
    const add = wrapper.findAll('button').find((b) => b.text() === '+ 수동 추가')
    expect(add).toBeDefined()
    expect(add!.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('사용자 지정 실행 명령·환경변수는 대상 컴퓨터에서 확인합니다.')
  })

  it('draws no runner controls at all where the target has no runner commands', async () => {
    // `unsupported` is a different fact from `native`, and the screen has to tell them apart: the
    // form is gone rather than disabled-with-a-note, because there is nowhere for it to go.
    const wrapper = await mountSettings(
      capabilitiesWith({ runners: 'unsupported', runnerDiscovery: 'unsupported' }),
    )

    expect(wrapper.findAll('button').find((b) => b.text() === '+ 수동 추가')).toBeUndefined()
    expect(wrapper.text()).not.toContain('사용자 지정 실행 명령·환경변수는 대상 컴퓨터에서 확인합니다.')
  })

  it('shows 설정됨 for a stored credential and never the credential', async () => {
    // The relay answers `hasApiKey` and nothing else about the secret (README §3.2). The row has
    // to be able to say "set" from that alone — a screen that inferred it from `apiKey` would show
    // an empty field for every runner on a relay target.
    fake.runners = [
      {
        kind: 'http',
        id: 'rnr_a',
        type: 'openai-compat',
        name: '사내 프록시',
        baseUrl: '',
        models: ['gpt-5'],
        hasApiKey: true,
      },
    ]
    const wrapper = await mountSettings(capabilitiesWith({}))

    expect(wrapper.text()).toContain('API 키 설정됨')
    expect(wrapper.text()).not.toContain('sk-')
  })
})
