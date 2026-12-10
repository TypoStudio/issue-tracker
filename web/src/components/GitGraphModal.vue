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
    <template #header>
      <div class="gg-head flex-1 min-w-0">
        <h2 class="gg-title truncate">
          {{ t('agent.gitGraph.title', { name: store.log?.name || store.prefix }) }}
        </h2>
        <button
          type="button"
          class="modal-close"
          :disabled="store.loading"
          :title="t('agent.gitGraph.refresh')"
          :aria-label="t('agent.gitGraph.refresh')"
          @click="store.load()"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('refresh')"></svg>
        </button>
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
    <div class="gg" :class="{ expanded }" :style="{ gridTemplateColumns: `${sideWidth}px 1fr` }">
      <!-- Left: every repository — the root, then its submodules — with its worktrees under it.
           A repository opens its graph; a worktree jumps to the commit it has checked out. -->
      <!-- On the tree's right border; out of the grid flow, so it takes no column of its own. -->
      <div
        class="gg-side-resizer"
        role="separator"
        aria-orientation="vertical"
        :style="{ left: sideWidth - 3 + 'px' }"
        :title="t('agent.gitGraph.resize')"
        @mousedown.prevent="dragSide"
        @dblclick="resetSide"
      ></div>
      <aside class="gg-side">
        <div class="gg-side-title">
          {{ t('agent.gitGraph.worktrees') }}
          <span class="gg-count">{{ worktreeCount }}</span>
        </div>
        <div v-for="(r, ri) in tree" :key="r.name" class="gg-repo">
          <div class="gg-repo-row">
            <!-- Folding is its own control, so opening a repository's graph never hides its worktrees. -->
            <button
              type="button"
              class="gg-fold"
              :class="{ open: isOpen(r.name) }"
              :aria-expanded="isOpen(r.name)"
              :aria-label="r.name"
              @click="toggle(r.name)"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-right')"></svg>
            </button>
            <button
              type="button"
              class="gg-repo-name"
              :class="{ active: r.name === shownRepo }"
              :disabled="store.loading"
              @click="pickRepo(r.name)"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('git-branch')"></svg>
              <span class="truncate">{{ r.name }}</span>
              <span v-if="ri > 0" class="gg-sub">{{ t('agent.gitGraph.submodule') }}</span>
              <span class="gg-count">{{ r.worktrees.length }}</span>
            </button>
          </div>
          <button
            v-for="w in isOpen(r.name) ? r.worktrees : []"
            :key="w.path"
            type="button"
            class="gg-wt"
            :class="{ active: r.name === shownRepo && w.head === store.selectedSha }"
            :title="w.path"
            @click="openWorktree(r.name, w.head)"
          >
            <span class="gg-wt-name">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('folder')"></svg>
              <span class="truncate">{{ w.path }}</span>
              <span v-if="w.current" class="gg-badge">{{ t('agent.gitGraph.current') }}</span>
              <span v-if="w.dirty" class="gg-badge gg-dirty" :title="t('agent.gitGraph.dirtyTitle')">{{ t('agent.diff.uncommitted') }}</span>
            </span>
            <span class="gg-wt-branch truncate">
              {{ w.branch || t('agent.gitGraph.detached', { sha: w.head.slice(0, 8) }) }}
            </span>
          </button>
        </div>
      </aside>

      <section class="gg-main">
        <LoadingInline v-if="store.loading && !store.log" block />
        <p v-else-if="store.error && !store.log" class="gg-empty gg-err">{{ store.error }}</p>
        <p v-else-if="!commits.length" class="gg-empty">{{ t('agent.gitGraph.empty') }}</p>
        <div v-else ref="listRef" class="gg-list">
          <!-- Column header. Each fixed column is sized from its edge facing the description, which
               takes whatever is left. Double-click an edge for the default width. -->
          <div class="gg-cols">
            <span class="gg-col" :style="{ width: graphCol + 'px' }">
              {{ t('agent.gitGraph.colGraph') }}
              <span class="gg-col-grip end" :title="t('agent.gitGraph.resize')" @mousedown.prevent="dragCol($event, 'graph')" @dblclick="resetCol('graph')"></span>
            </span>
            <span class="gg-col gg-col-msg">{{ t('agent.gitGraph.colMessage') }}</span>
            <span v-for="k in FIXED_COLS" :key="k" class="gg-col" :style="{ width: cols[k] + 'px' }">
              <span class="gg-col-grip start" :title="t('agent.gitGraph.resize')" @mousedown.prevent="dragCol($event, k)" @dblclick="resetCol(k)"></span>
              {{ t(COL_LABEL[k]) }}
            </span>
          </div>
          <button
            v-for="(c, i) in commits"
            :key="c.sha"
            type="button"
            class="gg-row"
            :class="{ active: c.sha === store.selectedSha, merge: c.parents.length > 1 }"
            :data-sha="c.sha"
            @click="store.select(c.sha === store.selectedSha ? '' : c.sha)"
          >
            <!-- Narrower than the lanes it holds, the graph is clipped at its right edge. -->
            <span class="gg-graph-cell" :style="{ width: graphCol + 'px' }">
            <svg class="gg-graph" :width="graphWidth" :height="ROW" :viewBox="`0 0 ${graphWidth} ${ROW}`">
              <line
                v-for="l in graph.rows[i]!.through"
                :key="'t' + l.lane"
                :x1="x(l.lane)" y1="0" :x2="x(l.lane)" :y2="ROW"
                :stroke="laneColor(l.color)"
              />
              <path
                v-for="(e, k) in graph.rows[i]!.top"
                :key="'a' + k"
                :d="curve(e.from, 0, e.to, ROW / 2)"
                :stroke="laneColor(e.color)"
              />
              <path
                v-for="(e, k) in graph.rows[i]!.bottom"
                :key="'b' + k"
                :d="curve(e.from, ROW / 2, e.to, ROW)"
                :stroke="laneColor(e.color)"
              />
              <!-- A checked-out commit is drawn hollow, the way a HEAD usually is. -->
              <circle
                :cx="x(graph.rows[i]!.col)" :cy="ROW / 2" r="4"
                :stroke="laneColor(graph.rows[i]!.color)"
                :fill="headShas.has(c.sha) ? 'var(--neutral-0)' : laneColor(graph.rows[i]!.color)"
              />
            </svg>
            </span>
            <span class="gg-msg">
              <span
                v-for="r in c.refs"
                :key="r.kind + r.name"
                class="gg-ref"
                :class="['gg-ref-' + r.kind, { checked: r.kind === 'branch' && worktreeOf.has(r.name) }]"
                :style="{ borderColor: laneColor(graph.rows[i]!.color) }"
                :title="r.kind === 'branch' && worktreeOf.has(r.name) ? t('agent.gitGraph.checkedOut', { path: worktreeOf.get(r.name) }) : r.name"
              >
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon(r.kind === 'tag' ? 'tag' : r.kind === 'branch' && worktreeOf.has(r.name) ? 'folder' : 'git-branch')"></svg>
                {{ r.name }}
              </span>
              <span class="gg-subject">{{ c.subject }}</span>
            </span>
            <span class="gg-date truncate" :style="{ width: cols.date + 'px' }">{{ formatDateTime(c.date) }}</span>
            <span class="gg-author truncate" :style="{ width: cols.author + 'px' }">{{ c.author }}</span>
            <span class="gg-sha truncate" :style="{ width: cols.sha + 'px' }">{{ c.sha.slice(0, 8) }}</span>
          </button>
          <button v-if="store.log?.hasMore" type="button" class="gg-more" :disabled="store.loading" @click="store.load(true)">
            <LoadingInline v-if="store.loading" label="" />
            <template v-else>{{ t('agent.gitGraph.loadMore') }}</template>
          </button>
        </div>

        <!-- Below the list rather than inside it: an expanding row would cut the lanes. -->
        <div v-if="selected" class="gg-detail">
          <dl class="gg-meta">
            <dt>{{ t('agent.gitGraph.commit') }}</dt>
            <dd class="gg-mono">{{ selected.sha }}</dd>
            <dt v-if="selected.parents.length">{{ t('agent.gitGraph.parents') }}</dt>
            <dd v-if="selected.parents.length">
              <button v-for="p in selected.parents" :key="p" type="button" class="gg-parent gg-mono" @click="jump(p)">{{ p.slice(0, 8) }}</button>
            </dd>
            <dt>{{ t('agent.gitGraph.author') }}</dt>
            <dd>{{ selected.author }} · {{ formatDateTime(selected.date) }}</dd>
            <dd class="gg-full">{{ selected.subject }}</dd>
          </dl>
          <div class="gg-files">
            <LoadingInline v-if="!files" block />
            <p v-else-if="!files.length" class="gg-empty">{{ t('agent.diff.empty') }}</p>
            <button
              v-for="f in files || []"
              :key="f.path"
              type="button"
              class="gg-file"
              :class="{ active: f.path === store.selectedFile?.path }"
              :title="f.path"
              @click="store.selectFile(f)"
            >
              <span class="gg-status">{{ f.status }}</span>
              <span class="truncate">{{ f.path }}</span>
              <em class="gg-stat"><span class="add">+{{ f.additions }}</span> <span class="del">-{{ f.deletions }}</span></em>
            </button>
          </div>
          <div class="gg-diff">
            <header class="gg-diff-head">
              <span class="gg-diff-path">{{ store.selectedFile?.path ?? '' }}</span>
              <button type="button" class="modal-close" :title="t('common.close')" :aria-label="t('common.close')" @click="store.select('')">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('close')"></svg>
              </button>
            </header>
            <LoadingInline v-if="store.diffLoading" block />
            <p v-else-if="store.diffError" class="gg-empty gg-err">{{ store.diffError }}</p>
            <p v-else-if="!store.selectedFile" class="gg-empty">{{ t('agent.gitGraph.pickFile') }}</p>
            <DiffLines v-else :diff="store.diff" :path="store.selectedFile.path">
              <p class="gg-empty">{{ t('agent.diff.noDiff') }}</p>
            </DiffLines>
          </div>
        </div>
      </section>
    </div>
  </BaseModal>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import BaseModal from '@/components/BaseModal.vue'
