// The host side of the plugin bridge (IST-60 §3).
//
// These checks are convenience limits, not a security boundary: the sandbox (no token) and the
// server's own permission checks are the boundary. They keep a plugin inside what its manifest
// declared and inside the target projects of its install settings.
import type { PluginContext } from '@/api/plugins'

export interface BridgeError {
  code: string
  message: string
}

export class PluginBridgeError extends Error {
  code: string
  constructor(code: string, message?: string) {
    super(message || code)
    this.code = code
  }
}

type Json = any

/** HTTP calls made on the plugin's behalf. Implementations add the X-Plugin-Id header. */
export interface BridgeHttp {
  get(path: string): Promise<Json>
  post(path: string, body: Json): Promise<Json>
  patch(path: string, body: Json): Promise<Json>
  put(path: string, body: Json): Promise<Json>
  del(path: string): Promise<Json>
}

export interface BridgeDeps {
  pluginId: string
  context: PluginContext
  /** Params handed over by `it.ui.openPage`, exposed as `context().params`. */
  params: Record<string, unknown>
  http: BridgeHttp
  users(): { id: string; name: string; teamId: string; color?: string }[]
  teams(): { id: string; name: string; color?: string }[]
  openPage(pageKey: string, params: Record<string, unknown>): void
  /** Opens the tracker's own calendar (the timeline page in calendar mode) over the plugin's targets. */
  openCalendar?(): void
  toast(message: string): void
  /** Shows the tracker's own view of an issue (the app-level issue modal). Optional for hosts that have none. */
  openIssue?(code: string, issue: any): void
  /**
   * The tracker's daily workload check (IST-65), shown by the host — outside the sandbox — before a
   * plugin changes an issue's schedule, assignees, status or priority. false = the user cancelled;
   * null = nothing to do; otherwise `dates` (if the issue itself had to move) and `apply`, which
   * pushes the other issues once this one is saved. Absent in preview.
   */
  checkWorkload?(draft: any, userIds?: string[]): Promise<false | null | {
    dates: { startDate: string; endDate: string } | null
    apply(cause: { issueId: string; code?: string | null; title?: string | null }): Promise<void>
  }>
}

// Which manifest permission each method needs. Methods missing here need none.
export const METHOD_PERMISSIONS: Record<string, string> = {
  'ui.openIssue': 'issues:read',
  'ui.openCalendar': 'issues:read',
  'users.list': 'issues:read',
  'teams.list': 'issues:read',
  'projects.list': 'issues:read',
  'issues.search': 'issues:read',
  'issues.get': 'issues:read',
  'issues.create': 'issues:create',
  'issues.assign': 'issues:assign',
  'comments.add': 'comments:write',
  'pluginData.get': 'pluginData',
  'pluginData.set': 'pluginData',
}

// Search filters passed through to /manage/issues/search. projectId is handled separately.
const SEARCH_KEYS = [
  'keyword', 'status', 'type', 'priority', 'tag', 'assigneeId', 'parentId', 'includeSubIssues',
  'startAfter', 'startBefore', 'endAfter', 'endBefore', 'createdAfter', 'createdBefore',
  'sortBy', 'sortOrder', 'page', 'pageSize', 'full',
]
// Fields issues.create may set. Assignees are never among them (D6).
const CREATE_KEYS = ['title', 'description', 'startDate', 'endDate', 'type', 'priority', 'tags']
const ASSIGNEE_KEYS = ['assigneeId', 'assigneeIds']
// Changes that can overfill someone's day and so go through the daily workload check (IST-65).
const LOAD_KEYS = ['startDate', 'endDate', 'status', 'priority', 'workMinutes', ...ASSIGNEE_KEYS]

const enc = encodeURIComponent

