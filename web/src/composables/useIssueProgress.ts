// Where a piece of agent work stands: the issue's own status, and how far the local branch got.
//
// Both answers are shared across every row that asks, because both are expensive in different
// ways — the status is a request per issue code, and the branch stage reads git refs in the
// mapped checkouts. Module-level caches mean a list of thirty rows costs one scan and one
// request per distinct code, not one per row.

import { reactive } from 'vue'
import { get } from '@/api/client'
import { agentCan } from '@/stores/agentTargetStore'
import { scanIssueStages, type IssueStage } from '@/utils/localAgent'
import { useIssueStore } from '@/stores/issueStore'

/** Issue status by code. An empty string means asked and got nothing back. */
const statuses = reactive<Record<string, string>>({})
/** Issue title by code, from the same request. Some runs carry their opening prompt as a title
 *  ("IST-12 를 구현하세요"), which named the issue by its code twice. */
const titles = reactive<Record<string, string>>({})
/** Codes already requested, so a failure is not retried on every re-render. */
const asked = new Set<string>()

/** Local branch stage by code, filled in batches. */
const stages = reactive<Record<string, IssueStage>>({})
/** Codes waiting for the next scan. Collected so one burst of rows makes one IPC call. */
const queued = new Set<string>()
let scanTimer: ReturnType<typeof setTimeout> | undefined

/** Debounce window. Rows mount together, and a scan per row would read every repo again. */
const SCAN_DELAY = 250

export function useIssueProgress() {
  const issueStore = useIssueStore()

  /**
   * Asks for whatever this code still needs. Separate from the readers below because it has side
   * effects — a request and a queued scan — and those do not belong in a computed, which Vue may
   * re-evaluate for reasons that have nothing to do with wanting fresh data.
   *
   * A code belonging to another organization cannot be fetched under the active one; that comes
   * back as a failure and is remembered as blank rather than retried on every render.
   */
  function request(code: string) {
    if (!code) return
    if (!asked.has(code) && !cachedStatus(code)) {
      asked.add(code)
      get<{ status?: string; title?: string }>(`/issues/${encodeURIComponent(code)}`, { silent: true })
        .then((issue) => {
          statuses[code] = issue?.status || ''
          titles[code] = issue?.title || ''
        })
        .catch(() => {
          statuses[code] = ''
        })
    }
    // Only when the selected execution target can read git: the stage comes out of a checkout
    // on that computer, which the server-model target does not have (RLY-3-3).
    if (agentCan('git') && !stages[code] && !queued.has(code)) {
      queued.add(code)
      clearTimeout(scanTimer)
      scanTimer = setTimeout(runScan, SCAN_DELAY)
    }
  }

  /** The list cache, which is free when a list view already loaded this issue. */
  function cachedStatus(code: string): string {
    const hit = (issueStore.issues as { code?: string; status?: string }[]).find(
      (i) => i.code === code,
    )
    return hit?.status || ''
  }

  /** Issue title, or '' until it is known. Pure — call `request` to make it known. */
  function titleOf(code: string): string {
    if (!code) return ''
    const hit = (issueStore.issues as { code?: string; title?: string }[]).find((i) => i.code === code)
    return hit?.title || titles[code] || ''
  }

  /** Issue status, or '' until it is known. Pure — call `request` to make it known. */
  function statusOf(code: string): string {
    return cachedStatus(code) || statuses[code] || ''
  }

  /** Coarse local stage: none | working | releaseReady | released. Pure. */
  function stageOf(code: string): string {
    return stages[code]?.stage || ''
  }

  /** Per-repository detail behind the stage chip. */
  function stageDetail(code: string): string {
    const entry = stages[code]
    if (!entry) return ''
    return entry.repos
      .map((r) => `${r.name}: ${r.stage}${r.mergedDevelop ? ' (develop ✓)' : ''}`)
      .join('\n')
  }

  /** The whole scan answer, for callers that need more than the chip (the board's lanes). */
  function stageEntry(code: string): IssueStage | null {
    return stages[code] || null
  }

  /**
   * Re-reads the stage of these codes now, ignoring what is cached. The board calls this on a
   * timer: a cached stage never changes on its own, and a merge into develop has to move the card.
   */
  async function rescan(codes: string[]) {
    if (!agentCan('git')) return
    const wanted = [...new Set(codes.filter(Boolean))]
    if (!wanted.length) return
    for (const c of wanted) queued.delete(c)
    try {
      for (const s of await scanIssueStages(wanted)) stages[s.code] = s
    } catch {
      // Same as runScan: the previous answer stays.
    }
  }

  /**
   * Records a status this window just set or re-read, in both places `statusOf` reads — the list
   * cache wins there, so writing only the map below would leave the old value showing.
   */
  function setStatus(code: string, status: string) {
    if (!code) return
    statuses[code] = status
    asked.add(code)
    const hit = (issueStore.issues as { code?: string; status?: string }[]).find((i) => i.code === code)
    if (hit && status) hit.status = status
  }

  /**
   * Re-reads the status of these codes (IST-115-4). Lanes judged by status need it fresh: the
   * agent in the session may have moved the issue since it was first asked for.
   */
  async function refreshStatuses(codes: string[]) {
    await Promise.all(
      [...new Set(codes.filter(Boolean))].map(async (code) => {
        try {
          const issue = await get<{ status?: string }>(`/issues/${encodeURIComponent(code)}`, { silent: true })
          setStatus(code, issue?.status || '')
        } catch {
          // Keep what was there; another org's code fails every time and changes nothing.
        }
      }),
    )
  }

  return { request, statusOf, titleOf, stageOf, stageDetail, stageEntry, rescan, setStatus, refreshStatuses }
}

async function runScan() {
  const codes = [...queued]
  queued.clear()
  if (!codes.length) return
  try {
    for (const s of await scanIssueStages(codes)) stages[s.code] = s
  } catch {
    // No project mapping, or not a git checkout — the chip stays blank.
  }
}
