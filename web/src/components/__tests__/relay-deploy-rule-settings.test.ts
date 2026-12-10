// @vitest-environment happy-dom
//
// 설정 > 에이전트 > 배포 판정 (IST-115-4): a default row, then one row per project. A project left on
// 기본값 따름 stores nothing of its own.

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
  vi.resetModules()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in a test') }))
})

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
}

async function mountSettings() {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useIssueStore } = await import('@/stores/issueStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const caps = capabilitiesWith({})
  const target = useAgentTargetStore()
  target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = caps
  target.relayReachable = true
  fake.caps = caps
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
  useIssueStore().projects = [
    { id: 'p_fon', prefix: 'FON', name: '폰트' },
    { id: 'p_web', prefix: 'WEB', name: '웹' },
    { id: 'p_crm', prefix: 'CS', name: '고객지원', template: 'crm' },
  ] as never

  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default
  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { RelayConnectDialog: true, AgentTargetPicker: true } },
  })
  await settle(wrapper)
  return wrapper
}

describe('배포 판정 settings', () => {
  it('lists a row per project that can carry agent work', async () => {
    const wrapper = await mountSettings()
    const grid = wrapper.find('[data-test="deploy-grid"]')
    expect(grid.find('[data-test="deploy-by-FON"]').exists()).toBe(true)
    expect(grid.find('[data-test="deploy-by-WEB"]').exists()).toBe(true)
    expect(grid.find('[data-test="deploy-by-CS"]').exists()).toBe(false)
  })

  it('saves a rule per project and nothing for one left on the default', async () => {
    const wrapper = await mountSettings()
    await wrapper.find('[data-test="deploy-branches-default"]').setValue('main')
    await wrapper.find('[data-test="deploy-by-FON"]').setValue('status')
    await wrapper.find('[data-test="deploy-by-WEB"]').setValue('git')
    await wrapper.find('[data-test="deploy-branches-WEB"]').setValue('production, release/*')
    await wrapper.find('[data-test="deploy-rule-save"]').trigger('click')

    expect(JSON.parse(localStorage.getItem('agent-deploy-rule')!)).toEqual({
      default: { by: 'git', releaseBranches: ['main'] },
      projects: {
        p_fon: { by: 'status', releaseBranches: [] },
        p_web: { by: 'git', releaseBranches: ['production', 'release/*'] },
      },
    })

    await wrapper.find('[data-test="deploy-by-WEB"]').setValue('inherit')
    await wrapper.find('[data-test="deploy-rule-save"]').trigger('click')
    expect(JSON.parse(localStorage.getItem('agent-deploy-rule')!).projects).toEqual({
      p_fon: { by: 'status', releaseBranches: [] },
    })
  })
})
