// The remote target list, the `서버 경유` fallback and the share toggle (RLY-4-5).
//
// Design §2's status table and §6's last sentence are the subject: which targets exist, which one a
// blocked loopback is allowed to offer, and that nothing switches computers on its own.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import {
  FIXTURE_DEPLOYMENT,
  FIXTURE_DEVICE_ID,
  RemoteDouble,
} from '@/agent/relay/tracker/remoteDouble'
import { RemoteRelayClient } from '@/agent/relay/tracker/remoteClient'
import { forgetPairing, savePairing } from '@/agent/relay/tracker/pairing'
import {
  useAgentTargetStore,
  type RelayDeviceRow,
} from '@/stores/agentTargetStore'
import { useRelayShareStore } from '@/stores/relayShareStore'
import type { PublicJwk } from '@/agent/relay/crypto/keys'

const OTHER_DEVICE = 'dev_otherMachine_11111111'

/** A `localStorage` the store can read; node has none. */
function installStorage(): void {
  const map = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as unknown as Storage)
}

/** The page's own origin has to be the deployment, or D8 filters every relay target away. */
function installOrigin(origin = FIXTURE_DEPLOYMENT): void {
  vi.stubGlobal('window', { location: { origin } })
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

beforeEach(() => {
  setActivePinia(createPinia())
  installStorage()
  installOrigin()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('agentTargetStore — remote devices', () => {
  it('lists this owner’s live devices as remote targets', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow(), deviceRow({ deviceId: OTHER_DEVICE, deviceName: '집 PC' })]
    await store.loadDevices()

    const remote = store.targets.filter((t) => t.kind === 'relay-remote')
    expect(remote.map((t) => t.deviceId)).toEqual([FIXTURE_DEVICE_ID, OTHER_DEVICE])
    // The name is data, so it is carried as `label` and not through an i18n key — which is what
    // makes the row read `업무용 Mac` with the status chip appending `· 원격 연결` (design §2).
    expect(remote[0]!.label).toBe('업무용 Mac')
  })

  it('excludes revoked devices', async () => {
    // §7.2 ends a revoked device's connections, so offering one would offer a target whose first
    // command is refused.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [
      deviceRow({ revokedAt: '2026-09-01T00:00:00.000Z' }),
      deviceRow({ deviceId: OTHER_DEVICE }),
    ]
    await store.loadDevices()

    expect(store.targets.filter((t) => t.kind === 'relay-remote').map((t) => t.deviceId)).toEqual([
      OTHER_DEVICE,
    ])
  })

  it('excludes a device with no protocol version in common', async () => {
    // README §7: pick the maximum of the intersection, and when it is empty do not connect. There is
    // no downgrade negotiation, so a device speaking only v1 is simply not offered.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow({ protocolVersions: [1] })]
    await store.loadDevices()

    expect(store.targets.filter((t) => t.kind === 'relay-remote')).toHaveLength(0)
  })

  it('stamps every remote target with the page’s own deployment (D8)', async () => {
    // The device list is served *by* this deployment, so its rows belong to it by construction. What
    // has to hold is that the target carries that origin and not something read off a row — a target
    // whose `deploymentId` came from the server would be a deployment the server chose.
    installOrigin('https://issue.example-b.test')
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    await store.loadDevices()

    const remote = store.targets.filter((t) => t.kind === 'relay-remote')
    expect(remote).toHaveLength(1)
    expect(remote[0]!.deploymentId).toBe('https://issue.example-b.test')

    // And a pairing belonging to another origin is still not offered as a local target.
    expect(store.targets.some((t) => t.kind === 'relay-local')).toBe(false)
  })
})

