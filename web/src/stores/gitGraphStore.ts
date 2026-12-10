// The Git graph popup (IST-33): a project's commit graph and worktrees, read from the selected
// execution target.
//
// App-level for the same reason as `sourceDiffStore` — the modal is mounted once in App.vue and
// opened from wherever a project is in hand.

import { defineStore } from 'pinia'
import { ref } from 'vue'

import { i18n } from '@/i18n'
import { agentCan } from '@/stores/agentTargetStore'
import { useOrgStore } from '@/stores/orgStore'
import { listProjectMappings, mappingIsReady } from '@/utils/localAgent'
import {
  AgentFeatureUnsupportedError,
  AgentTransportUnavailableError,
  getAgentTransport,
  type ChangedFile,
} from '@/agent/transport'
import type { GitLog } from '@/agent/transport/AgentTransport'

/** A refusal arrives as an i18n key — see `sourceDiffStore.describe`. */
function describe(error: unknown): string {
  if (
    error instanceof AgentFeatureUnsupportedError ||
    error instanceof AgentTransportUnavailableError
  ) {
    return i18n.global.t(error.message)
  }
  return String(error)
}

export const useGitGraphStore = defineStore('gitGraph', () => {
  /** The open project's prefix; empty while the popup is closed. */
  const prefix = ref('')
  /** The repository shown — a handle from `log.repos`; empty is the root. */
  const repo = ref('')
  const log = ref<GitLog | null>(null)
  const loading = ref(false)
  const error = ref('')

  const selectedSha = ref('')
  /** Files a commit changed, fetched the first time it is selected and kept after that. */
  const commitFiles = ref<Map<string, ChangedFile[]>>(new Map())
  /** The changed file whose diff is shown, under the selected commit; null when none is. */
  const selectedFile = ref<ChangedFile | null>(null)
  const diff = ref('')
  const diffLoading = ref(false)
  const diffError = ref('')

  function clearDiff() {
    selectedFile.value = null
    diff.value = ''
    diffError.value = ''
    diffLoading.value = false
  }

  /**
   * Prefixes whose mapping has a folder on the selected target (IST-43) — the sidebar draws the
   * graph button only for these. Empty while no target can answer, so a disconnected relay shows none.
   */
  const readyPrefixes = ref<Set<string>>(new Set())
  let mappingsSeq = 0

  /** Re-read on target/org changes and after the settings screen edits a mapping. */
  async function loadMappings() {
    const seq = ++mappingsSeq
    if (!agentCan('gitGraph')) {
      readyPrefixes.value = new Set()
      return
    }
    const orgId = useOrgStore().activeOrgId
    let next = new Set<string>()
    try {
      const mappings = await listProjectMappings()
      // A mapping saved before org stamping has no orgId; its prefix is all there is to match on.
      next = new Set(
        mappings
          .filter((m) => (!m.orgId || m.orgId === orgId) && mappingIsReady(m))
          .map((m) => m.prefix),
      )
    } catch {
      // A target without the command, or one that dropped mid-call, has no folders to show.
    }
    // A slower earlier call must not overwrite a newer answer.
    if (seq === mappingsSeq) readyPrefixes.value = next
  }

  function open(projectPrefix: string) {
    if (!agentCan('gitGraph') || !projectPrefix) return
    prefix.value = projectPrefix
    repo.value = ''
    void load()
  }

  /** Show another repository of the same project — the root or one of its submodules. */
  function switchRepo(handle: string) {
    if (handle === repo.value) return
    repo.value = handle
    log.value = null
    selectedSha.value = ''
    commitFiles.value = new Map()
    clearDiff()
    void load()
  }

  function close() {
    prefix.value = ''
    repo.value = ''
    log.value = null
    selectedSha.value = ''
    commitFiles.value = new Map()
    clearDiff()
    error.value = ''
  }

  /** The first page, or — with `more` — the page after what is already shown. */
  async function load(more = false) {
    const asked = prefix.value
    const askedRepo = repo.value
    if (!asked || loading.value) return
    loading.value = true
    error.value = ''
    try {
      const skip = more ? (log.value?.commits.length ?? 0) : 0
      const page = await getAgentTransport().readGitLog(asked, skip, askedRepo || undefined)
      // Closed, reopened on another project or switched to another repository while in flight.
      if (prefix.value !== asked || repo.value !== askedRepo) return
      // A later page carries no repository tree (the relay lists it on the first page only).
      log.value =
        more && log.value
          ? { ...page, repos: log.value.repos, commits: [...log.value.commits, ...page.commits] }
          : page
    } catch (e) {
      if (prefix.value === asked && repo.value === askedRepo) error.value = describe(e)
    } finally {
      loading.value = false
      // A switch made while the previous repository was loading was dropped by the guard above.
      if (prefix.value === asked && repo.value !== askedRepo) void load()
    }
  }

  async function select(sha: string) {
    if (sha !== selectedSha.value) clearDiff()
    selectedSha.value = sha
    if (!sha || commitFiles.value.has(sha)) return
    try {
      // The issue code only names the project here, so any number does; an empty repo handle
      // means the workspace's own repository.
      const files = await getAgentTransport().readCommitFiles(`${prefix.value}-0`, repo.value, sha)
      commitFiles.value = new Map(commitFiles.value).set(sha, files)
    } catch (e) {
      error.value = describe(e)
    }
  }

  /** One file's change in the selected commit; picking the shown file again hides its diff. */
  async function selectFile(file: ChangedFile) {
    const sha = selectedSha.value
    if (!sha) return
    if (selectedFile.value?.path === file.path) {
      clearDiff()
      return
    }
    selectedFile.value = file
    diff.value = ''
    diffError.value = ''
    diffLoading.value = true
    try {
      const text = await getAgentTransport().readIssueFileDiff(`${prefix.value}-0`, {
        repoPath: repo.value,
        branch: '',
        commit: sha,
        file,
      })
      // Another file, commit or repository was picked while this one was in flight.
      if (selectedSha.value === sha && selectedFile.value?.path === file.path) diff.value = text
    } catch (e) {
      if (selectedSha.value === sha && selectedFile.value?.path === file.path) diffError.value = describe(e)
    } finally {
      if (selectedFile.value?.path === file.path) diffLoading.value = false
    }
  }

  return {
    readyPrefixes,
    loadMappings,
    prefix,
    repo,
    log,
    loading,
    error,
    selectedSha,
    commitFiles,
    selectedFile,
    diff,
    diffLoading,
    diffError,
    open,
    switchRepo,
    close,
    load,
    select,
    selectFile,
    clearDiff,
  }
})
