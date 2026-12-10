// Where an external link opens in the desktop app. Browsers always get a new tab, so this only
// matters inside the Tauri shell.

import { ref, readonly } from 'vue'
import type { LinkTarget } from '@/utils/tauri'

const STORAGE_KEY = 'open-links-internally'

// Per-device, so it lives in localStorage rather than on the user record: the same account on a
// browser has no in-app browser to open links in.
const internal = ref(localStorage.getItem(STORAGE_KEY) === 'true')

/// Whether a plain click opens links inside the app instead of the system browser.
export const openLinksInternally = readonly(internal)

export function setOpenLinksInternally(enabled: boolean): void {
  internal.value = enabled
  localStorage.setItem(STORAGE_KEY, String(enabled))
}

/// Modifier keys always win over the setting. Shift opens a window inside the app; Cmd (Ctrl on
/// Windows/Linux) asks for the opposite of a plain click — a tab inside the app when links normally
/// go out to the browser, the browser when they normally stay in.
export function linkTargetForEvent(e: MouseEvent): LinkTarget {
  if (e.shiftKey) return 'window'
  if (e.metaKey || e.ctrlKey) return internal.value ? 'os' : 'tab'
  return internal.value ? 'tab' : 'os'
}
