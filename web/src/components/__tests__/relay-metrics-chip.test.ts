// @vitest-environment happy-dom
//
// The status chip's 진단 tooltip (RLY-5-6).
//
// Design §9 asks for four measurements before the flag goes on anywhere. Three of them are useless
// if the only place they exist is a log file on the machine that is *not* answering, so they end up
// on the chip that already says whether the target is reachable — as a `title`, because the chip is
// in a header row and a number that changes every thirty seconds must not move the layout.
//
// Two properties are worth a test and they are the two that could be quietly wrong:
//   - the numbers rendered are the store's, and the *wording* follows `source` — over the relay
//     `firstEventP95Ms` is the age of the oldest undelivered command, not the app's own latency,
//     and one sentence for both would be false on one of them;
//   - `null` renders as `—` rather than as `0`, because an idle machine has not been measured and a
//     tooltip claiming a 0 ms p95 is worse than one claiming nothing.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const ORIGIN = 'http://localhost:3000'

async function mountChip(
  metrics: unknown,
  { live = true }: { live?: boolean } = {},
) {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const AgentTargetStatusChip = (await import('@/components/AgentTargetStatusChip.vue')).default

  const store = useAgentTargetStore()
  store.pairing = {
    deploymentId: ORIGIN,
    deviceId: 'dev_test',
    pairingId: 'pair_test',
    loopbackPort: 27411,
  } as never
  store.selectedId = relayTargetId({ deploymentId: ORIGIN })
  store.relayReachable = true
  // The refresh is stubbed rather than let run: what is under test is the rendering, and a real
  // one would try to reach a loopback port that is not there.
  const refresh = vi.spyOn(store, 'refreshMetrics').mockImplementation(async () => {
    store.metrics = metrics as never
  })
  store.metrics = metrics as never

  const wrapper = mount(AgentTargetStatusChip, {
    props: { live },
    global: { plugins: [i18n] },
  })
  await wrapper.vm.$nextTick()
  return { wrapper, store, refresh }
}

describe('AgentTargetStatusChip 진단', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
  })

  it('shows the app-measured numbers for a loopback target', async () => {
    const { wrapper } = await mountChip({
      source: 'app',
      firstEventP95Ms: 180,
      pollsPerMinute: 4,
      pending: 2,
    })
    const title = wrapper.find('.atsc').attributes('title') ?? ''
    expect(title).toContain('p95 첫 응답 180 ms')
    expect(title).toContain('폴링 4/분')
    expect(title).toContain('대기 2')
  })

  it('says wait rather than first response when the numbers came from the server', async () => {
    const { wrapper } = await mountChip({
      source: 'server',
      firstEventP95Ms: 4200,
      pollsPerMinute: 12,
      pending: 7,
    })
    const title = wrapper.find('.atsc').attributes('title') ?? ''
    expect(title).toContain('p95 대기 4200 ms')
    expect(title).toContain('요청 12/분')
    expect(title).not.toContain('첫 응답')
  })

  it('renders an unmeasured latency as — and not as 0', async () => {
    const { wrapper } = await mountChip({
      source: 'app',
      firstEventP95Ms: null,
      pollsPerMinute: 0,
      pending: 0,
    })
    const title = wrapper.find('.atsc').attributes('title') ?? ''
    expect(title).toContain('p95 첫 응답 — ms')
    expect(title).not.toContain('p95 첫 응답 0 ms')
  })

  it('falls back to the plain label when there is nothing measured', async () => {
    const { wrapper } = await mountChip(null)
    expect(wrapper.find('.atsc').attributes('title')).toBe('실행 대상')
  })

  it('asks for numbers when the dialog is open and not when it is closed', async () => {
    const open = await mountChip(
      { source: 'app', firstEventP95Ms: 1, pollsPerMinute: 1, pending: 0 },
      { live: true },
    )
    expect(open.refresh).toHaveBeenCalled()

    setActivePinia(createPinia())
    const closed = await mountChip(
      { source: 'app', firstEventP95Ms: 1, pollsPerMinute: 1, pending: 0 },
      { live: false },
    )
    expect(closed.refresh).not.toHaveBeenCalled()
  })
})
