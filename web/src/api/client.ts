import { ref } from 'vue'
import { getLocale } from '@/i18n'
import { isTauri, invoke } from '@/utils/tauri'
import { TOKEN_KEY, readScoped, writeScoped, removeScoped, readForUser } from '@/utils/windowSession'
import { isStandalone } from '@/utils/standalone'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000/api'
// The API server origin (root). /health lives at the server root rather than under /api, so the /api suffix is stripped.
const API_ORIGIN = BASE_URL.replace(/\/api\/?$/, '')

// API server liveness check, used by the login page before showing the form. /health answers 200 without touching the DB,
// so it's preferred over /api/ready (whose DescribeTable can produce a false 503). A raw fetch, with no auth or headers.
export async function checkApiHealth(timeoutMs = 5000): Promise<boolean> {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch(`${API_ORIGIN}/health`, { signal: ac.signal, cache: 'no-store' })
      return res.ok
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return false
  }
}

// Global network loading counter (number of concurrent requests)
export const pendingRequests = ref(0)

function getToken(): string | null {
  return readScoped(TOKEN_KEY)
}

export function setToken(token: string) {
  writeScoped(TOKEN_KEY, token)
  // The desktop shell holds the token per window: webview storage is emptied when the window goes
  // away, and the shell is what brings the session back on the next launch. Result ignored — the
  // in-window copy stays valid on failure.
  if (isTauri()) {
    invoke('save_auth_token', { token }).catch((e) => console.warn('[auth] save_auth_token 실패', e))
  }
}

// Signing out calls /auth/logout with a token the server may already consider invalid. The 401
// handler below would then navigate to /login, tearing down the page before logout finishes its own
// clean-up — in the desktop shell that clean-up is what returns the window to the server picker.
let suppressAuthRedirect = false
export function setSuppressAuthRedirect(v: boolean) {
  suppressAuthRedirect = v
}

/** Forget the session, here and in the desktop shell.
 *
 *  Awaitable because the shell's copy is what a window comes back up with: dropping it after a
 *  navigation has already begun loses the message, and the shell then hands the same dead token to
 *  the page that loads next — which fails the same way, over and over. */
export function clearToken(): Promise<void> {
  removeScoped(TOKEN_KEY)
  if (!isTauri()) return Promise.resolve()
  return invoke('clear_auth_token')
    .then(() => undefined)
    .catch(() => undefined)
}

/** Settle which session this desktop window comes up in.
 *
 *  The shell decides, and its answer replaces whatever is in webview storage. A window carries the
 *  storage of whoever was in it last, and letting that stand is how typing a server address landed
 *  straight back in a session the user was stepping away from. There are three ways a window
 *  arrives signed in — a session restored at launch, a duplicated tab, an account picked at the
 *  entry screen — and the shell knows about all three before the page loads. Anything else means
 *  the login screen.
 *
 *  Returns whatever this window ends up with. No-op in a browser. */
export async function syncTokenWithShell(): Promise<string | null> {
  if (!isTauri()) return null
  const mine = readScoped(TOKEN_KEY)
  try {
    const token = await invoke<string | null>('resolve_window_login')
    if (token) {
      if (token !== mine) writeScoped(TOKEN_KEY, token)
      return token
    }
    if (mine) removeScoped(TOKEN_KEY)
    return null
  } catch (e) {
    console.warn('[auth] 토큰 동기화 실패', e)
    return mine
  }
}

// ── Org scoping (multi-tenancy) ────────────────────────────────────────
// The active org travels on every request as the X-Org-Id header (see api() below). The backend's
// softOrgContext verifies membership and exposes it as req.activeOrgId to scope /manage and friends.
// orgStore persists activeOrgId per session and user (issue-tracker.activeOrgId) — see utils/windowSession.
const ACTIVE_ORG_STORAGE_KEY = 'issue-tracker.activeOrgId'

export function getActiveOrgId(): string | null {
  return readForUser(ACTIVE_ORG_STORAGE_KEY, 'session')
}

// ── Anonymous (signed-out) read-only mode ─────────────────────────────────
// Enabled by the public project view (/public/<prefix>). In this mode a stray authenticated call
// returning 401 does not force a redirect to /login — anonymous visitors aren't kicked out.
let publicReadonlyMode = false
// Policy pages (/privacy, /term, /terms) are public; matched exactly so an org slug such as
// /terminal is not exempted.
const POLICY_PATHS = new Set(['/privacy', '/term', '/terms'])
export function setPublicReadonly(on: boolean) { publicReadonlyMode = on }
export function isPublicReadonly(): boolean { return publicReadonlyMode }

export type ApiOptions = RequestInit & { silent?: boolean; retriedLogin?: boolean }

