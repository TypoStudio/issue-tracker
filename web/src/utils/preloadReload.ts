// A window that was opened on an older build asks for JS/CSS chunks the new build no longer has,
// so its next lazy import fails and Vite raises `vite:preloadError`. The cure is a reload, which
// fetches the new index.html and chunk names. A reload that does not help must not repeat without
// end, so one is allowed only when the last one was a while ago. The time of the last reload is
// kept, not a once-per-tab flag: a tab that stays open (the desktop app's window) meets a new
// build many times, and a flag that is never cleared reloads for the first one only.

export const PRELOAD_RELOAD_KEY = 'vite-preload-reloaded'
export const PRELOAD_RELOAD_GAP_MS = 10_000

type ReloadStore = Pick<Storage, 'getItem' | 'setItem'>

/** True when the page should reload now; records the reload so the next call within the gap says no. */
export function shouldReloadAfterPreloadError(store: ReloadStore, now: number = Date.now()): boolean {
  try {
    // An older build stored '1' here: that reads as a time long ago, so it allows a reload.
    const last = Number(store.getItem(PRELOAD_RELOAD_KEY))
    if (Number.isFinite(last) && last > 0 && now - last >= 0 && now - last < PRELOAD_RELOAD_GAP_MS) return false
    store.setItem(PRELOAD_RELOAD_KEY, String(now))
    return true
  } catch {
    // Without storage there is no guard against a reload loop, so stay on the page.
    return false
  }
}
