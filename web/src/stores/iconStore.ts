import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { patch } from '@/api/client'
import { loadIconPack } from '@/plugins/iconPlugin'
import { hasToken } from '@/utils/windowSession'

/*
 * Icon pack plugin system.
 *
 * Precedence (highest → lowest):
 *   1. User profile (DB) — `users.iconId` (the personal preference)
 *   2. Active org branding — used when there's no personal preference (syncFromUserProfile's orgFallback)
 *   3. localStorage      — `icon-id`
 *   4. manifest.json     — `icon_default` / `icon_packs`
 *   5. Inactive           — no icon pack loaded (the UI uses its fallback SVGs)
 *
 * The catalog is defined solely by the `icon_packs` array in manifest.json.
 *   "icon_packs": [
 *     { "id": "phosphor-regular", "name": "Phosphor Regular", "path": "/icons/phosphor-regular.json" },
 *     ...
 *   ]
 */

export interface IconPackEntry {
  id: string
  name: string
  path: string
}

const STORAGE_ICON_ID = 'icon-id'
function isLoggedIn(): boolean {
  return hasToken()
}

async function syncToServer(payload: { iconId?: string | null }) {
  if (!isLoggedIn()) return
  try {
    await patch('/auth/me', payload, { silent: true })
  } catch (err) {
    console.warn('[iconStore] sync failed', err)
  }
}

export const useIconStore = defineStore('icon', () => {
  const packs = ref<IconPackEntry[]>([])
  const activeId = ref<string | null>(localStorage.getItem(STORAGE_ICON_ID))
  const defaultId = ref<string | null>(null)

  const activePack = computed<IconPackEntry | null>(() => {
    const id = activeId.value || defaultId.value
    if (!id) return null
    return packs.value.find((p) => p.id === id) || null
  })

  /** Register the catalog from manifest's icon_packs / icon_default */
  function setCatalog(list: IconPackEntry[], def: string | null) {
    packs.value = (list || []).filter((p) => p && p.id && p.path)
    defaultId.value = def && packs.value.some((p) => p.id === def) ? def : packs.value[0]?.id || null
    // Reset to default if the active ID is not in the catalog
    if (activeId.value && !packs.value.some((p) => p.id === activeId.value)) {
      activeId.value = null
    }
  }

  /** Fetch and apply the active pack's JSON */
  async function applyActive() {
    const target = activePack.value
    if (!target) return
    try {
      await loadIconPack(target.path)
    } catch (err) {
      console.warn('[iconStore] failed to load', target, err)
    }
  }

  /** UI: change icon pack (localStorage + server sync + immediate apply) */
  async function setActiveIcon(id: string) {
    if (!packs.value.some((p) => p.id === id)) return
    if (activeId.value === id) return
    activeId.value = id
    localStorage.setItem(STORAGE_ICON_ID, id)
    syncToServer({ iconId: id })
    await applyActive()
  }

  /**
   * Called right after login and on an active-org switch. The effective icon is
   *   the personal pref (user.iconId) ?? the active org's branding (orgFallback.iconId). With neither,
   *   the current value stands (activePack falls back to defaultId).
   */
  async function syncFromUserProfile(
    user: { iconId?: string | null } | null,
    orgFallback?: { iconId?: string | null } | null,
  ) {
    if (!user) return
    const iconId = user.iconId || orgFallback?.iconId
    if (iconId && packs.value.some((p) => p.id === iconId)) {
      if (activeId.value !== iconId) {
        activeId.value = iconId
        localStorage.setItem(STORAGE_ICON_ID, iconId)
        await applyActive()
      }
    }
  }

  return {
    packs,
    activeId,
    defaultId,
    activePack,
    setCatalog,
    setActiveIcon,
    syncFromUserProfile,
    applyActive,
  }
})
