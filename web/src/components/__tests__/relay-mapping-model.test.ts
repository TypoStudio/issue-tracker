// @vitest-environment happy-dom
//
// A project mapping's default model, picked from the runner's models (RLY-5-105).
//
// The field was free text, beside a runner picker whose runner already carries the models its
// editor loaded — so the one place a default model is chosen was the one place that list was not
// offered, and a typo there was only found when a session refused to start.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { ProjectMapping, Runner } from '@/agent/transport/AgentTransport'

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

const runner = (id: string, type: string, models: string[]): Runner =>
  ({ id, kind: 'cli', type, name: id, binary: '', argsTemplate: [], stdinMode: 'arg', models, cwdRequired: true, env: {} }) as Runner

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

async function mountWith(runners: Runner[], mapping: Partial<ProjectMapping>): Promise<VueWrapper> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const LocalAgentSettings = (await import('@/components/LocalAgentSettings.vue')).default

  // Project mappings are behind their own capability; the card is not drawn without it.
  const caps = capabilitiesWith({ projects: 'direct' })
  const target = useAgentTargetStore()
  target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = caps
  target.relayReachable = true
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)
  fake.caps = caps
  fake.runners = runners
  // Rows are listed for the active organization only, and a mapping with no org belongs to none.
  const { useOrgStore } = await import('@/stores/orgStore')
  useOrgStore().activeOrgId = 'org_1'
  fake.projectMappings = [{ prefix: 'DEV', orgId: 'org_1', ...mapping } as ProjectMapping]

  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true } },
  })
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

const offered = (w: VueWrapper) =>
  w.find('[data-test="mapping-model"]').findAll('option').map((o) => o.element.value).filter(Boolean)

describe('a project mapping\'s default model', () => {
  it('offers the models the chosen runner carries', async () => {
    const wrapper = await mountWith(
      [runner('rnr_codex', 'codex', ['gpt-5.6-sol', 'gpt-6-astra']), runner('rnr_agy', 'antigravity', ['gemini-3.8-flash-high'])],
      { defaultRunnerId: 'rnr_codex' },
    )

    expect(offered(wrapper)).toEqual(['gpt-5.6-sol', 'gpt-6-astra'])
  })

  it('follows the runner when it is changed, and drops a model the new runner does not have', async () => {
    const wrapper = await mountWith(
      [runner('rnr_codex', 'codex', ['gpt-5.6-sol']), runner('rnr_agy', 'antigravity', ['gemini-3.8-flash-high'])],
      { defaultRunnerId: 'rnr_codex', defaultModel: 'gpt-5.6-sol' },
    )
    const runnerSelect = wrapper.findAll('select').find((s) => s.findAll('option').some((o) => o.element.value === 'rnr_agy'))!

    await runnerSelect.setValue('rnr_agy')

    expect(offered(wrapper)).toEqual(['gemini-3.8-flash-high'])
    expect((wrapper.find('[data-test="mapping-model"]').element as HTMLSelectElement).value).toBe('')
  })

  it('keeps a saved model the runner no longer lists', async () => {
    // The negative control for the filtering: opening the page must not rewrite a saved mapping.
    const wrapper = await mountWith([runner('rnr_codex', 'codex', ['gpt-6-astra'])], {
      defaultRunnerId: 'rnr_codex',
      defaultModel: 'gpt-5.6-sol',
    })

    expect(offered(wrapper)).toEqual(['gpt-6-astra', 'gpt-5.6-sol'])
    expect((wrapper.find('[data-test="mapping-model"]').element as HTMLSelectElement).value).toBe('gpt-5.6-sol')
  })
})
