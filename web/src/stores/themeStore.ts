import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { patch } from '@/api/client'
import { hasToken } from '@/utils/windowSession'

/*
 * Theme plugin system.
 *
 * Precedence (highest → lowest):
 *   1. User profile (DB)          — wins once signed in (the personal preference)
 *   2. Active org branding        — used when there's no personal preference
 *                                   (syncFromUserProfile's orgFallback)
 *   3. localStorage               — the last choice in this browser (guest/offline)
 *   4. manifest.json (theme_default / theme_default_mode)
 *   5. Hard fallback              — 'default' / 'light'
 *
 * The theme catalog is defined solely by the `themes` array in manifest.json.
 *   "themes": [
 *     { "id": "default",  "name": "Default (Cobalt)", "path": "/themes/default.css" },
 *     { "id": "midnight", "name": "Midnight (Teal)",  "path": "/themes/midnight.css" }
 *   ]
 * To add a theme, create `public/themes/<id>.css` and add one line to the manifest.
 */

export interface Theme {
  id: string
  name: string
  path: string
}

export type ThemeMode = 'light' | 'dark'
// What the user picks. 'auto' follows the OS (prefers-color-scheme).
export type ThemePref = 'light' | 'dark' | 'auto'

const LINK_ID = 'active-theme'
const STORAGE_THEME_ID = 'theme-id'
const STORAGE_THEME_MODE = 'theme-mode'

const FALLBACK_ID = 'default'
const FALLBACK_MODE: ThemeMode = 'light'
const FALLBACK_PREF: ThemePref = 'light'

// OS dark-mode media query (created once). Guarded for SSR and non-browser environments.
const darkMql = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

function systemPrefersDark(): boolean {
  return !!darkMql && darkMql.matches
}

// Resolve a preference into the mode actually applied.
function resolveMode(pref: ThemePref): ThemeMode {
  if (pref === 'auto') return systemPrefersDark() ? 'dark' : 'light'
  return pref
}
// Minimal fallback to prevent flash before the manifest loads asynchronously. Overwritten once manifest is loaded.
const FALLBACK_THEME: Theme = { id: 'default', name: 'Default', path: '/themes/default.css' }

function ensureLink(): HTMLLinkElement {
  let link = document.getElementById(LINK_ID) as HTMLLinkElement | null
  if (!link) {
    link = document.createElement('link')
    link.id = LINK_ID
    link.rel = 'stylesheet'
    document.head.appendChild(link)
  }
  return link
}

function applyMode(mode: ThemeMode) {
  document.documentElement.setAttribute('data-theme', mode)
}

function isLoggedIn(): boolean {
  return hasToken()
}

async function syncToServer(payload: { themeId?: string; themeMode?: ThemePref }) {
  if (!isLoggedIn()) return
  try {
    await patch('/auth/me', payload, { silent: true })
  } catch (err) {
    console.warn('[themeStore] sync failed', err)
  }
}

