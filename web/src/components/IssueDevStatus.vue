<template>
  <div v-if="canReadGit && visible" class="flex flex-col mt-3">
    <!-- Title and its action on one row, as GitRefSection does it: the collapsible header is
         itself a button, so the action cannot be nested inside it. -->
    <div class="flex items-center justify-between gap-2 mb-1">
      <button type="button" class="collapsible-header" @click="collapsed = !collapsed">
        <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="text-xs font-semibold text-neutral-500">{{ t('agent.devStatus.title') }}</span>
      </button>
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="btn btn-xs btn-ghost icon-btn"
          :title="loading ? t('agent.devStatus.fetching') : t('agent.devStatus.refreshFetchTitle')"
          :aria-label="t('common.refresh')"
          @click="load(true)"
        >
          <svg :class="{ 'animate-spin': loading }" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('refresh')"></svg>
        </button>
        <!-- What the branches actually changed. Separate from the status chips below, which say
             where the work stands rather than what it is. -->
        <button
          type="button"
          class="btn btn-xs btn-ghost icon-btn"
          :title="t('agent.diff.openTitle')"
          :aria-label="t('agent.diff.open')"
          @click="sourceDiff.open(props.code)"
        >
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('code')"></svg>
        </button>
      </div>
    </div>
    <div v-show="!collapsed" class="flex flex-col gap-2 p-3 bg-neutral-25 border border-solid border-neutral-100 rounded-md">
      <LoadingInline v-if="loading && !status" block />
      <template v-else-if="status">
        <!-- IST-41. No branch left — usually a released issue whose branch was cleaned up. The
             commits still name the issue on the baseline, so show those instead of nothing. -->
        <template v-if="!status.repos.length">
          <div v-for="m in mergedHistory" :key="m.repo" class="flex flex-col gap-1">
            <div class="text-xs font-semibold text-neutral-700">{{ m.repo }}</div>
            <button
              v-for="c in m.commits"
              :key="c.sha"
              type="button"
              class="ds-commit flex flex-col gap-0.5 pl-2 text-left text-xs"
              :title="c.subject"
              @click="sourceDiff.open(props.code)"
            >
              <!-- Subject on its own line, date and baselines under it: on one line the chips
                   pushed past the panel edge and squeezed the subject to nothing. -->
              <span class="flex items-baseline gap-1.5 min-w-0 w-full">
                <span class="font-mono text-neutral-500 shrink-0">{{ c.short }}</span>
                <span class="ds-subject text-neutral-800 truncate">{{ c.subject }}</span>
              </span>
              <span class="flex items-center gap-1 flex-wrap">
                <span class="text-neutral-400">{{ c.date.slice(0, 10) }}</span>
                <span v-for="base in c.baselines" :key="base" class="ds-chip ds-on">{{ base }} ✓</span>
              </span>
            </button>
          </div>
          <div v-if="!mergedHistory.length" class="text-xs text-neutral-400">{{ t('agent.devStatus.noBranches') }}</div>
        </template>
        <div v-for="repo in status.repos" :key="repo.name" class="flex flex-col gap-1">
          <div class="text-xs font-semibold text-neutral-700">{{ repo.name }}</div>
          <div v-for="b in repo.branches" :key="b.branch" class="flex flex-col gap-1 pl-2">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span
                class="font-mono text-xs break-all"
                :class="b.local ? 'text-neutral-800' : 'text-neutral-500'"
                :title="commitTitle(b)"
              >{{ b.branch }}</span>
              <span v-if="b.ahead" class="text-xs text-neutral-500 shrink-0">{{ t('agent.devStatus.ahead', { n: b.ahead }) }}</span>
              <!-- Commit author, not the pusher — git stores no pusher identity. -->
              <span v-if="b.authorName" class="ds-chip ds-author" :title="authorTitle(b)">{{ b.authorName }}</span>
              <span v-if="b.pushState" class="ds-chip" :class="pushClass(b)" :title="pushTitle(b)">{{ pushLabel(b) }}</span>
              <span v-else class="ds-chip ds-remote-only" :title="t('agent.devStatus.remoteOnlyTitle', { remote: b.remotes.map(r => r.remote).join(', ') })">
                {{ t('agent.devStatus.remoteOnly') }}
              </span>
            </div>
            <div class="flex items-center gap-1 flex-wrap">
              <!-- Never committed on → every long-lived branch trivially contains its tip,
                   so merge chips would all read ✓. Show why instead of a false verdict. -->
              <span
                v-if="b.untouched"
                class="ds-chip ds-off"
                :title="t('agent.devStatus.untouchedTitle')"
              >{{ t('agent.devStatus.untouched') }}</span>
              <template v-else>
                <span v-if="b.mergedDevelop !== null" class="ds-chip" :class="b.mergedDevelop ? 'ds-on' : 'ds-off'">develop {{ mark(b.mergedDevelop) }}</span>
                <span v-if="b.mergedMain !== null" class="ds-chip" :class="b.mergedMain ? 'ds-on' : 'ds-off'">main {{ mark(b.mergedMain) }}</span>
                <span class="ds-chip" :class="b.mergedReleaseReady.length ? 'ds-on' : 'ds-off'" :title="b.mergedReleaseReady.join(', ') || t('agent.devStatus.notMerged')">
                  {{ t('agent.devStatus.releaseReady') }} {{ b.mergedReleaseReady.length ? lastShortRef(b.mergedReleaseReady) + ' ✓' : '–' }}
                </span>
                <span class="ds-chip" :class="b.mergedRelease.length ? 'ds-on' : 'ds-off'" :title="b.mergedRelease.join(', ') || t('agent.devStatus.notMerged')">
                  {{ t('agent.devStatus.release') }} {{ mark(b.mergedRelease.length > 0) }}
                </span>
              </template>
              <span
                v-if="b.worktree"
                class="ds-chip ds-wt"
                role="button"
                :title="t('agent.devStatus.copyPath') + ' — ' + b.worktree.path"
                @click="copyPath(b.worktree.path)"
              >
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('folder')"></svg>
                {{ copiedPath === b.worktree.path ? t('views.issueDetailModal.copied') : baseName(b.worktree.path) }}
                <span v-if="b.worktree.dirty" class="w-1.5 h-1.5 rounded-full bg-warning shrink-0" :title="t('agent.devStatus.dirty')"></span>
              </span>
            </div>
          </div>
          <div v-for="w in repo.extraWorktrees" :key="w.path" class="flex items-center gap-1 flex-wrap pl-2">
            <span class="font-mono text-xs text-neutral-500 break-all">{{ w.branch || t('agent.devStatus.detached') }}</span>
            <span class="ds-chip ds-wt" role="button" :title="t('agent.devStatus.copyPath') + ' — ' + w.path" @click="copyPath(w.path)">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('folder')"></svg>
              {{ copiedPath === w.path ? t('views.issueDetailModal.copied') : baseName(w.path) }}
              <span v-if="w.dirty" class="w-1.5 h-1.5 rounded-full bg-warning shrink-0" :title="t('agent.devStatus.dirty')"></span>
            </span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { agentCan } from '@/stores/agentTargetStore'
