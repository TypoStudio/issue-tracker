<template>
  <!-- A single-select segment (button group) with per-option icons. Clicking the active item again clears it (optional). -->
  <div class="seg-wrap">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      class="seg"
      :class="{ active: modelValue === o.value }"
      :style="segStyle(o)"
      @click="pick(o.value)"
    >
      <svg v-if="o.icon" class="seg-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="o.icon"></svg>
      <span v-else-if="o.color" class="seg-dot" :style="{ background: o.color }"></span>
      <span>{{ o.label }}</span>
    </button>
    <span v-if="!options.length" class="seg-empty">{{ emptyText || '—' }}</span>
  </div>
</template>

<script setup lang="ts">
export interface SegOption {
  value: string
  label: string
  icon?: string
  color?: string
}

const props = defineProps<{
  modelValue: string
  options: SegOption[]
  emptyText?: string
  /** When true, clicking the active item again clears it (empty value). Defaults to true. */
  clearable?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

function pick(v: string) {
  const clearable = props.clearable !== false
  emit('update:modelValue', clearable && props.modelValue === v ? '' : v)
}

// Adds alpha (two hex digits) to an #rrggbb color, returning the input unchanged in any other format.
function withAlpha(hex: string, aa: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(hex) ? hex + aa : hex
}
// An option with a color gets that category color when active; inactive ones show only the dot.
function segStyle(o: SegOption): Record<string, string> | undefined {
  if (!o.color || props.modelValue !== o.value) return undefined
  return { background: withAlpha(o.color, '1f'), borderColor: o.color, color: 'var(--neutral-900)' }
}
</script>

<style scoped>
.seg-wrap { display: flex; flex-wrap: wrap; gap: 6px; }
.seg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.2;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-600);
  cursor: pointer;
  transition: background 0.1s, border-color 0.1s, color 0.1s;
}
.seg:hover { border-color: var(--neutral-300); background: var(--neutral-50); color: var(--neutral-800); }
.seg.active {
  border-color: var(--primary-400);
  background: var(--primary-50);
  color: var(--primary-700);
  font-weight: 600;
}
.seg-icon { width: 14px; height: 14px; flex-shrink: 0; opacity: 0.85; }
.seg-dot { width: 9px; height: 9px; border-radius: 50%; flex-shrink: 0; }
.seg-empty { font-size: var(--text-sm); color: var(--neutral-500); padding: 5px 0; }
</style>