describe('agentTargetStore — 서버 경유 (design §2 row 3, §6)', () => {
  /**
   * A pairing for this origin, which row 3 requires: it is *this* computer taking a detour.
   *
   * Written to storage rather than assigned to the store, because `refresh()` re-reads it from there
   * — an assignment would be undone by the first refresh, which is how this test first failed.
   */
  function pairLocally(store: ReturnType<typeof useAgentTargetStore>): void {
    const paired = {
      deploymentId: FIXTURE_DEPLOYMENT,
      deviceId: FIXTURE_DEVICE_ID,
      loopbackPort: 8765,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
      browserKeyId: 'brw_test',
      pairingId: 'pai_test',
    }
    savePairing(paired)
    store.pairing = paired
  }

  it('is not offered while the loopback is working', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    await store.loadDevices()
    pairLocally(store)

    expect(store.targets.some((t) => t.kind === 'relay-via-server')).toBe(false)
    // And the same machine is not duplicated as a plain remote row either — reaching this computer
    // through the server is row 3, offered only as a fallback.
    expect(store.targets.some((t) => t.kind === 'relay-remote')).toBe(false)
  })

  it('appears only once the loopback is blocked, and only with a local pairing', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    await store.loadDevices()

    // Blocked, but nothing paired here: this is not "this computer", so row 3 does not apply.
    store.loopbackBlocked = true
    expect(store.targets.some((t) => t.kind === 'relay-via-server')).toBe(false)

    pairLocally(store)
    expect(store.targets.some((t) => t.kind === 'relay-via-server')).toBe(true)
  })

  it('requires the notice to be acknowledged once per deployment before it carries anything', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    await store.loadDevices()
    pairLocally(store)
    store.loopbackBlocked = true

    const double = await RemoteDouble.create()
    store.remoteClientFactory = (target) => new RemoteRelayClient(target, double.clientDeps())
    await store.select(`relay-via-server:${FIXTURE_DEPLOYMENT}`)

    expect(store.viaServerAcknowledged).toBe(false)
    // Unacknowledged, so there is nothing to send with — the detour is announced before it is used.
    expect(store.transport()).toBeNull()

    store.acknowledgeViaServer()
    expect(store.viaServerAcknowledged).toBe(true)
    expect(store.transport()).not.toBeNull()

    // Once per deployment, not once per session: a fresh store over the same storage stays accepted.
    setActivePinia(createPinia())
    const reloaded = useAgentTargetStore()
    expect(reloaded.viaServerAcknowledged).toBe(true)
  })
})

describe('agentTargetStore — no automatic switching (design §2)', () => {
  it('resolves a selection whose device is gone to nothing rather than to another machine', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow({ deviceId: OTHER_DEVICE })]
    await store.loadDevices()

    const double = await RemoteDouble.create()
    store.remoteClientFactory = (target) => new RemoteRelayClient(target, double.clientDeps())
    // A remembered target for a device this owner no longer has.
    store.selectedId = `relay-remote:${FIXTURE_DEPLOYMENT}:${FIXTURE_DEVICE_ID}`

    // The selection falls back to the first *listed* target rather than silently becoming the other
    // computer under the same id.
    expect(store.selected?.deviceId).not.toBe(FIXTURE_DEVICE_ID)
  })
})

describe('relayShareStore', () => {
  const CONVERSATION = 'conv_1'

  it('sends the command and reports the backup retention window on the way off', async () => {
    const targets = useAgentTargetStore()
    const share = useRelayShareStore()
    const calls: Array<{ id: string; enabled: boolean }> = []
    targets.transport = (() => ({
      shareConversation: async (id: string, enabled: boolean) => {
        calls.push({ id, enabled })
        return { enabled, backupRetentionDays: enabled ? null : 30 }
      },
    })) as unknown as typeof targets.transport

    await share.toggle(CONVERSATION, true)
    expect(share.isShared(CONVERSATION)).toBe(true)

    await share.toggle(CONVERSATION, false)
    expect(calls).toEqual([
      { id: CONVERSATION, enabled: true },
      { id: CONVERSATION, enabled: false },
    ])
    // §7's last sentence: the user is owed the window, and it comes from the app's own answer.
    expect(share.record(CONVERSATION).state).toBe('withdrawn')
    expect(share.record(CONVERSATION).backupRetentionDays).toBe(30)
  })

  it('rolls the switch back when the command fails', async () => {
    const targets = useAgentTargetStore()
    const share = useRelayShareStore()
    targets.transport = (() => ({
      shareConversation: async () => {
        throw new Error('lease_inactive')
      },
    })) as unknown as typeof targets.transport

    await expect(share.toggle(CONVERSATION, true)).rejects.toThrow('lease_inactive')
    // A failed "turn on" has not shared anything, so showing it as shared would be showing a lie
    // about where the user's conversation currently lives.
    expect(share.record(CONVERSATION).state).toBe('off')
    expect(share.record(CONVERSATION).error).toContain('lease_inactive')
  })

  it('refuses to toggle without a relay target to send the command to', async () => {
    const targets = useAgentTargetStore()
    const share = useRelayShareStore()
    targets.transport = (() => null) as unknown as typeof targets.transport
    await expect(share.toggle(CONVERSATION, true)).rejects.toThrow('agent.share.needsRelayTarget')
  })

  it('takes the target computer’s own answer over this tab’s belief', async () => {
    const share = useRelayShareStore()
    share.adopt(CONVERSATION, true)
    expect(share.isShared(CONVERSATION)).toBe(true)
    share.adopt(CONVERSATION, false)
    expect(share.isShared(CONVERSATION)).toBe(false)
  })
})

