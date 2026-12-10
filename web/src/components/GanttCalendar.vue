<template>
  <div ref="scrollEl" class="gc-scroll" :class="{ 'gc-dragging': !!drag, 'gc-has-hover': dimOthers && !drag }" @scroll.passive="onScroll">
    <div class="gc-weekdays">
      <span v-for="d in 7" :key="d" class="gc-weekday" :class="{ 'gc-weekday-end': d === 1 || d === 7 }">{{ weekdayLabel(d - 1) }}</span>
    </div>
    <template v-for="w in weeks" :key="w.key">
      <div v-if="w.monthTitle" class="gc-month-title">{{ w.monthTitle }}</div>
      <div class="gc-week" :data-week="w.key" :style="{ height: weekHeight(w) + 'px' }">
        <div
          v-for="d in w.days"
          :key="d.date"
          class="gc-day"
          :class="{ 'gc-day-off': d.weekend || d.holiday, 'gc-day-today': d.date === today, 'gc-day-first': d.day === 1 }"
          :data-date="d.date"
          :title="dayTitle(d) || undefined"
        >
          <span class="gc-day-num">{{ d.day === 1 ? `${d.month + 1}/${d.day}` : d.day }}</span>
          <span v-if="d.holiday" class="gc-day-holiday">{{ d.holiday }}</span>
          <button
            v-for="r in releasesOn(d.date)"
            :key="r.id"
            type="button"
            class="gc-day-release"
            :title="r.title"
            @click="emit('open-release', r.id)"
          >{{ r.code }}</button>
          <span v-for="l in leaves.get(d.date) || []" :key="l.name" class="gc-day-leave">{{ l.label }}</span>
        </div>
        <button
          v-for="b in w.bars"
          :key="b.issue.id"
          type="button"
          class="gc-bar"
          :class="{
            'gc-bar-cont-l': b.contLeft, 'gc-bar-cont-r': b.contRight, 'gc-bar-active': b.issue.id === highlightId,
            'gc-bar-hover': b.issue.id === hoverId, 'gc-bar-unassigned': !b.issue.assigneeId, 'gc-bar-estimated': b.estimated, 'gc-bar-draggable': canDragBar(b.issue), 'gc-bar-origin': drag?.issue.id === b.issue.id && (drag.moved || drag.dropped),
          }"
          :style="{ left: `calc(${(b.col / 7) * 100}% + 2px)`, width: `calc(${(b.span / 7) * 100}% - 4px)`, top: `${DAY_HEAD_PX + b.lane * LANE_PX}px`, ...barPaint(b.issue, b.estimated) }"
          :title="`${b.issue.code} ${b.issue.title} (${b.estimated ? t('views.gantt.byCreatedBar', { start: b.start, end: b.end }) : `${b.start} ~ ${b.end}`})`"
          @pointerdown="onBarPointerDown($event, b.issue)"
          @mouseenter="emit('hover', b.issue.id)"
          @mouseleave="emit('hover', null)"
          @click="onBarClick(b.issue)"
        >
          <span
            v-for="h in hatchesOf(w, b)"
            :key="h.k"
            class="gc-hatch"
            :class="`gc-hatch-${h.kind}`"
            :style="{ left: `${(h.k / b.span) * 100}%`, width: `${100 / b.span}%` }"
          ></span>
          <span v-if="canDragBar(b.issue) && !b.contLeft" class="gc-grip gc-grip-start" data-edge="start"></span>
          <span v-if="assigneeName && assigneeName(b.issue)" class="gc-chip gc-chip-name">{{ assigneeName(b.issue) }}</span>
          <span v-if="b.issue.scheduleDelay?.totalDays" class="gc-chip gc-chip-delay" :title="delayTitle ? delayTitle(b.issue) : ''">+{{ b.issue.scheduleDelay.totalDays }}d</span>
          <span class="gc-bar-code" :class="{ 'gc-chip gc-chip-code': codeColor?.(b.issue) }" :style="codeChipStyle(b.issue)">{{ b.issue.code }}</span>
          <span class="gc-bar-title">{{ b.issue.title }}</span>
          <span v-if="canDragBar(b.issue) && !b.contRight" class="gc-grip gc-grip-end" data-edge="end"></span>
        </button>
        <div
          v-if="targetIn(w)"
          class="gc-target"
          :class="{ 'gc-target-saving': drag?.dropped }"
          :style="{ left: `calc(${(targetIn(w)!.col / 7) * 100}% + 2px)`, width: `calc(${(targetIn(w)!.span / 7) * 100}% - 4px)`, top: `${DAY_HEAD_PX}px` }"
        ></div>
      </div>
    </template>
    <Teleport to="body">
      <div v-if="drag && drag.edge === 'move' && drag.moved && !drag.dropped" class="gc-ghost" :style="ghostStyle">
        <span class="gc-bar-code">{{ drag.issue.code }}</span>
        <span class="gc-bar-title">{{ drag.issue.title }}</span>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
