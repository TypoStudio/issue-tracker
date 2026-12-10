// Where the signed-in session lives on the client.
//
// A browser tab keeps it in localStorage: one login per origin, shared by every tab and surviving a
// restart. The exception is a tab opened with 다른 계정으로 열기 (IST-73): it keeps its
// login in sessionStorage, like a desktop window, so it can be signed into a different account. The desktop shell is different — each of its windows is its own webview, but they all
// share one WKWebView data store, so localStorage would force every window on the same server to be
// the same account. sessionStorage is per webview, which is what lets two windows hold two logins.
//
// sessionStorage is emptied when the window goes away, so the shell keeps a copy of the token per
// window on disk (`save_auth_token`) and `syncTokenWithShell` in api/client.ts puts it back at
// boot. The org keys need no such backup: a restored window comes back on its old URL, and the
// orgSlug in that URL settles the active org again.

import { isTauri } from './tauri'

/** Keys that belong to one signed-in session rather than to the device.
 *
 *  `issue-tracker.lastSlug` deliberately is not one of them: it is the org slug this user last used
 *  on this device (see `readForUser`), and its whole job is to give the router an answer before
 *  memberships have loaded. A window that starts without one sends the slug-less root redirect to
 *  /login, which the guard reads as a sign-out — so a window handed a session at the entry screen
 *  threw it away on the way in. */
const SCOPED_KEYS = [
  'jwt-token',
  'issue-tracker.activeOrgId',
  'it-return-to',
] as const

export const TOKEN_KEY = 'jwt-token'

/** Query flag that turns the tab it lands in into a separate session (IST-73, "다른 계정으로 열기"). */
export const SEPARATE_SESSION_PARAM = 'separate'

/** `sessionStorage` mark of a separate-session tab. Its value names the session.
 *
 *  sessionStorage, so the mark is per tab: a duplicated tab inherits it and stays on the same
 *  account, while a new tab (Cmd+click, typed URL) starts without it and gets the default one. */
const SEPARATE_SESSION_KEY = 'it-separate-session'

/** Marks this tab as a separate session when it was opened with `?separate=1`, and drops the flag
 *  from the address so a reload or a copied link does not carry it. Must run before the router reads
 *  the URL, which is why it is a module side effect here. */
function adoptSeparateRequest() {
  if (isTauri() || typeof location === 'undefined') return
  try {
    const url = new URL(location.href)
    if (url.searchParams.get(SEPARATE_SESSION_PARAM) !== '1') return
    if (!sessionStorage.getItem(SEPARATE_SESSION_KEY)) {
      sessionStorage.setItem(SEPARATE_SESSION_KEY, `s-${Math.random().toString(36).slice(2, 10)}`)
    }
    url.searchParams.delete(SEPARATE_SESSION_PARAM)
    history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  } catch { /* storage unavailable — the tab stays on the shared session */ }
}
adoptSeparateRequest()

/** This tab's separate-session name, or null for the shared browser session (and in the desktop
 *  shell, where every window is already its own session). */
export function separateSessionId(): string | null {
  if (isTauri()) return null
  try { return sessionStorage.getItem(SEPARATE_SESSION_KEY) } catch { return null }
}

/** Opens the login page in a new tab that keeps its own session (IST-73).
 *
 *  `noopener` matters: without it the new tab copies this tab's sessionStorage, so opening it from
 *  a separate-session tab would land on that same account instead of a fresh one. */
export function openSeparateSession() {
  window.open(`/login?${SEPARATE_SESSION_PARAM}=1`, '_blank', 'noopener')
}

function scoped(): Storage | null {
  try {
    return isTauri() || separateSessionId() ? sessionStorage : localStorage
  } catch {
    return null
  }
}

/** One-time move of an existing login into this window, so upgrading does not sign anyone out.
 *  The localStorage copy is dropped on the way: left in place, every window opened afterwards
 *  would adopt the same account instead of starting signed out. */
function adoptLegacySession() {
  if (!isTauri()) return
  try {
    for (const key of SCOPED_KEYS) {
      const legacy = localStorage.getItem(key)
      if (legacy === null) continue
      if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, legacy)
      localStorage.removeItem(key)
    }
  } catch { /* storage unavailable — nothing to migrate */ }
}
adoptLegacySession()

export function readScoped(key: string): string | null {
  try { return scoped()?.getItem(key) ?? null } catch { return null }
}

export function writeScoped(key: string, value: string) {
  try { scoped()?.setItem(key, value) } catch { /* quota or disabled storage */ }
}

export function removeScoped(key: string) {
  try { scoped()?.removeItem(key) } catch { /* ignore */ }
}

export function readToken(): string | null {
  return readScoped(TOKEN_KEY)
}

export function hasToken(): boolean {
  return !!readToken()
}

/** The account this session is signed into, read from the token so it is known before `/auth/me`
 *  answers — which org to open has to be settled before then. */
export function sessionUserId(): string | null {
  const payload = readToken()?.split('.')[1]
  if (!payload) return null
  try {
    return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).sub || null
  } catch {
    return null
  }
}

/** Where a per-user value lives: `session` follows the login (see `scoped`), `device` is shared by
 *  every session of this browser and outlives them. */
type UserValueHome = 'session' | 'device'

function userStorage(home: UserValueHome): Storage | null {
  if (home === 'session') return scoped()
  try { return localStorage } catch { return null }
}

/** The key holding `key` for the signed-in user, or null when nobody is signed in.
 *
 *  A value written before these were per user moves to whoever reads it first. That can hand one
 *  account a choice another made, but only once and only if it is a member of that org; dropping
 *  them instead would forget every pinned org, and leave `/` with no slug to redirect to. */
function userKey(storage: Storage, key: string): string | null {
  const userId = sessionUserId()
  if (!userId) return null
  const mine = `${key}:${userId}`
  const legacy = storage.getItem(key)
  if (legacy !== null) {
    if (storage.getItem(mine) === null) storage.setItem(mine, legacy)
    storage.removeItem(key)
  }
  return mine
}

/** Reads a choice that belongs to the signed-in user rather than to the browser — which org they
 *  were in, which one they pinned. Accounts sharing a browser must not open each other's. */
export function readForUser(key: string, home: UserValueHome): string | null {
  try {
    const storage = userStorage(home)
    const mine = storage && userKey(storage, key)
    return mine ? storage.getItem(mine) : null
  } catch {
    return null
  }
}

/** Stores a per-user choice; `null` removes it. Does nothing when nobody is signed in. */
export function writeForUser(key: string, value: string | null, home: UserValueHome) {
  try {
    const storage = userStorage(home)
    const mine = storage && userKey(storage, key)
    if (!mine) return
    if (value === null) storage.removeItem(mine)
    else storage.setItem(mine, value)
  } catch { /* quota or disabled storage */ }
}

/** Origin of the server this window is on — in the desktop shell, the address it was sent to. */
export const THIS_SERVER = typeof location !== 'undefined' ? location.origin : ''

/**
 * Whether agent work — a session or a job — was started against this window's server.
 *
 * Local agent work is stored on the machine rather than on any server, and the desktop sidecar
 * hands every window the same list. Issue codes cannot separate them: a local docker instance and
 * the hosted one carry the same project prefixes, so without this a window signed into one lists
 * agents belonging to the other. The desktop stamps the origin when the work starts.
 *
 * Records from before it did so carry none, and count as elsewhere rather than as everywhere —
 * they are precisely the ones that leaked across servers. The 에이전트 관리 screen still reaches
 * them under its 전체 scope, so nothing becomes unreachable.
 */
export function onThisServer(server?: string | null): boolean {
  return server === THIS_SERVER
}
