import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { orgGuard } from './orgGuard'
import { standaloneHiddenRoute } from './standaloneGuard'
import { isStandalone } from '@/utils/standalone'
import { i18n } from '@/i18n'
import { SITE_NAME } from '@/utils/siteName'
import { readScoped, writeScoped, removeScoped, readForUser, writeForUser } from '@/utils/windowSession'

const APP_NAME = SITE_NAME

// Static redirect helper that rewrites slug-less entries — old bookmarks, or the result of an
// internal redirect — onto the active org slug.
// Static segments match before the dynamic '/:orgSlug', so the dashboard route never swallows
// paths like /issues.
const toSlug = (rest: string) => (to: any) => {
  const slug = useOrgStore().activeSlug
  if (!slug) return { name: 'login' }
  return { path: `/${slug}${rest}`, query: to.query, hash: to.hash }
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/login', name: 'login', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
    { path: '/oauth', name: 'oauth', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
    { path: '/oauth/slack', name: 'oauth-slack', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
    { path: '/oauth/device', name: 'oauth-device', component: () => import('@/views/DeviceAuthView.vue'), meta: { titleKey: 'pages.deviceAuth.title', subtitleKey: 'pages.deviceAuth.subtitle' } },
    // OAuth 2.1 Authorization Code consent screen for remote MCP connectors. When a logged-out
    // visitor lands here, the guard sends them to login and back.
    { path: '/oauth/authorize', name: 'oauth-authorize', component: () => import('@/views/OAuthAuthorizeView.vue'), meta: { titleKey: 'pages.oauthAuthorize.title' } },
    // Site widget consent popup. Not public: reaching it signed out stores it as the return target
    // and comes back after login. meta.bare keeps the app shell out of a 460px popup.
    { path: '/widget/authorize', name: 'widget-authorize', component: () => import('@/views/WidgetAuthorizeView.vue'), meta: { bare: true } },
    // Agent sessions come from this machine over Tauri commands, not the API, so the desktop shell
    // can list them before anyone has signed in. Slug-less because there is no active org yet, and
    // separate from '/:orgSlug/agents' on purpose: that one must keep loading meta so its rows stay
    // scoped to the active org. meta.shell keeps the sidebar — a public route renders bare.
    { path: '/agents', name: 'agents-local', component: () => import('@/views/AgentSessionsView.vue'), meta: { public: true, shell: true, titleKey: 'agent.manage.title', subtitleKey: 'agent.manage.subtitle' } },
    // Where a `sitk://draft` deep link lands (RLY-3-9). Public and slug-less for the same
    // reason as '/agents': the draft comes from the relay app on this computer over the loopback,
    // not from the API, and a login wall in front of a ten-minute draft is a draft lost.
    { path: '/agent/draft', name: 'agent-draft', component: () => import('@/views/AgentDraftView.vue'), meta: { public: true, shell: true, titleKey: 'agent.draft.title' } },
    { path: '/signup', name: 'signup', component: () => import('@/views/SignupView.vue'), meta: { public: true } },
    // Org invite link — entering via /<slug>/signup pre-fills the org on the signup form.
    { path: '/:slug/signup', name: 'signup-org', component: () => import('@/views/SignupView.vue'), meta: { public: true } },
    { path: '/reset-password', name: 'reset-password', component: () => import('@/views/ResetPasswordView.vue'), meta: { public: true } },
    // Privacy policy / terms of service. Must stay above '/:orgSlug', which would otherwise read
    // these as org slugs (they are reserved slugs on both sides for that reason).
    { path: '/privacy', name: 'privacy', component: () => import('@/views/PolicyView.vue'), meta: { public: true, shellWhenSignedIn: true, policyKind: 'privacy' } },
    { path: '/term', name: 'term', component: () => import('@/views/PolicyView.vue'), meta: { public: true, shellWhenSignedIn: true, policyKind: 'terms' } },
    { path: '/terms', name: 'terms', component: () => import('@/views/PolicyView.vue'), meta: { public: true, shellWhenSignedIn: true, policyKind: 'terms' } },
    // Anonymous (logged-out) read-only public project view, reusing IssueListView unchanged.
    // meta.public bypasses the auth guard. meta.readOnly renders the App shell in its anonymous
    // form and makes IssueListView and the store route through /api/public/*.
    // Only projects with project.isPublicReadable enabled are reachable.
    // orgSlug is optional: /<slug>/public/<prefix> is the canonical address, while older
    // /public/<prefix> links still match for backward compatibility.
    // Data loads by prefix, so the slug is cosmetic — for display and the address bar.
    { path: '/:orgSlug?/public/:prefix', name: 'public-project', component: () => import('@/views/IssueListView.vue'), meta: { public: true, readOnly: true } },
    // Anonymous public navigation menu — reuses the existing views as-is (readOnly), loading data
    // only within the scope of the public projects.
    { path: '/:orgSlug?/public/:prefix/dashboard', name: 'public-dashboard', component: () => import('@/views/DashboardView.vue'), meta: { public: true, readOnly: true, titleKey: 'pages.dashboard.title', subtitleKey: 'pages.dashboard.subtitle' } },
    { path: '/:orgSlug?/public/:prefix/gantt', name: 'public-gantt', component: () => import('@/views/GanttView.vue'), meta: { public: true, readOnly: true, titleKey: 'pages.gantt.title', subtitleKey: 'pages.gantt.subtitle' } },
    { path: '/:orgSlug?/public/:prefix/releases', name: 'public-releases', component: () => import('@/views/ReleaseView.vue'), meta: { public: true, readOnly: true, titleKey: 'pages.releases.title', subtitleKey: 'pages.releases.subtitle' } },
    { path: '/:orgSlug?/public/:prefix/team', name: 'public-team', component: () => import('@/views/TeamView.vue'), meta: { public: true, readOnly: true, titleKey: 'pages.team.title', subtitleKey: 'pages.team.subtitle' } },
    { path: '/:orgSlug?/public/:prefix/docs/:spaceId?/:docId?', name: 'public-docs', component: () => import('@/views/DocsView.vue'), meta: { public: true, readOnly: true, titleKey: 'pages.docs.title', subtitleKey: 'pages.docs.subtitle' } },

    // ── Static redirects that rewrite slug-less paths to slug-ful ones (no name or component) ──
    { path: '/', redirect: toSlug('') },
    { path: '/issues', redirect: toSlug('/issues') },
    { path: '/gantt', redirect: toSlug('/gantt') },
    { path: '/releases', redirect: toSlug('/releases') },
    { path: '/team', redirect: toSlug('/team') },
    { path: '/docs', redirect: toSlug('/docs') },
    { path: '/downloads', redirect: toSlug('/downloads') },
    { path: '/settings', redirect: toSlug('/settings') },
    { path: '/settings/org', redirect: toSlug('/settings/org') },
    { path: '/settings/triggers', redirect: toSlug('/settings/triggers') },
    { path: '/settings/git', redirect: toSlug('/settings/git') },
    { path: '/settings/email-templates', redirect: toSlug('/settings/email-templates') },
    { path: '/settings/agents', redirect: toSlug('/settings/agents') },
    { path: '/settings/local-agent', redirect: toSlug('/settings/local-agent') },
    { path: '/settings/plugins', redirect: toSlug('/settings/plugins') },
    { path: '/users', redirect: toSlug('/users') },
    { path: '/profile/:id', redirect: (to: any) => toSlug(`/profile/${to.params.id}`)(to) },
    // Org info and creation are consolidated into the single /settings/org page; old /select-org
    // links redirect there.
    { path: '/select-org', redirect: toSlug('/settings/org') },

    // ── Legacy code/prefix shorthand redirects — a slug-less result is corrected again by the
    //    static redirects above, so this is a double redirect ──
    {
      path: '/issue/:code',
      redirect: to => {
        const code = String(to.params.code || '')
        // Page mode goes to the path-based detail view, with the slug corrected to the active org's.
        if (useIssueViewStore().mode === 'page') {
          const slug = useOrgStore().activeSlug
          return slug ? { path: `/${slug}/issues/${code}` } : { name: 'login' }
        }
        const prefix = code.split('-')[0]
        const query: Record<string, string> = { code, modal: '1' }
        if (prefix) query.project = prefix
        return { path: '/issues', query }
      },
    },
    {
      path: '/project/:prefix',
      redirect: to => ({ path: '/issues', query: { project: String(to.params.prefix || '') } }),
    },
    {
      path: '/release/:prefix/:code',
      redirect: to => ({ path: '/releases', query: { releasePrefix: String(to.params.prefix || ''), release: String(to.params.code || '') } }),
    },
    {
      path: '/release/:code',
      redirect: to => ({ path: '/releases', query: { release: String(to.params.code || '') } }),
    },

    // ── Slug-ful shorthand redirects — shared links embed the org slug directly.
    //     (A slug-less shorthand is resolved against the viewer's active slug, so a cross-org
    //      share would open the wrong place; copied links carry the slug to open the right org.) ──
    {
      path: '/:orgSlug/issue/:code',
      redirect: to => {
        const code = String(to.params.code || '')
        // Page mode goes to the path-based detail view under the same org slug.
        if (useIssueViewStore().mode === 'page') {
          return { path: `/${to.params.orgSlug}/issues/${code}` }
        }
        const prefix = code.split('-')[0]
        const query: Record<string, string> = { code, modal: '1' }
        if (prefix) query.project = prefix
        return { path: `/${to.params.orgSlug}/issues`, query }
      },
    },
    {
      path: '/:orgSlug/release/:prefix/:code',
      redirect: to => ({ path: `/${to.params.orgSlug}/releases`, query: { releasePrefix: String(to.params.prefix || ''), release: String(to.params.code || '') } }),
    },
    {
      path: '/:orgSlug/release/:code',
      redirect: to => ({ path: `/${to.params.orgSlug}/releases`, query: { release: String(to.params.code || '') } }),
    },

    // ── Slug-ful app routes (the names stay unchanged) ──
    // publicViewable: a logged-out visitor may browse that org's public projects anonymously in
    // readOnly mode — the guard calls loadPublicOrgMeta.
    { path: '/:orgSlug', name: 'dashboard', component: () => import('@/views/DashboardView.vue'), meta: { titleKey: 'pages.dashboard.title', subtitleKey: 'pages.dashboard.subtitle', publicViewable: true } },
    { path: '/:orgSlug/issues', name: 'issues', component: () => import('@/views/IssueListView.vue'), meta: { titleKey: 'pages.issues.title', subtitleKey: 'pages.issues.subtitle', publicViewable: true } },
    // New-issue page (view mode 'page'). Placed above so the static 'new' matches before ':code'.
    { path: '/:orgSlug/agents', name: 'agents', component: () => import('@/views/AgentSessionsView.vue'), meta: { titleKey: 'agent.manage.title', subtitleKey: 'agent.manage.subtitle' } },
    { path: '/:orgSlug/issues/new', name: 'issue-create', component: () => import('@/views/IssueCreateView.vue'), meta: { titleKey: 'pages.issues.title', subtitleKey: 'pages.issues.subtitle' } },
    // Issue detail page (view mode 'page'). Three segments, so it never collides with
    // '/:orgSlug/issues' or '/:orgSlug/:prefix'.
    { path: '/:orgSlug/issues/:code', name: 'issue-detail', component: () => import('@/views/IssueDetailView.vue'), meta: { titleKey: 'pages.issues.title', subtitleKey: 'pages.issues.subtitle', publicViewable: true } },
    { path: '/:orgSlug/gantt', name: 'gantt', component: () => import('@/views/GanttView.vue'), meta: { titleKey: 'pages.gantt.title', subtitleKey: 'pages.gantt.subtitle', publicViewable: true } },
    { path: '/:orgSlug/releases', name: 'releases', component: () => import('@/views/ReleaseView.vue'), meta: { titleKey: 'pages.releases.title', subtitleKey: 'pages.releases.subtitle', publicViewable: true } },
    { path: '/:orgSlug/team', name: 'team', component: () => import('@/views/TeamView.vue'), meta: { titleKey: 'pages.team.title', subtitleKey: 'pages.team.subtitle', publicViewable: true } },
    // Documents — space and document are optional params, so a single route (name 'docs') keeps the
    // nav item active throughout.
    { path: '/:orgSlug/docs/:spaceId?/:docId?', name: 'docs', component: () => import('@/views/DocsView.vue'), meta: { titleKey: 'pages.docs.title', subtitleKey: 'pages.docs.subtitle', publicViewable: true } },
    { path: '/:orgSlug/downloads', name: 'downloads', component: () => import('@/views/DownloadsView.vue'), meta: { titleKey: 'pages.downloads.title', subtitleKey: 'pages.downloads.subtitle' } },
    { path: '/:orgSlug/profile/:id', name: 'profile', component: () => import('@/views/UserProfileView.vue'), meta: { titleKey: 'pages.profile.title', subtitleKey: 'pages.profile.subtitle' } },
    { path: '/:orgSlug/settings', name: 'settings', component: () => import('@/views/SettingsView.vue'), meta: { titleKey: 'pages.settings.title', subtitleKey: 'pages.settings.subtitle', admin: true } },
    { path: '/:orgSlug/settings/org', name: 'settings-org', component: () => import('@/views/OrgSettingsView.vue'), meta: { titleKey: 'pages.orgSettings.title', subtitleKey: 'pages.orgSettings.subtitle', orgOwner: true } },
    { path: '/:orgSlug/settings/agents', name: 'settings-agents', component: () => import('@/views/AgentSettingsView.vue'), meta: { titleKey: 'pages.agentSettings.title', subtitleKey: 'pages.agentSettings.subtitle' } },
    { path: '/:orgSlug/settings/local-agent', name: 'settings-local-agent', component: () => import('@/views/LocalAgentSettingsView.vue'), meta: { titleKey: 'agent.section.title', subtitleKey: 'agent.settings.intro' } },
    // No `admin` flag: the personal tab is every user's own. The organisation tab inside the view
    // is rendered only for masters, and its API routes are master-guarded on the server besides.
    { path: '/:orgSlug/settings/triggers', name: 'settings-triggers', component: () => import('@/views/TriggerSettingsView.vue'), meta: { titleKey: 'pages.triggers.title', subtitleKey: 'pages.triggers.subtitle' } },
    { path: '/:orgSlug/settings/git', name: 'settings-git', component: () => import('@/views/GitIntegrationSettingsView.vue'), meta: { titleKey: 'pages.gitIntegration.title', subtitleKey: 'pages.gitIntegration.subtitle', admin: true } },
    { path: '/:orgSlug/settings/widget', name: 'settings-widget', component: () => import('@/views/WidgetSettingsView.vue'), meta: { titleKey: 'pages.widget.title', subtitleKey: 'pages.widget.subtitle', orgOwner: true } },
    { path: '/:orgSlug/settings/email-templates', name: 'settings-email-templates', component: () => import('@/views/EmailTemplateSettingsView.vue'), meta: { titleKey: 'pages.emailTemplates.title', subtitleKey: 'pages.emailTemplates.subtitle', orgOwner: true } },
    // Org plugins (IST-60): the admin screen and the plugin page host.
    { path: '/:orgSlug/settings/plugins', name: 'settings-plugins', component: () => import('@/views/PluginSettingsView.vue'), meta: { titleKey: 'pages.plugins.title', subtitleKey: 'pages.plugins.subtitle', orgOwner: true } },
    { path: '/:orgSlug/p/:pluginId/:pageKey', name: 'plugin-page', component: () => import('@/views/PluginHostView.vue'), meta: { titleKey: 'pages.pluginPage.title', subtitleKey: 'pages.pluginPage.subtitle' } },
    { path: '/:orgSlug/users', name: 'users', component: () => import('@/views/UserManageView.vue'), meta: { titleKey: 'pages.users.title', subtitleKey: 'pages.users.subtitle', admin: true } },
    // CRM (customer-support ticket mode) — account management and taxonomies live under settings,
    // while the dashboard sits at the top level under analytics.
    { path: '/:orgSlug/settings/accounts', name: 'settings-accounts', component: () => import('@/views/AccountManageView.vue'), meta: { titleKey: 'pages.crmAccounts.title', subtitleKey: 'pages.crmAccounts.subtitle' } },
    { path: '/:orgSlug/crm-dashboard', name: 'crm-dashboard', component: () => import('@/views/CrmDashboardView.vue'), meta: { titleKey: 'pages.crmDashboard.title', subtitleKey: 'pages.crmDashboard.subtitle' } },
    { path: '/:orgSlug/settings/crm', name: 'settings-crm', component: () => import('@/views/CrmTaxonomySettingsView.vue'), meta: { titleKey: 'pages.crmTaxonomy.title', subtitleKey: 'pages.crmTaxonomy.subtitle', admin: true } },
    // The short public/share address /<slug>/<PREFIX> normalizes to that project's issue list.
    // Static routes (issues, settings, …) match first so there is no collision, and because
    // issues is publicViewable an anonymous visitor can reach it too.
    { path: '/:orgSlug/:prefix', name: 'project-shortcut', redirect: to => ({ name: 'issues', params: { orgSlug: to.params.orgSlug }, query: { project: String(to.params.prefix || '').toUpperCase() } }) },
  ],
})

