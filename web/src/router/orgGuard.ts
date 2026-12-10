// vue-router guard: turns the first segment of a slug-ful URL (/:orgSlug/...) into the active org context.
//
// Every route is slug-ful (/:orgSlug/...); a slug-less entry is fixed up by the router's static redirect,
// which prepends the active slug before reaching this guard. So here:
//   - public routes pass through.
//   - if to.params.orgSlug is a membership slug, call setActiveOrgId and pass through.
//   - if it isn't, redirect to the same screen under the active org's slug.
//
// The Vue Router 4 idiom: return a value rather than calling the next() callback.

import type { NavigationGuard } from 'vue-router'
import { useOrgStore } from '@/stores/orgStore'

export const orgGuard: NavigationGuard = async (to) => {
  // public routes (login/signup/oauth) pass through.
  if (to.meta?.public) return true

  let store: ReturnType<typeof useOrgStore>
  try {
    store = useOrgStore()
  } catch {
    return true
  }

  const orgSlug = typeof to.params.orgSlug === 'string' ? to.params.orgSlug : ''

  // Not a slug-ful match — normally unreachable, since the static redirect handles it — so pass through.
  if (!orgSlug) return true

  // Already the active slug — don't redirect, or we'd loop forever.
  if (orgSlug === store.activeSlug) return true

  const orgId = store.resolveSlug(orgSlug)
  if (orgId) {
    // A membership slug — switch the active org and pass through.
    if (store.activeOrgId !== orgId) store.setActiveOrgId(orgId)
    return true
  }

  // A non-membership slug — a platform_admin can reach any org, so resolve it by slug and switch.
  if (await store.activateAdminSlug(orgSlug)) return true

  // Otherwise — rewrite to the same screen under the user's own active org slug.
  const active = store.activeSlug
  if (active) {
    // Replace the first segment (the non-membership slug) with the user's own, keeping the rest of the path, query and hash.
    const rest = to.path.replace(/^\/[^/]+/, '')
    return { path: `/${active}${rest}`, query: to.query, hash: to.hash }
  }

  // With no active org (signed out, …) the auth guard sends the user to login, so passing through is harmless.
  return true
}
