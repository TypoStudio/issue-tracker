<template>
  <!-- 이슈 상세 위에서 열리므로 z-1100 유지. 검색창은 고정하고 결과만 스크롤하도록 본문 패딩/스크롤을 직접 잡는다. -->
  <BaseModal
    width="560px"
    max-height="70vh"
    :title="t('views.moveToParent.title')"
    body-class="flex flex-col overflow-hidden"
    @close="emit('close')"
  >
    <div class="pt-3 px-4 pb-2">
      <input
        ref="searchInput"
        v-model="keyword"
        type="text"
        class="w-full px-2.5 py-2 text-sm border border-solid border-neutral-200 rounded-md outline-none focus:border-primary-400"
        :placeholder="t('views.moveToParent.searchPlaceholder')"
      />
      <!-- Same status filter and sort controls as the related-issue picker (IssueLinkPickerModal). -->
      <div class="flex items-center gap-1 mt-1">
        <ComboSelect v-model="filterStatus" :options="statusFilterOptions" chip icon="circle-dot" />
        <ComboSelect v-model="sortBy" :options="sortOptions" chip flat />
        <button
          type="button"
          class="mtp-sort-dir"
          :title="sortOrderLabel"
          :aria-label="sortOrderLabel"
          @click="sortOrder = sortOrder === 'desc' ? 'asc' : 'desc'"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon(sortOrder === 'desc' ? 'chevron-down' : 'chevron-up')"></svg>
          {{ sortOrderLabel }}
        </button>
      </div>
    </div>
    <div class="flex-1 min-h-[240px] overflow-y-auto px-2 pb-2 flex flex-col gap-px">
      <div v-if="loading && !filtered.length" class="text-xs text-neutral-500 p-3 text-center">{{ t('views.moveToParent.loading') }}</div>
      <div v-else-if="!filtered.length" class="text-xs text-neutral-500 p-3 text-center">{{ t('views.moveToParent.empty') }}</div>
      <button
        v-for="iss in filtered"
        :key="iss.id"
        type="button"
        class="mtp-row"
        @click="emit('select', iss)"
      >
        <span class="font-mono text-xs text-neutral-500 w-20 shrink-0">{{ iss.code }}</span>
        <span class="flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis text-neutral-800">{{ iss.title }}</span>
        <span v-if="sortBy === 'priority'" class="pill pill-sm prio-pill" :class="priorityToneMap[iss.priority]">
          <span class="prio-icon" v-html="priorityIcon(iss.priority)"></span>
          {{ priorityLabelMap[iss.priority] }}
        </span>
        <span v-else class="mtp-sort-value">{{ fmtSortDate(iss[sortBy]) }}</span>
        <span class="pill" :class="statusToneMap[iss.status]" :style="!statusToneMap[iss.status] ? { background: statusHexMap[iss.status] + '18', color: statusHexMap[iss.status] } : {}">
          {{ statusLabelMap[iss.status] }}
        </span>
      </button>
      <button v-if="hasMore" type="button" class="mtp-more" :disabled="loading" @click="loadMore">
        {{ loading ? t('views.moveToParent.loading') : t('views.moveToParent.loadMore') }}
      </button>
    </div>

    <template #footer="{ close }">
      <button class="btn btn-text" @click="close()">{{ t('common.cancel') }}</button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import type { Issue } from '@/types/issue'
import { statusLabelMap, statusToneMap, statusHexMap, priorityLabelMap, priorityIcon } from '@/utils/issue'
import { priorityToneMap } from '@/utils/priority'
import { formatDate } from '@/i18n/format'
import { actionIcon } from '@/utils/uiIcons'
import BaseModal from '@/components/BaseModal.vue'
import ComboSelect from '@/components/ComboSelect.vue'

const { t } = useI18n()
const issueStore = useIssueStore()

const props = defineProps<{ projectId: string; excludeId: string }>()
const emit = defineEmits<{ select: [issue: Issue]; close: [] }>()

const PAGE_SIZE = 20
const keyword = ref('')
const loading = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
// The server-paged result (top-level issues only — the search API excludes sub-issues by default). Nothing is loaded in full and filtered client-side.
const results = ref<Issue[]>([])
const page = ref(1)
const totalPages = ref(1)
let searchSeq = 0
let searchTimer: ReturnType<typeof setTimeout> | null = null

// Newest first by default. Labels are shared with the related-issue picker.
const filterStatus = ref('')
const sortBy = ref<'createdAt' | 'updatedAt' | 'priority'>('createdAt')
const sortOrder = ref<'asc' | 'desc'>('desc')
const statusFilterOptions = computed(() => [
  { value: '', label: t('views.issueDetailModal.links.picker.statusAll') },
  ...issueStore.statusOptions.map(s => ({ value: s, label: statusLabelMap[s] || s, chipTone: statusToneMap[s] })),
])
const sortOptions = computed(() => [
  { value: 'createdAt', label: t('views.issueDetailModal.links.picker.sortCreated') },
  { value: 'updatedAt', label: t('views.issueDetailModal.links.picker.sortUpdated') },
  { value: 'priority', label: t('views.issueDetailModal.links.picker.sortPriority') },
])
const sortOrderLabel = computed(() => t(`views.issueDetailModal.links.picker.${sortOrder.value === 'desc' ? 'sortDesc' : 'sortAsc'}`))
const fmtSortDate = (ts?: string | null) => (ts ? formatDate(ts, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')

const hasMore = computed(() => page.value < totalPages.value)
// An issue can't be its own parent, so it's dropped from the display only; the page count stays as the server reported it.
const filtered = computed(() => results.value.filter(i => i.id !== props.excludeId))

const fetchPage = async (p: number, append: boolean) => {
  const seq = ++searchSeq
  loading.value = true
  try {
    const res = await issueStore.searchIssuesPaged({
      projectId: props.projectId,
      keyword: keyword.value.trim() || undefined,
      page: p,
      pageSize: PAGE_SIZE,
      status: filterStatus.value || undefined,
      sortBy: sortBy.value,
      // The server ranks priority urgent=0 … low=4, so flip it to keep "descending" meaning most urgent first.
      sortOrder: sortBy.value === 'priority' ? (sortOrder.value === 'desc' ? 'asc' : 'desc') : sortOrder.value,
    })
    if (seq !== searchSeq) return // a later search wins
    const items = (res.items || []) as Issue[]
    results.value = append ? [...results.value, ...items] : items
    page.value = res.page || p
    totalPages.value = res.totalPages || 1
  } catch { /* ignore */ } finally {
    if (seq === searchSeq) loading.value = false
  }
}

const loadMore = () => { if (!loading.value && hasMore.value) fetchPage(page.value + 1, true) }

// Debounce the query (250ms), then refetch from page 1.
watch(keyword, () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => fetchPage(1, false), 250)
})

watch([filterStatus, sortBy, sortOrder], () => fetchPage(1, false))

onMounted(async () => {
  await fetchPage(1, false)
  await nextTick()
  searchInput.value?.focus()
})
</script>

<style scoped lang="scss">
.mtp-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 8px 10px;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);

  &:hover { background: var(--neutral-50); }
}

.mtp-sort-dir {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  border: none;
  background: none;
  border-radius: var(--radius-full);
  cursor: pointer;

  &:hover { background: var(--neutral-50); color: var(--neutral-800); }
}

.mtp-sort-value {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.mtp-more {
  margin: var(--space-1) auto var(--space-2);
  padding: 6px 14px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;

  &:hover:not(:disabled) { background: var(--neutral-100); }
  &:disabled { opacity: 0.6; cursor: default; }
}

.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  flex-shrink: 0;
}
</style>
