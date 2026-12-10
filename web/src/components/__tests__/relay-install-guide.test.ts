// @vitest-environment happy-dom
//
// The install guide in 자동 탐지 (IST-92). The link to it is in every state, because more agents
// can be installed next to the ones found. The "none found" sentence is only for a scan that really
// finished with nothing: before a scan, while scanning, after a failure, or with a broken connection,
// saying "nothing is installed" would be a claim nobody checked.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub, mount, type VueWrapper } from '@vue/test-utils'
import { createRequire } from 'node:module'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { Candidate, Runner } from '@/agent/transport/AgentTransport'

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
const GUIDE = '[data-test="install-guide"]'
const LINK = '[data-test="install-guide-link"]'

/** The docs search link, at the foot of the panel. */
function expectLink(wrapper: VueWrapper) {
  const side = wrapper.find('.la-page-side')
  const link = side.find(LINK)
  expect(link.exists()).toBe(true)
  expect(link.findComponent(RouterLinkStub).props('to')).toEqual({ path: '/docs', query: { q: 'OpenAI Codex CLI' } })
  // Last in the panel, so it does not move when the states above it change.
  expect(side.element.lastElementChild?.contains(link.element)).toBe(true)
}

const foundCli = (type: string): Candidate =>
  ({ kind: 'cli', type, displayName: type, binaryPath: '', versionOutput: '1.0.0' }) as Candidate
const registeredCli = (type: string): Runner =>
  ({ id: `rnr_${type}`, kind: 'cli', type, name: type, binary: '', argsTemplate: ['-p'], stdinMode: 'stdin', models: [], cwdRequired: true, env: {} }) as Runner

const flush = async (wrapper: VueWrapper) => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
}

beforeEach(async () => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.restoreAllMocks()
  fake.candidates = []
  fake.runners = []
  // The cache is module-level and outlives each mount.
  const cache = (await import('@/utils/localAgent')).probeCache()
  cache.items.value = []
  cache.loaded.value = false
  cache.loading.value = false
  cache.failed.value = false
})

async function mountPage(opts: { appState?: 'running' | 'forgotten' } = {}): Promise<VueWrapper> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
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
  const relay = useRelayPairingStore()
  relay.appState = opts.appState ?? 'running'
  vi.spyOn(relay, 'checkApp').mockResolvedValue(relay.appState)
  fake.caps = caps

  return mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true, RouterLink: RouterLinkStub } },
  })
}

describe('the install guide in 자동 탐지', () => {
  it('says none were found when a scan finished with nothing, in place of the empty text', async () => {
    const wrapper = await mountPage()
    await flush(wrapper)

    expect(wrapper.find(GUIDE).text()).toContain('이 컴퓨터에서 AI 에이전트를 찾지 못했습니다')
    expect(wrapper.find('.la-page-side').text()).not.toContain('등록된 runner가 없습니다')
  })

  it('points at a docs search for a fixed term', async () => {
    const wrapper = await mountPage()
    await flush(wrapper)

    expectLink(wrapper)
    // The sentence does not carry a second copy of it.
    expect(wrapper.find(GUIDE).find(LINK).exists()).toBe(false)
  })

  it('searches for words the seeded guide page really contains', async () => {
    const wrapper = await mountPage()
    await flush(wrapper)
    const { q } = wrapper.find(LINK).findComponent(RouterLinkStub).props('to').query
    const { GUIDE_DOCS, GUIDE_DOCS_EN, AGENT_INSTALL_SHIPPED } = createRequire(import.meta.url)('../../../../api/src/services/seedGuideDocs.js')

    // Docs search matches the title and body only, so a tag or summary would not find it. An org
    // has the Korean pages or the English ones, and the page cannot tell which.
    for (const pages of [GUIDE_DOCS, GUIDE_DOCS_EN]) {
      const hits = pages.filter((d: { title: string; body: string }) => `${d.title} ${d.body}`.includes(q))
      expect(hits.map((d: { key: string }) => d.key)).toEqual(['agent'])
    }
    // Copies of an older version that were edited are never refreshed, so they have to match too.
    for (const shipped of AGENT_INSTALL_SHIPPED) expect(shipped).toContain(q)
  })

  it('keeps only the link before the first scan has run', async () => {
    // The page reads the runner list before it scans, so this holds the scan back.
    vi.spyOn(fake, 'listRunners').mockReturnValue(new Promise(() => {}))
    const wrapper = await mountPage()
    await flush(wrapper)

    const { probeCache } = await import('@/utils/localAgent')
    expect(probeCache().loaded.value).toBe(false)
    expect(probeCache().loading.value).toBe(false)
    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expectLink(wrapper)
  })

  it('keeps only the link while a scan is running', async () => {
    vi.spyOn(fake, 'probeRunners').mockReturnValue(new Promise(() => {}))
    const wrapper = await mountPage()
    await flush(wrapper)

    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expect(wrapper.find('.la-page-side').text()).toContain('탐지 중')
    expectLink(wrapper)
  })

  it('keeps only the link while a rescan of an empty result is running', async () => {
    const wrapper = await mountPage()
    await flush(wrapper)
    expect(wrapper.find(GUIDE).exists()).toBe(true)

    vi.spyOn(fake, 'probeRunners').mockReturnValue(new Promise(() => {}))
    await wrapper.find('.la-refresh').trigger('click')
    await flush(wrapper)

    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expectLink(wrapper)
  })

  it('keeps only the link when the probe failed, and the failure is still shown', async () => {
    vi.spyOn(fake, 'probeRunners').mockRejectedValue(new Error('boom'))
    const wrapper = await mountPage()
    await flush(wrapper)

    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expect(wrapper.find('.la-err').exists()).toBe(true)
    expectLink(wrapper)
  })

  it('drops the sentence when a later scan fails, though an earlier one came back empty', async () => {
    const wrapper = await mountPage()
    await flush(wrapper)
    expect(wrapper.find(GUIDE).exists()).toBe(true)

    vi.spyOn(fake, 'probeRunners').mockRejectedValue(new Error('boom'))
    await wrapper.find('.la-refresh').trigger('click')
    await flush(wrapper)

    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expect(wrapper.find('.la-err').exists()).toBe(true)
    expectLink(wrapper)
  })

  it('keeps only the link when the browser has to connect again', async () => {
    const wrapper = await mountPage({ appState: 'forgotten' })
    await flush(wrapper)

    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expectLink(wrapper)
  })

  it('keeps the link when there are candidates to register', async () => {
    fake.candidates = [foundCli('claude')]
    const wrapper = await mountPage()
    await flush(wrapper)

    expect(wrapper.findAll('.la-candidate')).toHaveLength(1)
    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expectLink(wrapper)
  })

  it('keeps only the link when everything found is already registered', async () => {
    fake.candidates = [foundCli('claude')]
    fake.runners = [registeredCli('claude')]
    const wrapper = await mountPage()
    await flush(wrapper)

    expect(wrapper.find(GUIDE).exists()).toBe(false)
    expect(wrapper.find('.la-page-side').text()).toContain('모두 등록되어 있습니다')
    expectLink(wrapper)
  })
})
