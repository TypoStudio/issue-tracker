<template>
  <div v-if="open" :class="containerClass" @click.stop>
    <button
      v-for="ty in opts"
      :key="ty"
      type="button"
      class="flex items-center w-full px-1.5 py-1 border-none rounded-md text-left"
      :class="modelValue === ty ? 'bg-neutral-50' : 'bg-transparent hover:bg-neutral-50'"
      @click="onSelect(ty)"
    >
      <span
        class="inline-flex items-center gap-[5px] px-2.5 py-[3px] rounded-full text-xs font-medium text-neutral-700 bg-neutral-100"
        :style="pillStyle(ty)"
      >
        <svg class="w-[11px] h-[11px] shrink-0" viewBox="0 0 24 24" v-html="typeIcon(ty)"></svg>
        <span>{{ typeLabelMap[ty] || ty }}</span>
      </span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useIssueStore } from '@/stores/issueStore'
import { typeLabelMap, typeHexMap, typeIcon } from '@/utils/issue'

const props = defineProps<{
  modelValue?: string
  open: boolean
  options?: string[]
  alignEnd?: boolean
  itemsOnly?: boolean
}>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'select', value: string): void
  (e: 'close'): void
}>()

const issueStore = useIssueStore()
const opts = computed<string[]>(() => props.options ?? (issueStore.typeOptions as string[]))

// items-only renders just the item list for a parent to wrap — static, with no positioning or box styling.
const containerClass = computed(() => props.itemsOnly
  ? 'static'
  : `absolute top-full mt-1 min-w-[140px] bg-neutral-0 border border-solid border-neutral-100 rounded-lg shadow-xl p-[3px] z-100 ${props.alignEnd ? 'right-0' : 'left-0'}`)

function onSelect(ty: string) {
  emit('update:modelValue', ty)
  emit('select', ty)
  emit('close')
}

function pillStyle(ty: string) {
  const hex = typeHexMap[ty]
  if (!hex) return {}
  return { background: hex + '18', color: hex }
}
</script>
