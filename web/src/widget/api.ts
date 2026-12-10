// The panel's own API client.
//
// `@/api/client` is not reused here: it reads the tracker session out of window-scoped storage,
// syncs tokens with the desktop shell, and on a 401 navigates the SPA to /login. Inside an iframe on
// someone else's page none of that is right — the panel carries its own widget token and must never
// take the surrounding page anywhere.

const BASE_URL = import.meta.env.VITE_API_URL || '/api'

export interface WidgetSession {
  token: string
  orgId: string
  expiresAt: string
  /** Whose account the panel is holding. Shown next to sign-out. */
  userName?: string
  /** Presigned profile photo. Expires before the session does, so treat it as optional. */
  userAvatar?: string | null
  /** The avatar's own colour and the ring of the team the member belongs to. */
  userColor?: string | null
  teamColor?: string | null
}

const STORAGE_KEY = 'it-widget-session'

export function readSession(): WidgetSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as WidgetSession
    if (!parsed?.token) return null
    if (parsed.expiresAt && Date.parse(parsed.expiresAt) < Date.now()) return null
    return parsed
  } catch {
    return null
  }
}

export function writeSession(session: WidgetSession | null) {
  try {
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    else localStorage.removeItem(STORAGE_KEY)
  } catch { /* storage disabled in this partition — the panel just asks for sign-in again */ }
}

export class WidgetApiError extends Error {
  status: number
  code: string | null
  constructor(message: string, status: number, code: string | null) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface RequestOptions {
  method?: string
  body?: unknown
  /** The host page's origin, echoed so the server can check it against the allowlist. */
  hostOrigin?: string
  session?: WidgetSession | null
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {}
  const session = opts.session !== undefined ? opts.session : readSession()
  if (session?.token) headers.Authorization = `Bearer ${session.token}`
  if (session?.orgId) headers['X-Org-Id'] = session.orgId
  if (opts.hostOrigin) headers['X-Widget-Origin'] = opts.hostOrigin

  let body: BodyInit | undefined
  if (opts.body instanceof FormData) {
    body = opts.body
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  // A retried submit must not file the issue twice; the server's idempotency middleware keys on this.
  if (opts.method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID()

  const res = await fetch(`${BASE_URL}${path}`, { method: opts.method || 'GET', headers, body })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.success) {
    throw new WidgetApiError(json?.message || `HTTP ${res.status}`, res.status, json?.error?.code || null)
  }
  return json.data as T
}

export interface WidgetConfig {
  orgId: string
  orgName: string | null
  orgSlug: string | null
  projectName: string | null
  name: string | null
  defaults: { type: string | null; priority: string | null; tags: string[] }
  types: Array<{ key: string; label: string; color: string | null }>
  statuses: Array<{ key: string; label: string; color: string | null }>
  resolutions: Array<{ key: string; label: string; color: string | null }>
  locale: string
  originAllowed: boolean
}

export interface PageIssue {
  id: string
  code: string
  title: string
  status: string | null
  resolution: string | null
  priority: string | null
  type: string | null
  createdAt: string | null
  updatedAt: string | null
  relation: Array<'reporter' | 'assignee' | 'watcher'>
}

export interface IssueDetail extends PageIssue {
  description: string
  widget: { pageUrl?: string; pageTitle?: string } | null
  attachments: Array<{ id: string; fileName: string; contentType: string | null; url: string | null }>
  commentCount: number
}

export interface IssueComment {
  id: string
  userId: string | null
  userName: string | null
  importedMarker?: boolean
  content: string
  createdAt: string | null
}

export const widgetApi = {
  config: (key: string, hostOrigin: string) =>
    request<WidgetConfig>(`/widget/config?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(hostOrigin)}`, { session: null }),

  pageIssues: (key: string, hostOrigin: string, url: string) =>
    request<{ items: PageIssue[] }>(
      `/widget/page-issues?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(hostOrigin)}&url=${encodeURIComponent(url)}`,
      { hostOrigin },
    ),

  issue: (key: string, hostOrigin: string, code: string) =>
    request<IssueDetail>(`/widget/issues/${encodeURIComponent(code)}?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(hostOrigin)}`, { hostOrigin }),

  comments: (key: string, hostOrigin: string, code: string) =>
    request<{ items: IssueComment[] }>(
      `/widget/issues/${encodeURIComponent(code)}/comments?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(hostOrigin)}`,
      { hostOrigin },
    ),

  addComment: (key: string, hostOrigin: string, code: string, content: string) =>
    request<IssueComment>(`/widget/issues/${encodeURIComponent(code)}/comments`, {
      method: 'POST',
      hostOrigin,
      body: { key, origin: hostOrigin, content },
    }),

  editorImage: (key: string, hostOrigin: string, fileName: string, contentType: string) =>
    request<{ uploadUrl: string; viewUrl: string; s3Key: string; contentType?: string }>('/widget/editor/image-upload', {
      method: 'POST',
      hostOrigin,
      body: { key, origin: hostOrigin, fileName, contentType },
    }),

  signOut: (hostOrigin: string) =>
    request<{ revoked: boolean }>('/widget/signout', { method: 'POST', hostOrigin, body: {} }),

  createIssue: (form: FormData, hostOrigin: string) =>
    request<{ id: string; code: string; attachmentFailed: boolean }>('/widget/issues', {
      method: 'POST',
      hostOrigin,
      body: form,
    }),
}
