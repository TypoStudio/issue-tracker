<template>
  <div class="relative inline-block min-w-0">
    <!-- Trigger: the same pill button design as the ProjectPicker and team selector -->
    <button
      type="button"
      class="value-btn flex items-center gap-2 h-8 box-border px-2.5 border border-solid border-neutral-200 bg-neutral-0 rounded-md text-sm text-neutral-800 min-w-[150px] text-left transition-[border-color,background,box-shadow] duration-100 hover:border-neutral-300 hover:bg-neutral-25 focus-visible:outline-none focus-visible:border-primary-400 focus-visible:shadow-[0_0_0_3px_rgba(var(--primary-rgb),0.12)]"
      @click.stop="toggle"
    >
      <svg
        class="shrink-0"
        :class="active ? 'text-primary-500' : 'text-neutral-500'"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        viewBox="0 0 24 24"
        width="14"
        height="14"
        v-html="actionIcon('calendar')"
      ></svg>
      <span v-if="active" class="text-sm text-neutral-800 font-medium truncate">{{ rangeText }}</span>
      <span v-else class="text-sm text-neutral-600 truncate">{{ t('views.dateFilter.all') }}</span>
      <svg
        class="opacity-40 ml-auto shrink-0"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        viewBox="0 0 24 24"
        width="12"
        height="12"
        v-html="actionIcon('chevron-down')"
      ></svg>
    </button>

    <div
      v-if="open"
      ref="menu"
      class="dropdown absolute top-[calc(100%+4px)] left-0 z-[9999] w-[248px] bg-neutral-0 border border-solid border-neutral-100 rounded-lg shadow-xl p-2"
      @click.stop
    >
      <!-- The shared control: four modes (after/before/on/between) plus presets and an all-time chip -->
      <DateRangeControl v-model:after="draftAfter" v-model:before="draftBefore" allow-clear @apply="open = false" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { formatShortDate } from '@/utils/issue'
import { closedToHalfOpen, halfOpenToClosed } from '@/utils/dateRange'
import DateRangeControl from '@/components/DateRangeControl.vue'

// from/to are inclusive YYYY-MM-DD ('' means unset) and feed the backend's date-overlap filter directly.
// The shared control works in the half-open [after, before), so the two are converted at the boundary.
const props = defineProps<{ from: string; to: string }>()
const emit = defineEmits<{
  'update:from': [value: string]
  'update:to': [value: string]
}>()

const { t } = useI18n()
const open = ref(false)
const menu = ref<HTMLElement | null>(null)

const active = computed(() => !!props.from || !!props.to)
const rangeText = computed(() => {
  const f = props.from ? formatShortDate(props.from) : ''
  const to = props.to ? formatShortDate(props.to) : ''
  if (f && to) return `${f} - ${to}`
  if (f) return `${f} ~`
  if (to) return `~ ${to}`
  return ''
})

// The local half-open draft handed to the control. It syncs both ways with the parent's from/to;
// even though the control emits after and before separately, the watcher flushes once and reads both together, so there's no race.
const draftAfter = ref('')
const draftBefore = ref('')
let seeding = false
const seedDraft = () => {
  seeding = true
  const h = closedToHalfOpen(props.from, props.to)
  draftAfter.value = h.after
  draftBefore.value = h.before
  seeding = false
}
seedDraft()
// Reseed the draft when the parent changes it externally (a reset, say).
watch(() => [props.from, props.to], () => {
  const h = closedToHalfOpen(props.from, props.to)
  if (h.after !== draftAfter.value || h.before !== draftBefore.value) seedDraft()
})
// A draft change is converted to a closed interval and committed live to the parent.
watch([draftAfter, draftBefore], () => {
  if (seeding) return
  const c = halfOpenToClosed(draftAfter.value, draftBefore.value)
  emit('update:from', c.from)
  emit('update:to', c.to)
})


const toggle = () => { open.value = !open.value }
const close = () => { open.value = false }
const onDocClick = (e: MouseEvent) => {
  if (!open.value) return
  const el = (e.target as HTMLElement) || null
  if (el && menu.value && menu.value.contains(el)) return
  // Clicks inside the calendar menu DateField teleports to body don't close it.
  if (el?.closest?.('.df-menu, .dp__outer_menu_wrap, .dp__menu')) return
  close()
}
watch(open, (v) => {
  if (v) document.addEventListener('click', onDocClick)
  else document.removeEventListener('click', onDocClick)
})
onBeforeUnmount(() => document.removeEventListener('click', onDocClick))
</script>

<style scoped lang="scss">
.dropdown { animation: fadeIn 0.12s; }
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
