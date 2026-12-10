<template>
  <BaseModal
    :width="expanded ? '98vw' : '1180px'"
    :max-height="expanded ? '96vh' : '88vh'"
    teleport
    card-class="it-shell !rounded-xl"
    header-class="dp-header"
    body-class="min-h-0 overflow-hidden"
    @close="store.close()"
  >
    <!-- The agent dialogs' own shell — `it-shell` plus `dp-header` — worn by the shared modal,
         since this opens from one of them and looked like a different app beside it. -->
    <template #header>
      <div class="sd-head flex-1 min-w-0">
        <h2 class="sd-title truncate">{{ t('agent.diff.title', { code: store.issueCode }) }}</h2>
        <!-- Same shell as the close button beside it: two controls sitting together in a title
             bar should not be wearing different clothes. -->
        <button
          type="button"
          class="modal-close"
          :title="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
          :aria-label="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
          @click="expanded = !expanded"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon(expanded ? 'minimize' : 'maximize')"></svg>
        </button>
      </div>
    </template>
    <div class="sd" :class="{ expanded }">
      <!-- Left: repository → branch → file. The tree is the navigation; the pane on the right
           only ever shows what is selected here. -->
      <aside class="sd-tree">
        <LoadingInline v-if="store.loading && !store.changes" block />
        <!-- A refused path or a missing project mapping is why the tree is empty; saying
             "no changed files" instead would send the reader looking in the wrong place. -->
        <p v-else-if="store.scanError" class="sd-empty sd-err">{{ store.scanError }}</p>
        <p v-else-if="!repos.length" class="sd-empty">{{ t('agent.diff.empty') }}</p>
        <template v-else>
          <div v-for="repo in repos" :key="repo.path" class="sd-repo">
            <div class="sd-repo-name" :title="repo.path">{{ repo.name }}</div>
            <div v-for="b in repo.branches" :key="b.branch" class="sd-branch">
              <button type="button" class="sd-branch-name" @click="toggle(repo.path + b.branch)">
                <svg class="sd-chev" :class="{ open: !folded.has(repo.path + b.branch) }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg>
                <span class="sd-branch-label">{{ b.branch }}</span>
                <span class="sd-count">{{ b.files.length }}</span>
              </button>
              <template v-if="!folded.has(repo.path + b.branch)">
                <p v-if="!b.files.length && !b.commits.length" class="sd-reason">
                  {{ t('agent.diff.reason.' + (b.emptyReason || 'noBaseline')) }}
                </p>
                <!-- Outstanding work first: a reader checking on a running agent wants what it
                     has touched but not committed, not the history behind it. -->
                <ul v-if="b.files.length" class="sd-files">
                  <li v-for="f in b.files" :key="f.path + String(f.uncommitted)">
                    <button
                      type="button"
                      class="sd-file"
                      :class="{ active: isActive(repo, b, null, f) }"
                      :title="f.path"
                      @click="pick(repo, b, null, f)"
                    >
                      <span class="sd-status" :class="'st-' + f.status.toLowerCase()">{{ f.status }}</span>
                      <span class="sd-file-name">{{ baseName(f.path) }}</span>
                      <span v-if="f.uncommitted" class="sd-wip" :title="t('agent.diff.uncommittedTitle')">{{ t('agent.diff.uncommitted') }}</span>
                      <span class="sd-stat"><i class="add">+{{ f.additions }}</i> <i class="del">-{{ f.deletions }}</i></span>
                    </button>
                    <div class="sd-file-dir">{{ dirName(f.path) }}</div>
                  </li>
                </ul>
                <!-- Commits. Once work is merged the branch-versus-baseline diff goes empty, and
                     these are the only way back to it. -->
                <div v-for="c in b.commits" :key="c.sha" class="sd-commit">
                  <button type="button" class="sd-commit-head" @click="toggleCommit(repo, c)">
                    <svg class="sd-chev" :class="{ open: openCommits.has(c.sha) }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="9" height="9" v-html="actionIcon('chevron-down')"></svg>
                    <span class="sd-sha">{{ c.short }}</span>
                    <span class="sd-subject" :title="`${c.subject}\n${c.author} · ${c.date}`">{{ c.subject }}</span>
                    <span v-if="c.merged" class="sd-merged" :title="t('agent.diff.mergedTitle')">{{ t('agent.diff.merged') }}</span>
                  </button>
                  <template v-if="openCommits.has(c.sha)">
                    <LoadingInline v-if="store.commitLoading.has(c.sha)" block />
                    <ul v-else class="sd-files">
                      <li v-for="f in store.commitFiles.get(c.sha) || []" :key="c.sha + f.path">
                        <button
                          type="button"
                          class="sd-file"
                          :class="{ active: isActive(repo, b, c.sha, f) }"
                          :title="f.path"
                          @click="pick(repo, b, c.sha, f)"
                        >
                          <span class="sd-status" :class="'st-' + f.status.toLowerCase()">{{ f.status }}</span>
                          <span class="sd-file-name">{{ baseName(f.path) }}</span>
                          <span class="sd-stat"><i class="add">+{{ f.additions }}</i> <i class="del">-{{ f.deletions }}</i></span>
                        </button>
                        <div class="sd-file-dir">{{ dirName(f.path) }}</div>
                      </li>
                    </ul>
                  </template>
                </div>
              </template>
            </div>
          </div>
        </template>
      </aside>

      <!-- Right: the unified diff, highlighted per line. -->
      <section class="sd-diff">
        <header v-if="store.selected" class="sd-diff-head">
          <span class="sd-diff-path">{{ store.selected.file.path }}</span>
          <span class="sd-diff-range">{{ rangeLabel }}</span>
        </header>
        <LoadingInline v-if="store.diffLoading" block />
        <p v-else-if="store.error" class="sd-empty sd-err">{{ store.error }}</p>
        <p v-else-if="!store.selected" class="sd-empty">{{ t('agent.diff.pick') }}</p>
        <DiffLines v-else :diff="store.diff" :path="store.selected.file.path">
          <p class="sd-empty">{{ t('agent.diff.noDiff') }}</p>
        </DiffLines>
      </section>
    </div>
  </BaseModal>
