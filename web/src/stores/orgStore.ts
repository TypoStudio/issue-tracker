// Multi-tenant active-org context store.
//
// - memberships: the org memberships the user belongs to, including the slug ↔ orgId cache.
// - activeOrgId / activeSlug: the current context.
// - Every V2 API call goes through the axios interceptor, which uses this store's activeOrgId to
//   rewrite `/<slug>/path` into `/api/o/<orgId>/path`.
//
// Entry flow:
//   1. Call fetchMemberships() right after login or during app initialization.
//   2. If the slug in the URL's first segment is not reserved, set the context with setActiveSlug(slug).
//   3. Persist the last active orgId per session (utils/windowSession) so a new session restores it automatically.

import { ref, computed } from 'vue'
import { defineStore, acceptHMRUpdate } from 'pinia'
import { get } from '@/api/client'
import { useAuthStore } from '@/stores/authStore'
import { readForUser, writeForUser } from '@/utils/windowSession'

// Slugs that would collide with a global path — used by both the router and the interceptor.
export const RESERVED_SLUGS = new Set<string>([
  // Global API and system prefixes
  'api', 'auth', 'login', 'signup', 'logout', 'orgs', 'admin', 'docs',
  'static', 'share', 'i', 'o', 'select-org', 'well-known',
  'robots.txt', 'favicon.ico', 'manifest.json',
  // V1 backend router prefixes — called as-is without rewriting, so the V1 router matches
  'manage', 'agent', 'mcp', 'oauth',
  // Frontend router view paths, so orgGuard does not mistake them for a slug
  'issues', 'issue', 'projects', 'project', 'releases', 'release',
  'gantt', 'calendar', 'team', 'profile', 'settings', 'users',
  // Policy pages (/privacy, /term, /terms)
  'privacy', 'term', 'terms',
])

// The hidden system org that platform admins belong to (guide and policy projects). Deliberately
// not reserved — it must stay switchable — but it is never picked automatically.
export const SYSTEM_ORG_SLUG = '_'

export type OrgRole = 'owner' | 'admin' | 'member' | 'guest'

export interface DesktopAppInfo {
  version?: string | null
  macUrl?: string | null
  winUrl?: string | null
  releaseNotesUrl?: string | null
}

// Sidebar menu layout set in org settings: display order (built-in nav keys and custom link ids)
// plus the org's own links.
export interface OrgNavLink {
  id: string
  label: string
  url: string
  icon?: string
  newTab?: boolean
}

// A folder groups menus into a submenu, one level deep.
export interface OrgNavFolder {
  id: string
  label: string
  icon?: string
  children?: string[]
}

export interface OrgNavMenu {
  order?: string[]
  links?: OrgNavLink[]
  folders?: OrgNavFolder[]
}

export interface OrgDownloadItem {
  id: string
  type: 'macos' | 'windows' | 'ios' | 'android' | 'linux' | 'web' | 'other'
  title: string
  version: string | null
  url: string
}

// Org public holiday (IST-65). source=api came from the yearly import, custom was added by hand.
export interface OrgHoliday {
  date: string
  name: string
  source: 'api' | 'custom'
}

export interface OrgMembership {
  orgId: string
  slug: string
  name?: string
  // Per-org role (master/leader/user). The server includes it in the /orgs/me response.
  userRole?: 'master' | 'leader' | 'user'
  // Org avatar — a custom color or image. Without one the frontend falls back to a hashed color
  // plus initials.
  avatarColor?: string | null
  avatarUrl?: string | null
  // Org branding (theme, mode, icons). Applied as a fallback for members with no personal
  // preference set. The logo reuses avatarUrl.
  themeId?: string | null
  themeMode?: 'light' | 'dark' | null
  iconId?: string | null
  // Simple Issue Tracker (the desktop app) download links, set in org settings and shown on the downloads page.
  // (The relay's separate `relayApp` record was folded into this one by IST-86-2.)
  desktopApp?: DesktopAppInfo | null
  // Org-managed extra entries on the downloads page (IST-56), listed below the two app cards.
  downloadItems?: OrgDownloadItem[] | null
  // Org environment variables, set by an owner in org settings. Clients read them at boot for
  // config that would otherwise be typed into every install (server addresses, feature switches).
  envVars?: Record<string, string> | null
  // Sidebar menu order + org custom links, set by an owner in org settings.
  navMenu?: OrgNavMenu | null
  // Org public holidays (IST-65) — days off for every member unless they mark the date as a work day.
  holidays?: OrgHoliday[] | null
  holidayCountry?: string | null
  // Per-org override of my profile (name, color, photo). Falls back to the global profile.
  displayName?: string | null
  color?: string | null
  userAvatarUrl?: string | null
  orgRole: OrgRole
  // A platform_admin's master stand-in for an org that has no master yet (the server adds these to
  // /orgs/me). userRole is 'master' while it lasts; it disappears once the org has a master.
  standIn?: boolean
  projectIds: string[]
  teamId: string | null
  joinedAt?: string
  updatedAt?: string
}

