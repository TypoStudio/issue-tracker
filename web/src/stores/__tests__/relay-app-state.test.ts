// Whether the relay app is running on this computer, as the browser card asks it.
//
// The card used to show `연결 안 됨` from a flag that only a pairing in this tab ever set, so a page
// load always said "not connected" whether the app was up or not. `checkApp` asks the app's
// plaintext `GET /v1/health` instead. Each case below pins one answer the loopback can give; the
// "refused" and "hangs" cases are the point, since a check that only handled success would report
// `running` for everything it could not reach.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const fetchMock = vi.fn()

beforeEach(() => {
  setActivePinia(createPinia())
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function store() {
  const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
  return useRelayPairingStore()
}

describe('relay app state', () => {
  it('starts unknown, so the card never claims an answer it has not asked for', async () => {
    expect((await store()).appState).toBe('unknown')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is running when the default port answers health', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: true }) })
    const s = await store()

    await expect(s.checkApp()).resolves.toBe('running')

    expect(s.appState).toBe('running')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:27411/v1/health')
  })

  it('is stopped when the connection is refused', async () => {
    // What `fetch` does when nothing listens: it rejects, it does not resolve with a status.
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const s = await store()

    await expect(s.checkApp()).resolves.toBe('stopped')
  })

  it('is forgotten when the app answers that it holds no registration for us', async () => {
    // RLY-5-52. The app's own word, from `knowsYou`. The browser used to infer this from "health
    // answered and my call failed", which is also what a *restart* looks like — and acting on it
    // discarded a working pairing.
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, knowsYou: false }) })

    await expect((await store()).checkApp()).resolves.toBe('forgotten')
  })

  it('is running when the answer predates knowsYou', async () => {
    // Absent is not `false`: an older app says `{ ok: true }` and has not forgotten anybody.
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })

    await expect((await store()).checkApp()).resolves.toBe('running')
  })

  it('is stopped when something on the port answers but not as the app', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 })

    await expect((await store()).checkApp()).resolves.toBe('stopped')
  })

  it('tries the paired port before the default one', async () => {
    // An app that could not bind 27411 moved elsewhere, and a pairing is the only way the page
    // learnt where. Asking the default first would find nothing and report stopped.
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes(':51234/')) return { ok: true, json: async () => ({ ok: true, knowsYou: true }) }
      throw new TypeError('Failed to fetch')
    })
    const s = await store()
    s.paired = { loopbackPort: 51234 } as never

    await expect(s.checkApp()).resolves.toBe('running')
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:51234/v1/health')
  })

  it('gives up on a port that never answers instead of waiting forever', async () => {
    vi.useFakeTimers()
    // Resolves only when aborted — a loopback port held by something that accepts and stays silent.
    fetchMock.mockImplementation(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }),
    )
    const s = await store()

    const pending = s.checkApp()
    expect(s.appState).toBe('checking')
    await vi.advanceTimersByTimeAsync(1500)

    await expect(pending).resolves.toBe('stopped')
  })
})