// The Standalone server has no login screen to fall back to, so a refused token (the server's
// tokenVersion moved on) is replaced by the app and the request tried once more. One renewal at a
// time: a page that fails several calls at once needs one new token.
let renewingLogin: Promise<boolean> | null = null
function renewStandaloneLogin(): Promise<boolean> {
  renewingLogin ??= invoke<string>('standalone_renew_login')
    .then((token) => {
      setToken(token)
      return true
    })
    .catch(() => false)
    .finally(() => {
      renewingLogin = null
    })
  return renewingLogin
}

/** Called after every write the server accepted, with its path. See `onApiWrite`. */
type WriteListener = (path: string) => void
const writeListeners = new Set<WriteListener>()

/**
 * Hears about successful writes without the call sites knowing (IST-28 — a personal trigger may
 * fire on any of them). Returns the unsubscribe.
 */
export function onApiWrite(listener: WriteListener): () => void {
  writeListeners.add(listener)
  return () => { writeListeners.delete(listener) }
}

export async function api<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const { silent, retriedLogin, ...init } = options
  const token = getToken()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Language': getLocale(),
    ...(init.headers as Record<string, string> || {}),
  }
  if (token) headers['Authorization'] = `Bearer ${token}`
  // V1 routes (/manage and friends) carry no orgId in the URL, so the active org travels in the X-Org-Id header.
  // The backend's softOrgContext verifies membership and uses it as req.activeOrgId for org scoping.
  const activeOrgIdHeader = getActiveOrgId()
  if (activeOrgIdHeader && !headers['X-Org-Id']) headers['X-Org-Id'] = activeOrgIdHeader

  if (!silent) pendingRequests.value++
  try {
    const res = await fetch(`${BASE_URL}${path}`, { ...init, headers })
    // Sliding refresh: replace token if a new one arrives in the response header
    const newToken = res.headers.get('X-New-Token')
    if (newToken) setToken(newToken)
    // When the response isn't JSON — a CDN or proxy swapping an API error for the SPA's index.html, say —
    // res.json() throws SyntaxError("Unexpected token '<'") and the real cause is lost. Convert it into an
    // explicit error carrying the status code, so the screen and logs show what happened.
    let json: any
    try {
      json = await res.json()
    } catch {
      const err = new Error(
        res.status >= 500
          ? '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
          : '서버 응답을 해석할 수 없습니다. 잠시 후 다시 시도해 주세요.'
      )
      ;(err as any).statusCode = res.status
      ;(err as any).errorCode = 'NON_JSON_RESPONSE'
      throw err
    }

    if (!res.ok || !json.success) {
      const err = new Error(json.message || 'API 오류')
      ;(err as any).statusCode = res.status
      ;(err as any).errorCode = json.error?.code
      ;(err as any).data = json.data
      if (res.status === 401 && isStandalone.value && isTauri() && !retriedLogin && (await renewStandaloneLogin())) {
        return await api<T>(path, { ...options, retriedLogin: true })
      }
      if (res.status === 401 && !suppressAuthRedirect && !publicReadonlyMode && typeof window !== 'undefined' && !window.location.pathname.startsWith('/login') && !window.location.pathname.startsWith('/signup') && !window.location.pathname.startsWith('/oauth') && !POLICY_PATHS.has(window.location.pathname)) {
        // Settled before leaving: the desktop shell has to hear that this token is dead, or the
        // login page it is about to load gets handed the same one back.
        void clearToken().then(() => {
          window.location.href = '/login'
        })
      }
      throw err
    }

    if (init.method && init.method !== 'GET') {
      for (const listener of writeListeners) {
        try { listener(path) } catch { /* a listener never fails the request */ }
      }
    }
    return json.data
  } finally {
    if (!silent) pendingRequests.value = Math.max(0, pendingRequests.value - 1)
  }
}

export const get = <T = any>(path: string, opts?: { silent?: boolean }) => api<T>(path, opts as ApiOptions)
// `headers` is merged into the defaults by api() above — used for per-call headers such as
// Idempotency-Key, which the widget client already sends on every POST.
export const post = <T = any>(path: string, body: any, opts?: { silent?: boolean; headers?: Record<string, string> }) => api<T>(path, { method: 'POST', body: JSON.stringify(body), ...opts })
export const patch = <T = any>(path: string, body: any, opts?: { silent?: boolean }) => api<T>(path, { method: 'PATCH', body: JSON.stringify(body), ...opts })
export const put = <T = any>(path: string, body: any, opts?: { silent?: boolean }) => api<T>(path, { method: 'PUT', body: JSON.stringify(body), ...opts })
export const del = <T = any>(path: string, opts?: { silent?: boolean }) => api<T>(path, { method: 'DELETE', ...opts })
