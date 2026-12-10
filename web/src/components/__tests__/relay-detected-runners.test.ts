// @vitest-environment happy-dom
//
// What 자동 탐지 offers to register (RLY-5-99, RLY-5-101).
//
// Registering the same command twice used to write a second, byte-identical row — the user's own
// catalogue held two "Claude Code" and two "OpenAI Codex CLI" entries, which every runner picker
// then showed side by side with nothing to tell them apart. The app now answers an add of an
// identical command with the registration that already exists, and this side stops inviting it.
//
// The shapes here are the relay's, not the desktop shell's: over the relay **no path travels**
// (design §5), so a candidate's `binaryPath` and a runner's `binary` are both `''`. The first
// version of this file gave both sides full paths, which is why it stayed green while the real
// screen — one runner registered, `'' === ''` — claimed everything was registered.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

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

/** A registered CLI runner as the relay reports it — `binary` is `''` there. */
const registeredCli = (type: Runner extends { type: infer T } ? T : never, binary = ''): Runner =>
  ({
    id: `rnr_${type}`,
    kind: 'cli',
    type,
    name: type,
    binary,
    argsTemplate: ['-p'],
    stdinMode: 'stdin',
    models: [],
    cwdRequired: true,
    env: {},
  }) as Runner

/** A discovered CLI as the relay reports it — no `binaryPath`. */
const foundCli = (type: string, binaryPath = ''): Candidate =>
  ({ kind: 'cli', type, displayName: type, binaryPath, versionOutput: '1.0.0' }) as Candidate

const found: Candidate = foundCli('claude')

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  answers = [found]
})

/** The settings screen with `registered` in the catalogue and `found` on the probe. */
let answers: Candidate[] = [found]

/**
 * `stale: true` leaves whatever the module-level probe cache holds from an earlier test, which is
 * the state the last describe block is about. Every other test starts from its own `answers`.
 */
async function mountWith(registered: Runner[], opts: { stale?: boolean } = {}): Promise<VueWrapper> {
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
  fake.runners = registered
  fake.candidates = answers
  if (!opts.stale) await (await import('@/utils/localAgent')).refreshProbeCache()

  const wrapper = mount(LocalAgentSettings, {
    global: { plugins: [i18n], stubs: { BaseModal: true, RelayConnectDialog: true, AgentTargetPicker: true, RelayDeviceList: true } },
  })
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('the auto-detect panel', () => {
  it('does not offer to register a runner that is already registered', async () => {
    const wrapper = await mountWith([registeredCli('claude')])

    expect(wrapper.findAll('.la-candidate')).toHaveLength(0)
    // And says why the panel is empty, because a blank panel after a scan reads as
    // "nothing is installed on this computer".
    expect(wrapper.text()).toContain('모두 등록되어 있습니다')
  })

  // RLY-5-101 — the user's screen. Five found, one registered, and the panel said all five were.
  it('offers everything that is not the one registered runner', async () => {
    answers = ['claude', 'codex', 'gemini', 'antigravity', 'aider'].map((t) => foundCli(t))

    const wrapper = await mountWith([registeredCli('antigravity')])

    const offered = wrapper.findAll('.la-candidate').map((row) => row.find('.la-cand-type').text())
    expect(offered).toEqual(['claude', 'codex', 'gemini', 'aider'])
    expect(wrapper.text()).not.toContain('모두 등록되어 있습니다')
  })

  it('treats a bare name in the catalogue as the same install', async () => {
    // The desktop shell, where paths do travel: the manual dialog wrote `claude` and discovery
    // found it on PATH.
    answers = [foundCli('claude', '/usr/local/bin/claude')]
    const wrapper = await mountWith([registeredCli('claude', 'claude')])

    expect(wrapper.findAll('.la-candidate')).toHaveLength(0)
  })

  it('still offers a second install of the same CLI when the paths say so', async () => {
    // The negative control: the panel is filtered, not switched off. With paths on both sides, a
    // different path is a different runner.
    answers = [foundCli('claude', '/usr/local/bin/claude')]
    const wrapper = await mountWith([registeredCli('claude', '/opt/homebrew/bin/claude')])

    expect(wrapper.findAll('.la-candidate')).toHaveLength(1)
    expect(wrapper.text()).toContain('/usr/local/bin/claude')
  })
})

// RLY-5-101. The probe cache is module-level: it outlives the screen, so by the time this panel is
// opened again it can be older than the runner catalogue. Once the list is filtered by what is
// registered, that staleness stops looking like a stale row and starts looking like
// "모두 등록되어 있습니다" — a claim about this computer that nothing checked. The user deleted every
// runner but one and got exactly that.
describe('a cache older than the catalogue', () => {
  it('looks again before saying there is nothing left to register', async () => {
    const { refreshProbeCache } = await import('@/utils/localAgent')
    // What the cache was left holding: only the runner that is registered.
    answers = [found]
    fake.candidates = answers
    await refreshProbeCache()

    // What the machine actually has now.
    answers = [found, foundCli('codex')]

    const wrapper = await mountWith([registeredCli('claude')], { stale: true })
    await new Promise((r) => setTimeout(r, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('.la-candidate')).toHaveLength(1)
    expect(wrapper.text()).toContain('codex')
    expect(wrapper.text()).not.toContain('모두 등록되어 있습니다')
  })
})