import DiffLines from '@/components/DiffLines.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import { useGitGraphStore } from '@/stores/gitGraphStore'
import { layoutGraph } from '@/utils/gitGraph'
import { formatDateTime } from '@/utils/issue'
import type { GitLogRepo } from '@/agent/transport/AgentTransport'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()
const store = useGitGraphStore()
const expanded = ref(false)
const listRef = ref<HTMLElement | null>(null)

/** Row height and lane spacing, in px. The row's CSS height must match `ROW`. */
const ROW = 28
const LANE = 14

const commits = computed(() => store.log?.commits ?? [])
const worktrees = computed(() => store.log?.worktrees ?? [])
/** Kept across a switch, so the tree does not vanish while the next repository loads. */
const repos = ref<GitLogRepo[]>([])
watch(
  () => store.log?.repos,
  (next) => {
    if (next?.length) repos.value = next
  },
)
watch(
  () => store.prefix,
  () => {
    repos.value = []
    opened.value = new Set()
  },
)
/** The repositories to draw. A relay without submodule support sends none: the root alone. */
const tree = computed<GitLogRepo[]>(() =>
  repos.value.length ? repos.value : [{ name: store.log?.name ?? '', worktrees: worktrees.value }],
)
const worktreeCount = computed(() => tree.value.reduce((n, r) => n + r.worktrees.length, 0))
/** The first handle is the root, which the store names by leaving the handle empty. */
const shownRepo = computed(() => store.repo || tree.value[0]?.name)
function pickRepo(handle: string) {
  opened.value = new Set(opened.value).add(handle)
  store.switchRepo(handle === tree.value[0]?.name ? '' : handle)
}