// Calendar mode of the timeline (IST-65): week rows scrolling vertically through consecutive months.
// Issues are drawn as bars across the days they span, packed into lanes per week. The range comes
// from the parent's viewStart/viewEnd, which it extends when this list nears either end.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Issue } from '@/types/issue'
import { toYmd, createdSpan } from '@/utils/workCalendar'
import { getStatusCategory } from '@/utils/issue'

const props = defineProps<{
  issues: Issue[]
  viewStart: Date
  viewEnd: Date
  holidays: Map<string, string>
  today: string
  barColor: (issue: Issue) => string
  highlightId?: string | null
  // The issue under the pointer here or in the parent's list. Other bars dim only when dimOthers
  // (the parent sets it for a hover that came from its list).
  hoverId?: string | null
  dimOthers?: boolean
  // '' works, 'off' not at all, 'part' half/quarter day — hatched inside the bar.
  offKind?: (issue: Issue, date: string) => '' | 'off' | 'part'
  assigneeName?: (issue: Issue) => string
  // Project colour for the code chip — the bar itself is coloured by status, so this tells projects apart.
  codeColor?: (issue: Issue) => string
  delayTitle?: (issue: Issue) => string
  // Drag to reschedule; the parent saves and passes the issue back as savingId until it is done.
  draggable?: boolean
  // Per-bar veto on top of draggable — e.g. issues the user may not edit (IST-72).
  canDrag?: (issue: Issue) => boolean
  savingId?: string | null
  // Per-date notes: assignee leave ("이서연 반일") and release markers.
  leaves?: Map<string, { name: string; label: string }[]>
  releases?: { id: string; code: string; title: string; date: string }[]
  // Place issues with no dates on their creation day (IST-102); those bars are drawn as estimates.
  byCreated?: boolean
}>()
const emit = defineEmits<{
  (e: 'open', issue: Issue): void
  (e: 'extend-prev'): void
  (e: 'extend-next'): void
  (e: 'visible-month', year: number, month: number): void
  (e: 'reschedule', issue: Issue, dates: { startDate: string; endDate: string }): void
  (e: 'open-release', id: string): void
  (e: 'hover', id: string | null): void
}>()
const { t, locale } = useI18n()

const DAY_HEAD_PX = 24
const LANE_PX = 20
const MIN_WEEK_PX = 96

// 2024-01-07 was a Sunday, so index n maps to 2024-01-(7+n).
const weekdayLabel = (d: number) => new Intl.DateTimeFormat(locale.value, { weekday: 'short' }).format(new Date(2024, 0, 7 + d))
const monthTitle = (y: number, m: number) => new Intl.DateTimeFormat(locale.value, { year: 'numeric', month: 'long' }).format(new Date(y, m, 1))

interface CalDay { date: string; day: number; month: number; year: number; weekend: boolean; holiday: string }
interface CalBar { issue: Issue; estimated: boolean; col: number; span: number; lane: number; start: string; end: string; contLeft: boolean; contRight: boolean }
interface CalWeek { key: string; days: CalDay[]; bars: CalBar[]; lanes: number; monthTitle: string }

