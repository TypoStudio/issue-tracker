import { useRouter, useRoute } from 'vue-router'
import { useIssueViewStore } from '@/stores/issueViewStore'
import type { Issue } from '@/types/issue'

/*
 * The shared entry point for opening an issue for viewing.
 *   - view mode 'page'  : navigate to the dedicated page (/:orgSlug/issues/:code); the router.push wrapper injects orgSlug
 *   - view mode 'modal' : run the modal callback the caller passed (the existing behavior)
 *   - view mode 'auto'  : the page when autoPrefersPage() says returning to this screen is cheap,
 *                         the popup otherwise. Views that don't pass a resolver always get the popup.
 *
 * Each view passes assignment of its own modal ref as the callback:
 *   const openIssue = useOpenIssue((i) => { selectedIssue.value = i })
 */
export function useOpenIssue(openModal: (issue: Issue) => void, autoPrefersPage?: () => boolean) {
  const router = useRouter()
  const route = useRoute()
  const issueViewStore = useIssueViewStore()
  return (issue: Issue | null | undefined, opts?: { forcePage?: boolean; edit?: boolean }) => {
    if (!issue) return
    const mode = issueViewStore.mode
    const wantsPage = mode === 'page' || (mode === 'auto' && autoPrefersPage?.() === true)
    // forcePage: go to the page regardless of the view setting — clicking an already-open issue in the side panel, say.
    if ((opts?.forcePage || wantsPage) && issue.code) {
      // Before leaving for the page, remember where to return to in the list (the current path plus filters).
      // code and modal are stripped, so returning doesn't reopen the side panel or popup.
      const query = { ...route.query }
      delete query.code
      delete query.modal
      issueViewStore.rememberListReturn({ path: route.path, query })
      // edit: start in edit mode right after entering the page. The intent travels through a store flag, since
      // the query can be overwritten mid-navigation by the list watcher. ?edit=1 is kept alongside for shared and direct entry.
      if (opts?.edit) issueViewStore.setPendingEdit(true)
      router.push({ name: 'issue-detail', params: { code: issue.code }, query: opts?.edit ? { edit: '1' } : {} })
    } else {
      openModal(issue)
    }
  }
}
