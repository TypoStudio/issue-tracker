// Tauri desktop app (Simple Issue Tracker) environment detection + IPC helpers.
// isTauri() returns false in a regular web browser, so branching is safe.

import { ref, readonly } from 'vue'

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown
    __TAURI__?: {
      core?: {
        invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
      }
      event?: {
        listen?: (event: string, cb: (e: { payload: unknown }) => void) => Promise<() => void>
      }
    }
  }
}

const _isTauri = ref<boolean>(
  typeof window !== 'undefined' &&
    (Boolean((window as any).__TAURI_INTERNALS__) || Boolean(window.__TAURI__?.core?.invoke))
)

export const isTauriRef = readonly(_isTauri)
export function isTauri(): boolean {
  return _isTauri.value
}

function api() {
  const t = window.__TAURI__
  if (!t?.core?.invoke) {
    throw new Error('Tauri 환경이 아닙니다 (window.__TAURI__.core.invoke 없음)')
  }
  return t
}

export async function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return api().core!.invoke!<T>(cmd, args)
}

export async function listen(
  event: string,
  cb: (payload: unknown) => void,
): Promise<() => void> {
  const t = api()
  if (!t.event?.listen) {
    throw new Error('Tauri event API 없음')
  }
  return t.event.listen(event, (e) => cb(e.payload))
}

/// Where a link should open. `os` hands it to the system browser, `tab`/`window` keep it inside
/// the desktop shell (on macOS `tab` joins the current window's tabs; elsewhere both open a window).
export type LinkTarget = 'os' | 'tab' | 'window'

export async function openExternal(url: string, target: LinkTarget = 'os'): Promise<void> {
  if (!_isTauri.value) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  // Only http(s) can be shown in a webview — mailto: and other schemes belong to the OS.
  if (target !== 'os' && /^https?:/i.test(url)) {
    await invoke('open_external_window', { url, tabbed: target === 'tab' })
    return
  }
  await invoke('plugin:opener|open_url', { url })
}

/// Show or hide macOS's native tab overview for the current window's tab group.
export async function toggleTabOverview(): Promise<void> {
  if (!_isTauri.value) return
  await invoke('toggle_tab_overview')
}

export interface AppUpdateInfo {
  available: boolean
  currentVersion: string
  version?: string | null
  notes?: string | null
}

/// Why the last check failed, empty when it did not.
///
/// The check stays best-effort — a server that never shipped a desktop build has no manifest, and
/// nagging about that on every sign-in would be noise. But a failure that is thrown away looks
/// exactly like "you are up to date", so the reason is kept for the download page to show: that is
/// the one screen where someone is asking about versions and deserves an answer.
export const appUpdateError = ref('')

/// Ask the connected server whether a newer desktop build is published. Returns null in a browser,
/// and also when the check fails — see `appUpdateError` for why it failed.
export async function checkAppUpdate(): Promise<AppUpdateInfo | null> {
  if (!_isTauri.value) return null
  appUpdateError.value = ''
  try {
    return await invoke<AppUpdateInfo>('check_app_update')
  } catch (e: any) {
    appUpdateError.value = String(e?.message ?? e ?? '')
    return null
  }
}

/// Download, install and restart into the new version.
export async function installAppUpdate(): Promise<void> {
  await invoke('install_app_update')
}

/// Window tabs exist only in the macOS build of the desktop shell.
export function isMacDesktop(): boolean {
  if (!_isTauri.value || typeof navigator === 'undefined') return false
  return /mac/i.test(navigator.platform || navigator.userAgent)
}
