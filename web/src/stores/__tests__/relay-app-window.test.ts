// IST-86-4. The target store in a window of the Issue Tracker Desktop app: this computer without
// pairing, nothing stored, nothing announced — and, in the old desktop shell and in a browser,
// exactly what was there before.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { AppWindowError } from '@/agent/relay/appWindow'
import { RelayClient } from '@/agent/relay/client'
import { DeviceDouble } from '@/agent/relay/deviceDouble'
import { PAIRING_STORAGE_PREFIX } from '@/agent/relay/tracker/pairing'

const shell = vi.hoisted(() => ({ tauri: true }))

vi.mock('@/utils/tauri', () => ({
  isTauri: () => shell.tauri,
  invoke: vi.fn(async () => {
    throw new Error('no shell in this test')
  }),
}))
const announce = vi.hoisted(() => vi.fn())
vi.mock('@/agent/relay/tabs', () => ({
  announceRelayChange: announce,
  onRelayChange: vi.fn(),
}))

const storage = new Map<string, string>()

function installStorage(): void {
  storage.clear()
  vi.stubGlobal('localStorage', {
    get length() {
      return storage.size
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear(),
  } as unknown as Storage)
}

beforeEach(() => {
  setActivePinia(createPinia())
  installStorage()
  announce.mockClear()
  shell.tauri = true
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function store() {
  const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
  const s = useAgentTargetStore()
  s.deviceFetcher = async () => []
  return s
}

describe('agentTargetStore in an app window', () => {
  it('offers this computer without pairing, over the window approval, and stores nothing', async () => {
    const device = await DeviceDouble.create()
    vi.stubGlobal('window', { location: { origin: device.deploymentId } })
    const s = await store()
    s.appWindowProber = async () => ({ state: 'needs_enrollment' })
    const connector = vi.fn(async () => device.pairing)
    s.appWindowConnector = connector
    s.clientFactory = (paired) => new RelayClient(paired, { ...device.clientDeps(), webSocket: null })

    await s.refresh()

    expect(s.isAppWindow).toBe(true)
    expect(connector).toHaveBeenCalledTimes(1)
    expect(s.targets.map((t) => t.kind)).toEqual(['relay-local', 'server'])
    expect(s.selected?.kind).toBe('relay-local')
    expect(s.selected?.deviceId).toBe(device.deviceId)
    expect(s.status).toBe('direct')
    expect(s.relayCapabilities).not.toBeNull()
    // The pairing lives in this document only: the windows share one storage.
    expect([...storage.keys()].some((k) => k.startsWith(PAIRING_STORAGE_PREFIX))).toBe(false)

    await s.select('server')
    expect(storage.has('agent-target')).toBe(false)
    expect(announce).not.toHaveBeenCalled()
  })

  it('shows the reason and no device when the app refuses', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://issue.example-a.test' } })
    const s = await store()
    s.appWindowProber = async () => ({ state: 'unavailable', reason: 'relay_disabled' })
    s.appWindowConnector = async () => {
      throw new AppWindowError('relay_disabled')
    }

    await s.refresh()

    expect(s.isAppWindow).toBe(true)
    expect(s.appWindowReason).toBe('relay_disabled')
    expect(s.targets.map((t) => t.kind)).toEqual(['relay-local', 'server'])
    expect(s.selected?.deviceId).toBeUndefined()
    expect(s.transport()).toBeNull()
    expect(s.status).toBe('disconnected')
  })

  it('stays quiet after the person said no, until they ask to connect', async () => {
    const device = await DeviceDouble.create()
    vi.stubGlobal('window', { location: { origin: device.deploymentId } })
    const s = await store()
    s.clientFactory = (paired) => new RelayClient(paired, { ...device.clientDeps(), webSocket: null })
    s.appWindowProber = async () => ({ state: 'unavailable', reason: 'enroll_declined' })
    let declined = true
    const connector = vi.fn(async () => {
      if (declined) throw new AppWindowError('enroll_declined')
      return device.pairing
    })
    s.appWindowConnector = connector
    const retrier = vi.fn(async () => {
      declined = false
      return true
    })
    s.appWindowRetrier = retrier

    await s.refresh()
    await s.refresh()

    expect(s.appWindowReason).toBe('enroll_declined')
    expect(retrier).not.toHaveBeenCalled()

    await s.retryAppWindowEnrollment()

    expect(retrier).toHaveBeenCalledTimes(1)
    expect(s.appWindowReason).toBeNull()
    expect(s.status).toBe('direct')
  })

  // IST-122 T3: a tracker server's window. 이 서버 연결 해제 is on offer only there, and only while
  // attached; it ends the connection through the app, drops this document's approval, and the next
  // attach reads `auto_connect_off` until the person's connect turns it back on.
  it('offers 이 서버 연결 해제 on a T3 window only, and connect brings it back', async () => {
    const device = await DeviceDouble.create()
    vi.stubGlobal('window', { location: { origin: device.deploymentId } })
    const s = await store()
    s.clientFactory = (paired) => new RelayClient(paired, { ...device.clientDeps(), webSocket: null })
    s.appWindowProber = async () => ({ state: 'ready', level: 'server' })
    let ended = false
    s.appWindowConnector = vi.fn(async () => {
      if (ended) throw new AppWindowError('auto_connect_off')
      return device.pairing
    })
    const disconnector = vi.fn(async () => {
      ended = true
      return { revoked: true }
    })
    s.appWindowDisconnector = disconnector
    s.appWindowRetrier = vi.fn(async () => {
      ended = false
      return true
    })

    await s.refresh()
    expect(s.appWindowLevel).toBe('server')
    expect(s.appWindowDisconnectable).toBe(true)

    expect(await s.disconnectAppWindow()).toEqual({ revoked: true })
    expect(disconnector).toHaveBeenCalledTimes(1)
    expect(s.appWindowReason).toBe('auto_connect_off')
    expect(s.appWindowDisconnectable).toBe(false)
    expect(s.transport()).toBeNull()

    await s.retryAppWindowEnrollment()
    expect(s.appWindowReason).toBeNull()
    expect(s.appWindowDisconnectable).toBe(true)
  })

  it('does not offer 이 서버 연결 해제 on the app’s own Standalone or bundled screen', async () => {
    const device = await DeviceDouble.create()
    vi.stubGlobal('window', { location: { origin: device.deploymentId } })
    for (const level of ['standalone', 'bundled'] as const) {
      setActivePinia(createPinia())
      const s = await store()
      s.clientFactory = (paired) => new RelayClient(paired, { ...device.clientDeps(), webSocket: null })
      s.appWindowProber = async () => ({ state: 'ready', level })
      s.appWindowConnector = async () => device.pairing
      await s.refresh()
      expect(s.status).toBe('direct')
      expect(s.appWindowDisconnectable, level).toBe(false)
    }
  })

  it('keeps a reattach that finished over the late failure of the attach it replaced (IST-86-8)', async () => {
    const device = await DeviceDouble.create()
    vi.stubGlobal('window', { location: { origin: device.deploymentId } })
    const s = await store()
    s.appWindowProber = async () => ({ state: 'ready' })
    s.appWindowConnector = async () => ({ ...device.pairing })
    // The first transport's requests hang, then fail the way a session the app revoked does.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let built = 0
    s.clientFactory = (paired) => {
      const deps = { ...device.clientDeps(), webSocket: null }
      if (++built > 1) return new RelayClient(paired, deps)
      return new RelayClient(paired, {
        ...deps,
        fetch: async () => {
          await gate
          throw new TypeError('loopback relay failed')
        },
      })
    }

    const first = s.refresh()
    await vi.waitFor(() => expect(built).toBe(1))
    // A focus while the first check is still out: what a tab switch or a fresh login does.
    await s.recoverIfOffline()
    expect(s.relayReachable).toBe(true)

    release()
    await first

    expect(s.relayReachable).toBe(true)
    expect(s.status).toBe('direct')
    expect(s.relayCapabilities).not.toBeNull()
  })

  it('tries again when the 10 s limit ends instead of dropping the request (IST-86-8)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      vi.stubGlobal('window', { location: { origin: 'https://issue.example-a.test' } })
      const s = await store()
      s.appWindowProber = async () => ({ state: 'ready' })
      const connector = vi.fn(async () => {
        throw new AppWindowError('unreachable')
      })
      s.appWindowConnector = connector

      await s.refresh()
      await s.recoverIfOffline()
      expect(connector).toHaveBeenCalledTimes(2)
      // Inside the limit: put off rather than lost.
      await s.recoverIfOffline()
      expect(connector).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(10_000)
      expect(connector).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a browser pairing this origin left in the shared storage', async () => {
    const device = await DeviceDouble.create()
    vi.stubGlobal('window', { location: { origin: device.deploymentId } })
    storage.set(PAIRING_STORAGE_PREFIX + device.deploymentId, JSON.stringify({ ...device.pairing, deviceId: 'dev_stale' }))
    const s = await store()
    s.appWindowProber = async () => ({ state: 'unavailable', reason: 'not_signed_in' })
    s.appWindowConnector = async () => {
      throw new AppWindowError('not_signed_in')
    }

    expect(s.pairing).toBeNull()
    await s.refresh()
    expect(s.pairing).toBeNull()
    expect(s.targets.some((t) => t.deviceId === 'dev_stale')).toBe(false)
  })
})

describe('agentTargetStore outside an app window', () => {
  it('keeps the old desktop shell on its own target when the probe finds no such command', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://issue.example-a.test' } })
    const s = await store()
    s.appWindowProber = async () => null
    // Offered while the shell has not answered yet, as it always was.
    expect(s.targets[0]?.kind).toBe('tauri')
    // But nothing may run on it yet: an app window would call desktop commands it does not have.
    expect(s.supports('session')).toBe('unsupported')

    await s.refresh()
    expect(s.supports('session')).not.toBe('unsupported')

    expect(s.isAppWindow).toBe(false)
    expect(s.appWindow).toBe('no')
    expect(s.targets[0]?.kind).toBe('tauri')
  })

  it('never asks a browser', async () => {
    shell.tauri = false
    vi.stubGlobal('window', { location: { origin: 'https://issue.example-a.test' } })
    const s = await store()
    const prober = vi.fn(async () => ({ state: 'ready' as const }))
    s.appWindowProber = prober

    await s.refresh()

    expect(s.appWindow).toBe('no')
    expect(prober).not.toHaveBeenCalled()
    expect(s.targets.map((t) => t.kind)).toEqual(['server'])
  })
})
