// Handing the page open in a browser over to the desktop app.
//
// A link in another app (mail, a chat message) can only reach the shell through its own `sitk://`
// scheme: real universal links would need an Apple team ID and an MSIX package, and this build has
// neither. So an `https://` link opens in the browser as it always did, and this is the one extra
// click that moves it across. The desktop side is `servers::open_deep_link`.

import { isTauri } from '@/utils/tauri'

const APP_SCHEME = 'sitk'
// How long to wait before deciding the browser stayed put. Long enough to cover Chrome's "open
// this app?" prompt, short enough that a missing app is not a silent dead button.
const VERDICT_DELAY = 2500

/// Whether to offer the hand-off at all. Inside the desktop app the page is already where the
/// button would send it.
export function canOpenInDesktopApp(): boolean {
  return !isTauri()
}

/// Ask the desktop app to show `url`. Resolves false when the browser never went away, which is as
/// close as a page can get to "the app is not installed" — no API reports whether a scheme has a
/// handler. A browser that only lost focus (a permission prompt is up) counts as gone: guessing
/// wrong that way costs nothing, while the opposite sends someone to the download page mid-prompt.
export function openInDesktopApp(url: string = window.location.href): Promise<boolean> {
  let left = false
  const leaving = () => {
    left = true
  }
  window.addEventListener('blur', leaving)
  window.addEventListener('pagehide', leaving)
  document.addEventListener('visibilitychange', leaving)

  window.location.href = `${APP_SCHEME}://open?url=${encodeURIComponent(url)}`

  return new Promise((resolve) => {
    window.setTimeout(() => {
      window.removeEventListener('blur', leaving)
      window.removeEventListener('pagehide', leaving)
      document.removeEventListener('visibilitychange', leaving)
      resolve(left || document.visibilityState === 'hidden' || !document.hasFocus())
    }, VERDICT_DELAY)
  })
}
