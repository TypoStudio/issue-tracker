// Where the status chip's 진단 numbers come from (RLY-5-6).
//
// The two roads answer from different ends and that is the whole subject of this file. Over the
// loopback the app itself is asked (`metrics.get`) and what comes back is the app's own latency and
// poll rate. Over the relay that answer is unreachable — a control command's result rides on the
// device's ack and no browser route serves one — so the store reads `GET /api/agent/relay/usage`
// and reports what the *server* can see: the queue the app has not drained. `source` is what keeps
// the two from being shown as if they were the same measurement.
//
// The loopback case goes through a real sealed command against `DeviceDouble` rather than a stubbed
// method: `metrics.get` is a new command, and a test that faked the transport would not notice if
// the command never reached the wire.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { RelayClient } from '@/agent/relay/client'
import { DeviceDouble } from '@/agent/relay/deviceDouble'
import { CONTROL_CONVERSATION_ID } from '@/agent/relay/protocol'
import { PAIRING_STORAGE_PREFIX, type PairedDevice } from '@/agent/relay/tracker/pairing'
import { clearPathScopes } from '@/agent/relay/transportShared'
import { FIXTURE_DEPLOYMENT, FIXTURE_DEVICE_ID, RemoteDouble } from '@/agent/relay/tracker/remoteDouble'
import { RemoteRelayClient } from '@/agent/relay/tracker/remoteClient'
import {
  remoteTargetId,
  relayTargetId,
  useAgentTargetStore,
  type RelayDeviceRow,
} from '@/stores/agentTargetStore'
import type { PublicJwk } from '@/agent/relay/crypto/keys'

/** The two browser globals the target store reads. */
function stubBrowser(origin: string): void {
  const store = new Map<string, string>()
  ;(globalThis as Record<string, unknown>)['localStorage'] = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  ;(globalThis as Record<string, unknown>)['window'] = { location: { origin } }
}

function savePairing(paired: PairedDevice): void {
  localStorage.setItem(PAIRING_STORAGE_PREFIX + paired.deploymentId, JSON.stringify(paired))
}

function deviceRow(overrides: Partial<RelayDeviceRow> = {}): RelayDeviceRow {
  return {
    deviceId: FIXTURE_DEVICE_ID,
    deviceName: '업무용 Mac',
    devicePublicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
    protocolVersions: [2],
    loopbackPort: 8765,
    lastSeenAt: null,
    revokedAt: null,
    browsers: [],
    ...overrides,
  }
}

/** Answers `metrics.get` the way the app does, and records what it was asked. */
function metricsStub(
  device: DeviceDouble,
  snapshot: Record<string, unknown>,
): Record<string, unknown>[] {
  const sent: Record<string, unknown>[] = []
  device.stub('POST /v1/conversations/-/commands', async (request) => {
    const inner = (await device.openCommand(request.body as never)) as unknown as Record<
      string,
      unknown
    >
    sent.push(inner)
    return {
      body: await device.sealEvent(CONTROL_CONVERSATION_ID, {
        type: 'command.completed',
        conversationId: CONTROL_CONVERSATION_ID,
        generation: 0,
        seq: 0,
        emittedAtMs: 1789000130400,
        commandId: inner['commandId'],
        clientRequestId: inner['clientRequestId'],
        outcome: 'ok',
        revision: 0,
        result: inner['type'] === 'metrics.get' ? snapshot : {},
      }),
    }
  })
  return sent
}

const APP_SNAPSHOT = {
  commandToFirstEventP50Ms: 90,
  commandToFirstEventP95Ms: 210,
  commandToFirstEventSamples: 12,
  pollRequestsTotal: 40,
  pollRequestsPerMinute: 6,
  pollWaitTotalMs: 0,
  outboxPendingBytes: 1024,
  outboxPendingItems: 3,
  acksPending: 1,
  reconnectAttempts: 2,
  reconnectSuccesses: 2,
  leaseRenewOk: 10,
  leaseRenewFail: 0,
  commandsRelayedTotal: 0,
  eventsUploadedTotal: 0,
}

beforeEach(() => {
  setActivePinia(createPinia())
  clearPathScopes()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('agentTargetStore.refreshMetrics', () => {
  it('asks the app itself over the loopback', async () => {
    stubBrowser('https://issue.example-a.test')
    const device = await DeviceDouble.create({ deploymentId: 'https://issue.example-a.test' })
    savePairing(device.pairing)
    const sent = metricsStub(device, APP_SNAPSHOT)

    const store = useAgentTargetStore()
    store.clientFactory = (paired) => new RelayClient(paired, device.clientDeps())
    await store.refresh()
    await store.select(relayTargetId({ deploymentId: device.deploymentId }))

    await store.refreshMetrics()

    expect(sent.map((c) => c['type'])).toContain('metrics.get')
    // A control command (§2.3), so it must not be bound to a conversation.
    expect(sent.find((c) => c['type'] === 'metrics.get')!['conversationId']).toBe(
      CONTROL_CONVERSATION_ID,
    )
    expect(store.metrics).toEqual({
      source: 'app',
      firstEventP95Ms: 210,
      pollsPerMinute: 6,
      // Outbox rows plus results waiting for an ack: both are work that has not reached the other
      // end, and somebody reading one number wants the total.
      pending: 4,
    })
  })

  it('reads the server’s counters for a remote target', async () => {
    stubBrowser(FIXTURE_DEPLOYMENT)
    const store = useAgentTargetStore()
    const double = await RemoteDouble.create()
    store.remoteClientFactory = (target) => new RemoteRelayClient(target, double.clientDeps())
    store.deviceFetcher = async () => [deviceRow()]
    await store.loadDevices()
    store.selectedId = remoteTargetId(FIXTURE_DEPLOYMENT, FIXTURE_DEVICE_ID)

    await store.refreshMetrics()

    expect(store.metrics).toEqual({
      source: 'server',
      // Nothing has been sent, so the double reports an empty queue — and an empty queue has no
      // oldest entry, which is `null` and not `0`.
      firstEventP95Ms: null,
      pollsPerMinute: 3,
      pending: 0,
    })
  })

  it('never measures the desktop shell or the server model', async () => {
    stubBrowser('https://issue.example-a.test')
    const store = useAgentTargetStore()
    store.metrics = { source: 'app', firstEventP95Ms: 1, pollsPerMinute: 1, pending: 0 }
    // With no pairing and no devices the only target is the server model, which has no relay in its
    // path at all.
    store.selectedId = 'server'

    await store.refreshMetrics()

    expect(store.metrics).toBeNull()
  })

  it('answers null rather than throwing when the app does not reply', async () => {
    stubBrowser('https://issue.example-a.test')
    const device = await DeviceDouble.create({ deploymentId: 'https://issue.example-a.test' })
    savePairing(device.pairing)
    metricsStub(device, APP_SNAPSHOT)

    const store = useAgentTargetStore()
    store.clientFactory = (paired) => new RelayClient(paired, device.clientDeps())
    await store.refresh()
    await store.select(relayTargetId({ deploymentId: device.deploymentId }))

    // The app stops answering between the selection and the reading — a shutdown, a blocked
    // loopback, a revoked approval. All three reach the store as a rejected request.
    device.stub('POST /v1/conversations/-/commands', async () => {
      throw new Error('the app is not running')
    })

    await expect(store.refreshMetrics()).resolves.toBeUndefined()
    expect(store.metrics).toBeNull()
  })
})