/**
 * Unfolded repositories. A project can carry a dozen worktrees per submodule, so only the root
 * starts open; opening another repository's graph unfolds it too.
 */
const opened = ref(new Set<string>())
const isOpen = (name: string) => opened.value.has(name)
function toggle(name: string) {
  const next = new Set(opened.value)
  if (!next.delete(name)) next.add(name)
  opened.value = next
}
watch(
  () => tree.value[0]?.name,
  (root) => {
    if (root && !opened.value.size) opened.value = new Set([root])
  },
  { immediate: true },
)

/** A worktree in another repository: open that graph first, then jump once it has loaded. */
const pendingJump = ref('')
function openWorktree(handle: string, head: string) {
  if (handle === shownRepo.value) {
    void jump(head)
    return
  }
  pendingJump.value = head
  pickRepo(handle)
}
watch(
  () => store.log,
  (log) => {
    if (!log || !pendingJump.value) return
    const head = pendingJump.value
    pendingJump.value = ''
    void jump(head)
  },
)
const graph = computed(() => layoutGraph(commits.value))
const graphWidth = computed(() => Math.max(graph.value.lanes, 1) * LANE + 6)

/**
 * Drag a vertical edge: `dir` is +1 when moving right widens the area, -1 when moving left does.
 * Widths are saved once the drag ends, not on every move.
 */
