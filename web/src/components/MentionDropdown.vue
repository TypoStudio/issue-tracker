<template>
  <div
    v-if="open"
    class="absolute z-100 w-[210px] max-h-[190px] overflow-y-auto bg-neutral-0 border border-solid border-neutral-200 rounded-lg shadow-xl py-1"
    :class="placement === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1'"
  >
    <div
      v-for="(item, idx) in items"
      :key="item.id"
      class="flex items-center gap-[7px] px-2.5 py-[5px] cursor-pointer transition-colors duration-100"
      :class="idx === activeIndex ? 'bg-primary-50' : 'hover:bg-primary-50'"
      @mousedown.prevent="emit('select', item)"
    >
      <UserAvatar :id="item.id" :name="item.name" :color="item.color" :team-id="item.teamId || ''" :size="20" />
      <span class="flex flex-col gap-px min-w-0">
        <span class="text-xs text-neutral-800 leading-[1.3]">{{ item.name }}</span>
        <span class="font-mono text-xxs text-neutral-500">{{ item.id }}</span>
      </span>
    </div>
    <div v-if="!items.length" class="px-2.5 py-1.5 text-xs text-neutral-500">{{ t('views.issueDetailModal.mentionEmpty') }}</div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import UserAvatar from '@/components/UserAvatar.vue'

defineProps<{
  open: boolean
  items: Array<{ id: string; name: string; color: string; teamId?: string }>
  activeIndex: number
  placement?: 'top' | 'bottom'
}>()

const emit = defineEmits<{ select: [item: { id: string; name: string; color: string; teamId?: string }] }>()
</script>