</template>

<script setup lang="ts">
// Changed source behind an issue, as a tree of repositories and branches next to the diff.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import DiffLines from '@/components/DiffLines.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import { actionIcon } from '@/utils/uiIcons'
import {
  useSourceDiffStore,
  type BranchChanges,
  type ChangedFile,
  type CommitInfo,
  type RepoChanges,
} from '@/stores/sourceDiffStore'

const { t } = useI18n()
const store = useSourceDiffStore()

/** Wider and taller, like the agent dialogs' own expand. Not persisted — it is a per-look choice. */
const expanded = ref(false)

const repos = computed(() => store.changes?.repos ?? [])

/** Branches the user folded away. Everything starts open — the tree is small. */
const folded = ref<Set<string>>(new Set())
function toggle(key: string) {
  const next = new Set(folded.value)
  next.has(key) ? next.delete(key) : next.add(key)
  folded.value = next
}

function baseName(p: string): string {
  return p.split('/').pop() || p
}
function dirName(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

function isActive(repo: RepoChanges, b: BranchChanges, sha: string | null, f: ChangedFile): boolean {
  const s = store.selected
  return (
    !!s &&
    s.repoPath === repo.path &&
    s.branch === b.branch &&
    (s.commit ?? null) === sha &&
    s.file.path === f.path &&
    s.file.uncommitted === f.uncommitted
  )
}

function pick(repo: RepoChanges, b: BranchChanges, sha: string | null, f: ChangedFile) {
  void store.select({
    repoPath: repo.path,
    branch: b.branch,
    base: b.base,
    // A committed file is a branch range; only an uncommitted one is read from the checkout.
    worktree: !sha && f.uncommitted ? b.worktree : null,
    commit: sha,
    file: f,
  })
}

/** Commits are folded until asked for — their file lists cost a call each. */
const openCommits = ref<Set<string>>(new Set())
function toggleCommit(repo: RepoChanges, c: CommitInfo) {
  const next = new Set(openCommits.value)
  if (next.has(c.sha)) next.delete(c.sha)
  else {
    next.add(c.sha)
    void store.loadCommitFiles(repo.path, c.sha)
  }
  openCommits.value = next
}

const rangeLabel = computed(() => {
  const s = store.selected
  if (!s) return ''
  if (s.commit) return s.commit.slice(0, 8)
  return s.worktree ? t('agent.diff.workingTree') : `${s.base ?? ''}...${s.branch}`
})

// Opening on a different issue starts every branch expanded again.
watch(() => store.issueCode, () => { folded.value = new Set() })
</script>

<style lang="scss" scoped>
.sd {
  display: grid;
  grid-template-columns: 300px 1fr;
  height: min(70vh, 720px);
  min-height: 0;

  &.expanded { height: 84vh; grid-template-columns: 340px 1fr; }
}
/* The slot is only the left half of BaseModal's header row. `flex-1` on it (in the template, so
   it grows rather than merely being 100% of a basis that then shrinks) is what carries the expand
   control across to the close button instead of leaving it against the title. */
.sd-head { display: flex; align-items: center; gap: var(--space-2); }
/* Matches .dp-title, which the agent dialogs use for the same line. Its bottom margin is
   dropped: here the title sits in a centred row, not above a body. */
.sd-title {
  margin: 0; margin-right: auto;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 700;
  color: var(--neutral-950);
}
.sd-tree {
  overflow: auto;
  padding: var(--space-3);
  border-right: 1px solid var(--neutral-100);
  background: var(--neutral-25);
}
.sd-empty { padding: var(--space-5); text-align: center; font-size: var(--text-sm); color: var(--neutral-500); }
.sd-err { color: var(--danger-dark); white-space: pre-wrap; text-align: left; }
.sd-repo + .sd-repo { margin-top: var(--space-3); }
.sd-repo-name { font-size: var(--text-xs); font-weight: 700; color: var(--neutral-700); margin-bottom: 4px; }
.sd-branch { margin-left: 2px; }
.sd-branch-name {
  display: flex; align-items: center; gap: 4px; width: 100%;
  border: none; background: none; cursor: pointer; padding: 3px 2px;
  font: inherit; font-size: var(--text-xs); color: var(--neutral-600); text-align: left;
}
.sd-branch-label { font-family: var(--font-mono, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-count { margin-left: auto; color: var(--neutral-400); }
.sd-chev { transition: transform .12s; transform: rotate(-90deg); flex-shrink: 0; &.open { transform: none; } }
/* A branch that changed nothing still appears, and says why rather than leaving the reader to
   conclude the issue touched no code. */
.sd-reason { margin: 0 0 4px var(--space-3); font-size: 10px; color: var(--neutral-400); }
.sd-commit { margin-left: var(--space-3); }
.sd-commit-head {
  display: flex; align-items: center; gap: 4px; width: 100%;
  border: none; background: none; cursor: pointer; padding: 2px 2px;
  font: inherit; font-size: 11px; color: var(--neutral-700); text-align: left;
  &:hover { background: var(--neutral-50); }
}
.sd-sha { flex-shrink: 0; font-family: var(--font-mono, monospace); color: var(--neutral-400); }
.sd-subject { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-merged {
  margin-left: auto; flex-shrink: 0; padding: 0 4px; border-radius: var(--radius-full);
  background: var(--success-light); color: var(--success-dark); font-size: 10px;
}
.sd-files { list-style: none; margin: 0; padding: 0 0 0 var(--space-3); }
.sd-files > li { margin-bottom: 2px; }
.sd-file {
  display: flex; align-items: center; gap: 6px; width: 100%;
  border: none; background: none; cursor: pointer; padding: 2px 4px;
  border-radius: var(--radius-sm); font: inherit; font-size: var(--text-xs); color: var(--neutral-800); text-align: left;
  &:hover { background: var(--neutral-50); }
  &.active { background: var(--primary-50); color: var(--primary-700); }
}
.sd-file-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The directory under the name, so two files with the same basename stay distinguishable
   without the row growing wide enough to hold the whole path. */
.sd-file-dir {
  padding-left: 26px; font-size: 10px; color: var(--neutral-400);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left;
}
.sd-status {
  flex-shrink: 0; width: 14px; text-align: center; font-weight: 700;
  &.st-a { color: var(--success-dark); }
  &.st-d { color: var(--danger-dark); }
  &.st-m { color: var(--warning-base); }
}
.sd-wip { flex-shrink: 0; padding: 0 4px; border-radius: var(--radius-full); background: var(--info-light); color: var(--info-dark); font-size: 10px; }
.sd-stat { margin-left: auto; flex-shrink: 0; font-size: 10px; font-style: normal;
  .add { color: var(--success-dark); font-style: normal; }
  .del { color: var(--danger-dark); font-style: normal; }
}

.sd-diff { display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
.sd-diff-head {
  display: flex; align-items: baseline; gap: var(--space-2); flex-shrink: 0;
  padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--neutral-100);
}
.sd-diff-path { font-family: var(--font-mono, monospace); font-size: var(--text-xs); color: var(--neutral-900); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-diff-range { margin-left: auto; flex-shrink: 0; font-size: 10px; color: var(--neutral-500); }
</style>
