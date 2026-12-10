import { ref, computed, watch } from 'vue'
import { defineStore, acceptHMRUpdate } from 'pinia'
import { post, get, setToken, clearToken, syncTokenWithShell, setSuppressAuthRedirect } from '@/api/client'
import { readToken } from '@/utils/windowSession'
import { setLocale, type SupportedLocale } from '@/i18n'
import { setTimeZone } from '@/i18n/format'
import { useThemeStore } from '@/stores/themeStore'
import { useIconStore } from '@/stores/iconStore'
import { useIssueViewStore, type IssueViewMode } from '@/stores/issueViewStore'
import { useOrgStore } from '@/stores/orgStore'
import { isTauri, invoke } from '@/utils/tauri'
import type { WorkDayOverride } from '@/utils/workCalendar'

export interface AuthUser {
  userId: string
  name: string
  email: string
  userRole: 'master' | 'leader' | 'user'
  platformRole?: 'platform_admin' | 'platform_user'
  locale?: SupportedLocale
  timezone?: string
  webhookUrl?: string | null
  themeId?: string | null
  themeMode?: 'light' | 'dark' | null
  iconId?: string | null
  issueViewMode?: IssueViewMode | null
  slackUserId?: string | null
  slackTeamId?: string | null
  slackNotifyEnabled?: boolean
  emailNotify?: boolean
  notifyEvents?: string[] | null
  chattoServerUrl?: string | null
  chattoRoomId?: string | null
  chattoTokenSet?: boolean
  chattoNotifyEnabled?: boolean
  mustChangePassword?: boolean
  // Work schedule (IST-65): weekly work days (0=Sun … 6=Sat) + per-date exceptions.
  workWeekdays?: number[]
  workDayOverrides?: Record<string, WorkDayOverride>
}

