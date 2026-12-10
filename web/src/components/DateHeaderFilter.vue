<template>
  <div ref="wrapRef" class="dhf-wrap" @click.stop>
    <button
      ref="btnRef"
      type="button"
      class="dhf-btn"
      :class="{ active: isActive }"
      :title="title"
      @click.stop="toggle"
    >
      <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('filter')"></svg>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        class="dhf-pop hf-dropdown-fixed"
        :style="{ top: pos.top + 'px', left: pos.left + 'px' }"
        @click.stop
      >
        <DateRangeControl v-model:after="draftAfter" v-model:before="draftBefore" @apply="apply" />

        <div class="dhf-actions">
          <button type="button" class="dhf-clear" @click="clear">{{ t('views.dateFilter.clear') }}</button>
          <button type="button" class="dhf-apply" @click="apply">{{ t('views.dateFilter.apply') }}</button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import DateRangeControl from '@/components/DateRangeControl.vue'
import { actionIcon } from '@/utils/uiIcons'
const { t } = useI18n()

const props = withDefaults(defineProps<{
  after: string   // YYYY-MM-DD or ''  (반개구간 시작, inclusive)
  before: string  // YYYY-MM-DD or ''  (반개구간 끝, exclusive)
  open: boolean
  title?: string
}>(), { title: '' })

const emit = defineEmits<{
  'update:after': [value: string]
  'update:before': [value: string]
  'update:open': [value: boolean]
}>()

const isActive = computed(() => !!props.after || !!props.before)

// ── Local draft — DateRangeControl keeps it half-open, and Apply commits it to the parent ──
const draftAfter = ref('')
const draftBefore = ref('')
const syncDraftFromProps = () => {
  draftAfter.value = props.after
  draftBefore.value = props.before
}

const commit = (after: string, before: string) => {
  emit('update:after', after)
  emit('update:before', before)
  emit('update:open', false)
}

const apply = () => commit(draftAfter.value, draftBefore.value)
const clear = () => commit('', '')

const toggle = () => emit('update:open', !props.open)

// ── teleport positioning (mirrors HeaderFilter) ──
const wrapRef = ref<HTMLElement | null>(null)
const btnRef = ref<HTMLButtonElement | null>(null)
const pos = ref({ top: 0, left: 0 })
const POP_W = 236
const updatePos = () => {
  const el = btnRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const margin = 16
  let left = rect.right - POP_W
  if (left < margin) left = margin
  if (left + POP_W > window.innerWidth - margin) left = window.innerWidth - margin - POP_W
  pos.value = { top: rect.bottom + 4, left }
}

const onDocClick = (e: MouseEvent) => {
  if (!props.open) return
  const target = e.target as HTMLElement
  // Ignore clicks inside the popover (.dhf-pop) and inside the calendar menu DateField teleports to body
  // (.dp__*/.df-menu), so picking a date doesn't close the popover.
  if (target?.closest?.('.dhf-pop, .df-menu, .dp__outer_menu_wrap, .dp__menu')) return
  if (wrapRef.value && !wrapRef.value.contains(target)) emit('update:open', false)
}
const onKeydown = (e: KeyboardEvent) => {
  if (props.open && e.key === 'Escape') emit('update:open', false)
}

onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', updatePos, true)
  window.addEventListener('resize', updatePos)
})
onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', updatePos, true)
  window.removeEventListener('resize', updatePos)
})

watch(() => props.open, async (v) => {
  if (v) {
    syncDraftFromProps()
    await nextTick()
    updatePos()
  }
})
</script>

<style scoped>
.dhf-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.dhf-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--neutral-300);
  border-radius: 3px;
  cursor: pointer;

  &:hover { background: var(--primary-50); color: var(--primary-500); }
  &.active { color: var(--primary-500); background: var(--primary-50); }
}

.dhf-pop {
  position: fixed;
  width: 236px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: var(--space-2);
  z-index: 9999;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.dhf-actions {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
  border-top: 1px solid var(--neutral-100);
  padding-top: var(--space-2);

  & button {
    padding: 4px 12px;
    border-radius: var(--radius-md);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
}
.dhf-clear {
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-700);

  &:hover { background: var(--neutral-50); }
}
.dhf-apply {
  border: 1px solid var(--primary-500);
  background: var(--primary-500);
  color: var(--neutral-0);

  &:hover { background: var(--primary-600); border-color: var(--primary-600); }
}
</style>
