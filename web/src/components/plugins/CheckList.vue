<template>
  <div class="check-list" :class="{ disabled }">
    <input v-if="options.length > 8" v-model="query" type="search" class="field field-sm check-list-search" :placeholder="t('common.search')" :disabled="disabled" />
    <div class="check-list-box">
      <label v-for="opt in filtered" :key="opt.value" class="check-list-row">
        <input type="checkbox" :checked="modelValue.includes(opt.value)" :disabled="disabled" @change="toggle(opt.value)" />
        <span v-if="opt.color" class="check-list-dot" :style="{ background: opt.color }"></span>
        <span class="check-list-label">{{ opt.label }}</span>
        <svg v-if="opt.locked" class="check-list-lock" :title="lockedTitle" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('lock')"></svg>
        <span v-if="opt.hint" class="check-list-hint">{{ opt.hint }}</span>
      </label>
      <div v-if="!filtered.length" class="check-list-empty">{{ t('views.plugins.settings.noOptions') }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
// A small multi-select: a scrolling box of checkboxes with a filter once the list grows.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'

const props = defineProps<{
  modelValue: string[]
  /** `locked`: shown with a lock (a confidential project). */
  options: { value: string; label: string; hint?: string; color?: string; locked?: boolean }[]
  disabled?: boolean
  lockedTitle?: string
}>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string[]): void }>()
const { t } = useI18n()

const query = ref('')
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? props.options.filter((o) => o.label.toLowerCase().includes(q)) : props.options
})

function toggle(v: string) {
  const set = new Set(props.modelValue)
  if (set.has(v)) set.delete(v)
  else set.add(v)
  emit('update:modelValue', props.options.map((o) => o.value).filter((x) => set.has(x)))
}
</script>

<style scoped lang="scss">
.check-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  &.disabled {
    opacity: 0.6;
  }
}
.check-list-search {
  width: 100%;
}
.check-list-box {
  max-height: 180px;
  overflow-y: auto;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  padding: 4px;
}
.check-list-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  color: var(--neutral-800);
  cursor: pointer;
  &:hover {
    background: var(--neutral-50);
  }
}
.check-list-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  flex-shrink: 0;
}
.check-list-lock { flex-shrink: 0; color: var(--neutral-500); }
.check-list-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.check-list-hint {
  margin-left: auto;
  font-size: var(--text-xs);
  color: var(--neutral-400);
}
.check-list-empty {
  padding: 6px;
  font-size: var(--text-xs);
  color: var(--neutral-400);
}
</style>
