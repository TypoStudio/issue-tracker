<template>
  <div class="page-layout">
    <!-- Project Tabs -->
    <Teleport v-if="headerSlotReady" to=".header-project-slot">
      <ProjectPicker v-model="activeProject" :projects="issueStore.teamProjects" />
    </Teleport>

    <!-- Toolbar -->
    <div class="toolbar">
      <div class="toolbar-left">
        <button class="nav-btn" @click="moveMonth(-1)">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-left')"></svg>
        </button>
        <strong class="month-label">{{ monthLabel }}</strong>
        <button class="nav-btn" @click="moveMonth(1)">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-right')"></svg>
        </button>
        <button class="btn-today" @click="goToToday">{{ t('views.calendar.today') }}</button>
      </div>
      <div class="toolbar-right">
        <div class="status-toggles">
          <label v-for="s in issueStore.statusOptions" :key="s" class="status-toggle" :class="{ off: !statusVisible[s] }" @click="statusVisible[s] = !statusVisible[s]">
            <span class="st-dot" :style="{ background: statusVisible[s] ? getStatusColor(s) : 'var(--neutral-300)' }"></span>
            <span class="st-label">{{ statusLabelMap[s] || s }}</span>
          </label>
        </div>
        <span class="toolbar-sep"></span>
        <select v-model="selectedAssigneeId" class="field">
          <option value="">{{ t('views.calendar.allAssignees') }}</option>
          <option v-for="a in activeAssignees" :key="a.id" :value="a.id">{{ a.name }}</option>
        </select>
      </div>
    </div>

    <!-- Calendar + Side -->
    <div class="cal-grid">
      <!-- Calendar -->
      <div class="cal-panel">
        <div class="weekday-row">
          <div v-for="(d, idx) in weekDays" :key="d" class="weekday" :class="{ weekend: idx === 0 || idx === 6 }">{{ d }}</div>
        </div>
        <div class="dates">
          <div
            v-for="(cell, idx) in cells" :key="cell.key"
            class="cell" :class="{ muted: !cell.isCurrentMonth }"
            :style="{ height: cellHeight(Math.floor(idx / 7)) }"
          >
            <div class="cell-day" :class="{ 'today-badge': isToday(cell.fullDate) }">{{ cell.day }}</div>
            <div class="bar-stack" @mouseleave="hoveredId = null">
              <template v-for="(slot, idx) in getSlots(cell.fullDate)" :key="idx">
                <button
                  v-if="slot"
                  class="bar"
                  :class="[barClass(slot, cell.fullDate), hoveredId === slot.id ? 'bar-hovered' : '', hoveredId && hoveredId !== slot.id ? 'bar-dimmed' : '']"
                  :style="{ background: getStatusColor(slot.status) }"
                  :title="`${slot.code} ${slot.title} — ${statusLabelMap[slot.status]} · ${issueStore.getAssigneeName(slot.assigneeId)}`"
                  @click.stop="openIssue(slot)"
                  @mouseenter.stop="hoveredId = slot.id"
                ></button>
                <div v-else class="bar-spacer"></div>
              </template>
              <div v-if="overflow(cell.fullDate) > 0" class="bar-more">+{{ overflow(cell.fullDate) }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- Side -->
      <div class="side">
        <div class="side-card">
          <h3 class="side-title section-title">{{ t('views.calendar.assignees') }}</h3>
          <button
            v-for="a in activeAssignees" :key="a.id"
            class="legend-row" :class="{ active: selectedAssigneeId === a.id }"
            @click="selectedAssigneeId = selectedAssigneeId === a.id ? '' : a.id"
          >
            <span class="legend-dot" :style="{ background: a.color }"></span>
            <span class="legend-name">{{ a.name }}</span>
            <span class="legend-count">{{ calendarIssues.filter(i => i.assigneeId === a.id).length }}</span>
          </button>
        </div>

        <div class="side-card" v-if="upcoming.length">
          <h3 class="side-title section-title">{{ t('views.calendar.dueSoon') }}</h3>
          <button v-for="issue in upcoming" :key="issue.id" class="due-row" @click="openIssue(issue)">
            <div class="due-main">
              <span class="due-title">{{ issue.title }}</span>
              <span class="due-sub">{{ issueStore.getAssigneeName(issue.assigneeId) }}</span>
            </div>
            <span class="due-tag" :class="dueClass(issue)">{{ getDueText(issue.endDate) }}</span>
          </button>
        </div>
      </div>
    </div>

    <IssueDetailModal v-if="selectedIssue" :issue="selectedIssue" @close="selectedIssue = null" @switch-issue="(i: any) => selectedIssue = i" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import type { Issue } from '@/types/issue'
import { getDueText, statusLabelMap, statusToneMap } from '@/utils/issue'
import type { IssueStatus } from '@/types/issue'
import IssueDetailModal from '@/components/IssueDetailModal.vue'
import { useOpenIssue } from '@/composables/useOpenIssue'
import ProjectPicker from '@/components/ProjectPicker.vue'
import { formatDate } from '@/i18n/format'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()
const issueStore = useIssueStore()

// Readiness flag for teleporting into the header project slot (.header-project-slot) — only teleport once the target exists in the DOM.
// Landing here directly via refresh can leave the shell's slot missing, and Teleport would mount against a null target and crash.
const headerSlotReady = ref(false)
onMounted(async () => {
  for (let i = 0; i < 10; i++) {
    if (typeof document !== 'undefined' && document.querySelector('.header-project-slot')) break
    await nextTick()
  }
  headerSlotReady.value = true
})

const selectedIssue = ref<Issue | null>(null)
// Page view mode navigates to the dedicated page; otherwise the usual modal.
const openIssue = useOpenIssue((i) => { selectedIssue.value = i })
const selectedAssigneeId = ref('')
const activeProject = ref(issueStore.teamProjects[0]?.id ?? '')
const activeAssignees = computed(() => issueStore.assignees.filter(a => a.active !== false))

const compact = ref(false)

// status toggle
const statusVisible = ref<Record<string, boolean>>((() => {
  try { const saved = localStorage.getItem('calendar-statusFilter'); if (saved) return JSON.parse(saved) } catch {}
  return {}
})())
if (!Object.keys(statusVisible.value).length) { for (const s of issueStore.statusOptions) statusVisible.value[s] = true }
watch(statusVisible, (v) => { localStorage.setItem('calendar-statusFilter', JSON.stringify(v)) }, { deep: true })

const statusColorMap: Record<string, string> = {
  neutral: '#8490a5', info: '#2d8cf0', primary: 'var(--primary-500)',
  warning: '#f5a623', success: '#22a352', danger: '#e53535',
}
const getStatusColor = (status: string) => statusColorMap[statusToneMap[status as IssueStatus] ?? ''] ?? '#8490a5'

const hoveredId = ref<string | null>(null)
const MAX_BARS = computed(() => 20)
const weekDays = computed(() => {
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
  const base = new Date(Date.UTC(2024, 0, 7))
  return Array.from({ length: 7 }, (_, idx) => fmt.format(new Date(base.getTime() + idx * 86400000)))
})

const now = new Date()
const currentYear = ref(now.getFullYear())
const currentMonth = ref(now.getMonth())

const monthLabel = computed(() => formatDate(new Date(currentYear.value, currentMonth.value, 1), { year: 'numeric', month: 'long' }))

interface Cell { key: string; day: number; fullDate: string; isCurrentMonth: boolean }

const cells = computed((): Cell[] => {
  const y = currentYear.value, m = currentMonth.value
  const first = new Date(y, m, 1), last = new Date(y, m + 1, 0), prevLast = new Date(y, m, 0)
  const lead = first.getDay(), trail = 42 - (lead + last.getDate())
  const pad = (n: number) => String(n).padStart(2, '0')
  const toDateStr = (yr: number, mo: number, dy: number) => `${yr}-${pad(mo + 1)}-${pad(dy)}`
  const out: Cell[] = []
  for (let i = lead - 1; i >= 0; i--) { const d = prevLast.getDate() - i; const dt = new Date(y, m - 1, d); out.push({ key: `p${d}`, day: d, fullDate: toDateStr(dt.getFullYear(), dt.getMonth(), dt.getDate()), isCurrentMonth: false }) }
  for (let d = 1; d <= last.getDate(); d++) { out.push({ key: `c${d}`, day: d, fullDate: toDateStr(y, m, d), isCurrentMonth: true }) }
  for (let d = 1; d <= trail; d++) { const dt = new Date(y, m + 1, d); out.push({ key: `n${d}`, day: d, fullDate: toDateStr(dt.getFullYear(), dt.getMonth(), dt.getDate()), isCurrentMonth: false }) }
  return out
})

const calendarIssues = ref<Issue[]>([])
const calendarLoading = ref(false)

const reloadCalendarIssues = async () => {
  const y = currentYear.value, m = currentMonth.value
  const monthStart = new Date(y, m, 1).toISOString().slice(0, 10)
  const monthEnd = new Date(y, m + 1, 0).toISOString().slice(0, 10)
  calendarLoading.value = true
  try {
    const res = await issueStore.searchIssuesPaged({
      startBefore: monthEnd,
      endAfter: monthStart,
      pageSize: 500,
      projectId: issueStore.userProjects.length ? issueStore.userProjects.map(p => p.id).join(',') : undefined,
    })
    calendarIssues.value = res.items as Issue[]
  } finally {
    calendarLoading.value = false
  }
}

watch([currentYear, currentMonth], reloadCalendarIssues)

const visible = computed(() => {
  let list = [...calendarIssues.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  if (activeProject.value) list = list.filter(i => i.projectId === activeProject.value)
  if (selectedAssigneeId.value) list = list.filter(i => i.assigneeId === selectedAssigneeId.value)
  list = list.filter(i => statusVisible.value[i.status] !== false)
  return list
})

const lanes = computed(() => {
  const map = new Map<string, number>()
  const ends: string[] = []
  for (const issue of visible.value) {
    let lane = ends.findIndex(d => d < issue.startDate)
    if (lane === -1) { lane = ends.length; ends.push(issue.endDate) } else { ends[lane] = issue.endDate }
    map.set(issue.id, lane)
  }
  return map
})

const issuesAt = (date: string) => visible.value.filter(i => i.startDate <= date && i.endDate >= date)

const getSlots = (date: string): (Issue | null)[] => {
  const issues = issuesAt(date)
  if (!issues.length) return []
  let max = -1
  for (const i of issues) { const l = lanes.value.get(i.id) ?? 0; if (l > max) max = l }
  const cap = Math.min(max, MAX_BARS.value - 1)
  const slots: (Issue | null)[] = new Array(cap + 1).fill(null)
  for (const i of issues) { const l = lanes.value.get(i.id) ?? 0; if (l <= cap) slots[l] = i }
  return slots
}

const overflow = (date: string) => issuesAt(date).filter(i => (lanes.value.get(i.id) ?? 0) >= MAX_BARS.value).length

// max bar count per week row → used to calculate cell height
const BAR_H = 6
const BAR_GAP = 2
const CELL_PAD = 26 // day number + margin

const weekMaxBars = computed(() => {
  const result: number[] = []
  for (let w = 0; w < 6; w++) {
    let max = 0
    for (let d = 0; d < 7; d++) {
      const cell = cells.value[w * 7 + d]
      if (!cell) continue
      const slots = getSlots(cell.fullDate)
      if (slots.length > max) max = slots.length
    }
    result.push(max)
  }
  return result
})

const cellHeight = (weekIdx: number) => {
  const bars = weekMaxBars.value[weekIdx] || 0
  return Math.max(40, CELL_PAD + bars * (BAR_H + BAR_GAP) + 4) + 'px'
}

const barClass = (issue: Issue, date: string) => {
  const s = issue.startDate === date
  const e = issue.endDate === date
  if (s && e) return 'single'
  if (s) return 'start'
  if (e) return 'end'
  return 'middle'
}


const isToday = (date: string) => {
  const t = new Date()
  return date === `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

const monthIssueCount = computed(() => calendarIssues.value.length)

const upcoming = computed(() =>
  [...visible.value].filter(i => i.status !== 'done').sort((a, b) => a.endDate.localeCompare(b.endDate)).slice(0, 6)
)

const dueClass = (issue: Issue) => {
  const d = Math.ceil((new Date(issue.endDate).getTime() - Date.now()) / 864e5)
  return d < 0 ? 'urgent' : d <= 2 ? 'soon' : 'safe'
}

const moveMonth = (delta: number) => { const n = new Date(currentYear.value, currentMonth.value + delta, 1); currentYear.value = n.getFullYear(); currentMonth.value = n.getMonth() }
const goToToday = () => { const t = new Date(); currentYear.value = t.getFullYear(); currentMonth.value = t.getMonth() }

onMounted(reloadCalendarIssues)
</script>

<style scoped lang="scss">
.page-layout { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: var(--space-5); }

/* ── Tab Bar ── */
.tab-bar {
  display: flex;
  gap: 0;
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  padding: 0 var(--space-4);
}

.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
  border: none;
  background: none;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: all .15s;
  font: inherit;

  &:hover { color: var(--neutral-800); }
  &.active { color: var(--primary-600); border-bottom-color: var(--primary-500); }
}

.tab-dot { width: 10px; height: 10px; border-radius: var(--radius-sm); flex-shrink: 0; }

/* ── Toolbar ── */
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-3) var(--space-5);
}

.toolbar-left,
.toolbar-right { display: flex; align-items: center; gap: var(--space-3); }


.month-label { font-family: var(--font-display); font-size: var(--text-xl); min-width: 140px; text-align: center; }

.btn-today {
  padding: 4px 12px;
  background: none;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-600);
  cursor: pointer;

  &:hover { background: var(--neutral-50); }
}

.toolbar-stat {
  font-size: var(--text-sm);
  color: var(--neutral-500);

  strong { color: var(--neutral-900); font-family: var(--font-mono); }
}

.status-toggles { display: flex; align-items: center; gap: var(--space-1); }

.status-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: all .15s;
  user-select: none;

  &:hover { background: var(--neutral-50); }
  &.off { opacity: .4; }
}

.st-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; transition: background .15s; }
.st-label { font-size: var(--text-xs); font-weight: 500; color: var(--neutral-700); }
.toolbar-sep { width: 1px; height: 20px; background: var(--neutral-200); flex-shrink: 0; }

.field {
  padding: 5px 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  font-size: var(--text-sm);
  color: var(--neutral-800);
  outline: none;
  font: inherit;

  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
}

/* ── Grid ── */
.cal-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 220px; gap: var(--space-5); }

/* ── Calendar Panel ── */
.cal-panel {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.weekday-row { display: grid; grid-template-columns: repeat(7, 1fr); background: var(--neutral-50); border-bottom: 1px solid var(--neutral-100); }

.weekday {
  padding: var(--space-2) 0;
  text-align: center;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: .04em;

  &.weekend { color: rgba(229,53,53,.55); }
}

.dates { display: grid; grid-template-columns: repeat(7, 1fr); flex: 1; overflow-y: auto; }

.cell {
  border-right: 1px solid var(--neutral-50);
  border-bottom: 1px solid var(--neutral-50);
  padding: var(--space-1) 0;
  background: var(--neutral-0);
  overflow: hidden;

  &:nth-child(7n) { border-right: none; }

  &.muted {
    background: var(--neutral-25);

    .cell-day { color: var(--neutral-300); }
  }
}

.cell-day { font-size: var(--text-xs); font-weight: 500; color: var(--neutral-600); padding: 2px 6px; line-height: 1.5; }
.today-badge { color: #fff; background: var(--primary-500); border-radius: var(--radius-full); width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; font-size: var(--text-xs); font-weight: 600; margin-left: 3px; }

/* ── Bars (slim seamless) ── */
.bar-stack { display: flex; flex-direction: column; gap: 2px; margin-top: 2px; }

.bar,
.bar-spacer { height: 6px; }

.bar {
  border: none;
  cursor: pointer;
  position: relative;
  z-index: 1;
  transition: filter .15s, box-shadow .15s, height .15s;

  &.start { border-radius: 3px 0 0 3px; margin-left: 2px; margin-right: -1px; }
  &.end { border-radius: 0 3px 3px 0; margin-left: -1px; margin-right: 2px; }
  &.middle { border-radius: 0; margin-left: -1px; margin-right: -1px; }
  &.single { border-radius: 3px; margin: 0 2px; }
}

/* ── Hover: highlight only the hovered issue, dim the rest ── */
.bar-hovered { height: 10px; margin-top: -2px; margin-bottom: -2px; outline: 1.5px solid var(--neutral-950); outline-offset: 0; z-index: 3; filter: brightness(1.1); }
.bar-dimmed { opacity: 0.25; }
.bar-more { font-size: var(--text-xxs); color: var(--neutral-500); padding: 0 4px; font-family: var(--font-mono); line-height: 1; }

/* ── Side ── */
.side { display: flex; flex-direction: column; gap: var(--space-4); overflow-y: auto; }

.side-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-4);
}

.side-title { font-family: var(--font-display); font-size: var(--text-sm); margin: 0 0 var(--space-3) 0; }

.legend-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  border: none;
  background: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
  transition: background .1s;

  &:hover { background: var(--neutral-25); }
  &.active { background: var(--primary-50); }
}

.legend-dot { width: 10px; height: 10px; border-radius: var(--radius-sm); flex-shrink: 0; }
.legend-name { flex: 1; font-size: var(--text-sm); color: var(--neutral-800); font-weight: 500; }
.legend-count { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); }

.due-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: var(--radius-md);
  border: none;
  background: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
  transition: background .1s;

  &:hover { background: var(--neutral-25); }
}

.due-main { flex: 1; min-width: 0; }
.due-title { display: block; font-size: var(--text-sm); font-weight: 500; color: var(--neutral-900); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.due-sub { display: block; font-size: var(--text-xs); color: var(--neutral-500); margin-top: 1px; }

.due-tag {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 600;
  flex-shrink: 0;

  &.urgent { color: var(--danger-base); }
  &.soon { color: var(--warning-dark); }
  &.safe { color: var(--neutral-500); }
}

/* ── Responsive ── */
@media (max-width: 768px) {
  .cal-grid { grid-template-columns: 1fr; }
  .side { flex-direction: row; overflow-x: auto; gap: var(--space-3); }
  .side-card { min-width: 200px; flex-shrink: 0; }

  .toolbar {
    flex-direction: column;
    gap: var(--space-2);
  }

  .toolbar-left,
  .toolbar-right { width: 100%; justify-content: center; flex-wrap: wrap; }

  .status-toggles { flex-wrap: wrap; justify-content: center; }
  .tab-bar { overflow-x: auto; }
  .month-label { min-width: 100px; font-size: var(--text-md); }
}
</style>