import { scanIssueGitStatus, scanIssueChanges, type IssueGitStatus, type BranchStatus } from '@/utils/localAgent'
import { actionIcon } from '@/utils/uiIcons'
import { useSourceDiffStore, type CommitInfo } from '@/stores/sourceDiffStore'
import LoadingInline from '@/components/LoadingInline.vue'

const { t } = useI18n()
const props = defineProps<{ code: string }>()
const sourceDiff = useSourceDiffStore()

// RLY-3-3: the question is what the selected execution target can read, not which shell this is.
// Computed rather than read once — the target can be switched while this panel is on screen.
const canReadGit = computed(() => agentCan('git'))
const status = ref<IssueGitStatus | null>(null)
const loading = ref(false)
const failed = ref(false)
const collapsed = ref(false)
const copiedPath = ref('')
/** Commits found on a baseline by issue code, per repository — read only when no branch is left. */
const mergedHistory = ref<{ repo: string; commits: CommitInfo[] }[]>([])

// Hidden entirely when the scan fails (no project mapping, path missing, not a git repo).
const visible = computed(() => !failed.value)

/** `fetch` refreshes remote-tracking refs first — used by the refresh button, not the
 *  initial load, since it hits the network for every repo and submodule. */
async function load(fetch = false) {
  if (!canReadGit.value || !props.code || loading.value) return
  loading.value = true
  try {
    status.value = await scanIssueGitStatus(props.code, fetch)
    failed.value = false
    mergedHistory.value = status.value.repos.length ? [] : await loadMergedHistory()
  } catch {
    status.value = null
    failed.value = true
  } finally {
    loading.value = false
  }
}
watch(() => props.code, () => { status.value = null; mergedHistory.value = []; load(false) }, { immediate: true })