// ── Global push/replace wrappers that inject the active slug into name-based navigation ──
// (Global routes such as login and signup define no orgSlug param, and vue-router simply ignores
// the extra param there.)
const _push = router.push.bind(router)
router.push = function (to: any) {
  if (to && typeof to === 'object' && to.name && (!to.params || !to.params.orgSlug)) {
    try {
      const slug = useOrgStore().activeSlug || useIssueStore().publicOrgSlug
      if (slug) to = { ...to, params: { ...(to.params || {}), orgSlug: slug } }
    } catch { /* ignore */ }
  }
  return _push(to)
} as typeof router.push
const _replace = router.replace.bind(router)
router.replace = function (to: any) {
  if (to && typeof to === 'object' && to.name && (!to.params || !to.params.orgSlug)) {
    try {
      const slug = useOrgStore().activeSlug || useIssueStore().publicOrgSlug
      if (slug) to = { ...to, params: { ...(to.params || {}), orgSlug: slug } }
    } catch { /* ignore */ }
  }
  return _replace(to)
} as typeof router.replace

const INITIAL_ROUTE_KEY = 'it-initial-route'
const LAST_ROUTE_KEY = 'it-last-route'
let initialNavDone = false

// Call this to re-apply the landing-screen setting when the dashboard is re-entered, for instance
// after switching orgs.
export function resetInitialNav() { initialNavDone = false }