// Unassigned issues are outlined rather than filled; creation-date estimates get a dashed outline
// over a faint fill so they never pass for a schedule.
const barPaint = (i: Issue, estimated = false) => {
  const c = props.barColor(i)
  if (estimated) return { background: `color-mix(in srgb, ${c} 18%, var(--neutral-0))`, border: `1.5px dashed ${c}`, color: c }
  return i.assigneeId ? { background: c } : { background: 'var(--neutral-0)', border: `1.5px solid ${c}`, color: c }
}
const codeChipStyle = (i: Issue) => {
  const c = props.codeColor?.(i)
  return c ? { background: c } : undefined
}
const hatchesOf = (w: CalWeek, b: CalBar) => {
  if (!props.offKind) return []
  const out: { k: number; kind: string }[] = []
  for (let k = 0; k < b.span; k++) {
    const kind = props.offKind(b.issue, w.days[b.col + k]!.date)
    if (kind) out.push({ k, kind })
  }
  return out
}

const leaves = computed(() => props.leaves ?? new Map<string, { name: string; label: string }[]>())
const releasesOn = (date: string) => (props.releases ?? []).filter((r) => r.date === date)
const dayTitle = (d: { date: string; holiday: string }) =>
  [d.holiday, ...releasesOn(d.date).map((r) => `${r.code} ${r.title}`), ...(leaves.value.get(d.date) || []).map((l) => l.label)].filter(Boolean).join('\n')

// ── Drag to reschedule ──
// The bar moves both dates; its left/right grip moves only the start/end date. While dragging, the
// grabbed bar floats under the pointer (a ghost), the original stays dimmed in place, and the dates
// it would land on are drawn as dashed outlines. The layout of the real bars never changes mid-drag —
// re-laying them out destroyed the grabbed element when it crossed a week and cut the drag short.
// The day under the pointer is found by hit-testing the day cells, so a drag can cross weeks.
type Edge = 'move' | 'start' | 'end'
interface DragState {
  issue: Issue; edge: Edge; origin: string; delta: number
  x: number; y: number; grabX: number; grabY: number; width: number
  moved: boolean; dropped: boolean
}
const drag = ref<DragState | null>(null)
let suppressClick = false