export const useAuthStore = defineStore('auth', () => {
  const currentUser = ref<AuthUser | null>(null)
  const isLoggedIn = computed(() => !!currentUser.value)
  // The role prefers the active org's per-org userRole, falling back to the global one — a master or
  // leader in a given org needs to see that org's admin menus (settings, …).
  const effectiveRole = computed(() => {
    if (!currentUser.value) return undefined
    return useOrgStore().activeMembership?.userRole || currentUser.value.userRole
  })
  const isMaster = computed(() => effectiveRole.value === 'master')
  const isLeader = computed(() => effectiveRole.value === 'leader')
  const isAdmin = computed(() => effectiveRole.value === 'master' || effectiveRole.value === 'leader')
  const isPlatformAdmin = computed(() => currentUser.value?.platformRole === 'platform_admin')

  const normalizeUser = (user: any, fallbackUserId = '', fallbackEmail = ''): AuthUser => ({
    userId: user.userId || user.UserID || fallbackUserId,
    name: user.name || '',
    email: user.email || fallbackEmail,
    userRole: user.userRole || 'user',
    platformRole: user.platformRole || 'platform_user',
    locale: user.locale,
    timezone: user.timezone,
    webhookUrl: user.webhookUrl ?? null,
    themeId: user.themeId ?? null,
    themeMode: user.themeMode ?? null,
    iconId: user.iconId ?? null,
    issueViewMode: user.issueViewMode ?? null,
    slackUserId: user.slackUserId ?? null,
    slackTeamId: user.slackTeamId ?? null,
    slackNotifyEnabled: user.slackNotifyEnabled !== false,
    emailNotify: user.emailNotify === true,
    notifyEvents: Array.isArray(user.notifyEvents) ? user.notifyEvents : null,
    chattoServerUrl: user.chattoServerUrl ?? null,
    chattoRoomId: user.chattoRoomId ?? null,
    chattoTokenSet: user.chattoTokenSet === true,
    chattoNotifyEnabled: user.chattoNotifyEnabled !== false,
    mustChangePassword: user.mustChangePassword === true,
    workWeekdays: Array.isArray(user.workWeekdays) && user.workWeekdays.length ? user.workWeekdays : [1, 2, 3, 4, 5],
    workDayOverrides: user.workDayOverrides && typeof user.workDayOverrides === 'object' ? user.workDayOverrides : {},
  })

  // Effective theme/icon = personal pref (server) ?? active org branding ?? manifest default.
  // Only fields where the personal pref is null fall back to the org's value — an explicit personal
  // setting always wins.
  const applyBranding = () => {
    const u = currentUser.value
    if (!u) return
    const m = useOrgStore().activeMembership
    const themeFallback = m ? { themeId: m.themeId, themeMode: m.themeMode } : null
    const iconFallback = m ? { iconId: m.iconId } : null
    useThemeStore().syncFromUserProfile({ themeId: u.themeId, themeMode: u.themeMode }, themeFallback)
    useIconStore().syncFromUserProfile({ iconId: u.iconId }, iconFallback)
  }

  const applyUserPreferences = (user: AuthUser) => {
    if (user.locale) setLocale(user.locale)
    if (user.timezone) setTimeZone(user.timezone)
    applyBranding()
    useIssueViewStore().syncFromUserProfile({ issueViewMode: user.issueViewMode })
  }

  // Recompute branding when the active org changes or memberships load — applyUserPreferences runs
  // before memberships are loaded (that's the login/boot order), so once the active membership is
  // populated the org fallback has to be applied again.
  watch(() => useOrgStore().activeMembership, () => { applyBranding() })

  let loadInflight: Promise<void> | null = null
  const load = async (force = false) => {
    // Don't refetch when the session is already loaded (unless forced) — main, the router and App
    // each called load() at boot, which sent duplicate /auth/me requests.
    if (currentUser.value && !force) return
    // Share the in-flight load's promise, coalescing concurrent calls.
    if (loadInflight) return loadInflight
    loadInflight = (async () => {
      try {
        await doLoad()
      } finally {
        loadInflight = null
      }
    })()
    return loadInflight
  }
  const doLoad = async () => {
    // Desktop: this window's token lives in the shell, which is what carries it across a restart.
    let token = (await syncTokenWithShell()) ?? readToken()
    if (!token) return
    // On transient errors (an api restart during development, a dropped connection) keep the token
    // and retry briefly. Only a genuine auth failure (401) signs the user out — otherwise every
    // backend edit would blow the token away.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const resp = await get<any>('/auth/me', { silent: true })
        const user = resp.user || resp
        currentUser.value = normalizeUser(user)
        applyUserPreferences(currentUser.value)
        return
      } catch (e: any) {
        if (e?.statusCode === 401) { clearToken(); currentUser.value = null; return }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 600))
      }
    }
    // Validation ultimately failed (server unreachable, …): keep the token — the next request or a
    // refresh can recover.
  }

  const signup = async (name: string, email: string, password: string, org?: { orgName?: string; orgSlug?: string }, inviteToken?: string): Promise<{ ok: boolean; error?: string; errorCode?: string }> => {
    try {
      await post<any>('/auth/signup', { userId: email, password, name, email, ...(org || {}), ...(inviteToken ? { inviteToken } : {}) })
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e.message, errorCode: e?.errorCode }
    }
  }

  // Fresh-install check: when no account exists yet, the first signup must
  // provide organization info (becomes installation admin).
  const fetchSetupStatus = async (): Promise<boolean> => {
    try {
      const res = await get<any>('/auth/setup-status', { silent: true })
      return !!res?.needsSetup
    } catch {
      return false
    }
  }

  // Signup policy: needsSetup (first user) / openSignup (whether to show the public signup link) /
  // defaultOrg.
  const fetchSignupPolicy = async (): Promise<{ needsSetup: boolean; openSignup: boolean; defaultOrg: { orgId: string; slug: string; name: string } | null }> => {
    try {
      const res = await get<any>('/auth/setup-status', { silent: true })
      return { needsSetup: !!res?.needsSetup, openSignup: !!res?.openSignup, defaultOrg: res?.defaultOrg || null }
    } catch {
      return { needsSetup: false, openSignup: false, defaultOrg: null }
    }
  }

  // Validate the invite token and return prefill info (org name, slug, bound email).
  const fetchInvite = async (token: string): Promise<{ orgSlug: string; orgName: string; email: string | null } | null> => {
    try {
      return await get<any>(`/auth/invite/${encodeURIComponent(token)}`, { silent: true })
    } catch {
      return null
    }
  }

  const login = async (email: string, password: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const result = await post<any>('/auth/login', { userId: email, password })
      setToken(result.token)
      const user = result.user || {}
      currentUser.value = normalizeUser(user, email, email)
      applyUserPreferences(currentUser.value)
      // Slug routing depends on activeSlug, so load memberships first thing after login.
      try { await useOrgStore().fetchMemberships() } catch { /* ignore */ }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e.message }
    }
  }

  const googleLogin = async (idToken: string, opts?: { mode?: 'login' | 'signup'; inviteToken?: string }): Promise<{ ok: boolean; error?: string; errorCode?: string }> => {
    try {
      const result = await post<any>('/auth/google', { idToken, ...(opts?.mode ? { mode: opts.mode } : {}), ...(opts?.inviteToken ? { inviteToken: opts.inviteToken } : {}) })
      setToken(result.token)
      const user = result.user || {}
      currentUser.value = normalizeUser(user)
      applyUserPreferences(currentUser.value)
      // Slug routing depends on activeSlug, so load memberships first thing after login.
      try { await useOrgStore().fetchMemberships() } catch { /* ignore */ }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e.message, errorCode: e?.errorCode }
    }
  }

  // Desktop shell sign-in: the code was obtained in the system browser (PKCE, loopback redirect),
  // and the server exchanges it because only the server holds the desktop client secret.
  const googleCodeLogin = async (
    code: string,
    codeVerifier: string,
    redirectUri: string,
    opts?: { mode?: 'login' | 'signup'; inviteToken?: string },
  ): Promise<{ ok: boolean; error?: string; errorCode?: string }> => {
    try {
      const result = await post<any>('/auth/google/code', { code, codeVerifier, redirectUri, ...(opts?.mode ? { mode: opts.mode } : {}), ...(opts?.inviteToken ? { inviteToken: opts.inviteToken } : {}) })
      setToken(result.token)
      const user = result.user || {}
      currentUser.value = normalizeUser(user)
      applyUserPreferences(currentUser.value)
      // Slug routing depends on activeSlug, so load memberships first thing after login.
      try { await useOrgStore().fetchMemberships() } catch { /* ignore */ }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e.message, errorCode: e?.errorCode }
    }
  }

  const slackLogin = async (code: string, redirectUri: string, opts?: { mode?: 'login' | 'signup'; inviteToken?: string }): Promise<{ ok: boolean; error?: string; errorCode?: string }> => {
    try {
      const result = await post<any>('/auth/slack', { code, redirectUri, ...(opts?.mode ? { mode: opts.mode } : {}), ...(opts?.inviteToken ? { inviteToken: opts.inviteToken } : {}) })
      setToken(result.token)
      const user = result.user || {}
      currentUser.value = normalizeUser(user)
      applyUserPreferences(currentUser.value)
      // Slug routing depends on activeSlug, so load memberships first thing after login.
      try { await useOrgStore().fetchMemberships() } catch { /* ignore */ }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e.message, errorCode: e?.errorCode }
    }
  }

  /** Forget the session loaded in this tab without ending it.
   *
   *  Arriving at the login screen is not a sign-out: the routing may simply not have worked out
   *  which org to open yet. Ending the session there is what threw away a login the shell had just
   *  handed over. The token is left alone, so a reload picks the session back up; signing out for
   *  real goes through `logout`. */
  const resetSession = () => {
    currentUser.value = null
  }

  /** Sign out. `toPicker` hands the desktop window back to the server picker, which is what
   *  signing out means when the user asked for it — but not when this is clean-up on the way to the
   *  login page. A session that has merely expired should leave the user in front of a login form,
   *  not back at the list of servers. */
  const logout = async (opts?: { toPicker?: boolean }) => {
    setSuppressAuthRedirect(true)
    try { await post('/auth/logout', {}) } catch { /* ignore */ }
    finally { setSuppressAuthRedirect(false) }
    await clearToken()
    currentUser.value = null
    // The saved address list lives on disk, so it outlives this origin's storage being cleared.
    if (isTauri() && opts?.toPicker !== false) {
      try { await invoke('disconnect_server') } catch (e) { console.warn('[desktop] disconnect_server 실패', e) }
    }
  }

  // Request a password-reset link by email. Response is identical whether or not
  // the account exists. `devLink` is only present when no mail transport is set.
  const requestPasswordReset = async (email: string): Promise<{ ok: boolean; error?: string; devLink?: string }> => {
    try {
      const res = await post<any>('/auth/password-reset/request', { userId: email, email }, { silent: true })
      return { ok: true, devLink: res?.devLink }
    } catch (e: any) {
      return { ok: false, error: e?.message || '' }
    }
  }

  const resetPassword = async (userId: string, token: string, newPassword: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      await post<any>('/auth/password-reset/confirm', { userId, token, newPassword }, { silent: true })
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message || '' }
    }
  }

  return { currentUser, isLoggedIn, isMaster, isLeader, isAdmin, isPlatformAdmin, load, signup, fetchSetupStatus, fetchSignupPolicy, fetchInvite, login, googleLogin, googleCodeLogin, slackLogin, logout, resetSession, requestPasswordReset, resetPassword }
})

// HMR: preserve state (the login session, …) when this store file is edited — otherwise every edit
// during development would sign you out.
if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useAuthStore, import.meta.hot))