// Session-scoped (see utils/windowSession): in the desktop shell each window signs in on its own,
// so the org it is looking at must not be shared with the window next to it.
const ACTIVE_ORG_STORAGE_KEY = 'issue-tracker.activeOrgId'
// The org slug last in use. It makes activeSlug available synchronously even right after boot,
// before memberships have loaded — which is what stopped slug-less share links (/issue/<code>)
// from bouncing to /login and logging the session out.
//
// Per device rather than per window, unlike activeOrgId: a window that has just been handed a
// session has nothing of its own yet, and that is exactly the moment the answer is needed.
// All three are per user: accounts sharing a browser must not open each other's org.
const LAST_SLUG_STORAGE_KEY = 'issue-tracker.lastSlug'
// The org to "always open first" at login (remembered). When set, the org picker is skipped right
// after login. Unlike activeOrgId (the last-used org) this is a value the user pinned explicitly,
// so it survives logout.
const PREFERRED_ORG_STORAGE_KEY = 'issue-tracker.preferredOrgId'

export const useOrgStore = defineStore('org', () => {
  const memberships = ref<OrgMembership[]>([])
  const activeOrgId = ref<string | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  // The org the user pinned with "always open first". When null, login shows the picker — provided
  // there are two or more memberships.
  const preferredOrgId = ref<string | null>(readForUser(PREFERRED_ORG_STORAGE_KEY, 'device'))
  // The last slug, restored at boot. Used as the activeSlug fallback before memberships load.
  const lastSlug = ref<string | null>(readForUser(LAST_SLUG_STORAGE_KEY, 'device'))
  // Non-persistent context for a platform_admin viewing an org they are not a member of. Switching
  // to an org absent from memberships stores the by-slug lookup result here, so the slug and name
  // can be displayed and switched.
  const adminOrg = ref<{ orgId: string; slug: string; name: string } | null>(null)

  // Derived state.
  // The membership to fall back on: the first that is not the system org.
  const defaultMembership = computed(() =>
    memberships.value.find(m => m.slug !== SYSTEM_ORG_SLUG) ?? memberships.value[0] ?? null,
  )
  const activeMembership = computed(() =>
    activeOrgId.value ? memberships.value.find(m => m.orgId === activeOrgId.value) ?? null : null,
  )
  const activeSlug = computed(() => {
    const s = activeMembership.value?.slug
    if (s) return s
    // Fall back to adminOrg when a platform_admin is viewing an org they do not belong to.
    if (adminOrg.value && adminOrg.value.orgId === activeOrgId.value) return adminOrg.value.slug
    // In the window right after boot where memberships have not loaded, fall back to the last
    // slug. This prevents the slug-less redirect from failing to find activeSlug, bouncing to
    // /login and logging out a valid session.
    if (memberships.value.length === 0) return lastSlug.value
    // Memberships are loaded but none is active — a fetch that failed after an earlier one
    // succeeded, or an activeOrgId that no longer matches any of them. The first membership is a
    // better answer than none: returning null here is what left the slug-less redirect with
    // nowhere to go.
    return defaultMembership.value?.slug ?? lastSlug.value
  })
  // Display name for the org. Falls back to the slug when name is absent.
  const activeOrgName = computed(() =>
    activeMembership.value?.name || activeMembership.value?.slug ||
    (adminOrg.value && adminOrg.value.orgId === activeOrgId.value ? (adminOrg.value.name || adminOrg.value.slug) : null),
  )
  const activeOrgRole = computed(() => activeMembership.value?.orgRole ?? null)
  // The org admin tier — owner plus the 'admin' (관리자) role, which runs the org day to day but
  // cannot change the org identity (name, slug, avatar) or the env vars.
  const isOrgAdmin = computed(() => activeOrgRole.value === 'owner' || activeOrgRole.value === 'admin')
  // My profile override in the active org (null means the global profile is used).
  const activeUserDisplayName = computed(() => activeMembership.value?.displayName || null)
  const activeUserColor = computed(() => activeMembership.value?.color || null)
  const activeUserAvatarUrl = computed(() => activeMembership.value?.userAvatarUrl || null)

  // slug → orgId map. Includes the non-member org (adminOrg) a platform_admin is viewing.
  const slugToOrgId = computed(() => {
    const map = new Map<string, string>()
    for (const m of memberships.value) map.set(m.slug, m.orgId)
    if (adminOrg.value) map.set(adminOrg.value.slug, adminOrg.value.orgId)
    return map
  })

  // Whether a slug is reserved — the router uses this to identify global paths.
  function isReservedSlug(slug: string): boolean {
    return RESERVED_SLUGS.has(slug)
  }

  // Fetch all of the user's memberships. Called right after login.
  async function fetchMemberships(): Promise<OrgMembership[]> {
    loading.value = true
    error.value = null
    // This store outlives a login, so what it read at creation may be nobody's or someone else's.
    preferredOrgId.value = readForUser(PREFERRED_ORG_STORAGE_KEY, 'device')
    lastSlug.value = readForUser(LAST_SLUG_STORAGE_KEY, 'device')
    const firstLoad = memberships.value.length === 0
    try {
      // api() in client.ts returns only the envelope's json.data, which here is the array itself.
      const res = await get<OrgMembership[]>('/orgs/me')
      memberships.value = Array.isArray(res) ? res : []
      restoreActiveOrgFromStorage(firstLoad ? lastSlug.value : null)
      return memberships.value
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : 'memberships 조회 실패'
      // Keep whatever was already loaded: a re-fetch (e.g. the downloads page refreshing the
      // desktop links) must not blank an established session on a transient failure.
      //
      // Anything already loaded still needs an active org, though: leaving activeOrgId unset is
      // what left activeSlug with no answer, and the slug-less redirect reads that as "send them
      // to the login page".
      if (memberships.value.length && !activeMembership.value) restoreActiveOrgFromStorage()
      return memberships.value
    } finally {
      loading.value = false
    }
  }

  // Restore the saved activeOrgId when it matches a valid membership; otherwise
  // fall back to the first membership.
  //
  // `routedSlug` is the slug the router already went with while memberships were empty. orgGuard
  // lets that URL through without setting an org, so it wins here — restoring anything else leaves
  // one org in the address and another on screen.
  function restoreActiveOrgFromStorage(routedSlug?: string | null) {
    // If a non-member org (adminOrg) a platform_admin is viewing is already active, do not
    // overwrite it with a membership. orgGuard sets activeOrgId from the URL slug and only then
    // does fetchMemberships call this function — without preserving it, the state would revert to
    // the first membership and the URL slug would disagree with the org on screen.
    if (adminOrg.value && activeOrgId.value === adminOrg.value.orgId) { persist(); return }
    const routed = routedSlug ? memberships.value.find(m => m.slug === routedSlug)?.orgId : null
    const stored = readForUser(ACTIVE_ORG_STORAGE_KEY, 'session')
    const valid = stored && memberships.value.some(m => m.orgId === stored)
    if (routed) {
      activeOrgId.value = routed
    } else if (valid) {
      activeOrgId.value = stored
    } else if (defaultMembership.value) {
      activeOrgId.value = defaultMembership.value.orgId
    } else {
      activeOrgId.value = null
    }
    persist()
  }

  function persist() {
    writeForUser(ACTIVE_ORG_STORAGE_KEY, activeOrgId.value, 'session')
    const slug = activeMembership.value?.slug
    if (slug) {
      lastSlug.value = slug
      writeForUser(LAST_SLUG_STORAGE_KEY, slug, 'device')
    }
  }

  // Switch orgs. Called whenever the slug in the URL changes.
  function setActiveOrgId(orgId: string | null) {
    if (orgId !== null && !memberships.value.some(m => m.orgId === orgId)) {
      // An org outside the memberships. A platform_admin may reach any org, so this is allowed and
      // the adminOrg context is set so the slug and name display. Everyone else just gets a notice
      // and the switch is ignored.
      const isAdmin = (() => { try { return useAuthStore().isPlatformAdmin } catch { return false } })()
      const isAdminOrg = adminOrg.value?.orgId === orgId
      if (!isAdmin || !isAdminOrg) {
        console.warn(`[orgStore] activeOrgId=${orgId} 는 현재 membership 에 없습니다.`)
        return
      }
    }
    activeOrgId.value = orgId
    persist()
  }

  // Switch a platform_admin to the slug of an org they are not a member of. A by-slug lookup
  // fetches the orgId and metadata, stores them in adminOrg and activates it. Returns true on
  // success. (For membership orgs, setActiveSlug is enough.)
  async function activateAdminSlug(slug: string): Promise<boolean> {
    if (isReservedSlug(slug)) return false
    // A membership org switches immediately, with no auth check.
    const memberOrgId = memberships.value.find(m => m.slug === slug)?.orgId
    if (memberOrgId) { setActiveOrgId(memberOrgId); return true }
    // Non-member orgs are platform_admin only. Right after a full reload, orgGuard can run before
    // authStore has loaded and currentUser may still be missing, so the session is loaded before
    // the check.
    const authStore = useAuthStore()
    if (!authStore.currentUser) { try { await authStore.load() } catch { /* ignore */ } }
    if (!authStore.isPlatformAdmin) return false
    if (adminOrg.value?.slug === slug) { setActiveOrgId(adminOrg.value.orgId); return true }
    const res = await get<{ orgId: string; slug?: string; name?: string }>(
      `/orgs/by-slug/${encodeURIComponent(slug)}`,
    ).catch(() => null)
    if (!res || !res.orgId) return false
    adminOrg.value = { orgId: res.orgId, slug: res.slug || slug, name: res.name || slug }
    setActiveOrgId(res.orgId)
    return true
  }

  function setActiveSlug(slug: string | null) {
    if (slug === null) {
      activeOrgId.value = null
      persist()
      return
    }
    if (isReservedSlug(slug)) return
    const orgId = slugToOrgId.value.get(slug)
    if (!orgId) {
      // A slug with no membership — a separate slug → orgId fetch is possible. Not implemented in v1.
      console.warn(`[orgStore] slug='${slug}' 에 매칭되는 membership 없음.`)
      return
    }
    setActiveOrgId(orgId)
  }

  // Resolve slug → orgId, handling membership cache hits only.
  // A slug with no membership needs a separate lookup via /api/orgs/by-slug/:slug.
  function resolveSlug(slug: string): string | null {
    return slugToOrgId.value.get(slug) ?? null
  }

  function reset() {
    memberships.value = []
    activeOrgId.value = null
    adminOrg.value = null
    loading.value = false
    error.value = null
    lastSlug.value = null
    preferredOrgId.value = null
    // Only the memory is cleared. What is stored belongs to the user and is read again at their next
    // login — "always open first" and the last org must still work after logging out and back in.
  }

  // Pin or unpin "always open first".
  function pinPreferredOrg(orgId: string) {
    preferredOrgId.value = orgId
    writeForUser(PREFERRED_ORG_STORAGE_KEY, orgId, 'device')
  }
  function clearPreferredOrg() {
    preferredOrgId.value = null
    writeForUser(PREFERRED_ORG_STORAGE_KEY, null, 'device')
  }

  return {
    // state
    memberships,
    activeOrgId,
    loading,
    error,
    preferredOrgId,
    // computed
    activeMembership,
    activeSlug,
    activeOrgName,
    activeOrgRole,
    isOrgAdmin,
    activeUserDisplayName,
    activeUserColor,
    activeUserAvatarUrl,
    slugToOrgId,
    // actions
    fetchMemberships,
    setActiveOrgId,
    setActiveSlug,
    activateAdminSlug,
    resolveSlug,
    isReservedSlug,
    pinPreferredOrg,
    clearPreferredOrg,
    reset,
  }
})

// HMR: preserve state (memberships and the active org) when the store is edited.
if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useOrgStore, import.meta.hot))