function dragEdge(e: MouseEvent, from: number, dir: 1 | -1, min: number, max: number, set: (w: number) => void, done: () => void) {
  const x0 = e.clientX
  const body = document.body.style
  const prev = { cursor: body.cursor, userSelect: body.userSelect }
  body.cursor = 'col-resize'
  body.userSelect = 'none'
  const move = (ev: MouseEvent) => set(Math.round(Math.min(max, Math.max(min, from + dir * (ev.clientX - x0)))))
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    body.cursor = prev.cursor
    body.userSelect = prev.userSelect
    done()
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback
  } catch {
    return fallback
  }
}

/** The repository tree's width. */
const SIDE_KEY = 'git-graph-side-width'
const SIDE_DEFAULT = 220
const sideWidth = ref(readStored(SIDE_KEY, { w: SIDE_DEFAULT }).w)
const saveSide = () => localStorage.setItem(SIDE_KEY, JSON.stringify({ w: sideWidth.value }))
function dragSide(e: MouseEvent) {
  dragEdge(e, sideWidth.value, 1, 140, 560, (w) => (sideWidth.value = w), saveSide)
}
function resetSide() {
  sideWidth.value = SIDE_DEFAULT
  saveSide()
}

/** Commit-list column widths. `graph: 0` means "as wide as its lanes". */
const COLS_KEY = 'git-graph-columns'
const COLS_DEFAULT = { graph: 0, date: 130, author: 90, sha: 72 }
type Col = keyof typeof COLS_DEFAULT
const FIXED_COLS = ['date', 'author', 'sha'] as const
const COL_LABEL: Record<(typeof FIXED_COLS)[number], string> = {
  date: 'agent.gitGraph.colDate',
  author: 'agent.gitGraph.author',
  sha: 'agent.gitGraph.commit',
}
const cols = ref(readStored(COLS_KEY, COLS_DEFAULT))
const graphCol = computed(() => cols.value.graph || graphWidth.value)
const saveCols = () => localStorage.setItem(COLS_KEY, JSON.stringify(cols.value))
function dragCol(e: MouseEvent, col: Col) {
  // The graph widens to the right; the columns right of the description widen to the left.
  const from = col === 'graph' ? graphCol.value : cols.value[col]
  dragEdge(e, from, col === 'graph' ? 1 : -1, col === 'graph' ? 20 : 40, 600, (w) => (cols.value = { ...cols.value, [col]: w }), saveCols)
}
function resetCol(col: Col) {
  cols.value = { ...cols.value, [col]: COLS_DEFAULT[col] }
  saveCols()
}

/** Commits some worktree has checked out. */
const headShas = computed(() => new Set(worktrees.value.map((w) => w.head)))
/** Branch name → the worktree that has it checked out. */
const worktreeOf = computed(
  () => new Map(worktrees.value.filter((w) => w.branch).map((w) => [w.branch!, w.path])),
)

const selected = computed(() => commits.value.find((c) => c.sha === store.selectedSha) ?? null)
const files = computed(() => store.commitFiles.get(store.selectedSha))

// Theme tokens only, cycled — a lane's colour says "same branch", not which branch.
const COLORS = [
  'var(--primary-500)',
  'var(--danger-base)',
  'var(--success-base)',
  'var(--warning-base)',
  'var(--purple-base)',
  'var(--info-base)',
  'var(--success-dark)',
  'var(--warning-dark)',
  'var(--purple-dark)',
  'var(--danger-dark)',
]
const laneColor = (index: number) => COLORS[index % COLORS.length]!

const x = (lane: number) => lane * LANE + LANE / 2 + 3
/** A lane change bends in the middle of the half-row; the same lane is a straight line. */
function curve(from: number, y1: number, to: number, y2: number) {
  const mid = (y1 + y2) / 2
  return `M${x(from)},${y1} C${x(from)},${mid} ${x(to)},${mid} ${x(to)},${y2}`
}

/** Select a commit and bring its row into view — if that page has been loaded. */
async function jump(sha: string) {
  void store.select(sha)
  await nextTick()
  listRef.value?.querySelector(`[data-sha="${sha}"]`)?.scrollIntoView({ block: 'center' })
}
</script>

