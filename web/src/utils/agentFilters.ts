// Translate the agent's filter vocabulary into the issue list's route query.
//
// The two names for the same thing exist for good reasons on both sides: the API filter keys
// (`assigneeId`, `status`, `keyword`) are the ones `applyIssueFilters` has always used, and the
// route query keys (`assignee`, `statusDetail`, `q`) are what a user sees in a shareable URL.
// Rather than renaming either — which would break saved views on one side and the agent tool
// schema on the other — the mapping lives here, in one place, next to a test.

// search_issues parameter → IssueListView route query key
const QUERY_KEY: Record<string, string> = {
  keyword: 'q',
  projectId: 'project',
  assigneeId: 'assignee',
  status: 'statusDetail',
  priority: 'priority',
  type: 'type',
  tag: 'tag',
  releaseId: 'release',
}

/**
 * @param filters   The agent's `filters` object, as produced by navigate_to.
 * @param currentUserId  Resolves the "@me" the model was told to write. The server cannot
 *                       substitute it into the cached system prompt without splitting that cache
 *                       per user, so the placeholder travels this far.
 */
export function toIssueListQuery(
  filters: Record<string, any> | null | undefined,
  currentUserId?: string | null
): Record<string, string> {
  const query: Record<string, string> = {}
  if (!filters) return query

  for (const [key, raw] of Object.entries(filters)) {
    const mapped = QUERY_KEY[key]
    // Silently dropping an unmapped filter is the right call: the list screen has no control for
    // it, so carrying it into the URL would show a filter the user cannot see or clear.
    if (!mapped) continue
    if (raw === undefined || raw === null || raw === '') continue

    let value = String(raw)
    if (key === 'assigneeId' && value === '@me') {
      if (!currentUserId) continue
      value = currentUserId
    }
    query[mapped] = value
  }

  return query
}

export const AGENT_FILTER_KEYS = Object.keys(QUERY_KEY)

/**
 * Query for the 문서관리 screen.
 *
 * DocsView reads only `q` (and `view`) from the route — it has no `tag` query, so carrying the
 * agent's `tag` filter across as-is lands on an unfiltered list while the answer claims otherwise.
 * Folding tag into the search term is not the same thing as a tag filter, but it does put the
 * documents the user asked for on screen, which is what the navigation was for.
 */
export function toDocsQuery(
  filters: Record<string, any> | null | undefined
): Record<string, string> {
  if (!filters) return {}
  const term = [filters.keyword, filters.tag].find((v) => v !== undefined && v !== null && v !== '')
  return term ? { q: String(term) } : {}
}

/** Route-aware: each screen reads its own query keys, and only its own. */
export function toRouteQuery(
  routeName: string,
  filters: Record<string, any> | null | undefined,
  currentUserId?: string | null
): Record<string, string> {
  if (routeName === 'docs') return toDocsQuery(filters)
  return toIssueListQuery(filters, currentUserId)
}