const dayAt = (x: number, y: number) => {
  for (const el of document.elementsFromPoint(x, y)) {
    const date = (el as HTMLElement).dataset?.date
    if (date) return date
  }
  return null
}
const diffDays = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)
const shift = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00`)
  d.setDate(d.getDate() + n)
  return toYmd(d)
}

const canDragBar = (issue: Issue) => !!props.draggable && (!props.canDrag || props.canDrag(issue))

const onBarPointerDown = (ev: PointerEvent, issue: Issue) => {
  if (!canDragBar(issue) || props.savingId || ev.button !== 0) return
  const origin = dayAt(ev.clientX, ev.clientY)
  if (!origin || !datesOf(issue)) return
  ev.preventDefault() // no text selection while dragging
  const edge = ((ev.target as HTMLElement).dataset.edge as Edge | undefined) || 'move'
  const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  drag.value = {
    issue, edge, origin, delta: 0,
    x: ev.clientX, y: ev.clientY, grabX: ev.clientX - rect.left, grabY: ev.clientY - rect.top, width: rect.width,
    moved: false, dropped: false,
  }
  const onMove = (e: PointerEvent) => {
    const d = drag.value
    if (!d || d.dropped) return
    d.x = e.clientX
    d.y = e.clientY
    if (Math.abs(e.clientX - ev.clientX) + Math.abs(e.clientY - ev.clientY) > 3) d.moved = true
    const at = dayAt(e.clientX, e.clientY)
    if (at) d.delta = diffDays(d.origin, at)
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    const d = drag.value
    if (!d) return
    if (d.moved) suppressClick = true // the click that follows a drag must not open the issue
    if (!d.delta) { drag.value = null; return }
    // The dashed target stays until the parent has finished (saved, or cancelled at the quota check).
    d.dropped = true
    emit('reschedule', issue, previewDates(issue, d)!)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}
watch(() => props.savingId, (now, before) => {
  if (before && !now) drag.value = null
})

const onBarClick = (issue: Issue) => {
  if (suppressClick) { suppressClick = false; return }
  emit('open', issue)
}

const previewDates = (issue: Issue, d: DragState) => {
  const base = datesOf(issue)
  if (!base) return null
  const [s, e] = base
  if (d.edge === 'move') return { startDate: shift(s, d.delta), endDate: shift(e, d.delta) }
  if (d.edge === 'start') { const ns = shift(s, d.delta); return { startDate: ns > e ? e : ns, endDate: e } }
  const ne = shift(e, d.delta)
  return { startDate: s, endDate: ne < s ? s : ne }
}

// Where the dragged issue would land, cut into per-week dashed segments.
const target = computed(() => {
  const d = drag.value
  return d && d.delta ? previewDates(d.issue, d) : null
})
const targetIn = (w: CalWeek) => {
  const tg = target.value
  if (!tg) return null
  const ws = w.days[0]!.date
  const we = w.days[6]!.date
  if (tg.endDate < ws || tg.startDate > we) return null
  const col = w.days.findIndex((x) => x.date === (tg.startDate < ws ? ws : tg.startDate))
  const last = w.days.findIndex((x) => x.date === (tg.endDate > we ? we : tg.endDate))
  return { col, span: last - col + 1 }
}
const ghostStyle = computed(() => {
  const d = drag.value
  if (!d) return {}
  return { left: `${d.x - d.grabX}px`, top: `${d.y - d.grabY}px`, width: `${d.width}px`, background: props.barColor(d.issue) }
})

const datesOf = (i: Issue): [string, string] | null => baseDates(i) ?? (props.byCreated ? createdSpan(i) : null)

// Stored dates, matching the timeline: todo items without dates show on their creation day.
const baseDates = (i: Issue): [string, string] | null => {
  let s = i.startDate
  let e = i.endDate
  if ((!s || !e) && getStatusCategory(i.status) === 'todo' && i.createdAt) {
    const created = i.createdAt.slice(0, 10)
    s = s || created
    e = e || created
  }
  if (!s || !e) return null
  return e < s ? [s, s] : [s, e]
}

const weeks = computed<CalWeek[]>(() => {
  const first = new Date(props.viewStart)
  first.setDate(first.getDate() - first.getDay())
  const last = new Date(props.viewEnd)
  const spans = props.issues.map((i) => ({ issue: i, d: datesOf(i) })).filter((x) => x.d) as { issue: Issue; d: [string, string] }[]
  const out: CalWeek[] = []
  for (const cur = new Date(first); cur <= last; cur.setDate(cur.getDate() + 7)) {
    const days: CalDay[] = []
    for (let k = 0; k < 7; k++) {
      const d = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + k)
      const date = toYmd(d)
      days.push({ date, day: d.getDate(), month: d.getMonth(), year: d.getFullYear(), weekend: k === 0 || k === 6, holiday: props.holidays.get(date) || '' })
    }
    const ws = days[0]!.date
    const we = days[6]!.date
    // Longest first within the same start, then greedy lanes: the first lane free over the whole span.
    const segs = spans
      .filter(({ d }) => d[0] <= we && d[1] >= ws)
      .map(({ issue, d }) => {
        const s = d[0] < ws ? ws : d[0]
        const e = d[1] > we ? we : d[1]
        const col = days.findIndex((x) => x.date === s)
        const end = days.findIndex((x) => x.date === e)
        return { issue, estimated: !baseDates(issue), col, span: end - col + 1, start: d[0], end: d[1], contLeft: d[0] < ws, contRight: d[1] > we }
      })
      .sort((a, b) => a.col - b.col || b.span - a.span)
    const laneEnds: number[] = []
    const bars: CalBar[] = segs.map((s) => {
      let lane = laneEnds.findIndex((endCol) => endCol < s.col)
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(0) }
      laneEnds[lane] = s.col + s.span - 1
      return { ...s, lane }
    })
    const firstOfMonth = days.find((x) => x.day === 1)
    out.push({
      key: ws,
      days,
      bars,
      lanes: laneEnds.length,
      monthTitle: firstOfMonth ? monthTitle(firstOfMonth.year, firstOfMonth.month) : '',
    })
  }
  return out
})

const weekHeight = (w: CalWeek) => Math.max(MIN_WEEK_PX, DAY_HEAD_PX + w.lanes * LANE_PX + 6)

// ── scrolling ──
const scrollEl = ref<HTMLElement | null>(null)
const EDGE_PX = 240
let waitingPrev = false
let waitingNext = false

const reportVisibleMonth = () => {
  const el = scrollEl.value
  if (!el) return
  const rows = el.querySelectorAll<HTMLElement>('.gc-week')
  const top = el.scrollTop + 40
  for (const row of rows) {
    if (row.offsetTop + row.offsetHeight > top) {
      const w = weeks.value.find((x) => x.key === row.dataset.week)
      const mid = w?.days[3]
      if (mid) emit('visible-month', mid.year, mid.month)
      return
    }
  }
}

const onScroll = () => {
  const el = scrollEl.value
  if (!el) return
  reportVisibleMonth()
  if (!waitingPrev && el.scrollTop < EDGE_PX) {
    waitingPrev = true
    emit('extend-prev')
  }
  if (!waitingNext && el.scrollTop + el.clientHeight > el.scrollHeight - EDGE_PX) {
    waitingNext = true
    emit('extend-next')
  }
}

// Keep what the user sees in place when the weeks change: prepended months, or rows above the
// viewport growing/shrinking as issues load. The top visible week is the anchor — its distance from
// the viewport top is noted before the DOM updates and restored after. The browser's own scroll
// anchoring is off (overflow-anchor: none); with both, a prepend was corrected twice and the view
// jumped back down to where it started.
let anchor: { key: string; offset: number } | null = null
watch(weeks, () => {
  const el = scrollEl.value
  anchor = null
  if (!el) return
  for (const row of el.querySelectorAll<HTMLElement>('.gc-week')) {
    if (row.offsetTop + row.offsetHeight > el.scrollTop) {
      anchor = { key: row.dataset.week || '', offset: row.offsetTop - el.scrollTop }
      break
    }
  }
}, { flush: 'pre' })
watch(weeks, () => {
  const el = scrollEl.value
  const row = anchor && el?.querySelector<HTMLElement>(`.gc-week[data-week="${anchor.key}"]`)
  if (el && row && anchor) {
    const top = row.offsetTop - anchor.offset
    if (Math.abs(top - el.scrollTop) > 1) el.scrollTop = top
  }
  anchor = null
  waitingPrev = false
  waitingNext = false
}, { flush: 'post' })

const scrollToDate = (date: string, behavior: ScrollBehavior = 'smooth') => {
  const el = scrollEl.value
  const w = weeks.value.find((x) => x.days[0]!.date <= date && x.days[6]!.date >= date)
  const row = w && el?.querySelector<HTMLElement>(`.gc-week[data-week="${w.key}"]`)
  if (!el || !row) return
  // Leave the month title above the row visible when the row starts a month.
  el.scrollTo({ top: Math.max(0, row.offsetTop - 64), behavior })
}

defineExpose({ scrollToDate })
</script>

<style scoped lang="scss">
.gc-scroll {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overflow-anchor: none;
  position: relative;
}
.gc-weekdays {
  position: sticky;
  top: 0;
  z-index: 2;
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  background: var(--neutral-25);
  border-bottom: 1px solid var(--neutral-100);
}
.gc-weekday {
  padding: var(--space-2) 0;
  text-align: center;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  &.gc-weekday-end { color: var(--danger-base); opacity: .7; }
}
.gc-month-title {
  padding: var(--space-3) var(--space-3) var(--space-1);
  font-size: var(--text-md);
  font-weight: 700;
  color: var(--neutral-800);
}
.gc-week {
  position: relative;
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  border-bottom: 1px solid var(--neutral-100);
}
.gc-day {
  border-right: 1px solid var(--neutral-50);
  padding: 4px 6px;
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  &:last-child { border-right: none; }
  &.gc-day-off { background: color-mix(in srgb, var(--danger-base) 4%, transparent); }
  &.gc-day-first { box-shadow: inset 2px 0 0 var(--neutral-300); }
  &.gc-day-today {
    background: var(--primary-50);
    .gc-day-num { color: var(--primary-600); font-weight: 700; }
  }
}
.gc-day-num {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-700);
  line-height: 16px;
  .gc-day-off & { color: var(--danger-base); opacity: .75; }
}
.gc-day-holiday {
  font-size: var(--text-xxs);
  color: var(--danger-base);
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gc-bar {
  position: absolute;
  height: 17px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--neutral-0);
  font-size: var(--text-xxs);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  &:hover { filter: brightness(1.1); }
  // A bar that carries on from the previous / into the next week has a square end.
  &.gc-bar-cont-l { border-top-left-radius: 0; border-bottom-left-radius: 0; }
  &.gc-bar-cont-r { border-top-right-radius: 0; border-bottom-right-radius: 0; }
  &.gc-bar-active { box-shadow: 0 0 0 2px var(--primary-300); }
}
.gc-bar-code { font-weight: 700; flex-shrink: 0; }
.gc-bar-hover {
  box-shadow: 0 0 0 2px var(--primary-500);
  filter: brightness(1.1);
  z-index: 1;
}
.gc-has-hover .gc-bar:not(.gc-bar-hover) { opacity: .45; }
.gc-bar-unassigned .gc-chip-name { display: none; }
// Days the assignee does not (fully) work, hatched inside the bar.
.gc-hatch {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
  &.gc-hatch-off { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--neutral-0) 50%, transparent) 0 3px, transparent 3px 7px); }
  &.gc-hatch-part { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--neutral-0) 28%, transparent) 0 3px, transparent 3px 9px); }
  .gc-bar-unassigned &.gc-hatch-off { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--neutral-400) 35%, transparent) 0 3px, transparent 3px 7px); }
}
.gc-chip {
  position: relative;
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xxs);
  line-height: 13px;
  font-weight: 600;
}
.gc-chip-name { background: color-mix(in srgb, var(--neutral-0) 25%, transparent); }
.gc-chip-code { color: var(--neutral-0); box-shadow: 0 0 0 1px color-mix(in srgb, var(--neutral-0) 45%, transparent); }
.gc-chip-delay { background: var(--danger-base); color: var(--neutral-0); font-weight: 700; }
.gc-bar-code, .gc-bar-title { position: relative; }
.gc-bar-draggable { cursor: grab; touch-action: none; user-select: none; }
.gc-bar-origin { opacity: .35; }
.gc-dragging, .gc-dragging .gc-bar { cursor: grabbing; }
// Where the dragged issue would land.
.gc-target {
  position: absolute;
  height: 17px;
  z-index: 1;
  border: 1.5px dashed var(--primary-500);
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--primary-500) 10%, transparent);
  pointer-events: none;
  overflow: hidden;
}
// Saving after a drop: a light sweep over the target until the save and the reload are done.
.gc-target-saving::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--primary-500) 25%, transparent) 50%, transparent 100%);
  animation: gc-saving-wave 1s linear infinite;
}
// The grabbed bar, following the pointer above everything.
.gc-ghost {
  position: fixed;
  z-index: 3000;
  height: 17px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  color: var(--neutral-0);
  font-size: var(--text-xxs);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  pointer-events: none;
  box-shadow: var(--shadow-md);
  opacity: .9;
}
.gc-dragging { user-select: none; }
.gc-grip {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: ew-resize;
  &.gc-grip-start { left: 0; }
  &.gc-grip-end { right: 0; }
}
@keyframes gc-saving-wave {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(100%); }
}
.gc-day-release {
  border: none;
  padding: 0 4px;
  border-radius: var(--radius-sm);
  background: var(--primary-50);
  color: var(--primary-600);
  font-size: var(--text-xxs);
  font-weight: 600;
  line-height: 16px;
  cursor: pointer;
  flex-shrink: 0;
}
.gc-day-leave {
  font-size: var(--text-xxs);
  line-height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-sm);
  color: var(--neutral-700);
  background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--warning-base) 25%, transparent) 0 3px, transparent 3px 7px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.gc-bar-title { overflow: hidden; text-overflow: ellipsis; }
</style>
