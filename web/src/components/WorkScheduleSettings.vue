<template>
  <div class="grid gap-3">
    <div class="flex items-center gap-3 flex-wrap">
      <span class="text-sm text-neutral-600 min-w-[96px]">{{ t('views.userProfile.workSchedule.weekdays') }}</span>
      <div class="inline-flex gap-1" role="group">
        <button
          v-for="d in WEEK_ORDER"
          :key="d"
          type="button"
          class="w-[34px] h-[30px] rounded-md border border-solid text-sm p-0"
          :class="weekdays.includes(d) ? 'bg-primary text-white border-primary' : 'bg-neutral-0 text-neutral-500 border-neutral-200 hover:bg-neutral-50'"
          :aria-pressed="weekdays.includes(d)"
          :disabled="saving"
          @click="toggleWeekday(d)"
        >{{ weekdayLabel(d) }}</button>
      </div>
    </div>

    <p class="up-token-help m-0">{{ t('views.userProfile.workSchedule.help') }}</p>

    <div class="border border-solid border-neutral-200 rounded-md p-3 max-w-[420px]">
      <div class="flex items-center justify-between mb-2">
        <button type="button" class="btn btn-text btn-sm" :aria-label="t('views.userProfile.workSchedule.prevMonth')" @click="shiftMonth(-1)">&lsaquo;</button>
        <span class="text-sm font-semibold text-neutral-800">{{ monthLabel }}</span>
        <button type="button" class="btn btn-text btn-sm" :aria-label="t('views.userProfile.workSchedule.nextMonth')" @click="shiftMonth(1)">&rsaquo;</button>
      </div>
      <div class="grid grid-cols-7 gap-1 text-center">
        <span v-for="d in 7" :key="'h' + d" class="text-xs text-neutral-500 py-1">{{ weekdayLabel(d - 1) }}</span>
        <span v-for="n in leadingBlanks" :key="'b' + n"></span>
        <button
          v-for="cell in cells"
          :key="cell.date"
          type="button"
          class="ws-day relative h-[38px] rounded-md border border-solid text-sm p-0 leading-none"
          :class="cellClass(cell)"
          :title="cellTitle(cell)"
          :disabled="saving"
          @click="toggleDate(cell)"
        >
          {{ cell.day }}
          <span v-if="cell.override && cell.override !== 'work'" class="absolute bottom-[3px] inset-x-0 text-[10px] leading-none">{{ LEAVE_SHORT[cell.override] }}</span>
          <span v-if="cell.override" class="absolute top-[3px] right-[4px] w-[5px] h-[5px] rounded-full bg-primary"></span>
        </button>
      </div>
      <div class="flex flex-wrap gap-3 mt-3 text-xs text-neutral-600">
        <span class="inline-flex items-center gap-1"><i class="ws-swatch bg-neutral-0 border-neutral-300"></i>{{ t('views.userProfile.workSchedule.legendWork') }}</span>
        <span class="inline-flex items-center gap-1"><i class="ws-swatch bg-neutral-100 border-neutral-200"></i>{{ t('views.userProfile.workSchedule.legendOff') }}</span>
        <span class="inline-flex items-center gap-1"><i class="ws-swatch bg-danger-light border-danger-light"></i>{{ t('views.userProfile.workSchedule.legendHoliday') }}</span>
        <span class="inline-flex items-center gap-1"><i class="ws-swatch bg-warning-light border-warning-light"></i>{{ t('views.userProfile.workSchedule.legendPartial') }}</span>
        <span class="inline-flex items-center gap-1"><i class="inline-block w-[6px] h-[6px] rounded-full bg-primary"></i>{{ t('views.userProfile.workSchedule.legendOverride') }}</span>
      </div>
    </div>

    <div v-if="upcoming.length" class="flex flex-wrap gap-1.5">
      <span v-for="o in upcoming" :key="o.date" class="pill pill-sm inline-flex items-center gap-1">
        {{ o.date }} · {{ o.value === 'work' ? t('views.userProfile.workSchedule.work') : LEAVE_SHORT[o.value] }}
        <button type="button" class="border-none bg-transparent p-0 text-neutral-500 hover:text-danger" :aria-label="t('common.delete')" :disabled="saving" @click="removeOverride(o.date)">&times;</button>
      </span>
    </div>
    <p v-if="error" class="up-pw-error m-0">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { patch as apiPatch } from '@/api/client'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { LEAVE_CYCLE, baseDayKind, isWorkDay, toYmd, type WorkCalendarInput, type WorkDayKind, type WorkDayOverride } from '@/utils/workCalendar'

// Without `member` it edits the signed-in user's own schedule (profile). With it, a master/leader/org
// admin edits that member's schedule from user management. The host draws the Save button in its own
// style (profile action row, modal footer) and drives it through the exposed `save`/`dirty`/`saving`/`justSaved`.
const props = defineProps<{ member?: { userId: string; workWeekdays?: number[]; workDayOverrides?: Record<string, WorkDayOverride> } }>()
const emit = defineEmits<{ (e: 'saved', value: { workWeekdays: number[]; workDayOverrides: Record<string, WorkDayOverride> }): void }>()

const { t, locale } = useI18n()
const authStore = useAuthStore()
const orgStore = useOrgStore()
const local = ref(props.member ? { workWeekdays: props.member.workWeekdays, workDayOverrides: props.member.workDayOverrides } : null)

// Monday-first for the toggle row, matching how a work week is read.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
// Leave shown as time off: full day, half day (4h), quarter day (2h).
const LEAVE_SHORT: Record<string, string> = { off: '1d', half: '4h', quarter: '2h' }