describe('agentTargetStore — the same target again (RLY-5-42)', () => {
  function pairLocally(store: ReturnType<typeof useAgentTargetStore>): void {
    const paired = {
      deploymentId: FIXTURE_DEPLOYMENT,
      deviceId: FIXTURE_DEVICE_ID,
      loopbackPort: 8765,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
      browserKeyId: 'brw_test',
      pairingId: 'pai_test',
    }
    savePairing(paired)
    store.pairing = paired
  }

  it('re-selects only when told the registration changed underneath', async () => {
    // A re-pairing keeps the target id. A plain `select` of the current id is a no-op, so the
    // transport built on the previous registration stayed — and its first call was refused.
    const store = useAgentTargetStore()
    const fetcher = vi.fn(async () => [deviceRow()])
    store.deviceFetcher = fetcher
    pairLocally(store)
    const id = `relay-local:${FIXTURE_DEPLOYMENT}`

    await store.select(id)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const before = store.transport()
    expect(before).not.toBeNull()

    await store.select(id)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(store.transport()).toBe(before)

    const disposed = vi.spyOn(before!, 'dispose')
    await store.select(id, { reselect: true })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(disposed).toHaveBeenCalled()
    expect(store.transport()).not.toBe(before)
  })

  it('drops the local transport when the pairing is gone', async () => {
    // `forget()` removes the record; the poll loops built on it must not keep asking an app that
    // no longer knows this browser, and the feature table read under it must not keep the runner
    // settings on screen.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    pairLocally(store)
    await store.select(`relay-local:${FIXTURE_DEPLOYMENT}`)
    const transport = store.transport()
    expect(transport).not.toBeNull()
    const disposed = vi.spyOn(transport!, 'dispose')

    forgetPairing(FIXTURE_DEPLOYMENT)
    await store.refresh()

    expect(disposed).toHaveBeenCalled()
    expect(store.selected?.kind).not.toBe('relay-local')
    expect(store.relayCapabilities).toBeNull()
  })
})

describe('agentTargetStore — a registration the app will not honour (RLY-5-46)', () => {
  function pairLocally(store: ReturnType<typeof useAgentTargetStore>): void {
    const paired = {
      deploymentId: FIXTURE_DEPLOYMENT,
      deviceId: FIXTURE_DEVICE_ID,
      loopbackPort: 8765,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
      browserKeyId: 'brw_test',
      pairingId: 'pai_test',
    }
    savePairing(paired)
    store.pairing = paired
  }

  /** A transport whose first call fails, which is what a refused handshake looks like from here. */
  function refusingClient() {
    return {
      capabilities: async () => {
        throw new Error('the app refused this origin')
      },
    }
  }

  it('discards the pairing when the app answers health and still refuses', async () => {
    // The two halves of the evidence: the app is up (health), and it will not open a session. The
    // app reads its browser registry before it listens, so that combination means it has genuinely
    // forgotten this browser — and no later attempt can change it, because the key it is missing
    // is minted by pairing.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    store.clientFactory = (() => refusingClient()) as never
    pairLocally(store)
    // `knowsYou: false` — the app answering that it holds no registration for this deployment,
    // which is the only thing that may discard a pairing (RLY-5-52).
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ knowsYou: false }) })))

    await store.select(`relay-local:${FIXTURE_DEPLOYMENT}`)
    await vi.waitFor(() => expect(store.pairing).toBeNull())

    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    expect(useRelayPairingStore().staleCleared).toBe(true)
  })

  it('keeps the pairing while the app is restarting', async () => {
    // RLY-5-52. The port answers again before this browser's session does, so the capability read
    // still fails — but the app says it knows us, and a restart is not a revocation.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    store.clientFactory = (() => refusingClient()) as never
    pairLocally(store)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ knowsYou: true }) })))

    await store.select(`relay-local:${FIXTURE_DEPLOYMENT}`)
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(store.pairing).not.toBeNull()
  })

  it('keeps the pairing when the app is simply not running', async () => {
    // Nothing on the port says nothing about entitlement — the app is closed, and closing an app
    // must not cost the user their registration.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    store.clientFactory = (() => refusingClient()) as never
    pairLocally(store)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    await store.select(`relay-local:${FIXTURE_DEPLOYMENT}`)
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(store.pairing).not.toBeNull()
  })
})

describe('agentTargetStore — the machine\u2019s own name (RLY-5-47)', () => {
  function pairLocally(store: ReturnType<typeof useAgentTargetStore>): void {
    const paired = {
      deploymentId: FIXTURE_DEPLOYMENT,
      deviceId: FIXTURE_DEVICE_ID,
      loopbackPort: 8765,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
      browserKeyId: 'brw_test',
      pairingId: 'pai_test',
    }
    savePairing(paired)
    store.pairing = paired
  }

  it('labels the local target with the name the app gave the computer', async () => {
    // The picker prefers `label` over the i18n key, which is what makes a row read 업무용 Mac. The
    // local entry carried no label at all, so the same machine appeared as `이 컴퓨터` there and
    // under its real name in the device list.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow({ deviceName: '업무용 Mac' })]
    pairLocally(store)
    await store.loadDevices()

    const local = store.targets.find((t) => t.kind === 'relay-local')
    expect(local?.label).toBe('업무용 Mac')
  })

  it('falls back to the generic label when the computer has no name', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow({ deviceName: '' })]
    pairLocally(store)
    await store.loadDevices()

    expect(store.targets.find((t) => t.kind === 'relay-local')?.label).toBeUndefined()
  })
})

