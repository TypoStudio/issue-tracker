// Applies a navigate_to result to the router.
//
// Shared by the two places an agent answer can ask for a screen — the palette (applies it as soon
// as the tool resolves) and the floating button (behind a confirm). They had diverged: the button
// still merged the whole current params across and used the issue-list query vocabulary for every
// target, both of which the palette had already been fixed for. One copy, so the next fix lands in
// both.

import { isNavigationFailure, NavigationFailureType, type Router } from 'vue-router'
import { toRouteQuery } from './agentFilters'

export interface AgentNavigationTarget {
  route: string
  label: string
  params?: Record<string, any> | null
  filters?: Record<string, any> | null
}

/**
 * @returns null when the screen changed (or was already the target), otherwise a message to show.
 */
export async function applyAgentNavigation(
  router: Router,
  nav: AgentNavigationTarget,
  opts: { orgSlug?: unknown; currentUserId?: string | null } = {}
): Promise<string | null> {
  const query = toRouteQuery(nav.route, nav.filters, opts.currentUserId)

  // Only the params this route actually declares. navigate_to returns issueCode/projectId for
  // every target, and handing a route params it does not name makes vue-router reject the push.
  const accepted = new Set(
    (router.getRoutes().find((r) => r.name === nav.route)?.path.match(/:(\w+)/g) || []).map((s) =>
      s.slice(1)
    )
  )
  // orgSlug is ambient — it says which organization we are in, not where to go. Everything else
  // comes from the agent's target. Carrying the whole current params across meant a jump to
  // 문서관리 kept the document that happened to be open, so the screen did not visibly move.
  const params: Record<string, any> = opts.orgSlug ? { orgSlug: opts.orgSlug } : {}
  for (const [k, v] of Object.entries(nav.params || {})) if (accepted.has(k)) params[k] = v

  // push RESOLVES with a NavigationFailure when a navigation is aborted, cancelled or redundant —
  // only a guard that throws reaches .catch(). So a navigation cancelled by another one already in
  // flight was completely silent: the agent said it opened the screen, nothing moved, and there was
  // nothing on screen or in the run to say why. Retry once (ours then cancels the other), and if it
  // still does not land, report it rather than leaving the answer claiming something untrue.
  const go = () => router.push({ name: nav.route, params, query })
  try {
    const first = await go()
    if (!first || isNavigationFailure(first, NavigationFailureType.duplicated)) return null
    const second = await go()
    if (!second || isNavigationFailure(second, NavigationFailureType.duplicated)) return null
    return `이동하지 못했습니다 (${nav.label}). 다시 시도해 주세요.`
  } catch (e: any) {
    if (e?.name === 'NavigationDuplicated' || e?.message?.includes('Avoided redundant')) return null
    return `이동 실패 (${nav.label}): ${e?.message || e}`
  }
}
