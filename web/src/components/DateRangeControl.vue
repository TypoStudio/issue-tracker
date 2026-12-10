<template>
  <div class="drc">
    <!-- Modes: after / before / on / between -->
    <div class="drc-modes">
      <button
        v-for="m in DATE_FILTER_MODES"
        :key="m"
        type="button"
        class="drc-mode"
        :class="{ on: mode === m }"
        @click="setMode(m)"
      >{{ t(`views.dateFilter.mode.${m}`) }}</button>
    </div>

    <!-- Date inputs (the form-standard DateField). between puts from/to on one row as a 2-column grid. -->
    <div class="drc-dates" :class="{ 'is-between': mode === 'between' }">
      <label class="drc-field">
        <span>{{ mode === 'between' ? t('views.dateFilter.from') : t('views.dateFilter.date') }}</span>
        <DateField :model-value="d1" compact :max-date="mode === 'between' ? (d2 || undefined) : undefined" @update:model-value="setD1" />
      </label>
      <label v-if="mode === 'between'" class="drc-field">
        <span>{{ t('views.dateFilter.to') }}</span>
        <DateField :model-value="d2" compact :min-date="d1 || undefined" @update:model-value="setD2" />
      </label>
    </div>

    <!-- Preset chips (plus an "all time" chip when allowClear is set) -->
    <div class="drc-presets">
      <button v-for="p in PERIOD_PRESETS" :key="p.key" type="button" @click="applyPreset(p.key)">
        {{ t(p.i18n) }}
      </button>
      <button
        v-if="allowClear"
        type="button"
        class="drc-preset-all"
        :class="{ on: !after && !before }"
        @click="clearRange"
      >{{ t('views.dateFilter.all') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
// Shared date-range control — four modes (after/before/on/between) plus presets.
// The canonical model is the half-open [after, before) (before is exclusive), shared by the column header filter, CSV export and the period filter.
// v-model:after / v-model:before update live; clicking a preset also emits apply, which the container uses to close itself.
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DateField from '@/components/DateField.vue'
import {
  DATE_FILTER_MODES, PERIOD_PRESETS, presetHalfOpen, modeToHalfOpen, halfOpenToMode,
  type DateFilterMode, type PeriodPresetKey,
} from '@/utils/dateRange'

// allowClear: shows an "all time" (unbounded) chip in the preset row.
const props = defineProps<{ after: string; before: string; allowClear?: boolean }>()
const emit = defineEmits<{
  'update:after': [value: string]
  'update:before': [value: string]
  apply: []
}>()

const { t } = useI18n()

// Source of truth: the mode plus the entered dates. Emission happens only on user action
// (setMode/setD1/setD2/applyPreset); syncing from parent props (syncFromProps) refreshes the display without emitting back, so an echo can't resurrect an emptied range.
const mode = ref<DateFilterMode>('after')
const d1 = ref<string>('')
const d2 = ref<string>('')

function emitRange() {
  const r = modeToHalfOpen(mode.value, d1.value, d2.value)
  emit('update:after', r.after)
  emit('update:before', r.before)
}
function setMode(m: DateFilterMode) { mode.value = m; emitRange() }
function setD1(v: string | null | undefined) { d1.value = v || ''; emitRange() }
function setD2(v: string | null | undefined) { d2.value = v || ''; emitRange() }

function applyPreset(key: PeriodPresetKey) {
  const r = presetHalfOpen(key)
  const drv = halfOpenToMode(r.after, r.before)
  mode.value = drv.mode
  d1.value = drv.d1
  d2.value = drv.d2
  emit('update:after', r.after)
  emit('update:before', r.before)
  emit('apply')
}

// "All time" — clear both bounds and emit apply, just like a preset.
function clearRange() {
  mode.value = 'after'
  d1.value = ''
  d2.value = ''
  emit('update:after', '')
  emit('update:before', '')
  emit('apply')
}

// External after/before → restore the display (mode + dates) only. Skipped when it already matches.
function syncFromProps() {
  const cur = modeToHalfOpen(mode.value, d1.value, d2.value)
  if (cur.after === (props.after || '') && cur.before === (props.before || '')) return
  const drv = halfOpenToMode(props.after || '', props.before || '')
  mode.value = drv.mode
  d1.value = drv.d1
  d2.value = drv.d2
}
syncFromProps()
watch(() => [props.after, props.before], syncFromProps)
</script>

<style scoped lang="scss">
.drc { display: flex; flex-direction: column; gap: var(--space-2); }

.drc-modes {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 2px;
  background: var(--neutral-100);
  border-radius: var(--radius-md);
  padding: 2px;
}
.drc-mode {
  padding: 4px 0;
  border: none;
  background: transparent;
  border-radius: calc(var(--radius-md) - 2px);
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  cursor: pointer;

  &:hover { color: var(--neutral-900); }
  &.on { background: var(--neutral-0); color: var(--primary-600); font-weight: 500; box-shadow: var(--shadow-sm); }
}

/* from/to sit on one row. In between mode they're side by side in a 2-column grid; minmax(0,1fr) lets the cells shrink inside a narrow popover. */
.drc-dates { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2); }
.drc-dates.is-between { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.drc-field {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
/* Force the VueDatePicker input to fill its cell rather than insisting on its own width. */
.drc-field :deep(.dp__main) { width: 100%; }
.drc-field :deep(.df-input) { width: 100%; min-width: 0; box-sizing: border-box; }

.drc-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;

  & button {
    padding: 3px 8px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-full);
    background: var(--neutral-0);
    font: inherit;
    font-size: var(--text-xs);
    color: var(--neutral-700);
    cursor: pointer;

    &:hover { border-color: var(--primary-300); color: var(--primary-600); background: var(--primary-50); }
  }

  /* The "all time" chip — filled with primary when active, to set it apart from the presets */
  & .drc-preset-all.on {
    border-color: var(--primary-500);
    background: var(--primary-50);
    color: var(--primary-700);
    font-weight: 500;
  }
}
</style>
