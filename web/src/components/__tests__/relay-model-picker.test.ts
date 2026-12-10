// @vitest-environment happy-dom
//
// Choosing a runner's models from what it actually offers (RLY-5-73).
//
// The model editor used to be a free-text box: one model id per line, typed from memory. What an
// endpoint serves is knowable — `runners.probe` reads it on the computer the runner is on — and on
// a relay target that is the *only* place it can be read, because the endpoint is `localhost`
// somewhere else. So the list is shown and the choosing is picking from it; typing stays for the
// cases nothing can answer (a proxy that lists nothing, a CLI nobody documents).

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { Candidate, Runner } from '@/agent/transport'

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
const OLLAMA = 'http://localhost:11434/v1'

function httpRunner(models: string[] = []): Runner {
  return { id: 'rnr_http', name: '내 Ollama', kind: 'http', type: 'ollama', baseUrl: OLLAMA, models } as Runner
}
function cliRunner(models: string[] = []): Runner {
  return {
    id: 'rnr_cli', name: 'Claude', kind: 'cli', type: 'claude', binary: 'claude',
    argsTemplate: ['-p'], stdinMode: 'stdin', models, cwdRequired: true, env: {},
  } as Runner
}
function codexRunner(models: string[] = []): Runner {
  return {
    id: 'rnr_codex', name: 'Codex', kind: 'cli', type: 'codex', binary: 'codex',
    argsTemplate: ['exec'], stdinMode: 'arg', models, cwdRequired: true, env: {},
  } as Runner
}
function candidate(models: string[]): Candidate {
  return { kind: 'http', type: 'ollama', displayName: 'Ollama', baseUrl: OLLAMA, models } as Candidate
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  fake.runners = []
  fake.candidates = []
  fake.runnerModels = {}
  // The probe cache is module state, so it outlives a test the way it outlives a dialog — and it
  // remembers *that* it was loaded, which is what makes `ensureProbeCache` a no-op the second time.
  // Resetting the modules is the only honest way back to "this window has never probed".
  vi.resetModules()
  // The direct fetch is the fallback the probe makes unnecessary; a test that wants it stubs it.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in a test') }))
})

/** The settings screen with the model editor already open for `runner`. */
async function openEditor(runner: Runner): Promise<VueWrapper> {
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
  fake.runners = [runner]
  vi.spyOn(target, 'refresh').mockResolvedValue(undefined)

  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { RelayConnectDialog: true, AgentTargetPicker: true } },
  })
  await settle(wrapper)

  const modelBtn = wrapper.findAll('button').find((b) => b.text().startsWith('모델'))
  expect(modelBtn, 'the runner row offers a model button').toBeDefined()
  await modelBtn!.trigger('click')
  await settle(wrapper)
  return wrapper
}

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
}

function rows(wrapper: VueWrapper) {
  return wrapper.findAll('.la-model-row').map((row) => ({
    name: row.find('.la-model-name').text(),
    checked: (row.find('input').element as HTMLInputElement).checked,
    row,
  }))
}