const saving = ref(false)
const error = ref<string | null>(null)
// Brief "saved" confirmation after a successful save.
const justSaved = ref(false)
let savedTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(savedTimer))

const source = computed(() => local.value ?? authStore.currentUser)
// Edits stay in this draft until the Save button sends them in one request.
const draftWeekdays = ref<number[] | null>(null)
const draftOverrides = ref<Record<string, WorkDayOverride> | null>(null)
const weekdays = computed(() => draftWeekdays.value ?? (source.value?.workWeekdays?.length ? source.value.workWeekdays : [1, 2, 3, 4, 5]))
const overrides = computed(() => draftOverrides.value ?? source.value?.workDayOverrides ?? {})
const dirty = computed(() => draftWeekdays.value !== null || draftOverrides.value !== null)
const holidays = computed(() => new Map((orgStore.activeMembership?.holidays ?? []).map((h) => [h.date, h.name])))
const cal = computed<WorkCalendarInput>(() => ({ weekdays: weekdays.value, overrides: overrides.value, holidays: holidays.value }))

// 2024-01-07 was a Sunday, so day index n maps to 2024-01-(7+n).
const weekdayLabel = (d: number) =>
  new Intl.DateTimeFormat(locale.value, { weekday: 'short' }).format(new Date(2024, 0, 7 + d))

const today = toYmd(new Date())
const month = ref(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
const shiftMonth = (n: number) => { month.value = new Date(month.value.getFullYear(), month.value.getMonth() + n, 1) }
const monthLabel = computed(() => new Intl.DateTimeFormat(locale.value, { year: 'numeric', month: 'long' }).format(month.value))
const leadingBlanks = computed(() => month.value.getDay())

interface Cell { date: string; day: number; base: WorkDayKind; work: boolean; override?: WorkDayOverride }
const cells = computed<Cell[]>(() => {
  const y = month.value.getFullYear()
  const m = month.value.getMonth()
  const days = new Date(y, m + 1, 0).getDate()
  return Array.from({ length: days }, (_, i) => {
    const date = toYmd(new Date(y, m, i + 1))
    return { date, day: i + 1, base: baseDayKind(date, cal.value), work: isWorkDay(date, cal.value), override: overrides.value[date] }
  })
})

const cellClass = (c: Cell) => [
  c.override === 'half' || c.override === 'quarter' ? 'bg-warning-light text-neutral-800 border-warning-light'
    : c.work ? 'bg-neutral-0 text-neutral-800 border-neutral-200 hover:bg-neutral-50'
    : c.base === 'holiday' ? 'bg-danger-light text-danger border-danger-light'
      : 'bg-neutral-100 text-neutral-400 border-neutral-100',
  c.date === today ? 'font-bold outline outline-1 outline-primary' : '',
]

const cellTitle = (c: Cell) => {
  const parts = [holidays.value.get(c.date) || '']
  if (c.override) parts.push(t(`views.userProfile.workSchedule.${c.override}`))
  return parts.filter(Boolean).join(' · ')
}

const upcoming = computed(() =>
  Object.entries(overrides.value)
    .filter(([d]) => d >= today)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value })))

async function save() {
  const body: { workWeekdays?: number[]; workDayOverrides?: Record<string, WorkDayOverride> } = {}
  if (draftWeekdays.value) body.workWeekdays = draftWeekdays.value
  if (draftOverrides.value) body.workDayOverrides = draftOverrides.value
  saving.value = true
  error.value = null
  justSaved.value = false
  clearTimeout(savedTimer)
  try {
    if (props.member && local.value) {
      await apiPatch(`/orgs/${orgStore.activeOrgId}/members/${encodeURIComponent(props.member.userId)}/work-schedule`, body)
      Object.assign(local.value, body)
    } else {
      await apiPatch('/auth/me', body)
      if (authStore.currentUser) Object.assign(authStore.currentUser, body)
    }
    draftWeekdays.value = null
    draftOverrides.value = null
    emit('saved', { workWeekdays: weekdays.value, workDayOverrides: overrides.value })
    justSaved.value = true
    savedTimer = setTimeout(() => { justSaved.value = false }, 2000)
  } catch (err: any) {
    error.value = err?.message || t('views.userProfile.workSchedule.saveFailed')
  } finally {
    saving.value = false
  }
}

defineExpose({ save, dirty, saving, justSaved })

function toggleWeekday(d: number) {
  const next = weekdays.value.includes(d) ? weekdays.value.filter((x) => x !== d) : [...weekdays.value, d]
  if (!next.length) return // at least one work day
  draftWeekdays.value = next.sort((a, b) => a - b)
  justSaved.value = false
}

// A work day cycles full-day → half-day → quarter-day (2h) leave → back to normal. A day off
// (weekend, holiday) toggles to an extra work day and back.
function toggleDate(c: Cell) {
  const next = { ...overrides.value }
  const cycle: WorkDayOverride[] = c.base === 'work' ? LEAVE_CYCLE : ['work']
  const i = c.override ? cycle.indexOf(c.override) : -1
  const value = cycle[i + 1]
  if (value) next[c.date] = value
  else delete next[c.date]
  draftOverrides.value = next
  justSaved.value = false
}

function removeOverride(date: string) {
  const next = { ...overrides.value }
  delete next[date]
  draftOverrides.value = next
  justSaved.value = false
}
</script>

<style scoped lang="scss">
.ws-swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid;
}
</style>