<style lang="scss" scoped>
.gg {
  position: relative;
  display: grid;
  height: min(72vh, 760px);
  min-height: 0;

  &.expanded { height: 86vh; }
}
.gg-head { display: flex; align-items: center; gap: var(--space-2); }
.gg-title {
  margin: 0; margin-right: auto;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 700;
  color: var(--neutral-950);
}
.gg-side {
  overflow: auto;
  padding: var(--space-3);
  border-right: 1px solid var(--neutral-100);
  background: var(--neutral-25);
}
.gg-side-resizer {
  position: absolute; top: 0; bottom: 0; z-index: 2;
  width: 6px; cursor: col-resize;

  &:hover { background: var(--primary-100); }
}
.gg-side-title {
  display: flex; align-items: center; gap: var(--space-2);
  margin-bottom: var(--space-2);
  font-size: var(--text-xs); font-weight: 700; color: var(--neutral-700);
}
.gg-count { color: var(--neutral-400); font-weight: 400; }
.gg-repo + .gg-repo { margin-top: var(--space-1); }
.gg-repo-row { display: flex; align-items: center; min-width: 0; }
.gg-fold {
  display: inline-flex; flex-shrink: 0; padding: 2px;
  border: 0; border-radius: var(--radius-sm); background: none; color: var(--neutral-500); cursor: pointer;

  &:hover { background: var(--neutral-100); }
  svg { transition: transform 0.15s; }
  &.open svg { transform: rotate(90deg); }
}
.gg-repo-name {
  display: flex; align-items: center; gap: 4px;
  flex: 1; min-width: 0; padding: var(--space-1) var(--space-2);
  border: 0; border-radius: var(--radius-md); background: none;
  text-align: left; font-size: var(--text-xs); font-weight: 700; color: var(--neutral-900); cursor: pointer;

  &:hover { background: var(--neutral-100); }
  &.active { background: var(--primary-50); color: var(--primary-600); }
}
.gg-sub { flex-shrink: 0; font-weight: 400; color: var(--neutral-400); }
/* Worktrees hang under their repository. */
.gg-repo .gg-wt { padding-left: var(--space-5); }
.gg-wt {
  display: flex; flex-direction: column; gap: 2px;
  width: 100%; padding: var(--space-2);
  border: 0; border-radius: var(--radius-md); background: none;
  text-align: left; font-size: var(--text-xs); color: var(--neutral-800); cursor: pointer;

  &:hover { background: var(--neutral-100); }
  &.active { background: var(--primary-50); }
}
.gg-wt-name { display: flex; align-items: center; gap: 4px; min-width: 0; font-weight: 600; }
.gg-wt-branch { padding-left: 16px; font-family: var(--font-mono, monospace); color: var(--neutral-500); }
.gg-badge {
  flex-shrink: 0; padding: 0 4px; border-radius: var(--radius-full);
  background: var(--primary-50); color: var(--primary-600); font-size: 10px; font-weight: 400;
}
.gg-dirty { background: var(--info-light); color: var(--info-dark); }