function resolveInitialRoute(pref: string, userId?: string): { path: string; query?: Record<string, string> } | null {
  switch (pref) {
    case 'profile':          return userId ? { path: `/profile/${userId}` } : null
    case 'issues-todo':      return { path: '/issues', query: { statusCat: 'todo', ...(userId ? { assignee: userId } : {}) } }
    case 'issues-inprogress': return { path: '/issues', query: { statusCat: 'doing', ...(userId ? { assignee: userId } : {}) } }
    case 'issues':           return { path: '/issues' }
    case 'gantt':            return { path: '/gantt' }
    case 'releases':         return { path: '/releases' }
    case 'team':             return { path: '/team' }
    case 'last': {
      const last = readForUser(LAST_ROUTE_KEY, 'device')
      return last && last !== '/' ? { path: last } : null
    }
    default: return null
  }
}

// Screens that make no sense on the Standalone server (IST-86-5): one account, no mail, no public
// address. Also what keeps a typed or old link from reaching them.
const HIDDEN_IN_STANDALONE = new Set([
  'login',
  'oauth',
  'oauth-slack',
  'signup',
  'signup-org',
  'reset-password',
  'downloads',
  'settings-git',
  'settings-widget',
  'settings-email-templates',
  'public-project',
  'public-dashboard',
  'public-gantt',
  'public-releases',
  'public-team',
  'public-docs',
])