describe('agentTargetStore — the app signed out of this server (RLY-5-48)', () => {
  function pairLocally(store: ReturnType<typeof useAgentTargetStore>): void {
    const paired = {
      deploymentId: FIXTURE_DEPLOYMENT,
      deviceId: FIXTURE_DEVICE_ID,
      loopbackPort: 8765,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
      browserKeyId: 'brw_test',
      pairingId: 'pai_test',
    }
    savePairing(paired)
    store.pairing = paired
  }

  it('drops the pairing when the device comes back revoked', async () => {
    // 앱에서 로그아웃 revokes the device on the server. The device list is where the browser finds
    // out, and the runner settings have to go at the same moment rather than linger.
    const store = useAgentTargetStore()
    pairLocally(store)
    store.deviceFetcher = async () => [deviceRow({ revokedAt: '2026-09-16T00:00:00.000Z' })]

    await store.loadDevices()

    expect(store.pairing).toBeNull()
    expect(store.targets.some((t) => t.kind === 'relay-local')).toBe(false)
    expect(store.relayCapabilities).toBeNull()
  })

  it('keeps the pairing when the list simply does not have the device', async () => {
    // The list is scoped to the active org and the pairing to the origin, so this is what another
    // org of the same server answers. Dropping here cost the user their registration on every org
    // switch — and it was still gone when they switched back.
    const store = useAgentTargetStore()
    pairLocally(store)
    store.deviceFetcher = async () => [deviceRow({ deviceId: OTHER_DEVICE })]

    await store.loadDevices()

    expect(store.pairing).not.toBeNull()
    expect(store.targets.some((t) => t.kind === 'relay-local')).toBe(true)
  })

  it('keeps the pairing when the list could not be fetched at all', async () => {
    // `loadDevices` swallows a failure to an empty list — the route is a 404 with the flag off —
    // and a request that did not arrive says nothing about whether the device still exists.
    const store = useAgentTargetStore()
    pairLocally(store)
    store.deviceFetcher = async () => {
      throw new Error('offline')
    }

    await store.loadDevices()

    expect(store.pairing).not.toBeNull()
  })
})

describe('agentTargetStore — coming back after the app restarted (RLY-5-57)', () => {
  function pairLocally(store: ReturnType<typeof useAgentTargetStore>): void {
    const paired = {
      deploymentId: FIXTURE_DEPLOYMENT,
      deviceId: FIXTURE_DEVICE_ID,
      loopbackPort: 8765,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as PublicJwk,
      browserKeyId: 'brw_test',
      pairingId: 'pai_test',
    }
    savePairing(paired)
    store.pairing = paired
  }

  it('re-asks when the target is offline and the app is back', async () => {
    // Restarting the app drops every loopback session, so the next call fails and the target goes
    // offline — which is what every agent control reads before it lets itself be pressed. Nothing
    // re-asked, so the 작업 실행 dialog's 실행 button sat disabled until the page was reloaded.
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    pairLocally(store)
    store.relayReachable = false
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ knowsYou: true }) })))
    // The effect, not a spy on the exposed property: `recoverIfOffline` calls the store's own
    // `refresh` binding, which a spy on the returned object never replaces. `refresh` re-reads the
    // device list, so the fetcher running again is the observable proof that it ran.
    const fetcher = vi.fn(async () => [deviceRow()])
    store.deviceFetcher = fetcher

    await store.recoverIfOffline()

    expect(fetcher).toHaveBeenCalled()
  })

  it('does not re-ask while the target is working', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    pairLocally(store)
    store.relayReachable = true
    const fetcher = vi.fn(async () => [deviceRow()])
    store.deviceFetcher = fetcher

    await store.recoverIfOffline()

    expect(fetcher).not.toHaveBeenCalled()
  })

  it('leaves a stopped app offline rather than pretending', async () => {
    const store = useAgentTargetStore()
    store.deviceFetcher = async () => [deviceRow()]
    pairLocally(store)
    store.relayReachable = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const fetcher = vi.fn(async () => [deviceRow()])
    store.deviceFetcher = fetcher

    await store.recoverIfOffline()

    expect(fetcher).not.toHaveBeenCalled()
  })
})
