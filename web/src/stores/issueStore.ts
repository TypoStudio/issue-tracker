import { computed, ref, watch } from 'vue'
import { defineStore, acceptHMRUpdate } from 'pinia'
import type { Assignee, Issue, IssuePriority, IssueStatus, IssueType, Project, Release, Team, WorkloadResult } from '@/types/issue'
import { statusLabelMap, statusHexMap, statusToneMap, statusCategoryMap, syncStatusTone, typeLabelMap, typeHexMap, resolutionLabelMap, resolutionHexMap, getStatusCategory } from '@/utils/issue'
import { get, post, patch, put, del, getActiveOrgId, setPublicReadonly } from '@/api/client'
import { useAuthStore } from '@/stores/authStore'
import { compareText } from '@/i18n/format'
import { i18n } from '@/i18n'
import { useDialogStore } from '@/stores/dialogStore'

const priorityOptions: IssuePriority[] = ['urgent', 'critical', 'high', 'medium', 'low']
const ISSUE_CACHE_LIMIT = 1500

export const useIssueStore = defineStore('issue', () => {
  const issues = ref<Issue[]>([])
  const assignees = ref<Assignee[]>([])
  const teams = ref<Team[]>([])
  const selectedTeamId = ref(localStorage.getItem('selectedTeamId') || '')
  watch(selectedTeamId, (v) => { if (v) localStorage.setItem('selectedTeamId', v); else localStorage.removeItem('selectedTeamId') })
  const projectScope = ref<'mine' | 'all'>(((localStorage.getItem('projectScope') as 'mine' | 'all') || 'mine'))
  watch(projectScope, (v) => { localStorage.setItem('projectScope', v) })
  const teamScope = ref<'mine' | 'all'>(((localStorage.getItem('teamScope') as 'mine' | 'all') || 'mine'))
  watch(teamScope, (v) => { localStorage.setItem('teamScope', v) })
  const projects = ref<Project[]>([])
  const statusOptions = ref<IssueStatus[]>([])
  const typeOptions = ref<IssueType[]>([])
  // Resolution (해결상태) keys — a separate axis from status; required when an issue moves to done.
  const resolutionOptions = ref<string[]>([])

  // ── Anonymous (logged-out) read-only mode ──
  // loadPublicMeta turns this on when entering /public/<prefix>. While on, every data loader
  // routes through /api/public/* and every mutation is ignored as a last line of defense.
  // publicPrefix routes single-issue and attachment reads to the code-based public endpoints.
  const readOnly = ref(false)
  const publicPrefix = ref('')
  // Org slug from the public address (/<slug>/public/<prefix>). Sent as ?org= so the prefix is looked
  // up in that org only — another org's public project with the same prefix cannot shadow it.
  const publicPrefixOrg = ref('')
  // /public/projects/<prefix><sub>, with the org scope (and an optional query string) appended.
  const publicProjectPath = (sub = '', query = '') => {
    const params = new URLSearchParams(query)
    if (publicPrefixOrg.value) params.set('org', publicPrefixOrg.value)
    const qs = params.toString()
    return `/public/projects/${encodeURIComponent(publicPrefix.value)}${sub}${qs ? `?${qs}` : ''}`
  }
  // Org-wide anonymous public mode. When non-empty, data loaders route through
  // /public/orgs/<slug>/*.
  // (publicPrefix is only for the legacy single-project public path, /public/<prefix>.)
  const publicOrgSlug = ref('')
  // Org info (name and avatar) shown in the public view's sidebar. Filled in by loadPublicMeta.
  const publicOrg = ref<{ id: string; name: string | null; slug: string | null; avatarUrl: string | null; avatarColor: string | null } | null>(null)
  // Base path for public routes — /<slug>/public/<prefix> when an org slug exists, otherwise
  // /public/<prefix>. Keeps the org slug in the address as the user navigates the public view.
  const publicBasePath = computed(() => {
    const slug = publicOrg.value?.slug
    return slug ? `/${slug}/public/${publicPrefix.value}` : `/public/${publicPrefix.value}`
  })
  // Called when returning to authenticated mode — clears the public-mode flags and client guards.
  const exitPublicMode = () => { readOnly.value = false; publicPrefix.value = ''; publicPrefixOrg.value = ''; publicOrgSlug.value = ''; publicOrg.value = null; setPublicReadonly(false) }
  const releases = ref<Release[]>([])
  const loading = ref(false)
  const metaLoaded = ref(false) // whether loadMeta has succeeded once; reset on org switch or logout, and used by the router guard to decide on a reload
  const loadingProgress = ref(0)
  const loadingStep = ref('')

  // Dashboard aggregation cache
  interface DashboardStats {
    totals: { total: number; dueSoon: number; overdue: number; createdThisWeek: number; unassigned: number }
    byPriority: Record<string, number>
    byProjectStatus: Record<string, Record<string, number>>
    byAssignee: Record<string, { total: number; done: number; dueSoon: number; overdue: number; createdThisWeek: number; inProgress: any[]; statusCounts: Record<string, number>; byPriority: Record<string, number> }>
    byReporter?: Record<string, number>
    byReleaseCount: Record<string, number>
    urgent: any[]
    recent: any[]
  }
  const dashboardStats = ref<DashboardStats | null>(null)

  // Lightweight aggregation for sidebar only (current user scope)
  interface SidebarStats {
    my: { todo: number; doing: number; dueSoon: number; overdue: number }
    projects: { projectId: string; open: number }[]
  }
  const sidebarStats = ref<SidebarStats | null>(null)
  // Increments on every issue mutation. Views with server-page caches watch this value to trigger a reload.
  const issueMutationCount = ref(0)
  // Increments only once the server has confirmed a mutation (or a rollback). Server-side aggregates
  // (sidebar counts) watch this instead — refetching at the optimistic stage returns the pre-save value.
  const issueSavedCount = ref(0)
  const bumpIssueMutation = (opts: { optimistic?: boolean } = {}) => {
    issueMutationCount.value++
    if (!opts.optimistic) issueSavedCount.value++
  }

  // Scope the user (member) list to the active org. Just as V1 /manage is org-scoped through the
  // X-Org-Id header, an active org always means ?orgId so only that org's members come back.
  // With no active org — single-tenant mode, or right after boot — the call stays global, which is
  // the existing behavior. (Searching users in another org is a separate global call.)
  const authUsersPath = () => {
    const orgId = getActiveOrgId()
    return orgId ? `/auth/users?orgId=${encodeURIComponent(orgId)}` : '/auth/users'
  }

  // Load metadata only (excluding issue body) — used at login and router boot
  let metaInflight: Promise<any> | null = null
  const loadMeta = async (silent = false) => {
    // Share the in-flight promise so that several boot entry points calling at once
    // (bootAfterLogin, the activeOrgId watcher, …) do not fire duplicate /manage/* meta requests.
    // Sequential reloads, such as an org switch, still go through.
    if (metaInflight) return metaInflight
    metaInflight = loadMetaImpl(silent).finally(() => { metaInflight = null })
    return metaInflight
  }
  const loadMetaImpl = async (silent = false) => {
    exitPublicMode() // loading authenticated meta leaves public read-only mode (public → authenticated view)
    if (loading.value && !silent) return
    if (!silent) {
      loading.value = true
      loadingProgress.value = 0
      loadingStep.value = '메타데이터 로드 중...'
    }
    try {
      const [teamsData, projectsData, usersData, releasesData, statusData, typeData, resolutionData] = await Promise.all([
        get<any[]>('/manage/teams').catch(() => []),
        get<any[]>('/manage/projects').catch(() => []),
        get<any[]>(authUsersPath()).catch(() => []),
        get<any[]>('/manage/releases').catch(() => []),
        get<any[]>('/manage/config/statuses').catch(() => []),
        get<any[]>('/manage/config/types').catch(() => []),
        get<any[]>('/manage/config/resolutions').catch(() => []),
      ])
      teams.value = [...teamsData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((t: any) => ({ id: t.id, name: t.name, color: t.color || '', orgId: t.orgId || '' }))
      projects.value = [...projectsData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((p: any) => ({ id: p.id, name: p.name, prefix: p.prefix || '', color: p.color || '#336dfc', teamId: p.teamId || '', webhookUrl: p.webhookUrl || '', maxFileSizeMb: p.maxFileSizeMb || 0, isPublicReadable: p.isPublicReadable === true, confidential: p.confidential === true, template: p.template || 'default', orgIds: Array.isArray(p.orgIds) ? p.orgIds : [], createdBy: p.createdBy ?? null, createdByName: p.createdByName ?? null, createdAt: p.createdAt ?? null }))
      assignees.value = usersData.map((u: any) => ({
        id: u.userId, name: u.name || '', email: u.email || '', role: '', color: u.color || '#6a748a',
        teamId: u.teamId || '', userRole: u.userRole || 'user', platformRole: u.platformRole || 'platform_user',
        projectIds: u.projectIds || [], active: u.approved !== false && u.withdrawn !== true, withdrawn: u.withdrawn === true,
        actorType: (typeof u.userId === 'string' && u.userId.startsWith('DEVICE#')) ? 'device' : (u.actorType === 'agent' || u.actorType === 'device' ? u.actorType : 'human'),
        photoKey: u.photoKey || null, photoUrl: u.photoUrl || null,
        createdAt: u.createdAt || null,
        lastSeenAt: u.lastSeenAt || null, lastSeenEventType: u.lastSeenEventType || null,
        workWeekdays: Array.isArray(u.workWeekdays) ? u.workWeekdays : undefined,
        workDayOverrides: u.workDayOverrides || undefined,
      }))
      releases.value = releasesData.map((r: any) => ({
        id: r.id, code: r.code, title: r.title || r.name || '', projectId: r.projectId,
        scheduledDate: r.scheduledDate, status: r.status || 'planned', isPublic: r.isPublic === true, createdAt: r.createdAt,
        history: Array.isArray(r.history) ? r.history : [],
      }))

      if (statusData.length) {
        const sorted = [...statusData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
        statusOptions.value = sorted.map((s: any) => s.key as IssueStatus)
        sorted.forEach((s: any) => { statusLabelMap[s.key] = s.label; if (s.color) statusHexMap[s.key] = s.color; if (s.category) statusCategoryMap[s.key] = s.category; syncStatusTone(s.key) })
      } else {
        // Never regenerated automatically — seeding happens only at org creation. If an admin
        // deletes them all, the list stays empty until the settings screen's "add defaults"
        // button (addDefaultStatuses) restores it.
        statusOptions.value = []
      }

      if (typeData.length) {
        const sorted = [...typeData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
        typeOptions.value = sorted.map((t: any) => t.key as IssueType)
        sorted.forEach((t: any) => { typeLabelMap[t.key] = t.label; if (t.color) typeHexMap[t.key] = t.color })
      } else {
        // Never regenerated automatically — restored by the "add defaults" button (addDefaultTypes).
        typeOptions.value = []
      }

      if (resolutionData.length) {
        const sorted = [...resolutionData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
        resolutionOptions.value = sorted.map((r: any) => r.key as string)
        sorted.forEach((r: any) => { resolutionLabelMap[r.key] = r.label; if (r.color) resolutionHexMap[r.key] = r.color })
      } else {
        // An org with no resolutions configured is exempt from the required-on-done rule, both here
        // and on the server — restored by the "add defaults" button (addDefaultResolutions).
        resolutionOptions.value = []
      }
      metaLoaded.value = true // marks a successful load, preventing a reload loop even in an org with zero teams or projects
    } catch (e) {
      console.error('Failed to load metadata:', e)
    }
    if (!silent) { loadingProgress.value = 100; loadingStep.value = '완료!'; loading.value = false }
  }

  // For the settings screen's "add defaults" button — the backend bulk-seeds the default statuses
  // and issue types in the org language (emailLang). Nothing is regenerated automatically; this
  // only restores them when an admin explicitly asks. The meta is reloaded afterwards.
  const addDefaultStatuses = async () => {
    await post('/manage/config/seed-defaults', { kind: 'status' }).catch(() => {})
    await loadMeta(true)
  }
  const addDefaultTypes = async () => {
    await post('/manage/config/seed-defaults', { kind: 'type' }).catch(() => {})
    await loadMeta(true)
  }
  const addDefaultResolutions = async () => {
    await post('/manage/config/seed-defaults', { kind: 'resolution' }).catch(() => {})
    await loadMeta(true)
  }

  // Anonymous public meta load — bootstraps from /public/projects/:prefix (the project, the status
  // and type options, and the member directory). Called instead of the authenticated loadMeta, and
  // it turns readOnly mode on. Throws when the project is not found, i.e. private or nonexistent.
  const loadPublicMeta = async (prefix: string, orgSlug = '') => {
    readOnly.value = true
    publicPrefix.value = prefix
    publicPrefixOrg.value = orgSlug
    setPublicReadonly(true)
    loading.value = true
    try {
      const data = await get<any>(publicProjectPath(), { silent: true })
      const p = data.project
      publicOrg.value = data.org || null
      projects.value = [{ id: p.id, name: p.name, prefix: p.prefix || '', color: p.color || '#336dfc', teamId: '', webhookUrl: '', maxFileSizeMb: p.maxFileSizeMb || 0, isPublicReadable: true, orgIds: [], createdBy: null, createdByName: null, createdAt: null }]
      // Member directory (id, name, color) for showing assignee names. The current project goes
      // into projectIds so they appear as assignee-filter candidates.
      assignees.value = (data.members || []).map((m: any) => ({
        id: m.userId, name: m.name || '', role: '', color: m.color || '#6a748a',
        teamId: m.teamId || '', userRole: 'user', platformRole: 'platform_user',
        projectIds: [p.id], active: true, actorType: 'human' as const,
        photoKey: null, photoUrl: null, createdAt: null, lastSeenAt: null, lastSeenEventType: null,
      }))
      // Team directory, used to resolve colors for the team ring around avatars.
      teams.value = (Array.isArray(data.teams) ? data.teams : []).map((t: any) => ({ id: t.id, name: t.name || '', color: t.color || '', orgId: '' }))
      // Public release list, for the Gantt bars and the release view.
      try {
        const rel = await get<any[]>(publicProjectPath('/releases'), { silent: true })
        releases.value = (rel || []).map((r: any) => ({
          id: r.id, code: r.code, title: r.title, projectId: r.projectId,
          scheduledDate: r.scheduledDate, status: r.status || 'planned', isPublic: r.isPublic === true, createdAt: r.createdAt,
          history: Array.isArray(r.history) ? r.history : [],
        }))
      } catch { releases.value = [] }
      const statusData: any[] = Array.isArray(data.statusOptions) ? data.statusOptions : []
      const typeData: any[] = Array.isArray(data.typeOptions) ? data.typeOptions : []
      const sortedS = [...statusData].sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      statusOptions.value = sortedS.map((s: any) => s.key as IssueStatus)
      sortedS.forEach((s: any) => { statusLabelMap[s.key] = s.label; if (s.color) statusHexMap[s.key] = s.color; if (s.category) statusCategoryMap[s.key] = s.category; syncStatusTone(s.key) })
      const sortedT = [...typeData].sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      typeOptions.value = sortedT.map((t: any) => t.key as IssueType)
      sortedT.forEach((t: any) => { typeLabelMap[t.key] = t.label; if (t.color) typeHexMap[t.key] = t.color })
      return p
    } finally {
      loading.value = false
    }
  }

  // Org-wide anonymous public meta load — bootstraps from /public/orgs/:slug (all public projects,
  // the status and type options, the member directory and the public releases).
  // The router guard calls it when a logged-out visitor hits a normal authenticated route such as
  // /:slug/issues, and it turns readOnly mode on.
  // With no public projects the backend returns 404, so this throws and the guard redirects to login.
  const loadPublicOrgMeta = async (slug: string) => {
    readOnly.value = true
    publicPrefix.value = ''
    publicOrgSlug.value = slug
    setPublicReadonly(true)
    loading.value = true
    try {
      const data = await get<any>(`/public/orgs/${encodeURIComponent(slug)}`, { silent: true })
      publicOrg.value = data.org || null
      const projs = Array.isArray(data.projects) ? data.projects : []
      projects.value = [...projs].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((p: any) => ({ id: p.id, name: p.name, prefix: p.prefix || '', color: p.color || '#336dfc', teamId: '', webhookUrl: '', maxFileSizeMb: p.maxFileSizeMb || 0, isPublicReadable: true, orgIds: [], createdBy: null, createdByName: null, createdAt: null }))
      const projIds = projects.value.map(p => p.id)
      // Member directory (id, name, color) for showing assignee names. Every public project goes
      // into projectIds so they appear as picker candidates.
      assignees.value = (data.members || []).map((m: any) => ({
        id: m.userId, name: m.name || '', role: '', color: m.color || '#6a748a',
        teamId: m.teamId || '', userRole: 'user', platformRole: 'platform_user',
        projectIds: projIds, active: true, actorType: 'human' as const,
        photoKey: null, photoUrl: null, createdAt: null, lastSeenAt: null, lastSeenEventType: null,
      }))
      // Team directory, used to resolve colors for the team ring around avatars. Team colors are
      // exposed to anonymous visitors too.
      teams.value = (Array.isArray(data.teams) ? data.teams : []).map((t: any) => ({ id: t.id, name: t.name || '', color: t.color || '', orgId: '' }))
      // Public releases across the org — isPublic ones only.
      try {
        const rel = await get<any[]>(`/public/orgs/${encodeURIComponent(slug)}/releases`, { silent: true })
        releases.value = (rel || []).map((r: any) => ({
          id: r.id, code: r.code, title: r.title, projectId: r.projectId,
          scheduledDate: r.scheduledDate, status: r.status || 'planned', isPublic: r.isPublic === true, createdAt: r.createdAt,
          history: Array.isArray(r.history) ? r.history : [],
        }))
      } catch { releases.value = [] }
      const statusData: any[] = Array.isArray(data.statusOptions) ? data.statusOptions : []
      const typeData: any[] = Array.isArray(data.typeOptions) ? data.typeOptions : []
      const sortedS = [...statusData].sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      statusOptions.value = sortedS.map((s: any) => s.key as IssueStatus)
      sortedS.forEach((s: any) => { statusLabelMap[s.key] = s.label; if (s.color) statusHexMap[s.key] = s.color; if (s.category) statusCategoryMap[s.key] = s.category; syncStatusTone(s.key) })
      const sortedT = [...typeData].sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      typeOptions.value = sortedT.map((t: any) => t.key as IssueType)
      sortedT.forEach((t: any) => { typeLabelMap[t.key] = t.label; if (t.color) typeHexMap[t.key] = t.color })
    } finally {
      loading.value = false
    }
  }

  // Tag list
  const _cachedTags = ref<string[]>([])
  const loadTags = async (force = false) => {
    if (readOnly.value) return _cachedTags.value // public mode never calls the /manage tag-list API
    if (!force && _cachedTags.value.length) return _cachedTags.value
    _cachedTags.value = await get<string[]>(`/manage/tags`)
    return _cachedTags.value
  }

  // Dashboard aggregation — always scoped to selectedTeamId when set (dashboard only)
  // - Reuses the in-flight Promise for identical queries (prevents concurrent duplicate calls)
  // - 30-second TTL: returns cached result immediately if the same key was recently fetched (blocks duplicates on quick navigation)
  // For a forced refresh use `loadDashboardStats({ force: true })`.
  let _statsInflight: { key: string; promise: Promise<DashboardStats> } | null = null
  let _statsCache: { key: string; at: number } | null = null
  const STATS_TTL_MS = 30_000
  const loadDashboardStats = async (opts: { force?: boolean } = {}) => {
    if (readOnly.value) {
      // Public mode routes to the aggregation endpoint scoped to public projects — org-wide or a
      // single project.
      const path = publicOrgSlug.value
        ? `/public/orgs/${encodeURIComponent(publicOrgSlug.value)}/dashboard`
        : publicProjectPath('/dashboard')
      try { dashboardStats.value = await get(path, { silent: true }) } catch { /* keep prev */ }
      return dashboardStats.value
    }
    const tid = selectedTeamId.value
    const qs = tid ? `?teamId=${encodeURIComponent(tid)}` : ''
    const key = qs
    if (_statsInflight && _statsInflight.key === key) return _statsInflight.promise
    if (!opts.force && dashboardStats.value && _statsCache && _statsCache.key === key && Date.now() - _statsCache.at < STATS_TTL_MS) {
      return dashboardStats.value
    }
    const promise = get<DashboardStats>(`/manage/stats/dashboard${qs}`).then((data) => {
      dashboardStats.value = data
      _statsCache = { key, at: Date.now() }
      return data
    }).finally(() => { if (_statsInflight && _statsInflight.key === key) _statsInflight = null })
    _statsInflight = { key, promise }
    return promise
  }

  // Aggregation query used only by the team workload's date filter. It returns the result without
  // overwriting the shared dashboardStats (shared with the dashboard, releases and others), so the
  // caller (TeamView) can keep it in local state and not contaminate other views' aggregates.
  const loadTeamStats = async (params: { periodFrom?: string; periodTo?: string } = {}) => {
    const qs = new URLSearchParams()
    if (selectedTeamId.value) qs.set('teamId', selectedTeamId.value)
    if (params.periodFrom) qs.set('periodFrom', params.periodFrom)
    if (params.periodTo) qs.set('periodTo', params.periodTo)
    const q = qs.toString()
    return get<DashboardStats>(`/manage/stats/dashboard${q ? '?' + q : ''}`)
  }

  // Per-assignee open workload (issue form). Same in-flight dedupe + 30s TTL as loadDashboardStats, but
  // keyed per query; the mutation counter is part of the key so a save invalidates every entry.
  const _workloadInflight = new Map<string, Promise<WorkloadResult>>()
  const _workloadCache = new Map<string, { at: number; data: WorkloadResult }>()
  const loadWorkload = async (params: { userIds?: string[]; teamId?: string; from?: string; to?: string; excludeIssueId?: string }) => {
    const qs = new URLSearchParams()
    if (params.userIds?.length) qs.set('userIds', params.userIds.join(','))
    if (params.teamId) qs.set('teamId', params.teamId)
    if (params.from) qs.set('from', params.from)
    if (params.to) qs.set('to', params.to)
    if (params.excludeIssueId) qs.set('excludeIssueId', params.excludeIssueId)
    const q = qs.toString()
    const key = `${issueMutationCount.value}|${q}`
    const cached = _workloadCache.get(key)
    if (cached && Date.now() - cached.at < STATS_TTL_MS) return cached.data
    const inflight = _workloadInflight.get(key)
    if (inflight) return inflight
    const promise = get<WorkloadResult>(`/manage/stats/workload?${q}`, { silent: true }).then((data) => {
      _workloadCache.set(key, { at: Date.now(), data })
      return data
    }).finally(() => { _workloadInflight.delete(key) })
    _workloadInflight.set(key, promise)
    return promise
  }

  // Sidebar counts are user-scoped, so load/cache once regardless of selectedTeamId
  let _sidebarInflight: Promise<SidebarStats> | null = null
  let _sidebarQueued: Promise<SidebarStats | null> | null = null
  let _sidebarCacheAt = 0
  const loadSidebarStats = async (opts: { force?: boolean } = {}): Promise<SidebarStats | null> => {
    if (readOnly.value) return sidebarStats.value // public mode does not call the authenticated aggregation API
    if (_sidebarInflight) {
      if (!opts.force) return _sidebarInflight
      // A forced refresh must see writes made after the in-flight request started, so queue one
      // more fetch behind it (shared by every forced call made meanwhile).
      if (!_sidebarQueued) {
        _sidebarQueued = _sidebarInflight.catch(() => null).then(() => {
          _sidebarQueued = null
          return loadSidebarStats({ force: true })
        })
      }
      return _sidebarQueued
    }
    if (!opts.force && sidebarStats.value && Date.now() - _sidebarCacheAt < STATS_TTL_MS) {
      return sidebarStats.value
    }
    const promise = get<SidebarStats>('/manage/stats/sidebar').then((data) => {
      sidebarStats.value = data
      _sidebarCacheAt = Date.now()
      return data
    }).finally(() => { _sidebarInflight = null })
    _sidebarInflight = promise
    return promise
  }

  const pruneIssueCache = () => {
    if (issues.value.length <= ISSUE_CACHE_LIMIT) return
    issues.value = [...issues.value]
      .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''))
      .slice(0, ISSUE_CACHE_LIMIT)
  }

  // IST-83: fields of an optimistic update whose PATCH is still in flight, by issue id. A list
  // reload started by the optimistic bump can answer before the PATCH lands; without this its old
  // values would overwrite the optimistic ones and the screen would flip back until the PATCH returns.
  const pendingOptimistic = new Map<string, Partial<Issue>[]>()
  const settleOptimistic = (id: string, updates: Partial<Issue>) => {
    const list = pendingOptimistic.get(id)?.filter((u) => u !== updates)
    if (list?.length) pendingOptimistic.set(id, list)
    else pendingOptimistic.delete(id)
  }

  const mergeIssues = (items: Issue[]) => {
    if (!items.length) return
    // Patch the response items in place too, so callers rendering them (list rows) agree with the store.
    for (const item of items) {
      for (const pending of pendingOptimistic.get(item.id) || []) Object.assign(item, pending)
    }
    const byId = new Map(issues.value.map(issue => [issue.id, issue] as const))
    for (const item of items) {
      const existing = byId.get(item.id) as any
      if (!existing) { byId.set(item.id, item); continue }
      const merged: any = { ...existing, ...item }
      // List responses are slim: they omit heavy fields (description / activities /
      // comments) and link fields (links / isBlocked / counts). `links === undefined`
      // marks such a slim item (a full single-issue GET always sets links to an array).
      // Preserve previously cached full values so a list reload doesn't wipe them.
      const incomingIsSlim = (item as any).links === undefined
      if (incomingIsSlim) {
        merged.description = existing.description
        merged.activities = existing.activities
        merged.comments = existing.comments
        merged.links = existing.links
        merged.isBlocked = existing.isBlocked
        merged.blockedByCount = existing.blockedByCount
        merged.blocksCount = existing.blocksCount
      } else if (Array.isArray(item.comments)) {
        // A full record carries the comments themselves; drop the cached slim count's stale value.
        merged.commentCount = item.comments.length
      }
      byId.set(item.id, merged as Issue)
    }
    issues.value = Array.from(byId.values())
    pruneIssueCache()
  }

  // Page-based issue search across all projects
  const searchIssuesPaged = async (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams()
    Object.entries(params).forEach(([k, v]) => {
      if (v === undefined || v === null || v === '') return
      qs.set(k, String(v))
    })
    // Public mode: org-wide routes to a cross-project search over the public projects, while a
    // single project routes to that project's public list.
    const path = readOnly.value
      ? (publicOrgSlug.value
          ? `/public/orgs/${encodeURIComponent(publicOrgSlug.value)}/issues?${qs.toString()}`
          : publicProjectPath('/issues', qs.toString()))
      : `/manage/issues/search?${qs.toString()}`
    const data = await get<{ items: any[]; page: number; pageSize: number; total: number; totalPages: number }>(path)
    const items = (data.items || []).map(normalizeIssue)
    mergeIssues(items)
    return {
      items,
      page: data.page,
      pageSize: data.pageSize,
      total: data.total,
      totalPages: data.totalPages,
    }
  }

  // ── Load all data from API ──
  let _loadingIssues = false
  const loadIssues = async (silent = false) => {
    exitPublicMode() // an authenticated bulk load leaves public read-only mode
    if (_loadingIssues && !silent) return // Prevent duplicate call while already loading issues
    _loadingIssues = true
    if (!silent) {
      loading.value = true
      loadingProgress.value = 0
      loadingStep.value = '메타데이터 로드 중...'
    }
    try {
      // Step 1: Load metadata in parallel
      const [teamsData, projectsData, usersData, releasesData, statusData, typeData, resolutionData] = await Promise.all([
        get<any[]>('/manage/teams').catch(() => []),
        get<any[]>('/manage/projects').catch(() => []),
        get<any[]>(authUsersPath()).catch(() => []),
        get<any[]>('/manage/releases').catch(() => []),
        get<any[]>('/manage/config/statuses').catch(() => []),
        get<any[]>('/manage/config/types').catch(() => []),
        get<any[]>('/manage/config/resolutions').catch(() => []),
      ])
      if (!silent) { loadingProgress.value = 30; loadingStep.value = '설정 적용 중...' }

      teams.value = [...teamsData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((t: any) => ({ id: t.id, name: t.name, color: t.color || '', orgId: t.orgId || '' }))
      projects.value = [...projectsData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((p: any) => ({ id: p.id, name: p.name, prefix: p.prefix || '', color: p.color || '#336dfc', teamId: p.teamId || '', webhookUrl: p.webhookUrl || '', maxFileSizeMb: p.maxFileSizeMb || 0, isPublicReadable: p.isPublicReadable === true, confidential: p.confidential === true, template: p.template || 'default', orgIds: Array.isArray(p.orgIds) ? p.orgIds : [], createdBy: p.createdBy ?? null, createdByName: p.createdByName ?? null, createdAt: p.createdAt ?? null }))

      assignees.value = usersData.map((u: any) => ({
        id: u.userId, name: u.name || '', email: u.email || '', role: '', color: u.color || '#6a748a',
        teamId: u.teamId || '', userRole: u.userRole || 'user', platformRole: u.platformRole || 'platform_user',
        projectIds: u.projectIds || [], active: u.approved !== false && u.withdrawn !== true, withdrawn: u.withdrawn === true,
        actorType: (typeof u.userId === 'string' && u.userId.startsWith('DEVICE#')) ? 'device' : (u.actorType === 'agent' || u.actorType === 'device' ? u.actorType : 'human'),
        photoKey: u.photoKey || null, photoUrl: u.photoUrl || null,
        createdAt: u.createdAt || null,
        lastSeenAt: u.lastSeenAt || null, lastSeenEventType: u.lastSeenEventType || null,
        workWeekdays: Array.isArray(u.workWeekdays) ? u.workWeekdays : undefined,
        workDayOverrides: u.workDayOverrides || undefined,
      }))
      releases.value = releasesData.map((r: any) => ({
        id: r.id, code: r.code, title: r.title || r.name || '', projectId: r.projectId,
        scheduledDate: r.scheduledDate, status: r.status || 'planned', isPublic: r.isPublic === true, createdAt: r.createdAt,
        history: Array.isArray(r.history) ? r.history : [],
      }))

      if (statusData.length) {
        const sorted = [...statusData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
        statusOptions.value = sorted.map((s: any) => s.key as IssueStatus)
        sorted.forEach((s: any) => { statusLabelMap[s.key] = s.label; if (s.color) statusHexMap[s.key] = s.color; if (s.category) statusCategoryMap[s.key] = s.category; syncStatusTone(s.key) })
      } else {
        // Never regenerated automatically — seeding happens only at org creation. If an admin
        // deletes them all, the list stays empty until the settings screen's "add defaults"
        // button (addDefaultStatuses) restores it.
        statusOptions.value = []
      }

      if (typeData.length) {
        const sorted = [...typeData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
        typeOptions.value = sorted.map((t: any) => t.key as IssueType)
        sorted.forEach((t: any) => { typeLabelMap[t.key] = t.label; if (t.color) typeHexMap[t.key] = t.color })
      } else {
        // Never regenerated automatically — restored by the "add defaults" button (addDefaultTypes).
        typeOptions.value = []
      }

      if (resolutionData.length) {
        const sorted = [...resolutionData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999))
        resolutionOptions.value = sorted.map((r: any) => r.key as string)
        sorted.forEach((r: any) => { resolutionLabelMap[r.key] = r.label; if (r.color) resolutionHexMap[r.key] = r.color })
      } else {
        // An org with no resolutions configured is exempt from the required-on-done rule, both here
        // and on the server — restored by the "add defaults" button (addDefaultResolutions).
        resolutionOptions.value = []
      }

      if (!silent) { loadingProgress.value = 50; loadingStep.value = '이슈 데이터 로드 중...' }

      // Step 2: Query issues per project in parallel (Scan removed)
      const totalProjects = projects.value.length
      const issueResults: any[][] = []
      await Promise.all(
        projects.value.map(async (p, idx) => {
          const data = await get<any[]>(`/manage/issues/project/${p.id}?all=true`).catch(() => [])
          issueResults.push(data)
          if (!silent) loadingProgress.value = 50 + Math.round(((idx + 1) / totalProjects) * 45)
        })
      )
      issues.value = issueResults.flat().map(normalizeIssue)
      if (!silent) { loadingProgress.value = 100; loadingStep.value = '완료!' }

    } catch (e) {
      console.error('Failed to load data:', e)
    }
    _loadingIssues = false
    if (!silent) loading.value = false
  }

  // Refresh issues for a specific project only
  const loadProjectIssues = async (projectId: string) => {
    try {
      const data = await get<any[]>(`/manage/issues/project/${projectId}?all=true`)
      // Replace issues for that project
      const otherIssues = issues.value.filter(i => i.projectId !== projectId)
      issues.value = [...otherIssues, ...data.map(normalizeIssue)]
    } catch (e) {
      console.error('Failed to load project issues:', e)
    }
  }

  // Fetch project issues with server-side paging + filter/sort
  const loadProjectIssuesPaged = async (projectId: string, params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams()
    Object.entries(params).forEach(([k, v]) => {
      if (v === undefined || v === null || v === '') return
      qs.set(k, String(v))
    })
    let path: string
    if (readOnly.value) {
      if (publicOrgSlug.value) {
        // Org public mode: even a specific project tab scopes the org-wide search by projectId.
        qs.set('projectId', projectId)
        path = `/public/orgs/${encodeURIComponent(publicOrgSlug.value)}/issues?${qs.toString()}`
      } else {
        path = publicProjectPath('/issues', qs.toString())
      }
    } else {
      path = `/manage/issues/project/${projectId}?${qs.toString()}`
    }
    const data = await get<{ items: any[]; page: number; pageSize: number; total: number; totalPages: number }>(path)
    const items = (data.items || []).map(normalizeIssue)
    mergeIssues(items)
    return {
      items,
      page: data.page,
      pageSize: data.pageSize,
      total: data.total,
      totalPages: data.totalPages,
    }
  }

  const normalizeIssue = (issue: any): Issue => ({
    ...issue,
    id: issue.id,
    code: issue.code || '',
    title: issue.title || '',
    description: issue.description || '',
    startDate: issue.startDate || '',
    endDate: issue.endDate || '',
    assigneeId: issue.assigneeId || '',
    reporterId: issue.reporterId || '',
    type: issue.type || 'task',
    priority: issue.priority || 'medium',
    status: issue.status || 'backlog',
    progress: issue.progress || 0,
    estimatePoints: issue.estimatePoints || 1,
    tags: issue.tags || [],
    projectId: issue.projectId || '',
    releaseId: issue.releaseId || '',
    parentId: issue.parentId || '',
    activities: issue.activities || [],
    comments: issue.comments || [],
    attachments: issue.attachments || [],
    createdAt: issue.createdAt || '',
    updatedAt: issue.updatedAt || '',
    links: issue.links || undefined,
    isBlocked: issue.isBlocked === true,
    blockedByCount: issue.blockedByCount || 0,
    blocksCount: issue.blocksCount || 0,
  })

  // ── Save helpers (no-op, API handles persistence) ──
  const saveIssues = () => { /* API-based, no local save */ }

  // ── Issue CRUD ──
  // In public (read-only) mode every mutation is ignored — a backstop behind the UI's own blocking.
  const addIssue = async (issue: Omit<Issue, 'id' | 'code' | 'createdAt' | 'updatedAt'>) => {
    if (readOnly.value) return
    const created = await post<any>('/manage/issues', issue)
    const normalized = normalizeIssue(created)
    issues.value.unshift(normalized)
    bumpIssueMutation()
    return normalized
  }

  const findProjectIdForIssue = (id: string): string => {
    const local = issues.value.find(i => i.id === id)
    if (local?.projectId) return local.projectId
    const ds = dashboardStats.value
    if (ds) {
      for (const arr of [ds.urgent, ds.recent]) {
        const hit = (arr || []).find((i: any) => i.id === id)
        if (hit?.projectId) return hit.projectId
      }
      for (const a of Object.values(ds.byAssignee || {})) {
        const hit = ((a as any)?.inProgress || []).find((i: any) => i.id === id)
        if (hit?.projectId) return hit.projectId
      }
    }
    return ''
  }

  const updateIssue = async (
    id: string,
    updates: Partial<Issue>,
    projectIdHint?: string,
    options?: { optimistic?: boolean; silent?: boolean },
  ) => {
    if (readOnly.value) return
    const issue = issues.value.find(i => i.id === id)

    // Resolution (해결상태) is required on the way into a done status — the server rejects the patch
    // otherwise. Asking here means every inline status dropdown (list, side panel, sub-issues, gantt,
    // release) gets the same picker instead of a 400, without each site handling it.
    if (issue && updates.status !== undefined && updates.resolution === undefined && resolutionOptions.value.length
        && getProjectById(issue.projectId)?.template !== 'crm') {
      const newCat = getStatusCategory(updates.status as string)
      const oldCat = getStatusCategory(issue.status)
      if (newCat === 'done' && oldCat !== 'done' && !issue.resolution) {
        const picked = await useDialogStore().select({
          title: i18n.global.t('issue.resolution') as string,
          message: i18n.global.t('views.issueRegisterModal.resolutionRequired') as string,
          options: resolutionOptions.value.map((r) => ({
            value: r,
            label: resolutionLabelMap[r] || r,
            color: resolutionHexMap[r],
          })),
        })
        if (!picked) return  // cancelled — the status change is abandoned, nothing is sent
        updates = { ...updates, resolution: picked }
      }
    }

    // oldProjectId: the current (previous) project. updates.projectId is the new project and must not be used here
    const oldProjectId = issue?.projectId
      || projectIdHint
      || findProjectIdForIssue(id)
    if (!oldProjectId) { console.error('updateIssue: projectId를 찾을 수 없습니다', id); return }
    if (updates.projectId && updates.projectId !== oldProjectId) {
      console.log('[updateIssue] 프로젝트 변경:', oldProjectId, '->', updates.projectId)
    }

    // Optimistic update only when not moving projects. A move requires reloading both projects via a separate path
    const isProjectMove = !!(updates.projectId && updates.projectId !== oldProjectId)
    const useOptimistic = !!options?.optimistic && !isProjectMove && !!issue
    let snapshot: Issue | null = null
    let optimisticIdx = -1
    let optimisticStartedAt = ''  // 1-5: server updatedAt at the time the optimistic update started
    if (useOptimistic) {
      optimisticIdx = issues.value.findIndex(i => i.id === id)
      snapshot = { ...issue, tags: [...(issue.tags || [])], assigneeIds: [...((issue as any).assigneeIds || [])] } as Issue
      optimisticStartedAt = issue.updatedAt || issue.createdAt || ''
      const merged = normalizeIssue({ ...issue, ...updates })
      issues.value[optimisticIdx] = merged
      pendingOptimistic.set(id, [...(pendingOptimistic.get(id) || []), updates])
      bumpIssueMutation({ optimistic: true })  // bump even at the optimistic stage — other views resync immediately
    }

    const silent = !!options?.silent
    let updated: any
    try {
      updated = await patch<any>(`/manage/issues/${oldProjectId}/${id}`, updates, { silent })
    } catch (err) {
      settleOptimistic(id, updates)
      if (useOptimistic && snapshot && optimisticIdx !== -1) {
        issues.value[optimisticIdx] = snapshot
        bumpIssueMutation()  // re-bump after rollback to resync views with server truth
        const msg = (err as any)?.message || '변경 사항을 저장하지 못했습니다'
        useDialogStore().alert({ message: msg })
      }
      throw err
    }
    settleOptimistic(id, updates)
    // Views already resynced at the optimistic stage; only server aggregates still need the saved state
    if (useOptimistic) issueSavedCount.value++
    else bumpIssueMutation()

    // Refresh issues in both projects when the project changes
    if (isProjectMove) {
      await Promise.all([loadProjectIssues(oldProjectId), loadProjectIssues(updates.projectId!)])
      return true
    }

    // Sync with server response (last-write-wins: overwrites optimistic patch with server truth)
    // 1-5: If server updatedAt is later than the optimistic start time, server always wins (normal case).
    // On concurrent edits, the server response may include another user's changes, diverging from the local optimistic assumption — debug log.
    const idx = issues.value.findIndex(i => i.id === id)
    if (idx !== -1) {
      if (useOptimistic && optimisticStartedAt && updated?.updatedAt && updated.updatedAt > optimisticStartedAt) {
        const localKeys = Object.keys(updates)
        const divergent = localKeys.filter(k => (updated as any)[k] !== (updates as any)[k])
        if (divergent.length) console.debug('[updateIssue] 동시 편집 감지(서버 우선):', { id, divergent })
      }
      // The update PATCH response omits link fields (unlike the single-issue GET),
      // so normalizeIssue would null them out. Preserve the cached values.
      const prev = issues.value[idx] as any
      const next = normalizeIssue(updated) as any
      if ((updated as any).links === undefined) {
        next.links = prev.links
        next.isBlocked = prev.isBlocked
        next.blockedByCount = prev.blockedByCount
        next.blocksCount = prev.blocksCount
      }
      issues.value[idx] = next
    }

    // Linked refresh: update parent when a sub-issue changes, update sub-issues when the parent changes
    const newProjectId = updated.projectId || oldProjectId
    const parentId = updated.parentId || issue?.parentId || ''
    if (parentId) {
      const parent = await get<any>(`/manage/issues/${newProjectId}/${parentId}`, { silent }).catch(() => null)
      if (parent) {
        const pIdx = issues.value.findIndex(i => i.id === parentId)
        if (pIdx !== -1) issues.value[pIdx] = normalizeIssue(parent)
      }
    } else {
      const subs = issues.value.filter(i => i.parentId === id)
      for (const sub of subs) {
        const refreshed = await get<any>(`/manage/issues/${newProjectId}/${sub.id}`, { silent }).catch(() => null)
        if (refreshed) {
          const sIdx = issues.value.findIndex(i => i.id === sub.id)
          if (sIdx !== -1) issues.value[sIdx] = normalizeIssue(refreshed)
        }
      }
    }
    // true = the change was saved; undefined = nothing was sent (read-only, resolution picker cancelled…)
    return true
  }

  const addComment = async (issueId: string, content: string, files: File[] = [], opts: { agentVisible?: boolean } = {}) => {
    if (readOnly.value) return
    const issue = issues.value.find(i => i.id === issueId)
    if (!issue) return
    const commentId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2,8)}`
    let attachments: any[] = []
    if (files.length) {
      const fileMeta = files.map(f => ({ fileName: f.name, fileSize: f.size, contentType: f.type }))
      const result = await post<any[]>(`/manage/issues/${issue.projectId}/${issueId}/comments/upload-urls`, { commentId, files: fileMeta })
      for (let i = 0; i < result.length; i++) {
        await fetch(result[i]!.uploadUrl, { method: 'PUT', body: files[i]!, headers: { 'Content-Type': result[i]!.contentType || files[i]!.type || 'application/octet-stream' } })
      }
      attachments = result.map(({ uploadUrl, ...meta }) => meta)
    }
    const body: Record<string, any> = { id: commentId, content, attachments }
    if (opts.agentVisible === false) body.agentVisible = false
    const comment = await post<any>(`/manage/issues/${issue.projectId}/${issueId}/comments`, body)
    if (!issue.comments) issue.comments = []
    issue.comments.push(comment)
    // Keep the slim-list count in step so row badges update (IST-108).
    if (typeof issue.commentCount === 'number') issue.commentCount += 1
    return true  // undefined above = nothing was sent (read-only, issue not cached)
  }

  const uploadCommentAttachments = async (issueId: string, commentId: string, files: File[]): Promise<any[]> => {
    if (readOnly.value) return []
    const issue = issues.value.find(i => i.id === issueId)
    if (!issue || !files.length) return []
    const fileMeta = files.map(f => ({ fileName: f.name, fileSize: f.size, contentType: f.type }))
    const result = await post<any[]>(`/manage/issues/${issue.projectId}/${issueId}/comments/upload-urls`, { commentId, files: fileMeta })
    for (let i = 0; i < result.length; i++) {
      await fetch(result[i]!.uploadUrl, { method: 'PUT', body: files[i]!, headers: { 'Content-Type': result[i]!.contentType || files[i]!.type || 'application/octet-stream' } })
    }
    return result.map(({ uploadUrl, ...meta }) => meta)
  }

  const updateComment = async (issueId: string, commentId: string, content: string, attachments?: any[]) => {
    if (readOnly.value) return
    const issue = issues.value.find(i => i.id === issueId)
    if (!issue) return
    const body: any = { content }
    if (Array.isArray(attachments)) body.attachments = attachments
    const updated = await patch<any>(`/manage/issues/${issue.projectId}/${issueId}/comments/${commentId}`, body)
    const idx = (issue.comments || []).findIndex(c => c.id === commentId)
    if (idx !== -1) {
      issue.comments[idx]!.content = updated.content
      issue.comments[idx]!.updatedAt = updated.updatedAt
      if (updated.attachments) (issue.comments[idx] as any).attachments = updated.attachments
    }
  }

  const getCommentAttachmentUrl = async (issueId: string, commentId: string, attachmentId: string): Promise<string> => {
    const issue = issues.value.find(i => i.id === issueId)
    if (!issue) return ''
    const path = readOnly.value
      ? `/public/issues/${encodeURIComponent(issue.code)}/comments/${commentId}/attachments/${attachmentId}/url`
      : `/manage/issues/${issue.projectId}/${issueId}/comments/${commentId}/attachments/${attachmentId}/url`
    const result = await get<{ url: string }>(path)
    return result.url
  }

  const deleteComment = async (issueId: string, commentId: string) => {
    if (readOnly.value) return
    const issue = issues.value.find(i => i.id === issueId)
    if (!issue) return
    await del(`/manage/issues/${issue.projectId}/${issueId}/comments/${commentId}`)
    const before = (issue.comments || []).length
    issue.comments = (issue.comments || []).filter(c => c.id !== commentId)
    if (typeof issue.commentCount === 'number' && issue.comments.length < before) issue.commentCount = Math.max(0, issue.commentCount - 1)
  }

  // ── Attachments ──
  const uploadAttachments = async (issueId: string, files: File[], projectIdHint?: string) => {
    if (readOnly.value) return
    // The issue is not always in the local cache (opened straight from the dashboard, a shared link,
    // …), so the caller may pass its projectId instead of failing silently.
    const projectId = issues.value.find(i => i.id === issueId)?.projectId || projectIdHint || ''
    if (!projectId) throw new Error('projectId not found for issue ' + issueId)
    const fileMeta = files.map(f => ({ fileName: f.name, fileSize: f.size, contentType: f.type }))
    const result = await post<any[]>(`/manage/issues/${projectId}/${issueId}/attachments/upload-urls`, { files: fileMeta })
    // Upload directly to S3 via presigned URL
    for (let i = 0; i < result.length; i++) {
      // The server signs Content-Type into the URL, so the PUT has to send exactly what it chose.
      const res = await fetch(result[i]!.uploadUrl, { method: 'PUT', body: files[i]!, headers: { 'Content-Type': result[i]!.contentType || files[i]!.type || 'application/octet-stream' } })
      // The metadata is already stored server-side by the presign step, so a failed PUT would leave
      // an attachment card pointing at a missing object — surface it instead.
      if (!res.ok) throw new Error(`${files[i]!.name}: upload failed (${res.status})`)
    }
    // Update local state
    const refreshed = await get<any>(`/manage/issues/${projectId}/${issueId}`)
    const idx = issues.value.findIndex(i => i.id === issueId)
    if (idx !== -1) issues.value[idx] = normalizeIssue(refreshed)
    bumpIssueMutation()
  }

  const deleteAttachment = async (issueId: string, attachmentId: string, projectIdHint?: string) => {
    if (readOnly.value) return
    const projectId = issues.value.find(i => i.id === issueId)?.projectId || projectIdHint || ''
    if (!projectId) throw new Error('projectId not found for issue ' + issueId)
    await del(`/manage/issues/${projectId}/${issueId}/attachments/${attachmentId}`)
    const refreshed = await get<any>(`/manage/issues/${projectId}/${issueId}`)
    const idx = issues.value.findIndex(i => i.id === issueId)
    if (idx !== -1) issues.value[idx] = normalizeIssue(refreshed)
    bumpIssueMutation()
  }

  // `hint` carries the caller's projectId/code: the full-page view fetches its issue by code without
  // merging it into `issues`, and the cache may prune it, so a store-only lookup can miss.
  const getAttachmentUrl = async (issueId: string, attachmentId: string, hint?: { projectId?: string; code?: string }): Promise<string> => {
    const cached = issues.value.find(i => i.id === issueId)
    const issue = cached || (hint?.projectId && hint?.code ? { projectId: hint.projectId, code: hint.code } : null)
    if (!issue) return ''
    const path = readOnly.value
      ? `/public/issues/${encodeURIComponent(issue.code)}/attachments/${attachmentId}/url`
      : `/manage/issues/${issue.projectId}/${issueId}/attachments/${attachmentId}/url`
    const result = await get<{ url: string }>(path)
    return result.url
  }

  const refreshSingleIssue = async (id: string, projectIdHint?: string) => {
    const existing = issues.value.find(i => i.id === id)
    // Public mode loads the full record (comments, activity, links) from the code-based public
    // single-issue endpoint.
    if (readOnly.value) {
      const code = existing?.code
      if (!code) return
      const refreshed = await get<any>(`/public/issues/${encodeURIComponent(code)}`, { silent: true }).catch(() => null)
      if (!refreshed) return
      const normalized = normalizeIssue(refreshed)
      const idx = issues.value.findIndex(i => i.id === id)
      if (idx !== -1) issues.value[idx] = normalized
      else issues.value.push(normalized)
      return
    }
    const projectId = existing?.projectId || projectIdHint
    if (!projectId) return
    const refreshed = await get<any>(`/manage/issues/${projectId}/${id}`)
    const normalized = normalizeIssue(refreshed)
    const idx = issues.value.findIndex(i => i.id === id)
    if (idx !== -1) issues.value[idx] = normalized
    else issues.value.push(normalized)
  }

  // Issue change history, newest first and including the revert metadata. Server-side history
  // backed by the ACTIVITY table.
  const loadIssueHistory = async (projectId: string, id: string): Promise<any[]> => {
    return (await get<any[]>(`/manage/issues/${projectId}/${id}/history`)) || []
  }

  // Restore the state at the selected event. With dryRun=true it returns the restore patch (the
  // plan) without applying anything.
  // A real apply re-reads the issue and bumps the mutation count to resync the screen.
  const revertIssueToEvent = async (
    projectId: string, id: string, eventId: string, opts?: { dryRun?: boolean },
  ): Promise<any> => {
    if (readOnly.value) return null
    const result = await post<any>(`/manage/issues/${projectId}/${id}/revert`, { eventId, dryRun: !!opts?.dryRun })
    if (result && result.applied) {
      await refreshSingleIssue(id, projectId)
      bumpIssueMutation()
    }
    return result
  }

  const deleteIssue = async (
    id: string,
    projectIdHint?: string,
    options?: { optimistic?: boolean; silent?: boolean },
  ) => {
    if (readOnly.value) return
    const issue = issues.value.find(i => i.id === id)
    const projectId = issue?.projectId || projectIdHint || findProjectIdForIssue(id)
    if (!projectId) { console.error('deleteIssue: projectId를 찾을 수 없습니다', id); return }

    // Optimistic: remove immediately → restore to original position on failure
    let removedItems: { item: Issue; index: number }[] = []
    if (options?.optimistic) {
      issues.value.forEach((it, idx) => {
        if (it.id === id || it.parentId === id) removedItems.push({ item: it, index: idx })
      })
      // Splice from largest index first to preserve positions
      for (let i = removedItems.length - 1; i >= 0; i--) {
        issues.value.splice(removedItems[i]!.index, 1)
      }
      bumpIssueMutation({ optimistic: true })  // bump even at the optimistic stage
    }

    try {
      await del(`/manage/issues/${projectId}/${id}`, { silent: !!options?.silent })
    } catch (err) {
      if (options?.optimistic && removedItems.length) {
        // Restore from smallest index first
        for (const { item, index } of removedItems) {
          issues.value.splice(Math.min(index, issues.value.length), 0, item)
        }
        bumpIssueMutation()  // re-bump after rollback
        const msg = (err as any)?.message || '이슈를 삭제하지 못했습니다'
        useDialogStore().alert({ message: msg })
      }
      throw err
    }

    if (!options?.optimistic) {
      issues.value = issues.value.filter(i => i.id !== id && i.parentId !== id)
      bumpIssueMutation()
    } else {
      issueSavedCount.value++
    }
  }

  // ── Team CRUD ──
  const addTeam = async (t: Team) => {
    const created = await post<any>('/manage/teams', { name: t.name, color: t.color || '' })
    teams.value.push({ id: created.id, name: created.name, color: created.color || '', orgId: created.orgId || '' })
  }
  const updateTeam = async (id: string, updates: Partial<Team>) => {
    await patch(`/manage/teams/${id}`, updates)
    const idx = teams.value.findIndex(t => t.id === id)
    if (idx !== -1) teams.value[idx] = { ...teams.value[idx], ...updates } as Team
  }
  const removeTeam = async (id: string) => {
    await del(`/manage/teams/${id}`)
    teams.value = teams.value.filter(t => t.id !== id)
  }
  const getTeamName = (id: string) => teams.value.find(t => t.id === id)?.name ?? ''
  const getTeamColor = (id: string) => teams.value.find(t => t.id === id)?.color || ''
  const saveTeamOrder = async (orders: { id: string; order: number }[]) => {
    await post('/manage/teams/reorder', { orders })
  }

  // ── Assignee CRUD ──
  const addAssignee = async (a: Assignee) => {
    // Direct additions to the Users table are only via signup
    assignees.value.push(a)
  }
  const updateAssignee = async (id: string, updates: Partial<Assignee>) => {
    // Update all fields in the Users table
    const payload: Record<string, any> = {}
    if (updates.userRole !== undefined) payload.userRole = updates.userRole
    if (updates.teamId !== undefined) payload.teamId = updates.teamId
    if (updates.projectIds !== undefined) payload.projectIds = updates.projectIds
    if (updates.color !== undefined) payload.color = updates.color
    if (updates.name !== undefined) payload.name = updates.name
    await patch(`/auth/users/${id}`, payload)
    const idx = assignees.value.findIndex(a => a.id === id)
    if (idx !== -1) assignees.value[idx] = { ...assignees.value[idx], ...updates } as Assignee
  }
  const removeAssignee = async (id: string) => {
    await del(`/auth/users/${id}`)
    assignees.value = assignees.value.filter(a => a.id !== id)
  }
  const toggleAssigneeActive = async (id: string) => {
    const a = assignees.value.find(x => x.id === id)
    if (!a) return
    const newActive = a.active === false ? true : false
    if (newActive) {
      await post(`/auth/users/${id}/approve`, {})
    } else {
      await patch(`/auth/users/${id}/deactivate`, {})
    }
    const idx = assignees.value.findIndex(x => x.id === id)
    if (idx !== -1) assignees.value[idx] = { ...assignees.value[idx], active: newActive } as Assignee
  }

  // ── Project CRUD ──
  const addProject = async (p: Project) => {
    const created = await post<any>('/manage/projects', { name: p.name, prefix: p.prefix, color: p.color, teamId: p.teamId, webhookUrl: p.webhookUrl || '', maxFileSizeMb: p.maxFileSizeMb || 0, isPublicReadable: p.isPublicReadable === true, confidential: p.confidential === true, template: p.template || 'default' })
    projects.value.push({ id: created.id, name: created.name, prefix: created.prefix, color: created.color, teamId: created.teamId || '', webhookUrl: created.webhookUrl || '', maxFileSizeMb: created.maxFileSizeMb || 0, isPublicReadable: created.isPublicReadable === true, confidential: created.confidential === true, template: created.template || 'default', orgIds: Array.isArray(created.orgIds) ? created.orgIds : [], createdBy: created.createdBy ?? null, createdByName: created.createdByName ?? null, createdAt: created.createdAt ?? null })
  }
  // Create the "getting started" sample project (GUIDE) plus its example release and issues in the
  // active org. The server does the seeding, so the meta is reloaded afterwards to pick them up in
  // the project and release lists.
  const addSampleProject = async () => {
    await post('/manage/projects/sample', {})
    await refreshMeta()
  }
  const updateProject = async (id: string, updates: Partial<Project>) => {
    await patch(`/manage/projects/${id}`, updates)
    const idx = projects.value.findIndex(p => p.id === id)
    if (idx !== -1) projects.value[idx] = { ...projects.value[idx], ...updates } as Project
  }
  // "Delete" means archive — soft and reversible. It disappears from the normal list immediately
  // but survives on the server behind the archived flag.
  const removeProject = async (id: string) => {
    await patch(`/manage/projects/${id}/archive`, { archived: true })
    projects.value = projects.value.filter(p => p.id !== id)
    // Drop the archived project's releases from the list cache too, or they linger on the release screen.
    releases.value = releases.value.filter(r => r.projectId !== id)
  }
  // Restore — un-archive. Reloads the meta so it reappears in the normal list.
  const restoreProject = async (id: string) => {
    await patch(`/manage/projects/${id}/archive`, { archived: false })
    await refreshMeta()
  }
  // Archived project list, used only by the separate section of the settings screen.
  const getArchivedProjects = async () => {
    return await get<any[]>('/manage/projects/archived')
  }
  // Preview how many records a purge would delete.
  const getProjectPurgePreview = async (id: string) => {
    return await get<Record<string, number>>(`/manage/projects/${id}/purge-preview`)
  }
  // One purge batch. Loops until done, reporting progress through the onProgress(deleted, total) callback.
  const purgeProject = async (id: string, onProgress?: (deleted: number, total: number) => void) => {
    let cursor: any = null
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const res = await post<{ deleted: number; total: number; done: boolean; cursor: any }>(
        `/manage/projects/${id}/purge`, cursor ? { cursor } : {},
      )
      if (onProgress) onProgress(res.deleted, res.total)
      if (res.done) break
      cursor = res.cursor
    }
    projects.value = projects.value.filter(p => p.id !== id)
    // Drop the purged project's release and issue caches as well.
    releases.value = releases.value.filter(r => r.projectId !== id)
    issues.value = issues.value.filter(i => i.projectId !== id)
  }
  const saveProjectOrder = async (orders: { id: string; order: number }[]) => {
    await post('/manage/projects/reorder', { orders })
  }

  // ── Release CRUD ──
  const addRelease = async (r: Omit<Release, 'id' | 'createdAt'>) => {
    const created = await post<any>('/manage/releases', { projectId: r.projectId, code: r.code, title: r.title, scheduledDate: r.scheduledDate, isPublic: r.isPublic === true })
    releases.value.push({ id: created.id, code: created.code, title: created.title, projectId: created.projectId, scheduledDate: created.scheduledDate, status: 'planned', isPublic: created.isPublic === true, createdAt: created.createdAt, history: Array.isArray(created.history) ? created.history : [] })
  }
  const deleteRelease = async (id: string) => {
    const r = releases.value.find(x => x.id === id)
    if (!r) return
    await del(`/manage/releases/${r.projectId}/${id}`)
    releases.value = releases.value.filter(x => x.id !== id)
    issues.value.forEach(i => { if (i.releaseId === id) i.releaseId = '' })
  }
  const completeRelease = async (id: string) => {
    const r = releases.value.find(x => x.id === id)
    if (!r) return
    await post(`/manage/releases/${r.projectId}/${id}/complete`, {})
    const idx = releases.value.findIndex(x => x.id === id)
    if (idx !== -1) releases.value[idx]!.status = 'released'
    issues.value.forEach(i => { if (i.releaseId === id) i.status = 'done' as IssueStatus })
  }
  // planned → in_progress. Unlike completing, this moves only the release: "deployment started"
  // is not "every issue in it is done", so the linked issues keep their own status.
  const startRelease = async (id: string) => {
    const r = releases.value.find(x => x.id === id)
    if (!r) return
    await post(`/manage/releases/${r.projectId}/${id}/start`, {})
    const idx = releases.value.findIndex(x => x.id === id)
    if (idx !== -1) releases.value[idx]!.status = 'in_progress'
  }
  const uncompleteRelease = async (id: string) => {
    const r = releases.value.find(x => x.id === id)
    if (!r) return
    await patch(`/manage/releases/${r.projectId}/${id}`, { status: 'planned' })
    const idx = releases.value.findIndex(x => x.id === id)
    if (idx !== -1) releases.value[idx]!.status = 'planned'
  }
  const getReleaseById = (id: string) => releases.value.find(r => r.id === id)

  // ── Status CRUD ──
  const addStatus = async (s: IssueStatus, label?: string, color?: string, category?: string) => {
    let order: number | undefined
    if (!statusOptions.value.includes(s)) {
      order = statusOptions.value.length
      statusOptions.value.push(s)
    }
    if (label) statusLabelMap[s] = label
    if (color) statusHexMap[s] = color
    if (category !== undefined) statusCategoryMap[s] = category
    if (!statusLabelMap[s]) statusLabelMap[s] = s
    if (!statusHexMap[s]) statusHexMap[s] = '#8490a5'
    syncStatusTone(s)
    await put('/manage/config/statuses', { key: s, label: statusLabelMap[s], color: statusHexMap[s], order, category: statusCategoryMap[s] || '' })
  }
  const removeStatus = async (s: IssueStatus) => {
    statusOptions.value = statusOptions.value.filter(x => x !== s)
    delete statusLabelMap[s]
    delete statusHexMap[s]
    delete statusToneMap[s]
    await del(`/manage/config/statuses/${s}`)
  }
  const updateStatusLabel = async (key: string, label: string) => {
    statusLabelMap[key] = label
    await put('/manage/config/statuses', { key, label, color: statusHexMap[key] || '#8490a5' })
  }
  const updateStatusColor = async (key: string, color: string) => {
    statusHexMap[key] = color
    delete (statusToneMap as any)[key]
    syncStatusTone(key)
    await put('/manage/config/statuses', { key, label: statusLabelMap[key] || key, color })
  }

  const saveStatusOrder = async (orders: { key: string; order: number }[]) => {
    await post('/manage/config/statuses/reorder', { orders })
  }

  // ── Type CRUD ──
  const addType = async (key: string, label?: string, color?: string) => {
    let order: number | undefined
    if (!typeOptions.value.includes(key as IssueType)) {
      order = typeOptions.value.length
      typeOptions.value.push(key as IssueType)
    }
    if (label) typeLabelMap[key] = label
    if (color) typeHexMap[key] = color
    if (!typeLabelMap[key as IssueType]) typeLabelMap[key as IssueType] = key
    if (!typeHexMap[key]) typeHexMap[key] = '#6a748a'
    await put('/manage/config/types', { key, label: typeLabelMap[key as IssueType], color: typeHexMap[key], order })
  }
  const removeType = async (key: string) => {
    typeOptions.value = typeOptions.value.filter(x => x !== key)
    delete (typeLabelMap as any)[key]
    delete typeHexMap[key]
    await del(`/manage/config/types/${key}`)
  }
  const saveTypeOrder = async (orders: { key: string; order: number }[]) => {
    await post('/manage/config/types/reorder', { orders })
  }

  // ── Resolution CRUD ──
  const addResolution = async (key: string, label?: string, color?: string) => {
    let order: number | undefined
    if (!resolutionOptions.value.includes(key)) {
      order = resolutionOptions.value.length
      resolutionOptions.value.push(key)
    }
    if (label) resolutionLabelMap[key] = label
    if (color) resolutionHexMap[key] = color
    if (!resolutionLabelMap[key]) resolutionLabelMap[key] = key
    if (!resolutionHexMap[key]) resolutionHexMap[key] = '#6a748a'
    await put('/manage/config/resolutions', { key, label: resolutionLabelMap[key], color: resolutionHexMap[key], order })
  }
  const removeResolution = async (key: string) => {
    resolutionOptions.value = resolutionOptions.value.filter(x => x !== key)
    delete (resolutionLabelMap as any)[key]
    delete resolutionHexMap[key]
    await del(`/manage/config/resolutions/${key}`)
  }
  const saveResolutionOrder = async (orders: { key: string; order: number }[]) => {
    await post('/manage/config/resolutions/reorder', { orders })
  }

  // ── Getters ──
  const issueById = computed(() => new Map(issues.value.map(issue => [issue.id, issue] as const)))
  const assigneeById = computed(() => new Map(assignees.value.map(assignee => [assignee.id, assignee] as const)))
  const projectById = computed(() => new Map(projects.value.map(project => [project.id, project] as const)))
  const teamById = computed(() => new Map(teams.value.map(team => [team.id, team] as const)))
  const subIssuesByParentId = computed(() => {
    const grouped = new Map<string, Issue[]>()
    for (const issue of issues.value) {
      if (!issue.parentId) continue
      const list = grouped.get(issue.parentId)
      if (list) list.push(issue)
      else grouped.set(issue.parentId, [issue])
    }
    return grouped
  })
  const getIssueById = (id: string) => issueById.value.get(id)
  const getAssigneeById = (id: string) => assigneeById.value.get(id)
  const getAssigneeColor = (id: string) => getAssigneeById(id)?.color ?? '#6a748a'
  const getAssigneeName = (id: string) => getAssigneeById(id)?.name ?? i18n.global.t('common.unspecified')
  // Inactive members (archived as withdrawn, or deactivated by an admin) — used to dim their
  // avatar and name.
  const isAssigneeInactive = (id: string) => getAssigneeById(id)?.active === false
  const getAssigneeTeamColor = (id: string) => {
    const a = getAssigneeById(id)
    if (!a?.teamId) return ''
    return teamById.value.get(a.teamId)?.color || ''
  }
  const getProjectById = (id: string) => projectById.value.get(id)
  const getProjectName = (id: string) => getProjectById(id)?.name ?? i18n.global.t('common.unspecified')
  // CRM and regular statuses are kept fully separate: depending on the project template, only the
  // crm_ prefixed statuses are shown, or only the others.
  // With no projectId (the "all" view) the mixed set is left as-is.
  const statusesForProject = (projectId: string): string[] => {
    const all = statusOptions.value as string[]
    if (!projectId) return all
    const isCrm = getProjectById(projectId)?.template === 'crm'
    return isCrm ? all.filter((k) => k.startsWith('crm_')) : all.filter((k) => !k.startsWith('crm_'))
  }
  const getSubIssues = (parentId: string) => {
    const list = subIssuesByParentId.value.get(parentId)
    if (!list) return []
    return [...list].sort((a, b) => {
      const numA = parseInt(a.code?.split('-').pop() ?? '0', 10)
      const numB = parseInt(b.code?.split('-').pop() ?? '0', 10)
      return numA - numB
    })
  }
  const getSubIssueCount = (parentId: string) => subIssuesByParentId.value.get(parentId)?.length || 0

  // ── Team filters ──
  // Inactive users and non-human actors (agent / device temp records) are excluded from all lists.
  // The admin screen (UserManage) uses raw `assignees` directly and switches types via filter dropdown.
  const teamAssignees = computed(() => {
    const base = assignees.value.filter(a => a.active !== false && a.actorType === 'human')
    if (!selectedTeamId.value) return base
    return base.filter(a => a.teamId === selectedTeamId.value)
  })

  const teamProjects = computed(() => {
    if (!selectedTeamId.value) return projects.value
    return projects.value.filter(p => p.teamId === selectedTeamId.value || !p.teamId)
  })

  const teamIssues = computed(() => {
    if (!selectedTeamId.value) return issues.value
    const projIds = new Set(teamProjects.value.map(p => p.id))
    const assigneeIds = new Set(teamAssignees.value.map(a => a.id))
    return issues.value.filter(i => projIds.has(i.projectId) || assigneeIds.has(i.assigneeId))
  })

  const teamReleases = computed(() => {
    if (!selectedTeamId.value) return releases.value
    const projIds = new Set(teamProjects.value.map(p => p.id))
    return releases.value.filter(r => projIds.has(r.projectId))
  })

  const currentAssignee = computed(() => {
    const auth = useAuthStore()
    if (!auth.currentUser) return null
    // Match by ID first: a per-org display name can make assignee.name differ from the global
    // name, so name matching is only the fallback.
    return assignees.value.find(a => a.id === auth.currentUser!.userId)
      ?? assignees.value.find(a => a.name === auth.currentUser!.name)
      ?? null
  })

  // Only 'master' has cross-project read access. 'leader' is scoped to its own projectIds (same as a regular user).
  // Settings changes (projects/users/types/statuses) require a separate check via authStore.isMaster.
  const isMasterUser = computed(() => {
    const r = currentAssignee.value?.userRole
    return r === 'master'
  })
  const userProjects = computed(() => {
    const ca = currentAssignee.value
    if (isMasterUser.value && projectScope.value === 'all') return teamProjects.value
    if (!ca) return teamProjects.value
    // Access model C: explicit projectIds ∪ projects owned by my team ∪ team-less (shared) projects.
    const explicit = ca.projectIds || []
    return projects.value.filter(p => explicit.includes(p.id) || (!!ca.teamId && p.teamId === ca.teamId) || !p.teamId)
  })
  const userTeams = computed(() => {
    const ca = currentAssignee.value
    if (isMasterUser.value && teamScope.value === 'all') return teams.value
    if (!ca?.teamId) return teams.value
    return teams.value.filter(t => t.id === ca.teamId)
  })

  // Scope-filtered assignee list (mine/all) — by team.
  // master + 'all': everyone / otherwise: only members in my team
  const accessibleAssignees = computed(() => {
    if (isMasterUser.value && projectScope.value === 'all') return teamAssignees.value
    const myTeamId = currentAssignee.value?.teamId || ''
    if (!myTeamId) return [] as typeof teamAssignees.value
    return teamAssignees.value.filter(a => a.teamId === myTeamId)
  })

  // The single order every user picker uses: me, then my own teammates, then everyone else — each
  // group by name. Keep pickers on this so they don't drift apart per screen.
  const sortAssigneesByAffinity = <T extends { id: string; name?: string; teamId?: string }>(list: T[]): T[] => {
    const meId = currentAssignee.value?.id || ''
    const myTeamId = currentAssignee.value?.teamId || ''
    const tier = (a: T) => (meId && a.id === meId ? 0 : (myTeamId && a.teamId === myTeamId ? 1 : 2))
    return [...list].sort((a, b) => {
      const t = tier(a) - tier(b)
      if (t !== 0) return t
      return compareText(a.name || '', b.name || '')
    })
  }

  // Assignee scope for a project context — master: everyone, non-master: project members plus their
  // own team (access model C). Order is the shared picker order.
  const getAssigneesForProject = (projectId: string) => {
    const proj = projects.value.find(p => p.id === projectId)
    const projTeamId = proj?.teamId || ''
    const inProject = (a: any) => Array.isArray(a.projectIds) && a.projectIds.includes(projectId)
    const sameTeam = (a: any) => projTeamId && a.teamId === projTeamId
    const list = (isMasterUser.value ? assignees.value : assignees.value.filter(a => inProject(a) || sameTeam(a)))
      .filter(a => a.active !== false)
    return sortAssigneesByAffinity(list)
  }

  // Lightweight refresh of teams/projects/users only
  const refreshMeta = async () => {
    if (readOnly.value) { await loadPublicMeta(publicPrefix.value, publicPrefixOrg.value).catch(() => {}); return } // public mode reloads the public meta
    try {
      const [teamsData, projectsData, usersData] = await Promise.all([
        get<any[]>('/manage/teams').catch(() => null),
        get<any[]>('/manage/projects').catch(() => null),
        get<any[]>(authUsersPath()).catch(() => null),
      ])
      if (teamsData) teams.value = [...teamsData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((t: any) => ({ id: t.id, name: t.name, color: t.color || '' }))
      if (projectsData) projects.value = [...projectsData].sort((a: any, b: any) => (a.order ?? 999) - (b.order ?? 999)).map((p: any) => ({ id: p.id, name: p.name, prefix: p.prefix || '', color: p.color || '#336dfc', teamId: p.teamId || '', webhookUrl: p.webhookUrl || '', maxFileSizeMb: p.maxFileSizeMb || 0, isPublicReadable: p.isPublicReadable === true, confidential: p.confidential === true, template: p.template || 'default', orgIds: Array.isArray(p.orgIds) ? p.orgIds : [], createdBy: p.createdBy ?? null, createdByName: p.createdByName ?? null, createdAt: p.createdAt ?? null }))
      if (usersData) assignees.value = usersData.map((u: any) => ({
        id: u.userId, name: u.name || '', email: u.email || '', role: '', color: u.color || '#6a748a',
        teamId: u.teamId || '', userRole: u.userRole || 'user', platformRole: u.platformRole || 'platform_user',
        projectIds: u.projectIds || [], active: u.approved !== false && u.withdrawn !== true, withdrawn: u.withdrawn === true,
        actorType: (typeof u.userId === 'string' && u.userId.startsWith('DEVICE#')) ? 'device' : (u.actorType === 'agent' || u.actorType === 'device' ? u.actorType : 'human'),
        photoKey: u.photoKey || null, photoUrl: u.photoUrl || null,
        createdAt: u.createdAt || null,
        lastSeenAt: u.lastSeenAt || null, lastSeenEventType: u.lastSeenEventType || null,
        workWeekdays: Array.isArray(u.workWeekdays) ? u.workWeekdays : undefined,
        workDayOverrides: u.workDayOverrides || undefined,
      }))
    } catch { /* silent */ }
  }

  const sortedIssues = computed(() => [...teamIssues.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))

  const resetAll = () => {
    issues.value = []
    assignees.value = []
    teams.value = []
    projects.value = []
    statusOptions.value = []
    releases.value = []
    selectedTeamId.value = ''
    loading.value = false
    metaLoaded.value = false
    loadingProgress.value = 0
    loadingStep.value = ''
  }

  // Optimistic local update: reassign the array ref to force computed chain recomputation
  const patchIssueLocal = (id: string, updates: Partial<Issue>) => {
    issues.value = issues.value.map(i => i.id === id ? { ...i, ...updates } as Issue : i)
  }

  // ── Issue Links (Phase 5-1) ──
  const listIssueLinks = async (projectId: string, issueId: string) => {
    return get<import('@/types/issue').IssueLink[]>(`/manage/issues/${projectId}/${issueId}/links`)
  }
  const addIssueLink = async (
    projectId: string,
    issueId: string,
    payload: {
      relation: import('@/types/issue').IssueLinkRelation
      targetCode?: string
      targetProjectId?: string
      targetIssueId?: string
      externalRef?: import('@/types/issue').IssueLinkExternalRef
    },
  ) => {
    const link = await post<import('@/types/issue').IssueLink>(
      `/manage/issues/${projectId}/${issueId}/links`, payload,
    )
    await refreshSingleIssue(issueId, projectId).catch(() => { /* ignore */ })
    if (link.targetProjectId && link.targetIssueId) {
      await refreshSingleIssue(link.targetIssueId, link.targetProjectId).catch(() => { /* ignore */ })
    }
    bumpIssueMutation()
    return link
  }
  // IST-11: hand a CRM ticket to development. Refreshes the ticket so the new link and the
  // transferred status land in the cache, and bumps the mutation counter so list views reload.
  // `idempotencyKey` is minted once per dialog, so a retry replays the first answer instead of
  // creating a second development issue.
  const escalateTicket = async (
    projectId: string,
    issueId: string,
    payload: { targetProjectId: string; title?: string; assigneeId?: string; includeDescription?: boolean },
    idempotencyKey?: string,
  ) => {
    const res = await post<{ issue: Issue; ticket: Issue; warnings?: string[] }>(
      `/manage/issues/${projectId}/${issueId}/escalate`, payload,
      idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : undefined,
    )
    await refreshSingleIssue(issueId, projectId).catch(() => { /* ignore */ })
    bumpIssueMutation()
    return res
  }

  const deleteIssueLink = async (projectId: string, issueId: string, linkId: string) => {
    // Pre-fetch: obtain targetIssueId/targetProjectId for the reverse-direction refresh
    const existing = issues.value.find(i => i.id === issueId)?.links?.find(l => l.id === linkId)
    await del(`/manage/issues/${projectId}/${issueId}/links/${linkId}`)
    await refreshSingleIssue(issueId, projectId).catch(() => { /* ignore */ })
    if (existing?.targetProjectId && existing?.targetIssueId) {
      await refreshSingleIssue(existing.targetIssueId, existing.targetProjectId).catch(() => { /* ignore */ })
    }
    bumpIssueMutation()
  }

  return {
    issues, assignees, teams, selectedTeamId, projectScope, teamScope, isMasterUser, teamAssignees, teamIssues, teamProjects, teamReleases, userProjects, userTeams, accessibleAssignees, currentAssignee, projects, statusOptions, releases, sortedIssues, loading, metaLoaded, loadingProgress, loadingStep, dashboardStats, sidebarStats, issueMutationCount, issueSavedCount, bumpIssueMutation, getAssigneesForProject, sortAssigneesByAffinity, refreshMeta, resetAll,
    priorityOptions, typeOptions, resolutionOptions,
    readOnly, publicPrefix, publicPrefixOrg, publicProjectPath, publicOrgSlug, publicOrg, publicBasePath, loadPublicMeta, loadPublicOrgMeta, exitPublicMode,
    patchIssueLocal, mergeIssues, loadMeta, addDefaultStatuses, addDefaultTypes, addDefaultResolutions, loadDashboardStats, loadTeamStats, loadWorkload, loadSidebarStats, loadTags, searchIssuesPaged, loadIssues, loadProjectIssues, loadProjectIssuesPaged, saveIssues, addIssue, updateIssue, addComment, uploadCommentAttachments, updateComment, deleteComment, getCommentAttachmentUrl, deleteIssue, uploadAttachments, deleteAttachment, getAttachmentUrl, refreshSingleIssue,
    loadIssueHistory, revertIssueToEvent,
    listIssueLinks, addIssueLink, deleteIssueLink, escalateTicket,
    addTeam, updateTeam, removeTeam, getTeamName, getTeamColor, saveTeamOrder,
    addAssignee, updateAssignee, removeAssignee, toggleAssigneeActive,
    addProject, addSampleProject, updateProject, removeProject, restoreProject, getArchivedProjects, getProjectPurgePreview, purgeProject, saveProjectOrder,
    addRelease, deleteRelease, startRelease, completeRelease, uncompleteRelease, getReleaseById,
    addStatus, removeStatus, updateStatusLabel, updateStatusColor, saveStatusOrder,
    addType, removeType, saveTypeOrder,
    addResolution, removeResolution, saveResolutionOrder,
    getIssueById, getAssigneeById, getAssigneeColor, getAssigneeName, isAssigneeInactive, getAssigneeTeamColor, getProjectById, statusesForProject, getProjectName, getSubIssues, getSubIssueCount,
  }
})

// HMR: preserve state when the store is edited, so data and the session survive each edit in development.
if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useIssueStore, import.meta.hot))