/** The history half of the changes scan. A failure here only loses the history, not the panel. */
async function loadMergedHistory() {
  try {
    const changes = await scanIssueChanges(props.code)
    return changes.repos.flatMap((r) =>
      r.branches
        .filter((b) => b.commits.length)
        .map((b) => ({ repo: r.name, commits: b.commits })),
    )
  } catch {
    return []
  }
}

function mark(on: boolean): string {
  return on ? '✓' : '–'
}

// ---------- push state ----------
function pushLabel(b: BranchStatus): string {
  switch (b.pushState) {
    case 'notPushed': return t('agent.devStatus.push.notPushed')
    case 'inSync': return t('agent.devStatus.push.inSync')
    case 'localAhead': return t('agent.devStatus.push.localAhead', { n: b.pushAhead })
    case 'remoteAhead': return t('agent.devStatus.push.remoteAhead', { n: b.pushBehind })
    case 'diverged': return t('agent.devStatus.push.diverged', { a: b.pushAhead, b: b.pushBehind })
    default: return ''
  }
}
function pushClass(b: BranchStatus): string {
  if (b.pushState === 'inSync') return 'ds-on'
  if (b.pushState === 'diverged') return 'ds-warn'
  return 'ds-off'
}
function pushTitle(b: BranchStatus): string {
  const remotes = b.remotes.map((r) => `${r.remote} · ${r.authorName} · ${r.committedAt.slice(0, 10)}`)
  return remotes.length ? remotes.join('\n') : t('agent.devStatus.push.notPushedTitle')
}
/** Commit author of the tip — the closest thing git records to "who worked on this". */
function authorTitle(b: BranchStatus): string {
  const remote = b.remotes[0]
  return remote
    ? t('agent.devStatus.authorRemoteTitle', { email: remote.authorEmail })
    : t('agent.devStatus.authorLocalTitle')
}
/** Newest release_ready ref, without the `release_ready/` prefix. */
function lastShortRef(list: string[]): string {
  const name = list[list.length - 1] ?? ''
  const i = name.lastIndexOf('/')
  return i >= 0 ? name.slice(i + 1) : name
}
function baseName(p: string): string {
  const parts = p.split('/')
  return parts[parts.length - 1] || p
}
function commitTitle(b: BranchStatus): string {
  return [b.lastCommitSubject, b.lastCommitAt].filter(Boolean).join(' · ')
}
async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path)
    copiedPath.value = path
    setTimeout(() => { if (copiedPath.value === path) copiedPath.value = '' }, 1200)
  } catch { /* clipboard unavailable — ignore */ }
}
</script>

<style scoped lang="scss">
// Same collapsible header as the info section above (each section carries its own scoped copy).
.collapsible-header {
  display: inline-flex; align-items: center; gap: 4px; border: none; background: none; padding: 0; cursor: pointer;

  &:hover .collapsible-chev { color: var(--neutral-700); }
}
.collapsible-chev {
  color: var(--neutral-400); transition: transform .15s; flex-shrink: 0;

  &.is-collapsed { transform: rotate(-90deg); }
}

.ds-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  line-height: 1.6;
  white-space: nowrap;
}
.ds-on {
  background: var(--success-light);
  color: var(--success-dark);
}
.ds-off {
  background: var(--neutral-50);
  color: var(--neutral-400);
}
.ds-warn {
  background: var(--warning-light);
  color: var(--warning-dark);
}
.ds-author {
  background: var(--neutral-100);
  color: var(--neutral-600);
}
.ds-remote-only {
  background: var(--primary-50);
  color: var(--primary-700);
}
.ds-commit {
  border: none;
  background: none;
  padding-top: 0;
  padding-bottom: 0;
  cursor: pointer;
  min-width: 0;
  &:hover .ds-subject { text-decoration: underline; }
}
.ds-wt {
  background: var(--neutral-50);
  color: var(--neutral-600);
  cursor: pointer;
  &:hover { background: var(--neutral-100); }
}
</style>
