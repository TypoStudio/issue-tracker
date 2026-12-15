import { describe, expect, it } from 'vitest'
import { PRELOAD_RELOAD_GAP_MS, PRELOAD_RELOAD_KEY, shouldReloadAfterPreloadError } from '../preloadReload'

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    data,
  }
}

describe('shouldReloadAfterPreloadError', () => {
  it('reloads the first time and remembers when', () => {
    const store = memoryStore()
    expect(shouldReloadAfterPreloadError(store, 1_000_000)).toBe(true)
    expect(store.data.get(PRELOAD_RELOAD_KEY)).toBe('1000000')
  })

  it('does not reload again right after a reload that did not help', () => {
    const store = memoryStore()
    expect(shouldReloadAfterPreloadError(store, 1_000_000)).toBe(true)
    expect(shouldReloadAfterPreloadError(store, 1_000_500)).toBe(false)
    expect(shouldReloadAfterPreloadError(store, 1_000_000 + PRELOAD_RELOAD_GAP_MS - 1)).toBe(false)
    // The refusal keeps the first time, so the gap is counted from the reload itself.
    expect(store.data.get(PRELOAD_RELOAD_KEY)).toBe('1000000')
  })

  it('reloads again for a later build in the same tab', () => {
    const store = memoryStore()
    expect(shouldReloadAfterPreloadError(store, 1_000_000)).toBe(true)
    expect(shouldReloadAfterPreloadError(store, 1_000_000 + PRELOAD_RELOAD_GAP_MS)).toBe(true)
    expect(shouldReloadAfterPreloadError(store, 9_000_000)).toBe(true)
  })

  it("treats the old once-per-tab flag ('1') as a reload long ago", () => {
    expect(shouldReloadAfterPreloadError(memoryStore({ [PRELOAD_RELOAD_KEY]: '1' }), 1_000_000)).toBe(true)
  })

  it('reloads when the stored value is unreadable or from the future', () => {
    expect(shouldReloadAfterPreloadError(memoryStore({ [PRELOAD_RELOAD_KEY]: 'x' }), 1_000_000)).toBe(true)
    expect(shouldReloadAfterPreloadError(memoryStore({ [PRELOAD_RELOAD_KEY]: '5000000' }), 1_000_000)).toBe(true)
  })

  it('stays on the page when storage is unavailable', () => {
    const broken = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
    }
    expect(shouldReloadAfterPreloadError(broken, 1_000_000)).toBe(false)
  })
})