describe('the model editor', () => {
  it('lists what the target says the endpoint offers, with none chosen yet', async () => {
    fake.candidates = [candidate(['qwen3:8b', 'llama3.2:latest'])]
    const wrapper = await openEditor(httpRunner([]))

    // Sorted, so families group together rather than arriving in the endpoint's order.
    expect(rows(wrapper).map((r) => r.name)).toEqual(['llama3.2:latest', 'qwen3:8b'])
    expect(rows(wrapper).every((r) => !r.checked)).toBe(true)
  })

  it('keeps a model the runner already has even when nothing offers it now', async () => {
    // The endpoint dropped it; the runner is still dispatching to it. Hiding it would delete it on
    // the next save without anyone deciding to.
    fake.candidates = [candidate(['qwen3:8b'])]
    const wrapper = await openEditor(httpRunner(['gone:7b']))

    const listed = rows(wrapper)
    expect(listed.map((r) => r.name)).toContain('gone:7b')
    expect(listed.find((r) => r.name === 'gone:7b')!.checked).toBe(true)
    expect(listed.find((r) => r.name === 'qwen3:8b')!.checked).toBe(false)
  })

  it('saves exactly what was ticked', async () => {
    fake.candidates = [candidate(['qwen3:8b', 'llama3.2:latest'])]
    const saved = vi.spyOn(fake, 'updateRunner')
    const wrapper = await openEditor(httpRunner([]))

    await rows(wrapper).find((r) => r.name === 'qwen3:8b')!.row.find('input').trigger('change')
    // Scoped to the dialog: the settings page behind it has save buttons of its own, and the first
    // one in document order is not this one.
    const save = wrapper
      .find('.modal-overlay')
      .findAll('button')
      .find((b) => b.text() === '저장')
    expect(save, 'the dialog offers a save button').toBeDefined()
    await save!.trigger('click')
    await settle(wrapper)

    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved.mock.calls[0]![1].models).toEqual(['qwen3:8b'])
  })

  it('saves every model that was ticked, not just one', async () => {
    fake.candidates = [candidate(['qwen3:8b', 'llama3.2:latest', 'mistral:7b', 'phi4:latest'])]
    const saved = vi.spyOn(fake, 'updateRunner')
    const wrapper = await openEditor(httpRunner([]))

    for (const name of ['qwen3:8b', 'llama3.2:latest', 'mistral:7b']) {
      await rows(wrapper).find((r) => r.name === name)!.row.find('input').trigger('change')
    }
    expect(rows(wrapper).filter((r) => r.checked).map((r) => r.name)).toEqual([
      'llama3.2:latest', 'mistral:7b', 'qwen3:8b',
    ])

    await wrapper.find('.modal-overlay').findAll('button').find((b) => b.text() === '저장')!.trigger('click')
    await settle(wrapper)

    expect(saved.mock.calls[0]![1].models).toEqual(['llama3.2:latest', 'mistral:7b', 'qwen3:8b'])
  })

  it('offers a CLI runner the aliases its own help documents', async () => {
    // No endpoint to ask; `claude --help` calls these "the latest model", so they stay correct.
    const wrapper = await openEditor(cliRunner([]))

    expect(rows(wrapper).map((r) => r.name)).toEqual(['fable', 'haiku', 'opus', 'sonnet'])
  })

  // RLY-5-74. Codex can be asked: `codex app-server` answers `model/list` with the catalogue for
  // the account it is logged in as. The app runs the runner's own binary to ask, because that is
  // the only computer where the question means anything.
  it('asks a CLI runner that can answer for itself', async () => {
    fake.runnerModels = { rnr_codex: ['gpt-5.6-terra', 'gpt-5.6-sol'] }
    const wrapper = await openEditor(codexRunner([]))

    expect(rows(wrapper).map((r) => r.name)).toEqual(['gpt-5.6-sol', 'gpt-5.6-terra'])
    expect(rows(wrapper).every((r) => !r.checked)).toBe(true)
  })

  it('leaves a runner that cannot say to the manual entry', async () => {
    // The negative control: an empty answer is an answer, and it must not be drawn as a list.
    fake.runnerModels = {}
    const wrapper = await openEditor(codexRunner([]))

    expect(wrapper.find('.la-model-list').exists()).toBe(false)
    expect(wrapper.find('.la-model-custom input').exists()).toBe(true)
  })

  it('takes a model nothing offered, already ticked', async () => {
    // The negative control for the list: a proxy that answers no list must still be usable.
    const wrapper = await openEditor(httpRunner([]))
    expect(wrapper.find('.la-model-list').exists()).toBe(false)

    await wrapper.find('.la-model-custom input').setValue('my-proxy/gpt-5')
    await wrapper.find('.la-model-custom button').trigger('click')
    await settle(wrapper)

    const listed = rows(wrapper)
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ name: 'my-proxy/gpt-5', checked: true })
  })

  // The built-in model: the app runs its server, its address is a placeholder that answers nothing,
  // and its models are the ones added in the app. A fetch from this page can only fail there.
  describe('a runner whose server the app runs', () => {
    function builtIn(models: string[]): Runner {
      return { id: 'rnr_local', name: '내장 모델', kind: 'http', type: 'localmodel', baseUrl: 'http://127.0.0.1:9/v1', models } as unknown as Runner
    }

    it('shows every model the app has, read again from the app, and fetches nothing', async () => {
      // The page loaded with one model; a second one was added in the app since.
      const wrapper = await openEditor(builtIn(['gemma-4-26b-a4b']))
      fake.runners = [builtIn(['gemma-4-26b-a4b', 'local-qwen3.8-27b-7d780603'])]
      const fetchSpy = vi.mocked(fetch)

      const reload = wrapper.findAll('button').find((b) => b.text() === '현재 모델 불러오기')!
      await reload.trigger('click')
      await settle(wrapper)

      expect(rows(wrapper).map((r) => r.name)).toEqual(['gemma-4-26b-a4b', 'local-qwen3.8-27b-7d780603'])
      expect(rows(wrapper).every((r) => r.checked)).toBe(true)
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(wrapper.text()).not.toContain('모델 불러오기 실패')
    })

    it('takes the app\'s own answer too, and offers no editing the app would refuse', async () => {
      fake.runnerModels = { rnr_local: ['gemma-4-26b-a4b', 'local-qwen3.8-27b-7d780603'] }
      const wrapper = await openEditor(builtIn([]))

      expect(rows(wrapper).map((r) => r.name)).toEqual(['gemma-4-26b-a4b', 'local-qwen3.8-27b-7d780603'])
      expect(wrapper.find('.la-model-custom').exists()).toBe(false)
      expect(wrapper.find('.modal-overlay').findAll('button').some((b) => b.text() === '저장')).toBe(false)
    })
  })
})
