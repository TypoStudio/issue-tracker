// Org plugins (IST-60) — install records, bundles and the per-plugin runtime context.
// Every call is org-scoped through the X-Org-Id header client.ts already sends.
import type { Issue } from '@/types/issue'
import { api, get, post, patch, put, del } from '@/api/client'

export const PLUGIN_PERMISSIONS = [
  'issues:read',
  'issues:create',
  'issues:assign',
  'comments:write',
  'pluginData',
] as const
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number]

export interface PluginPageDef {
  key: string
  title: string
  file: string
  menu?: boolean
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  pages: PluginPageDef[]
  permissions: string[]
  updateFields: string[]
  /** Labels the app shows on an issue from this plugin's own pluginData (e.g. mode = insert → 끼워넣기). */
  issueBadges?: PluginIssueBadge[]
}

export interface PluginIssueBadge {
  field: string
  equals: string | number | boolean
  label: string
}


export interface PluginSettings {
  audience: { all: boolean; teamIds: string[]; userIds: string[] }
  projectIds: string[]
  /** Target teams: their members' issues in any project show on the plugin calendar. */
  teamIds?: string[]
}

export interface Plugin {
  id: string
  name: string
  version: string
  /** The bundle currently stored. Approval is pinned to it (409 if it changed meanwhile). */
  bundleId: string
  status: 'active' | 'pending'
  enabled: boolean
  manifest: PluginManifest
  approvedPermissions: string[]
  /** Pending only: permissions the new version asks for that were never approved. */
  addedPermissions: string[]
  settings: PluginSettings
  warnings: string[]
  installedBy?: string
  installedAt?: string
  updatedAt?: string
}

/** Menu entry for the sidebar — only plugins I am audience of, active and enabled. */
export interface PluginMenu {
  id: string
  name: string
  version: string
  pages: { key: string; title: string }[]
}

export interface PluginContext {
  plugin: {
    id: string
    name: string
    version: string
    pages: { key: string; title: string; menu?: boolean }[]
    permissions: string[]
    updateFields: string[]
  }
  me: { userId: string; name: string; email: string }
  roles: { audience: boolean; operator: boolean }
  projects: { id: string; name: string; prefix: string; teamId: string }[]
  lang: string
}

export interface PluginBundle {
  manifest: PluginManifest
  pages: Record<string, string>
}

export const defaultPluginSettings = (): PluginSettings => ({
  audience: { all: false, teamIds: [], userIds: [] },
  projectIds: [],
  teamIds: [],
})

/** Badge rules of the org's running plugins — any member may read them (the calendar list uses them). */
export const listPluginBadges = () =>
  get<{ pluginId: string; rules: PluginIssueBadge[] }[]>('/plugins/badges', { silent: true })
export const listMyPlugins = () => get<PluginMenu[]>('/plugins', { silent: true })
export const listManagedPlugins = () => get<Plugin[]>('/plugins/manage')
export const installPlugin = (body: PluginBundle & { settings?: PluginSettings }) => post<Plugin>('/plugins', body)
export const updatePlugin = (id: string, body: { enabled?: boolean; settings?: PluginSettings }) =>
  patch<Plugin>(`/plugins/${encodeURIComponent(id)}`, body)
export const replacePluginBundle = (id: string, body: PluginBundle) =>
  put<Plugin>(`/plugins/${encodeURIComponent(id)}/bundle`, body)
export const approvePlugin = (id: string, bundleId: string) => post<Plugin>(`/plugins/${encodeURIComponent(id)}/approve`, { bundleId })
export const deletePlugin = (id: string) => del<{ id: string }>(`/plugins/${encodeURIComponent(id)}`)

// Runtime calls are tagged with X-Plugin-Id so the server can record "via plugin X".
export const pluginHeaders = (pluginId: string) => ({ 'X-Plugin-Id': pluginId })

/** The plugin calendar's issues: target projects + target-team members' issues anywhere, dated in [from, to]. */
export const getPluginCalendar = (id: string, from: string, to: string) =>
  get<Issue[]>(`/plugins/${encodeURIComponent(id)}/calendar?from=${from}&to=${to}`, { silent: true })
export const getPluginContext = (id: string) =>
  api<PluginContext>(`/plugins/${encodeURIComponent(id)}/context`, { headers: pluginHeaders(id) })
export const getPluginPage = (id: string, pageKey: string) =>
  api<{ pageKey: string; title: string; html: string }>(
    `/plugins/${encodeURIComponent(id)}/pages/${encodeURIComponent(pageKey)}`,
    { headers: pluginHeaders(id) },
  )

// Drafts — versions an agent saved through MCP save_plugin_draft, waiting for an admin to preview
// and install (or apply over the installed plugin of the same id).
export interface PluginDraft {
  id: string
  name: string
  version: string
  manifest: PluginManifest
  warnings: string[]
  issueCode: string | null
  updatedBy?: string
  updatedAt?: string
  /** A plugin with this id is installed — installing the draft replaces its bundle. */
  installed: boolean
  /** Installed only: permissions the draft asks for that the installed plugin was never granted. */
  addedPermissions: string[]
}

export const listPluginDrafts = () => get<PluginDraft[]>('/plugins/drafts', { silent: true })
export const getDraftPage = (id: string, pageKey: string) =>
  get<{ pageKey: string; title: string; html: string }>(
    `/plugins/drafts/${encodeURIComponent(id)}/pages/${encodeURIComponent(pageKey)}`,
    { silent: true },
  )
export const installPluginDraft = (id: string, settings?: PluginSettings) =>
  post<Plugin>(`/plugins/drafts/${encodeURIComponent(id)}/install`, settings ? { settings } : {})
/** manifest + page HTML by file name — the installed bundle, or with `draft` the saved draft. Admin only. */
export const getPluginSource = (id: string, opts: { draft?: boolean } = {}) =>
  get<{ manifest: PluginManifest; pages: Record<string, string> }>(
    `/plugins/${encodeURIComponent(id)}/source${opts.draft ? '?draft=1' : ''}`,
    { silent: true },
  )
export const deletePluginDraft = (id: string) => del<{ id: string }>(`/plugins/drafts/${encodeURIComponent(id)}`)

/** The dedicated opening prompt of a plugin build session (server-rendered, same text as MCP build-plugin). */
export const getPluginBuilderPrompt = (q: { pluginId: string; name?: string; installedVersion?: string | null; draftVersion?: string | null; request?: string }) => {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v) qs.set(k, String(v))
  return get<{ prompt: string }>(`/plugins/builder-prompt?${qs.toString()}`)
}

// Bundle readers live in a module without the API client so they can be unit-tested on their own.
export { readBundleFiles, readBundleSources, readBundleZip, type BundleSource } from '@/plugins-host/bundle'
