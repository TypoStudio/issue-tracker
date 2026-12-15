import 'virtual:uno.css'
import '@vuepic/vue-datepicker/dist/main.css'
import './assets/main.scss'

import { createApp } from 'vue'
import { createPinia } from 'pinia'

import App from './App.vue'
import router from './router'
import { vTip } from './directives/tip'
import { vDragHandle } from './directives/dragHandle'
import { vFileDrop } from './directives/fileDrop'
import { installEdgeResize } from './utils/edgeResize'
import { i18n } from './i18n'
import { loadIconPack } from './plugins/iconPlugin'
import { bootstrapTheme, useThemeStore, type Theme, type ThemeMode } from './stores/themeStore'
import { useIconStore, type IconPackEntry } from './stores/iconStore'
import { useAgentJobsStore } from './stores/agentJobsStore'
import { useAgentSessionStore } from './stores/agentSessionStore'
import { useAuthStore } from './stores/authStore'
import { useOrgStore } from './stores/orgStore'
import { shouldReloadAfterPreloadError } from './utils/preloadReload'
import { detectStandalone } from './utils/standalone'

interface AppManifest {
  theme_default?: string
  theme_default_mode?: ThemeMode
  themes?: Theme[]
  icon_default?: string
  icon_packs?: IconPackEntry[]
}

// After a deploy (or a local rebuild) removes the old JS chunks, a route transition's dynamic import fails with 404.
// Vite raises vite:preloadError for this, so refresh to pick up the latest index.html and chunks.
// (utils/preloadReload.ts keeps this from becoming an endless refresh loop)
// Listening starts before the first await below: the first route's own chunk can be the one that is gone.
// When the failed import belongs to a page change, the refresh goes to the page that was asked for, so the
// click that met the new build still arrives; otherwise (a lazy dialog) it refreshes the page in place.
let wantedHref: string | null = null
router.beforeEach((to) => { wantedHref = router.resolve(to).href })
router.afterEach(() => { wantedHref = null })
window.addEventListener('vite:preloadError', () => {
  if (!shouldReloadAfterPreloadError(sessionStorage)) return
  if (wantedHref) window.location.assign(wantedHref)
  else window.location.reload()
})

await detectStandalone()

let manifest: AppManifest = {}
try {
  const res = await fetch('/manifest.json', { cache: 'no-cache' })
  if (res.ok) manifest = (await res.json()) as AppManifest
} catch (err) {
  console.warn('[manifest]', err)
}

// Inject active theme CSS before createApp to prevent token flash.
bootstrapTheme({
  themes: manifest.themes,
  defaultId: manifest.theme_default,
  defaultMode: manifest.theme_default_mode,
})

// Icon pack: user selection (localStorage) > manifest.icon_default. Load the active pack stored on device first.
const initialIconId = localStorage.getItem('icon-id') || manifest.icon_default
const initialIconPath = (manifest.icon_packs || []).find((p) => p.id === initialIconId)?.path
if (initialIconPath) {
  try {
    await loadIconPack(initialIconPath)
  } catch (err) {
    console.warn('[iconPack]', err)
  }
}

// Popups with `resize: both` resize from every edge, not only the bottom-right grip (IST-106).
installEdgeResize()

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)
app.use(router)
app.use(i18n)
app.directive('tip', vTip)
app.directive('drag-handle', vDragHandle)
app.directive('file-drop', vFileDrop)

// Register catalog in store (used by UI selects)
useThemeStore().setCatalog(manifest.themes || [])
useIconStore().setCatalog(manifest.icon_packs || [], manifest.icon_default || null)

// Register agent job event listener immediately on webview start.
// Without this, if dispatch happens from IssueRegister etc. before the activity panel is ever opened,
// agent://job/update emits are missed and PID/log path/finalize updates are all lost.
// No-op in non-Tauri environments.
useAgentJobsStore().init().catch((e) => console.warn('[agentJobs]', e))
useAgentSessionStore().init().catch((e) => console.warn('[agentSessions]', e))

// Preload auth and memberships before the router guards and redirects run.
// Slug routing (/:orgSlug/...) depends on activeSlug, which derives from memberships, so on a
// refresh they must be ready before mount for slug resolution and fixup to be correct.
try {
  const authStore = useAuthStore()
  await authStore.load()
  if (authStore.isLoggedIn) {
    try { await useOrgStore().fetchMemberships() } catch { /* ignore */ }
  }
} catch { /* ignore — the guard retries */ }

// Settle the initial route before the first paint. Without this the route at mount is START with empty
// meta, so isAuthPage evaluates false and refreshing /login flashes the shell (sidebar) for one frame.
await router.isReady()

app.mount('#app')

if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  } else {
    // In dev the service worker caches stale assets and code changes stop showing up, so it isn't registered;
    // any already-registered worker is unregistered, keeping caching from producing a stale screen during development.
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {})
  }
}
