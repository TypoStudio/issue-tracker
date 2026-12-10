<template>
  <div class="relative" :class="open ? 'z-[1000]' : 'z-50'" ref="rootEl">
    <button type="button" class="flex items-center gap-1.5 border-none bg-transparent cursor-pointer text-sm text-neutral-800 p-0 hover:text-primary" @click="open = !open">
      <template v-if="multiple && selectedList.length">
        <UserAvatar :id="selectedList[0]!.id" :name="selectedList[0]!.name" :color="selectedList[0]!.color" :team-id="(selectedList[0] as any).teamId || ''" :size="20" />
        <span class="whitespace-nowrap">{{ selectedList.length === 1 ? selectedList[0]!.name : `${selectedList[0]!.name} · ${selectedList.length}` }}</span>
      </template>
      <template v-else-if="!multiple && selected">
        <UserAvatar :id="selected.id" :name="selected.name" :color="selected.color" :team-id="selected.teamId || ''" :size="20" />
        <span class="whitespace-nowrap">{{ selected.name }}</span>
      </template>
      <span v-else class="text-neutral-400 text-sm">{{ placeholder }}</span>
      <svg class="opacity-40 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg>
    </button>
    <div v-if="open" class="absolute top-full left-0 mt-1 min-w-[220px] bg-neutral-0 border border-solid border-neutral-100 rounded-lg shadow-xl p-1 z-[9999]">
      <input ref="searchRef" v-model="query" class="w-full box-border px-2 py-1.5 border border-solid border-neutral-200 rounded-md text-xs outline-none mb-1 focus:border-primary-400 focus:shadow-[0_0_0_2px_var(--primary-50)]" :placeholder="t('views.assigneeSelect.searchPlaceholder')" @keydown="onKeydown" />
      <div class="max-h-[180px] overflow-y-auto">
        <button v-if="!multiple" type="button" class="as-item" :class="{ highlight: idx === -1 }" @click="select('')">
          <span class="whitespace-nowrap leading-[1.3]">{{ t('views.assigneeSelect.unassigned') }}</span>
        </button>
        <button v-for="(a, i) in filtered" :key="a.id" type="button" class="as-item" :class="{ selected: isSelected(a.id), highlight: idx === i }" @click="select(a.id)">
          <span v-if="multiple" class="inline-block w-3 text-xs font-bold text-primary shrink-0 text-center">{{ isSelected(a.id) ? '✓' : '' }}</span>
          <UserAvatar :id="a.id" :name="a.name" :color="a.color" :team-id="a.teamId || ''" :size="18" />
          <span class="flex flex-col gap-px min-w-0">
            <span class="whitespace-nowrap leading-[1.3]">
              {{ a.name }}
              <span v-if="a.teamId && issueStore.getTeamName(a.teamId)" class="text-xxs text-neutral-500 font-normal">· {{ issueStore.getTeamName(a.teamId) }}</span>
            </span>
            <span class="font-mono text-xxs text-neutral-500">{{ a.id }}</span>
          </span>
        </button>
        <div v-if="!filtered.length" class="p-2 text-center text-xs text-neutral-500">{{ t('views.assigneeSelect.noResult') }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import { useIssueStore } from '@/stores/issueStore'
import UserAvatar from '@/components/UserAvatar.vue'
import { actionIcon } from '@/utils/uiIcons'

type Value = string | string[]
const props = withDefaults(defineProps<{ modelValue: Value; placeholder?: string; multiple?: boolean; assignees?: Array<{ id: string; name: string; color: string; teamId?: string }> }>(), { placeholder: '', multiple: false })
const emit = defineEmits<{ 'update:modelValue': [value: Value] }>()

const issueStore = useIssueStore()
const open = ref(false)
const query = ref('')
const idx = ref(-1)
const searchRef = ref<HTMLInputElement | null>(null)

const selectedIds = computed<string[]>(() => {
  if (props.multiple) return Array.isArray(props.modelValue) ? props.modelValue as string[] : []
  const v = props.modelValue as string
  return v ? [v] : []
})
const selected = computed(() => issueStore.assignees.find(a => a.id === (props.modelValue as string)))
const selectedList = computed(() => selectedIds.value.map(id => issueStore.assignees.find(a => a.id === id)).filter(Boolean) as { id: string; name: string; color: string }[])
const isSelected = (id: string) => selectedIds.value.includes(id)

// Pin the users already selected when the dropdown opens to the top of the list — a snapshot, so the order doesn't jump with each checkbox during multi-select.
const pinnedIds = ref<string[]>([])

const filtered = computed(() => {
  const q = query.value.toLowerCase().trim()
  const list = props.assignees && props.assignees.length ? props.assignees : issueStore.teamAssignees
  const base = q ? list.filter(a => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)) : list
  if (!pinnedIds.value.length) return base
  const pinnedSet = new Set(pinnedIds.value)
  const pinned: typeof base = []
  const rest: typeof base = []
  for (const a of base) (pinnedSet.has(a.id) ? pinned : rest).push(a)
  return [...pinned, ...rest]
})

watch(open, (v) => {
  if (v) {
    pinnedIds.value = [...selectedIds.value]
    query.value = ''
    idx.value = -1
    nextTick(() => searchRef.value?.focus())
  }
})

watch(query, () => { idx.value = -1 })

const select = (id: string) => {
  if (props.multiple) {
    const cur = selectedIds.value
    const next = cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]
    emit('update:modelValue', next)
    return
  }
  emit('update:modelValue', id)
  open.value = false
}

const onKeydown = (e: KeyboardEvent) => {
  const list = filtered.value
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    idx.value = Math.min(idx.value + 1, list.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    idx.value = Math.max(idx.value - 1, -1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (props.multiple) {
      if (list[idx.value]) select(list[idx.value]!.id)
    } else if (idx.value === -1) select('')
    else if (list[idx.value]) select(list[idx.value]!.id)
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    open.value = false
  }
}

// close on outside click/focus
import { onMounted, onUnmounted } from 'vue'
const rootEl = ref<HTMLElement | null>(null)
const onDocClick = (e: MouseEvent) => {
  const target = e.target as Node | null
  if (!target) return
  if (rootEl.value && rootEl.value.contains(target)) return
  open.value = false
}
const onDocFocusIn = (e: FocusEvent) => {
  const target = e.target as Node | null
  if (!target) return
  if (rootEl.value && rootEl.value.contains(target)) return
  open.value = false
}
onMounted(() => {
  document.addEventListener('mousedown', onDocClick)
  document.addEventListener('focusin', onDocFocusIn)
})
onUnmounted(() => {
  document.removeEventListener('mousedown', onDocClick)
  document.removeEventListener('focusin', onDocFocusIn)
})
</script>

<style scoped lang="scss">
.as-item {
  display: flex; align-items: center; gap: 6px; width: 100%;
  padding: 6px 8px; border: none; background: none; border-radius: var(--radius-md);
  cursor: pointer; font: inherit; font-size: var(--text-xs); color: var(--neutral-700); text-align: left;

  &:hover, &.highlight { background: var(--neutral-50); }
  &.selected { background: var(--primary-50); color: var(--primary-600); font-weight: 600; }
}
</style>
