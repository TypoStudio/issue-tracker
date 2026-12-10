// @vitest-environment happy-dom
//
// An app that says it has forgotten this browser disconnects it (RLY-5-91).
//
// `GET /v1/health` answers `knowsYou` — whether the app holds a registration for the origin that
// asked (RLY-5-52). `false` is the app's own word, not an inference, and it is the answer after
// every browser has been revoked in the app's settings. The record saying "connected" used to be
// thrown away only in `agentTargetStore`'s catch, which needs another call to fail first: a tab
// that was just sitting there went on showing a connection that no longer existed.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const ORIGIN = 'http://localhost:3000'
const PAIRED = { deploymentId: ORIGIN, deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 }

/** The loopback's answer to the one probe `checkApp` makes. */
function health(knowsYou: boolean) {
  return vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, knowsYou }),
  })) as unknown as typeof fetch
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

async function pairedStore() {
  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
  const store = useRelayPairingStore()
  store.paired = PAIRED as never
  store.connected = true
  return store
}

describe('the app being asked whether it knows this browser', () => {
  it('drops the registration when the answer is no', async () => {
    vi.stubGlobal('fetch', health(false))
    const store = await pairedStore()

    expect(await store.checkApp()).toBe('forgotten')

    expect(store.paired, 'a record claiming a connection that is gone').toBeNull()
    expect(store.connected).toBe(false)
    // Said on the card rather than vanishing without explanation.
    expect(store.staleCleared).toBe(true)
  })

  it('keeps it when the answer is yes', async () => {
    // The negative control, and the case that matters most: an app restarting answers `knowsYou`
    // as soon as its port is back, and throwing the pairing away there is the bug RLY-5-52 fixed.
    vi.stubGlobal('fetch', health(true))
    const store = await pairedStore()

    expect(await store.checkApp()).toBe('running')

    expect(store.paired).not.toBeNull()
    expect(store.staleCleared).toBe(false)
  })

  it('keeps it when nobody answers at all', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('connection refused') }) as unknown as typeof fetch)
    const store = await pairedStore()

    expect(await store.checkApp()).toBe('stopped')

    // An app that is not running has said nothing about this browser; a registration is not
    // discarded on silence.
    expect(store.paired).not.toBeNull()
  })
})