// V2 multi-tenant guard — runs before the auth and admin guards to settle the active org context.
router.beforeEach(orgGuard)

router.beforeEach(async (to) => {
  if (isStandalone.value && HIDDEN_IN_STANDALONE.has(String(to.name))) return standaloneHiddenRoute(to)
  // Anonymous read-only public routes (/public/:prefix[/view]) — bypass the auth guard and
  // preload the public meta shared by every view.
  if (to.meta.public === true && (to.meta as any).readOnly === true) {
    const prefix = String(to.params.prefix || '')
    // The org slug in the address scopes the prefix lookup to that org.
    const orgSlug = typeof to.params.orgSlug === 'string' ? to.params.orgSlug : ''
    if (prefix) {
      const { useIssueStore } = await import('@/stores/issueStore')
      const issueStore = useIssueStore()
      if (issueStore.publicPrefix !== prefix || issueStore.publicPrefixOrg !== orgSlug || !issueStore.projects.length) {
        await issueStore.loadPublicMeta(prefix, orgSlug).catch(() => { /* private or missing → blank screen */ })
      }
    }
    return true
  }

  const authStore = useAuthStore()
  if (!authStore.isLoggedIn) await authStore.load()
  if (!to.meta.public && !authStore.isLoggedIn) {
    // A logged-out visitor reaching a publicly viewable (read) route enters anonymously in
    // readOnly mode, provided the org has public projects.
    // With none the backend returns 404, and the throw falls through to the login redirect below.
    const orgSlug = typeof to.params.orgSlug === 'string' ? to.params.orgSlug : ''
    if ((to.meta as any).publicViewable && orgSlug) {
      const { useIssueStore } = await import('@/stores/issueStore')
      const issueStore = useIssueStore()
      try {
        if (issueStore.publicOrgSlug !== orgSlug || !issueStore.projects.length) {
          await issueStore.loadPublicOrgMeta(orgSlug)
        }
        return true
      } catch { /* no public project, or missing → go to login */ }
    }
    // /oauth/device is only a real return target when a CLI/agent supplied a
    // `user_code` query. A bare visit must not hijack the next post-login nav.
    const isBareDeviceAuth = to.path === '/oauth/device' && !to.query?.user_code
    if (to.fullPath !== '/' && !isBareDeviceAuth) {
      writeScoped('it-return-to', to.fullPath)
    }
    return { name: 'login' }
  }
  // Right after login, an empty memberships list is fetched once — the backfill activates it
  // naturally. This runs before the admin guard because isAdmin reads the per-org role of the
  // active org, which requires the memberships to be loaded.
  if (authStore.isLoggedIn && !to.meta.public) {
    const orgStore = useOrgStore()
    if (orgStore.memberships.length === 0 && !orgStore.loading) {
      try { await orgStore.fetchMemberships() } catch { /* ignore */ }
    }
  }

  // The dashboard now needs an orgSlug param, so this sends the user to the slug-less '/' and lets
  // the static redirect fill in the active slug.
  if (to.meta.admin && !authStore.isAdmin) return '/'
  if ((to.meta as any).platformAdmin && !authStore.isPlatformAdmin) return '/'

  // Org settings page: the active org's owner/admin or a platform_admin only; members are blocked.
  // (activeOrgRole is only known once the memberships have been fetched.)
  if ((to.meta as any).orgOwner) {
    const orgStore = useOrgStore()
    if (!orgStore.isOrgAdmin && !authStore.isPlatformAdmin) return '/'
  }

  // Reset everything when navigating to the login page
  if (to.name === 'login') {
    initialNavDone = false
    // Not a sign-out: reaching /login can just mean the routing has not worked out which org to
    // open, and ending the session there threw away logins the shell had only just handed over.
    // The token is left alone, so a reload recovers it; signing out on purpose calls logout().
    authStore.resetSession()
    const { useIssueStore } = await import('@/stores/issueStore')
    const issueStore = useIssueStore()
    issueStore.resetAll()
    return
  }

  // Initial screen redirect (once after login, on first dashboard entry)
  if (!initialNavDone && to.name === 'dashboard' && authStore.isLoggedIn) {
    initialNavDone = true
    // Restore the URL the user was trying to access before login, taking priority over the default initial screen
    const returnTo = readScoped('it-return-to')
    if (returnTo) {
      removeScoped('it-return-to')
      return returnTo
    }
    const pref = localStorage.getItem(INITIAL_ROUTE_KEY) || 'dashboard'
    if (pref !== 'dashboard') {
      const redirect = resolveInitialRoute(pref, authStore.currentUser?.userId)
      if (redirect) return redirect
    }
  } else if (!to.meta.public) {
    initialNavDone = true
  }

  // Load data if logged in but not yet loaded
  if (authStore.isLoggedIn && !to.meta.public) {
    const { useIssueStore } = await import('@/stores/issueStore')
    const issueStore = useIssueStore()
    // metaLoaded tracks whether the load has happened once. Judging by teams.length instead made
    // an org with zero teams call loadMeta on every navigation, so the flag replaced it.
    if (!issueStore.metaLoaded && !issueStore.loading) await issueStore.loadMeta()
  }
})

// Per-route document.title so browser history entries are distinguishable.
// The suffix is the active org name, which is what tells two tabs of a multi-org install apart;
// APP_NAME is the fallback before memberships load and on anonymous routes.
// Exported because memberships arrive after the first navigation — App.vue re-runs this when the
// active org name changes.
export const applyDocumentTitle = (to = router.currentRoute.value) => {
  // For an open issue (/issues?code=XXX) show the issue code instead of the list label.
  const key = to.meta?.titleKey as string | undefined
  const code = typeof to.query?.code === 'string' ? to.query.code : ''
  let label = ''
  if (to.name === 'issues' && code) label = code
  else if (key) label = i18n.global.t(key)
  const suffix = useOrgStore().activeOrgName || APP_NAME
  document.title = label ? `${label} · ${suffix}` : suffix
}

router.afterEach((to) => {
  if (to.name && to.meta?.public !== true) {
    writeForUser(LAST_ROUTE_KEY, to.fullPath, 'device')
  }

  applyDocumentTitle(to)
})

export default router
