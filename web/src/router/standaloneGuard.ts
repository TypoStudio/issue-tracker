// What a screen hidden on the Standalone server (IST-86-5) becomes. Separate from the guard in
// router/index.ts so the bounce between '/' and /login can be tested without the whole router.

import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'

/** Where `to`, a hidden screen, goes instead. `true` keeps it. */
export async function standaloneHiddenRoute(to: RouteLocationNormalized): Promise<RouteLocationRaw | true> {
  const authStore = useAuthStore()
  if (!authStore.isLoggedIn) await authStore.load()
  if (authStore.isLoggedIn) {
    // The '/' redirect goes back to /login while no org is known, so answering '/' before the
    // memberships are here is a loop of promises alone: no task ever runs between its turns, so
    // the response that would end it is never delivered and the page never paints.
    const orgStore = useOrgStore()
    if (!orgStore.activeSlug) await orgStore.fetchMemberships()
    if (orgStore.activeSlug) return '/'
  }
  // Not signed in means it is not opened from the app: /login is where it says so (LoginView).
  return to.name === 'login' ? true : { name: 'login' }
}
