// Rewrites an API path into its V2 org-scoped form.
//
// In:  /<slug>/manage/issues/SONE-1 or /manage/issues/SONE-1
// Out: /api/o/<orgId>/manage/issues/SONE-1
//
// Rules:
//   1. Already starting with /api/ → unchanged (already rewritten, or a global v1 endpoint).
//   2. A reserved slug as the first segment → a global path, not rewritten.
//   3. The first segment matching one of the user's membership slugs → /api/o/<orgId>/<rest>.
//   4. Otherwise (a path with no slug), if there's an active org → /api/o/<activeOrgId>/<rest>.
//   5. With no activeOrgId either → unchanged (the backend's v1Compat routes to the default org).
//
// At the T0 swap, run paths through this function just before client.ts issues its fetch.

import { useOrgStore, RESERVED_SLUGS } from '@/stores/orgStore'

export function resolveOrgPath(path: string): string {
  if (typeof path !== 'string' || path.length === 0) return path

  // Absolute URLs are never rewritten.
  if (/^https?:\/\//i.test(path)) return path

  // /api/ or /api/o/ means it's already rewritten, or a global endpoint.
  if (path.startsWith('/api/')) return path

  // Normalize the path — guarantee a leading slash.
  const normalized = path.startsWith('/') ? path : `/${path}`
  const segments = normalized.slice(1).split('/').filter(Boolean)
  if (segments.length === 0) return normalized

  const first = segments[0]! // length > 0 checked above

  // Global paths are not rewritten.
  if (RESERVED_SLUGS.has(first)) return normalized

  // Safe fallback when the store isn't initialized (in tests, for instance).
  let store: ReturnType<typeof useOrgStore>
  try {
    store = useOrgStore()
  } catch {
    return normalized
  }

  // Rewrite when the first segment matches a slug.
  // The /api/ prefix is added by client.ts's BASE_URL, so it's left off here.
  const slugOrgId = store.resolveSlug(first)
  if (slugOrgId) {
    const rest = segments.slice(1).join('/')
    return rest ? `/o/${slugOrgId}/${rest}` : `/o/${slugOrgId}`
  }

  // A path with no slug — inject the active org.
  if (store.activeOrgId) {
    return `/o/${store.activeOrgId}${normalized}`
  }

  // Couldn't resolve — leave it alone. The backend's v1Compat handles it.
  return normalized
}

// helper: for when you only need to build a path (external links, …).
export function buildSlugPath(slug: string, ...rest: string[]): string {
  if (RESERVED_SLUGS.has(slug)) {
    throw new Error(`'${slug}' 는 예약된 slug 입니다.`)
  }
  const joined = rest.filter(Boolean).join('/').replace(/^\/+/, '')
  return joined ? `/${slug}/${joined}` : `/${slug}`
}