export function createPluginBridge(deps: BridgeDeps) {
  const { pluginId, context, http } = deps
  const permissions = new Set(context.plugin.permissions || [])
  const projectIds = new Set((context.projects || []).map((p) => p.id))
  // issue id → project id, learned from every issue this bridge has handed to the plugin.
  const issueProjects = new Map<string, string>()

  const need = (perm: string) => {
    if (!permissions.has(perm)) throw new PluginBridgeError('PERMISSION_DENIED', `Permission "${perm}" is not granted`)
  }
  const inScope = (projectId: unknown) => {
    if (typeof projectId !== 'string' || !projectIds.has(projectId)) {
      throw new PluginBridgeError('OUT_OF_SCOPE', 'The issue is outside the plugin\'s target projects')
    }
    return projectId
  }

  // Accepts an issue id seen before, or `{ projectId, id }`.
  const resolveIssue = (ref: unknown): { projectId: string; id: string } => {
    if (ref && typeof ref === 'object') {
      const r = ref as { projectId?: unknown; id?: unknown }
      if (typeof r.id !== 'string' || !r.id) throw new PluginBridgeError('BAD_REQUEST', 'Issue id is required')
      return { projectId: inScope(r.projectId), id: r.id }
    }
    if (typeof ref !== 'string' || !ref) throw new PluginBridgeError('BAD_REQUEST', 'Issue id is required')
    const projectId = issueProjects.get(ref)
    if (!projectId) {
      throw new PluginBridgeError('UNKNOWN_ISSUE', 'Unknown issue id — load it with it.issues.get/search first, or pass { projectId, id }')
    }
    return { projectId: inScope(projectId), id: ref }
  }

  // What the plugin sees of an issue: only its own pluginData entry.
  const exposeIssue = (issue: any) => {
    if (!issue || typeof issue !== 'object') return issue
    if (issue.id && issue.projectId) issueProjects.set(issue.id, issue.projectId)
    const own = issue.pluginData && typeof issue.pluginData === 'object' ? issue.pluginData[pluginId] ?? null : null
    return { ...issue, pluginData: own }
  }

  const assigneesOf = (i: any): string[] =>
    Array.isArray(i?.assigneeIds) && i.assigneeIds.length ? i.assigneeIds : (i?.assigneeId ? [i.assigneeId] : [])

  // Runs the host's workload check around a PATCH: the user confirms (or cancels) in the tracker's
  // own dialog, the issue may get new dates, and the issues it pushes move after it is saved —
  // exactly as when the same change is made in the tracker.
  const patchWithWorkload = async (projectId: string, id: string, body: Record<string, unknown>, newAssignees?: (cur: any) => string[]) => {
    const path = `/manage/issues/${enc(projectId)}/${enc(id)}`
    if (!deps.checkWorkload || !Object.keys(body).some((k) => LOAD_KEYS.includes(k))) return http.patch(path, body)
    const cur = await http.get(path)
    const userIds = newAssignees ? newAssignees(cur) : undefined
    const res = userIds && !userIds.length ? null : await deps.checkWorkload({ ...cur, ...body, id, projectId }, userIds)
    if (res === false) throw new PluginBridgeError('CANCELLED', 'The change was cancelled at the daily workload check')
    const saved = await http.patch(path, res?.dates ? { ...body, ...res.dates } : body)
    await res?.apply({ issueId: id, code: saved?.code ?? cur?.code, title: saved?.title ?? cur?.title })
    return saved
  }

  const pick = (src: any, keys: string[]) => {
    const out: Record<string, unknown> = {}
    if (!src || typeof src !== 'object') return out
    for (const k of keys) if (src[k] !== undefined) out[k] = src[k]
    return out
  }

  const handlers: Record<string, (p: any) => Promise<unknown> | unknown> = {
    me: () => context.me,
    context: () => ({ ...context, params: deps.params }),
    'users.list': () => deps.users(),
    'teams.list': () => deps.teams(),
    'projects.list': () => context.projects,

    'issues.search': async (q: any) => {
      const query = pick(q, SEARCH_KEYS)
      let ids: string[]
      if (q && q.projectId !== undefined && q.projectId !== null && q.projectId !== '') {
        const requested = (Array.isArray(q.projectId) ? q.projectId : String(q.projectId).split(','))
          .map((s: unknown) => String(s).trim())
          .filter(Boolean)
        requested.forEach(inScope)
        ids = requested
      } else {
        ids = [...projectIds]
      }
      if (!ids.length) return { items: [], page: 1, pageSize: 0, total: 0, totalPages: 0 }
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(query)) if (v !== null && v !== '') qs.set(k, String(v))
      qs.set('projectId', ids.join(','))
      const data = await http.get(`/manage/issues/search?${qs.toString()}`)
      return { ...data, items: (data?.items || []).map(exposeIssue) }
    },

    'issues.get': async (p: any) => {
      const code = p?.code
      if (typeof code !== 'string' || !code) throw new PluginBridgeError('BAD_REQUEST', 'Issue code is required')
      const issue = await http.get(`/issues/${enc(code)}`)
      inScope(issue?.projectId)
      return exposeIssue(issue)
    },

    'issues.create': async (p: any) => {
      const projectId = inScope(p?.projectId)
      if (typeof p?.title !== 'string' || !p.title.trim()) throw new PluginBridgeError('BAD_REQUEST', 'Title is required')
      const withData = p.pluginData !== undefined && p.pluginData !== null
      // Checked before creating, so a missing permission does not leave a half-made request behind.
      if (withData) need('pluginData')
      const body = { ...pick(p, CREATE_KEYS), projectId }
      const created = await http.post('/manage/issues', body)
      if (withData && created?.id) {
        const res = await http.put(`/plugins/${enc(pluginId)}/issue-data/${enc(projectId)}/${enc(created.id)}`, { data: p.pluginData })
        created.pluginData = { ...(created.pluginData || {}), [pluginId]: res?.data ?? p.pluginData }
      }
      return exposeIssue(created)
    },

    'issues.update': async (p: any) => {
      const { projectId, id } = resolveIssue(p?.id)
      const patch = p?.patch && typeof p.patch === 'object' ? p.patch : {}
      const allowed = new Set((context.plugin.updateFields || []).filter((f) => !ASSIGNEE_KEYS.includes(f)))
      const keys = Object.keys(patch)
      if (!keys.length) throw new PluginBridgeError('BAD_REQUEST', 'Nothing to update')
      const denied = keys.filter((k) => !allowed.has(k))
      if (denied.length) throw new PluginBridgeError('FIELD_NOT_ALLOWED', `Not in updateFields: ${denied.join(', ')}`)
      return exposeIssue(await patchWithWorkload(projectId, id, patch))
    },

    'issues.assign': async (p: any) => {
      if (!context.roles?.operator) throw new PluginBridgeError('NOT_OPERATOR', 'Only operators can assign issues')
      const { projectId, id } = resolveIssue(p?.id)
      const input = p?.input || {}
      const assigneeIds = Array.isArray(input.assigneeIds) ? input.assigneeIds.filter((x: unknown) => typeof x === 'string' && x) : null
      if (!assigneeIds) throw new PluginBridgeError('BAD_REQUEST', 'assigneeIds must be an array')
      const body: Record<string, unknown> = { assigneeIds, assigneeId: assigneeIds[0] || '' }
      if (input.startDate !== undefined) body.startDate = input.startDate
      if (input.endDate !== undefined) body.endDate = input.endDate
      // Only the newly added assignees are checked, as in the tracker's own assignee menu.
      return exposeIssue(await patchWithWorkload(projectId, id, body, (cur) => assigneeIds.filter((u: string) => !assigneesOf(cur).includes(u))))
    },

    'comments.add': async (p: any) => {
      const { projectId, id } = resolveIssue(p?.id)
      const content = typeof p?.body === 'string' ? p.body : ''
      if (!content.trim()) throw new PluginBridgeError('BAD_REQUEST', 'Comment body is required')
      const commentId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}`
      return http.post(`/manage/issues/${enc(projectId)}/${enc(id)}/comments`, { id: commentId, content, attachments: [] })
    },

    'pluginData.get': async (p: any) => {
      const { projectId, id } = resolveIssue(p?.id)
      const res = await http.get(`/plugins/${enc(pluginId)}/issue-data/${enc(projectId)}/${enc(id)}`)
      return res?.data ?? null
    },

    'pluginData.set': async (p: any) => {
      const { projectId, id } = resolveIssue(p?.id)
      const res = await http.put(`/plugins/${enc(pluginId)}/issue-data/${enc(projectId)}/${enc(id)}`, { data: p?.data ?? null })
      return res?.data ?? null
    },

    'ui.openPage': (p: any) => {
      const pageKey = p?.pageKey
      if (typeof pageKey !== 'string' || !context.plugin.pages.some((pg) => pg.key === pageKey)) {
        throw new PluginBridgeError('NOT_FOUND', 'Unknown page')
      }
      deps.openPage(pageKey, p?.params && typeof p.params === 'object' ? p.params : {})
      return true
    },
    'ui.toast': (p: any) => {
      deps.toast(String(p?.message ?? '').slice(0, 300))
      return true
    },
    // Opens the tracker's issue view — e.g. right after issues.create — instead of the plugin
    // drawing its own copy. Same scope rule as issues.get: only issues of the target projects.
    'ui.openIssue': async (p: any) => {
      const code = p?.code
      if (typeof code !== 'string' || !code) throw new PluginBridgeError('BAD_REQUEST', 'Issue code is required')
      if (!deps.openIssue) throw new PluginBridgeError('NOT_SUPPORTED', 'This host cannot open issues')
      const issue = await http.get(`/issues/${enc(code)}`)
      inScope(issue?.projectId)
      deps.openIssue(code, issue)
      return true
    },
    // Opens the tracker's calendar instead of the plugin drawing one: every issue of the target
    // projects and of the target teams' members (the install settings decide which, not the page).
    'ui.openCalendar': () => {
      if (!deps.openCalendar) throw new PluginBridgeError('NOT_SUPPORTED', 'This host cannot open the calendar')
      deps.openCalendar()
      return true
    },
  }


  /** Runs one bridge call. Rejects with a PluginBridgeError (or the API error) on failure. */
  async function call(method: string, params: unknown): Promise<unknown> {
    const handler = Object.prototype.hasOwnProperty.call(handlers, method) ? handlers[method] : undefined
    if (!handler) throw new PluginBridgeError('UNKNOWN_METHOD', `Unknown method: ${method}`)
    const perm = METHOD_PERMISSIONS[method]
    if (perm) need(perm)
    return handler(params)
  }

  return { call }
}

/** Maps any failure into the wire error shape. */
export function toBridgeError(e: unknown): BridgeError {
  const err = e as { code?: unknown; errorCode?: unknown; statusCode?: unknown; message?: unknown }
  const code =
    (typeof err?.code === 'string' && err.code) ||
    (typeof err?.errorCode === 'string' && err.errorCode) ||
    (typeof err?.statusCode === 'number' ? `HTTP_${err.statusCode}` : 'ERROR')
  return { code, message: typeof err?.message === 'string' ? err.message : String(e) }
}

/** Validates the shape of an incoming bridge request. */
export function isPluginRequest(data: unknown): data is { it: 'plugin/1'; id: string; method: string; params?: unknown } {
  const d = data as { it?: unknown; id?: unknown; method?: unknown }
  return !!d && typeof d === 'object' && d.it === 'plugin/1' && typeof d.id === 'string' && d.id.length <= 64 && typeof d.method === 'string'
}
