// What a successful pairing points this tab at (RLY-5-37).
//
// Capabilities are read for the *selected* target only, and a selection is not implied by a
// pairing. Without this the runner, mapping and template settings stayed hidden behind
// `canConfigure` right after connecting — on a screen that no longer carries a picker to fix it.
//
// Its own file because `startPairing` has to be replaced at module level: the store imports it
// statically, so a spy attached afterwards never sees the call.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const DEVICE = { deploymentId: 'http://localhost:5173', deviceId: 'dev_1', loopbackPort: 27411 }

vi.mock('@/agent/relay/tracker/pairing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/relay/tracker/pairing')>()),
  startPairing: vi.fn(async () => DEVICE),
  browserLabel: () => 'Chrome · macOS',
  browserPairingDeps: () => ({}),
}))
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))
vi.mock('@/agent/relay/tabs', () => ({
  announceRelayChange: vi.fn(),
  onRelayChange: vi.fn(),
}))

beforeEach(() => setActivePinia(createPinia()))

describe('a successful pairing', () => {
  it('selects the computer it just registered, in this tab', async () => {
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
    const store = useRelayPairingStore()
    const select = vi.spyOn(useAgentTargetStore(), 'select').mockResolvedValue(undefined)
    store.relay = { enabled: true, deploymentOrigin: DEVICE.deploymentId } as never

    await store.connect({ remember: true })

    // `reselect`, because a re-pairing keeps the id and a plain select of the current id is a
    // no-op that leaves the previous registration's transport in place (RLY-5-42).
    expect(select).toHaveBeenCalledWith(relayTargetId(DEVICE), { reselect: true })
  })
})

describe('forgetting the pairing', () => {
  it('re-reads the targets in this tab, which does not hear its own broadcast', async () => {
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
    const store = useRelayPairingStore()
    const refresh = vi.spyOn(useAgentTargetStore(), 'refresh').mockResolvedValue(undefined)
    store.relay = { enabled: true, deploymentOrigin: DEVICE.deploymentId } as never

    store.forget()
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
  })
})
