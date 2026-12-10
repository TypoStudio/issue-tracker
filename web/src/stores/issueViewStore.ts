import { defineStore } from 'pinia'
import { ref } from 'vue'
import { get, patch } from '@/api/client'
import { hasToken } from '@/utils/windowSession'

/*
 * Issue detail view mode (a per-user preference).
 *   - 'auto'  : decided per open — the default
 *   - 'page'  : navigate to a dedicated page (/:orgSlug/issues/:code)
 *   - 'modal' : show it as an IssueDetailModal overlay
 *
 * 'auto' exists to cut the cost of going back. Where returning to the list re-runs the same cheap
 * fetch (the plain issue list, the sidebar my-due / my-todo / my-in-progress shortcuts) it opens the
 * page; where back would have to rebuild a filtered or paged list it opens the popup, so the list
 * stays alive underneath. Screens other than the issue list get the popup. The caller decides with
 * the resolver it hands to useOpenIssue; without one, 'auto' means popup.
 *
 * Precedence (highest → lowest):
 *   1. User profile (DB) — users.issueViewMode, applied by syncFromUserProfile right after login
 *   2. localStorage       — issue-view-mode
 *   3. Hard fallback       — 'auto'
 * Unlike theme and icons this causes no flash at boot, so no bootstrap sync in main.ts is needed.
 */

export type IssueViewMode = 'auto' | 'modal' | 'page'

const STORAGE_KEY = 'issue-view-mode'
function isLoggedIn(): boolean {
  return hasToken()
}

// Only the two explicit choices are honoured; everything else, including unset, means 'auto'.
function normalize(v: unknown): IssueViewMode {
  return v === 'modal' || v === 'page' ? v : 'auto'
}

export const useIssueViewStore = defineStore('issueView', () => {
  const mode = ref<IssueViewMode>(normalize(localStorage.getItem(STORAGE_KEY)))

  // When opening an issue in 'page' mode, remember where to return to in the list (path plus filter query).
  // Used by the detail page's "< back to list" button, for environments without browser back (PWA, …).
  const listReturn = ref<{ path: string; query: Record<string, any> } | null>(null)
  function rememberListReturn(loc: { path: string; query: Record<string, any> }) {
    listReturn.value = loc
  }

  // A one-shot flag so that choosing "edit" in 'page' mode opens the detail page straight into edit mode.
  // The URL query (?edit=1) can be overwritten mid-navigation by the list view's route watcher, so the intent travels through the store instead.
  const pendingEdit = ref(false)
  function setPendingEdit(v: boolean) {
    pendingEdit.value = v
  }
  function consumePendingEdit(): boolean {
    const v = pendingEdit.value
    pendingEdit.value = false
    return v
  }

  async function syncToServer(m: IssueViewMode) {
    if (!isLoggedIn()) return
    try {
      await patch('/auth/me', { issueViewMode: m }, { silent: true })
    } catch (err) {
      console.warn('[issueViewStore] sync failed', err)
    }
  }

  /** UI: change the mode (localStorage + a silent server sync) */
  function setMode(m: IssueViewMode) {
    const next = normalize(m)
    if (mode.value === next) return
    mode.value = next
    localStorage.setItem(STORAGE_KEY, next)
    syncToServer(next)
  }

  /** Right after login — apply the profile's issueViewMode */
  function syncFromUserProfile(user: { issueViewMode?: IssueViewMode | null } | null) {
    if (!user || !user.issueViewMode) return
    const next = normalize(user.issueViewMode)
    mode.value = next
    localStorage.setItem(STORAGE_KEY, next)
  }

  // ── Global issue modal ──
  // Views own their own IssueDetailModal, so overlays that are not a view — the agent
  // dialogs, for one — have nowhere to render an issue. This holds one app-level instance
  // (mounted in App.vue) that any component can open by issue code.
  const globalIssue = ref<any | null>(null)
  const globalIssueLoading = ref(false)

  // The agent dialogs and this modal are both app-level overlays that can be open at the
  // same time. Re-opening the one underneath has to bring it forward, or it looks like nothing
  // happened. The overlays themselves decide their order on the modal stack (IST-8); this only
  // says which one was asked for — `frontSeq` so asking for the same layer twice still counts.
  // `frontKey` names the agent window asked for (`job:<id>` / `session:<id>`) — there can be
  // several open at once (IST-57), and only that one comes forward.
  const frontLayer = ref<'issue' | 'agent'>('issue')
  const frontKey = ref<string | null>(null)
  const frontSeq = ref(0)
  function bringToFront(layer: 'issue' | 'agent', key: string | null = null) {
    frontLayer.value = layer
    frontKey.value = key
    frontSeq.value++
  }

  /** Opens the app-level issue modal. Uses the cached record when there is one. */
  async function openIssueByCode(code: string, cached?: any | null) {
    if (!code) return
    bringToFront('issue')
    if (cached) {
      globalIssue.value = cached
      return
    }
    globalIssueLoading.value = true
    try {
      globalIssue.value = await get<any>(`/issues/${encodeURIComponent(code)}`)
    } catch (err) {
      console.warn('[issueViewStore] issue 조회 실패', err)
      globalIssue.value = null
      throw err
    } finally {
      globalIssueLoading.value = false
    }
  }

  function closeGlobalIssue() {
    globalIssue.value = null
  }

  return {
    mode,
    setMode,
    syncFromUserProfile,
    listReturn,
    rememberListReturn,
    pendingEdit,
    setPendingEdit,
    consumePendingEdit,
    globalIssue,
    globalIssueLoading,
    openIssueByCode,
    closeGlobalIssue,
    frontLayer,
    frontKey,
    frontSeq,
    bringToFront,
  }
})