.gg-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.gg-empty { padding: var(--space-5); text-align: center; font-size: var(--text-sm); color: var(--neutral-500); }
.gg-err { color: var(--danger-dark); white-space: pre-wrap; text-align: left; }
.gg-list { flex: 1; min-height: 0; overflow: auto; }
/* Same gap and right padding as `.gg-row`, so the header lines up with the cells under it. */
.gg-cols {
  position: sticky; top: 0; z-index: 1;
  display: flex; align-items: center; gap: var(--space-3);
  height: 24px; padding: 0 var(--space-3) 0 0;
  border-bottom: 1px solid var(--neutral-100); background: var(--neutral-25);
  font-size: 10px; font-weight: 700; color: var(--neutral-500); white-space: nowrap;
}
.gg-col { position: relative; flex-shrink: 0; padding-left: 4px; overflow: visible; }
.gg-col-msg { flex: 1; min-width: 0; }
.gg-col-grip {
  position: absolute; top: -4px; bottom: -4px; width: 7px; cursor: col-resize;

  &::after { content: ''; position: absolute; top: 6px; bottom: 6px; left: 3px; width: 1px; background: var(--neutral-200); }
  &:hover::after { left: 2px; width: 3px; background: var(--primary-300); }
  /* Centred in the gap between this column and its neighbour. */
  &.end { right: calc(-1 * var(--space-3) / 2 - 4px); }
  &.start { left: calc(-1 * var(--space-3) / 2 - 4px); }
}
.gg-row {
  display: flex; align-items: center; gap: var(--space-3);
  width: 100%; height: 28px; padding: 0 var(--space-3) 0 0;
  border: 0; background: none; text-align: left;
  font-size: var(--text-xs); color: var(--neutral-900); cursor: pointer; white-space: nowrap;

  &:hover { background: var(--neutral-50); }
  &.active { background: var(--primary-50); }
  /* A merge commit says nothing a reader came for; the work is in the commits it joins. */
  &.merge .gg-subject { color: var(--neutral-400); }
}
.gg-graph-cell { display: flex; flex-shrink: 0; overflow: hidden; }
.gg-graph {
  flex-shrink: 0;
  path, line { fill: none; stroke-width: 2; }
  circle { stroke-width: 2; }
}
.gg-msg { display: flex; align-items: center; gap: 4px; flex: 1; min-width: 0; overflow: hidden; }
.gg-subject { overflow: hidden; text-overflow: ellipsis; }
.gg-ref {
  display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0;
  max-width: 240px; padding: 0 5px; overflow: hidden; text-overflow: ellipsis;
  border: 1px solid; border-radius: var(--radius-sm);
  background: var(--neutral-0); font-family: var(--font-mono, monospace); font-size: 10px; line-height: 16px;

  &.gg-ref-branch { font-weight: 700; }
  &.gg-ref-remote, &.gg-ref-tag { color: var(--neutral-600); }
  &.checked { background: var(--primary-50); }
}
.gg-date, .gg-author, .gg-sha { flex-shrink: 0; color: var(--neutral-500); }
.gg-sha, .gg-mono { font-family: var(--font-mono, monospace); }
.gg-more {
  display: block; width: 100%; padding: var(--space-2);
  border: 0; border-top: 1px solid var(--neutral-100); background: none;
  font-size: var(--text-xs); color: var(--primary-600); cursor: pointer;
}

/* Commit facts and its files on the left, the picked file's diff on the right. */
.gg-detail {
  display: grid; grid-template-columns: minmax(220px, 34%) 1fr; grid-template-rows: auto 1fr;
  flex-shrink: 0; height: 46%; min-height: 140px;
  border-top: 1px solid var(--neutral-200); background: var(--neutral-25);
  font-size: var(--text-xs);
}
.gg-meta {
  grid-column: 1; grid-row: 1; max-height: 160px;
  display: grid; grid-template-columns: auto 1fr; gap: 4px var(--space-3); align-content: start;
  margin: 0; padding: var(--space-3); overflow: auto;
  dt { font-weight: 700; color: var(--neutral-700); }
  dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
}
.gg-full { grid-column: 1 / -1; margin-top: var(--space-1); color: var(--neutral-900); }
.gg-parent {
  margin-right: var(--space-2); padding: 0; border: 0; background: none;
  color: var(--primary-600); cursor: pointer; text-decoration: underline;
}
.gg-files {
  grid-column: 1; grid-row: 2; min-height: 0;
  padding: var(--space-2) var(--space-3); overflow: auto; border-top: 1px solid var(--neutral-100);
}
.gg-file {
  display: flex; align-items: center; gap: var(--space-2);
  width: 100%; padding: 2px var(--space-1);
  border: 0; border-radius: var(--radius-sm); background: none;
  text-align: left; font-size: var(--text-xs); color: var(--neutral-900); cursor: pointer;

  &:hover { background: var(--neutral-100); }
  &.active { background: var(--primary-50); color: var(--primary-600); }
}
.gg-diff {
  grid-column: 2; grid-row: 1 / 3;
  display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden;
  border-left: 1px solid var(--neutral-100); background: var(--neutral-0);
}
.gg-diff-head {
  display: flex; align-items: center; gap: var(--space-2); flex-shrink: 0;
  padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3); border-bottom: 1px solid var(--neutral-100);
}
.gg-diff-path {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--font-mono, monospace); color: var(--neutral-900);
}
.gg-status { flex-shrink: 0; width: 12px; font-family: var(--font-mono, monospace); color: var(--neutral-500); }
.gg-stat {
  margin-left: auto; flex-shrink: 0; font-style: normal; font-family: var(--font-mono, monospace);
  .add { color: var(--success-dark); }
  .del { color: var(--danger-dark); }
}
</style>