export const useThemeStore = defineStore('theme', () => {
  const themes = ref<Theme[]>([FALLBACK_THEME])
  const activeId = ref<string>(localStorage.getItem(STORAGE_THEME_ID) || FALLBACK_ID)
  // The user's choice (light/dark/auto), stored verbatim in localStorage under theme-mode.
  const preference = ref<ThemePref>((localStorage.getItem(STORAGE_THEME_MODE) as ThemePref) || FALLBACK_PREF)
  // Whether the OS is in dark mode (reactive) — when this changes under 'auto', mode recomputes.
  const systemDark = ref(systemPrefersDark())
  // The mode actually applied (light/dark). Under 'auto' it follows the OS setting (read-only).
  const mode = computed<ThemeMode>(() =>
    preference.value === 'auto' ? (systemDark.value ? 'dark' : 'light') : preference.value
  )

  // Icon and label for the current preference — shared by the header button and the command palette
  // so the two never drift apart.
  const PREF_META: Record<ThemePref, { icon: string; labelKey: string }> = {
    light: { icon: 'theme-light', labelKey: 'app.lightMode' },
    dark: { icon: 'theme-dark', labelKey: 'app.darkMode' },
    auto: { icon: 'theme-auto', labelKey: 'app.autoMode' },
  }
  const preferenceIcon = computed(() => PREF_META[preference.value].icon)
  const preferenceLabelKey = computed(() => PREF_META[preference.value].labelKey)

  const activeTheme = computed<Theme>(
    () => themes.value.find((t) => t.id === activeId.value) || themes.value[0] || FALLBACK_THEME
  )

  // Sync <html data-theme> whenever the applied mode changes (covers both preference and OS changes).
  watch(mode, (m) => applyMode(m))

  // Track OS dark-mode changes reactively (only affects mode under 'auto').
  darkMql?.addEventListener('change', (e) => { systemDark.value = e.matches })

  /** Register the themes array from manifest.json as the catalog */
  function setCatalog(list: Theme[]) {
    if (!Array.isArray(list) || list.length === 0) return
    themes.value = list.filter((t) => t && t.id && t.path)
    // Fall back if the active theme is not in the catalog
    if (!themes.value.some((t) => t.id === activeId.value)) {
      activeId.value = themes.value[0]?.id || FALLBACK_ID
      localStorage.setItem(STORAGE_THEME_ID, activeId.value)
    }
    ensureLink().href = activeTheme.value.path
  }

  /** UI: change theme (localStorage + server sync) */
  function setActiveTheme(id: string) {
    if (!themes.value.some((t) => t.id === id)) return
    if (activeId.value === id) return
    activeId.value = id
    localStorage.setItem(STORAGE_THEME_ID, id)
    ensureLink().href = activeTheme.value.path
    syncToServer({ themeId: id })
  }

  /** UI: change mode preference — 'light' | 'dark' | 'auto' (localStorage + server sync) */
  function setPreference(next: ThemePref) {
    if (preference.value === next) return
    preference.value = next
    localStorage.setItem(STORAGE_THEME_MODE, next)
    applyMode(mode.value) // the watcher handles this too, but apply now to guarantee immediacy
    syncToServer({ themeMode: next })
  }

  /** Backward-compatible alias (set light/dark directly) */
  function setMode(next: ThemePref) {
    setPreference(next)
  }

  // Header button: step through the three preferences in the same order the settings widget
  // lists them, so 'auto' is reachable without opening settings.
  const MODE_CYCLE: ThemePref[] = ['light', 'dark', 'auto']
  function cycleMode() {
    const i = MODE_CYCLE.indexOf(preference.value)
    setPreference(MODE_CYCLE[(i + 1) % MODE_CYCLE.length]!)
  }

  /**
   * Called right after login and on an active-org switch. The effective value is
   *   personal pref (server-stored) ?? active org branding (orgFallback) ?? current
   *   (localStorage/manifest).
   * An explicit personal setting is never overwritten by the org. With neither, the current value
   * already applied at bootstrap (localStorage/manifest) stays put — preserving guest/offline cache
   * behavior.
   */
  function syncFromUserProfile(
    user: { themeId?: string | null; themeMode?: string | null } | null,
    orgFallback?: { themeId?: string | null; themeMode?: string | null } | null,
  ) {
    if (!user) return
    const themeId = user.themeId || orgFallback?.themeId
    if (themeId && themes.value.some((t) => t.id === themeId)) {
      if (activeId.value !== themeId) {
        activeId.value = themeId
        localStorage.setItem(STORAGE_THEME_ID, themeId)
        ensureLink().href = activeTheme.value.path
      }
    }
    const m = user.themeMode || orgFallback?.themeMode
    if (m === 'light' || m === 'dark' || m === 'auto') {
      if (preference.value !== m) {
        preference.value = m
        localStorage.setItem(STORAGE_THEME_MODE, m)
        applyMode(mode.value)
      }
    }
  }

  return {
    themes,
    activeId,
    activeTheme,
    mode,
    preference,
    preferenceIcon,
    preferenceLabelKey,
    setCatalog,
    setActiveTheme,
    setMode,
    setPreference,
    cycleMode,
    syncFromUserProfile,
  }
})

/**
 * Bootstrap — inject the active theme CSS before pinia mounts, with no flash.
 * main.ts calls this right after fetching the manifest and just before createApp, passing the
 * manifest's themes / theme_default / theme_default_mode.
 */
export function bootstrapTheme(opts?: {
  themes?: Theme[]
  defaultId?: string
  defaultMode?: ThemePref
}) {
  // One-time migration of legacy 'theme' key → 'theme-mode'
  const legacy = localStorage.getItem('theme')
  if (legacy && !localStorage.getItem(STORAGE_THEME_MODE)) {
    localStorage.setItem(STORAGE_THEME_MODE, legacy === 'dark' ? 'dark' : 'light')
    localStorage.removeItem('theme')
  }

  const explicitId = localStorage.getItem(STORAGE_THEME_ID)
  const explicitMode = localStorage.getItem(STORAGE_THEME_MODE) as ThemePref | null

  const themeId = explicitId || opts?.defaultId || FALLBACK_ID
  const pref: ThemePref = explicitMode || opts?.defaultMode || FALLBACK_PREF

  const catalog = (opts?.themes && opts.themes.length > 0) ? opts.themes : [FALLBACK_THEME]
  const theme = catalog.find((t) => t.id === themeId) || catalog[0]!
  ensureLink().href = theme.path
  // Under 'auto', resolve against the OS setting at boot time and apply without a flash.
  applyMode(resolveMode(pref))
}
