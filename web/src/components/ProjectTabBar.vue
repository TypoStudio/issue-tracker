<template>
  <div class="flex items-center gap-0 shrink-0 px-4 bg-neutral-0 border border-solid border-neutral-100 rounded-xl shadow-xs">
    <span class="inline-flex items-center justify-center text-neutral-400 shrink-0 mr-2" aria-hidden="true">
      <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('folder')"></svg>
    </span>
    <div class="tab-bar-scroll flex items-center flex-1 min-w-0 overflow-x-auto">
      <button
        v-if="showAll"
        class="tab-item"
        :class="modelValue === '' ? 'text-primary-600 border-b-primary' : 'text-neutral-500 border-b-transparent hover:text-neutral-800'"
        @click="emit('update:modelValue', '')"
      >
        {{ allLabel }}
        <span v-if="counts && '' in counts" class="font-mono text-xs px-1.5 rounded-full" :class="modelValue === '' ? 'bg-primary-50 text-primary-600' : 'bg-neutral-100 text-neutral-500'">{{ counts[''] }}</span>
      </button>
      <button
        v-for="proj in projects"
        :key="proj.id"
        class="tab-item"
        :class="modelValue === proj.id ? 'text-primary-600 border-b-primary' : 'text-neutral-500 border-b-transparent hover:text-neutral-800'"
        @click="emit('update:modelValue', proj.id)"
      >
        <span class="w-2.5 h-2.5 rounded-sm shrink-0" :style="{ background: proj.color }"></span>
        {{ proj.name }}
        <span v-if="counts && proj.id in counts" class="font-mono text-xs px-1.5 rounded-full" :class="modelValue === proj.id ? 'bg-primary-50 text-primary-600' : 'bg-neutral-100 text-neutral-500'">{{ counts[proj.id] }}</span>
      </button>
    </div>
    <template v-if="showRefresh || $slots.actions">
      <slot name="actions" />
      <button
        v-if="showRefresh"
        class="refresh-btn"
        :class="{ spinning: refreshing }"
        :title="t('common.refresh')"
        @click="emit('refresh')"
      >
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('refresh')"></svg>
      </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { Project } from '@/types/issue'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()

withDefaults(defineProps<{
  modelValue: string
  projects: Project[]
  showAll?: boolean
  allLabel?: string
  counts?: Record<string, number>
  showRefresh?: boolean
  refreshing?: boolean
}>(), {
  showAll: false,
  allLabel: '',
  showRefresh: false,
  refreshing: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  refresh: []
}>()
</script>

<style scoped lang="scss">
// Hides the horizontal scrollbar — vendor pseudo-elements and properties are left as-is rather than moved to utilities.
.tab-bar-scroll {
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
  font-weight: 500;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  transition: all 0.15s;
  white-space: nowrap;
  flex-shrink: 0;
}
</style>
