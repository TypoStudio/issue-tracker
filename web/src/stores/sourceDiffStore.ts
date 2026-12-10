// The changed-source viewer.
//
// App-level rather than owned by a view: it opens from the issue detail's work-repo section and
// from the agent dialog, both of which are themselves overlays with nowhere to render a modal of
// their own. Same reason issueViewStore holds the global issue modal.
//
// RLY-3-3 took the four `isTauri()` gates out. The question this store asks is no longer "is this
// the desktop shell" but "can the selected execution target read git" — `agentCan('git')` — and
// the reads go through `AgentTransport`, so the desktop shell and the relay app on this or another
// computer all answer the same three calls. The wire types moved to the transport with them and
// are re-exported here, because that is where every other consumer already imports them from.

import { defineStore } from 'pinia'
import { ref } from 'vue'

import { i18n } from '@/i18n'
import { agentCan } from '@/stores/agentTargetStore'
import {
  AgentFeatureUnsupportedError,
  AgentTransportUnavailableError,
  getAgentTransport,
  type ChangedFile,
  type DiffTarget,
  type IssueChanges,
} from '@/agent/transport'

export type {
  BranchChanges,
  ChangedFile,
  CommitInfo,
  DiffTarget,
  EmptyReason,
  IssueChanges,
  RepoChanges,
} from '@/agent/transport/AgentTransport'

/**
 * What to show the user when a read failed.
 *
 * A target that cannot do this says so with an i18n key rather than a sentence, and the commonest
 * one — a workspace whose folder nobody has chosen on the target computer yet —
 * is `agent.target.needsTargetComputer`, which is the whole instruction: go there and finish it.
 * Everything else is the failure's own text.
 */
function describe(error: unknown): string {
  if (
    error instanceof AgentFeatureUnsupportedError ||
    error instanceof AgentTransportUnavailableError
  ) {
    return i18n.global.t(error.message)
  }
  return String(error)
}

export const useSourceDiffStore = defineStore('sourceDiff', () => {
  const issueCode = ref('')
  const changes = ref<IssueChanges | null>(null)
  const loading = ref(false)
  /** Why the scan came back with nothing — no project mapping, a path outside the sandbox, and
   *  so on. Kept apart from `error` because "the tree is empty" and "this one file failed" are
   *  different failures and land in different panes. */
  const scanError = ref('')
  const error = ref('')

  const selected = ref<DiffTarget | null>(null)
  const diff = ref('')
  const diffLoading = ref(false)

  /**
   * The selected target's transport, or null when it cannot read git at all — the server-model
   * quick chat, or no target picked. `native` counts as yes: the read is offered, and if it turns
   * out to need something done on that computer the transport says so with a key `describe` can
   * render (design §3 — never a silent failure).
   */
  function git() {
    return agentCan('git') ? getAgentTransport() : null
  }

  function open(code: string) {
    if (!agentCan('git') || !code) return
    // Reopening on a different issue must not show the previous one's tree while it loads.
    if (code !== issueCode.value) {
      changes.value = null
      selected.value = null
      diff.value = ''
      scanError.value = ''
      error.value = ''
    }
    issueCode.value = code
    void load()
  }

  function close() {
    issueCode.value = ''
  }

  async function load() {
    const transport = git()
    if (!transport || !issueCode.value) return
    loading.value = true
    scanError.value = ''
    try {
      changes.value = await transport.scanIssueChanges(issueCode.value)
      // Land on something rather than an empty pane — the first file is what the reader wanted.
      if (!selected.value) {
        // The first branch may be one with nothing in it, so look for one that has a file.
        const repo = changes.value?.repos.find((r) => r.branches.some((b) => b.files.length))
        const branch = repo?.branches.find((b) => b.files.length)
        const file = branch?.files[0]
        if (repo && branch && file) {
          void select({
            repoPath: repo.path,
            branch: branch.branch,
            base: branch.base,
            worktree: file.uncommitted ? branch.worktree : null,
            file,
          })
        }
      }
    } catch (e) {
      changes.value = null
      scanError.value = describe(e)
    } finally {
      loading.value = false
    }
  }

  async function select(target: DiffTarget) {
    selected.value = target
    const transport = git()
    if (!transport) return
    diffLoading.value = true
    diff.value = ''
    try {
      diff.value = await transport.readIssueFileDiff(issueCode.value, target)
    } catch (e) {
      diff.value = ''
      error.value = describe(e)
    } finally {
      diffLoading.value = false
    }
  }

  /** Files a commit changed, fetched the first time it is expanded and kept after that. */
  const commitFiles = ref<Map<string, ChangedFile[]>>(new Map())
  const commitLoading = ref<Set<string>>(new Set())

  async function loadCommitFiles(repoPath: string, sha: string) {
    const transport = git()
    if (!transport || commitFiles.value.has(sha) || commitLoading.value.has(sha)) return
    commitLoading.value = new Set(commitLoading.value).add(sha)
    try {
      const files = await transport.readCommitFiles(issueCode.value, repoPath, sha)
      commitFiles.value = new Map(commitFiles.value).set(sha, files)
    } catch (e) {
      commitFiles.value = new Map(commitFiles.value).set(sha, [])
      error.value = describe(e)
    } finally {
      const next = new Set(commitLoading.value)
      next.delete(sha)
      commitLoading.value = next
    }
  }

  return {
    issueCode, changes, loading, scanError, error,
    selected, diff, diffLoading, open, close, load, select,
    commitFiles, commitLoading, loadCommitFiles,
  }
})
