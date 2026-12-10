<template>
  <!-- popup mode: self-positioning teleport with viewport-aware max-height -->
  <Teleport v-if="popup" to="body">
    <div v-if="open" class="sd-overlay" @click="emit('close')">
      <div
        class="sd-popup"
        :style="popupStyle"
        @click.stop
      >
        <button
          v-for="s in opts"
          :key="s"
          type="button"
          class="status-drop-item"
          :class="{ active: modelValue === s }"
          @click="onSelect(s)"
        >
          <span class="pill pill-lg" :style="pillStyle(s)">
            <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[s] || 'currentColor' }" v-html="statusCatIcon(s)"></svg>
            <span>{{ statusLabelMap[s] || s }}</span>
          </span>
        </button>
      </div>
    </div>
  </Teleport>

  <!-- legacy inline / items-only mode -->
  <div v-else-if="open" class="status-dropdown" :class="[alignEnd ? 'status-dropdown-end' : '', itemsOnly ? 'items-only' : '']" @click.stop>
    <button
      v-for="s in opts"
      :key="s"
      type="button"
      class="status-drop-item"
      :class="{ active: modelValue === s }"
      @click="onSelect(s)"
    >
      <span class="pill pill-lg" :style="pillStyle(s)">
        <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[s] || 'currentColor' }" v-html="statusCatIcon(s)"></svg>
        <span>{{ statusLabelMap[s] || s }}</span>
      </span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useIssueStore } from '@/stores/issueStore'
import { statusLabelMap, statusHexMap, statusCatIcon } from '@/utils/issue'

const props = defineProps<{
  modelValue?: string
  open: boolean
  options?: string[]
  alignEnd?: boolean
  itemsOnly?: boolean
  // popup mode: self-positioning teleport anchored to the trigger element.
  // when true, the component handles overlay, positioning, and viewport-aware sizing.
  popup?: boolean
  anchor?: HTMLElement | null
}>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'select', value: string): void
  (e: 'close'): void
}>()

const issueStore = useIssueStore()
const opts = computed<string[]>(() => props.options ?? (issueStore.statusOptions as string[]))

function onSelect(s: string) {
  emit('update:modelValue', s)
  emit('select', s)
  emit('close')
}

function pillStyle(s: string) {
  const hex = statusHexMap[s]
  if (!hex) return {}
  return { background: hex + '18', color: hex }
}

// popup positioning ---------------------------------------------------
const popupPos = ref({ top: 0, left: 0, maxHeight: 220, placeAbove: false })
const ITEM_HEIGHT = 30
const PADDING = 10
const MARGIN = 16
const MIN_HEIGHT = 120

const recomputePosition = () => {
  if (!props.popup || !props.anchor) return
  const rect = props.anchor.getBoundingClientRect()
  const desired = opts.value.length * ITEM_HEIGHT + PADDING
  const spaceBelow = window.innerHeight - rect.bottom - MARGIN
  const spaceAbove = rect.top - MARGIN
  // prefer below; flip above only when below is too small AND above has more room
  const placeAbove = spaceBelow < desired && spaceAbove > spaceBelow
  if (placeAbove) {
    const h = Math.max(MIN_HEIGHT, Math.min(desired, spaceAbove))
    popupPos.value = { top: rect.top - h - 4, left: rect.left, maxHeight: h, placeAbove: true }
  } else {
    const h = Math.max(MIN_HEIGHT, Math.min(desired, spaceBelow))
    popupPos.value = { top: rect.bottom + 4, left: rect.left, maxHeight: h, placeAbove: false }
  }
}

const popupStyle = computed(() => ({
  top: popupPos.value.top + 'px',
  left: popupPos.value.left + 'px',
  maxHeight: popupPos.value.maxHeight + 'px',
}))

watch(() => props.open, async (v) => {
  if (!props.popup) return
  if (v) {
    await nextTick()
    recomputePosition()
  }
})

onMounted(() => {
  if (props.popup) {
    window.addEventListener('scroll', recomputePosition, true)
    window.addEventListener('resize', recomputePosition)
  }
})
onUnmounted(() => {
  if (props.popup) {
    window.removeEventListener('scroll', recomputePosition, true)
    window.removeEventListener('resize', recomputePosition)
  }
})
</script>

<style scoped>
.status-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 4px;
  min-width: 140px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 3px;
  z-index: 100;
}
.status-dropdown-end { left: auto; right: 0; }
.status-dropdown.items-only { position: static; min-width: 0; padding: 0; margin: 0; background: transparent; border: none; box-shadow: none; }

.sd-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
}
.sd-popup {
  position: fixed;
  min-width: 140px;
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 3px;
  animation: sdFade 0.1s;
}
@keyframes sdFade {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}

.status-drop-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 4px 6px;
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  font: inherit;
}
.status-drop-item:hover { background: var(--neutral-50); }
.status-drop-item.active { background: var(--neutral-50); }
</style>
