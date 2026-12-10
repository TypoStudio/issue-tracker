<template>
  <HeaderFilter
    :model-value="modelValue"
    @update:model-value="(v) => emit('update:modelValue', v as string[])"
    :open="open"
    @update:open="(v) => emit('update:open', v)"
    :options="opts"
    :title="title || ''"
    :search-placeholder="t('views.headerFilter.searchPlaceholder')"
    multiple
    :compact="compact"
    :teleport="teleport"
    :align-end="alignEnd"
  >
    <template #item="{ opt }">
      <span
        class="inline-flex items-center gap-[5px] px-2.5 py-[3px] rounded-full text-xs font-medium whitespace-nowrap"
        :class="pillClass(opt.value)"
      >
        <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" v-html="categoryIcon(opt.value)"></svg>{{ opt.label }}
      </span>
    </template>
  </HeaderFilter>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import HeaderFilter from '@/components/HeaderFilter.vue'
import { statusCategories, categoryIcon } from '@/utils/issue'

const { t } = useI18n()

const props = defineProps<{
  modelValue: string[]
  open: boolean
  title?: string
  compact?: boolean
  teleport?: boolean
  alignEnd?: boolean
}>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: string[]): void
  (e: 'update:open', value: boolean): void
}>()

const categoryLabel = (cat: string) => cat === 'todo' ? t('category.todo') : cat === 'doing' ? t('category.doing') : cat === 'done' ? t('category.done') : t('category.other')
const opts = computed(() => statusCategories.map(c => ({ value: c, label: categoryLabel(c) })))

// Per-category pill colors — through the token bridge utilities, which reference var(--…).
const pillClass = (cat: string) => cat === 'doing' ? 'bg-primary-50 text-primary-600'
  : cat === 'done' ? 'bg-success-light text-success-dark'
  : cat === 'other' ? 'bg-neutral-100 text-neutral-600'
  : 'bg-neutral-100 text-neutral-700'
</script>
