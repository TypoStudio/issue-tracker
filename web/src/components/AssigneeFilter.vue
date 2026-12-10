<template>
  <HeaderFilter
    :model-value="modelValue"
    :open="open"
    :options="options"
    :title="title"
    :search-placeholder="t('views.headerFilter.searchPlaceholder')"
    :align-end="alignEnd"
    :teleport="teleport"
    multiple
    compact
    @update:model-value="(v) => emit('update:modelValue', v as string[])"
    @update:open="(v) => emit('update:open', v)"
  >
    <template #item="{ opt }">
      <span v-if="opt.value === '__none__'" class="inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-xs shrink-0 bg-neutral-100 text-neutral-600">—</span>
      <UserAvatar v-else :id="opt.value" :name="opt.label" :team-id="opt.teamId || ''" :size="18" />
      <span class="flex flex-col gap-px min-w-0">
        <span>
          {{ opt.label }}
          <span v-if="opt.teamId && issueStore.getTeamName(opt.teamId)" class="text-xxs text-neutral-500 font-normal">· {{ issueStore.getTeamName(opt.teamId) }}</span>
        </span>
        <span v-if="opt.value !== '__none__'" class="font-mono text-xxs text-neutral-500 whitespace-nowrap">{{ opt.value }}</span>
      </span>
    </template>
  </HeaderFilter>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import HeaderFilter from '@/components/HeaderFilter.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { useIssueStore } from '@/stores/issueStore'

const { t } = useI18n()
const issueStore = useIssueStore()

interface Option {
  value: string
  label: string
  teamId?: string
}

defineProps<{
  modelValue: string[]
  open: boolean
  options: Option[]
  title?: string
  alignEnd?: boolean
  teleport?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
  'update:open': [value: boolean]
}>()
</script>
