<template>
  <div class="modal-overlay lp-overlay" :style="{ zIndex }" @click.self="$emit('close')">
    <div class="lp-content">
      <div class="lp-header" v-drag-handle>
        <h3 class="lp-title">{{ t('views.issueDetailModal.links.picker.title') }}</h3>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="$emit('close')">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
        </button>
      </div>

      <div class="lp-fields">
        <div class="lp-field">
          <span class="lp-field-label">{{ t('views.issueDetailModal.links.picker.relationLabel') }}</span>
          <div class="lp-rel-wrap" ref="relWrap">
            <button type="button" class="lp-rel-btn" @click.stop="relOpen = !relOpen">
              <span class="lp-rel-icon" :class="`rel-${relation}`">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(relationIconKeys[relation])"></svg>
              </span>
              <span class="lp-rel-label">{{ t(`views.issueDetailModal.links.relation.${relation}`) }}</span>
              <svg
                class="lp-rel-chevron"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                width="12"
                height="12"
                v-html="actionIcon('chevron-down')"
              ></svg>
            </button>
            <div v-if="relOpen" class="lp-rel-dropdown" @click.stop>
              <button
                v-for="r in relationOptions"
                :key="r"
                type="button"
                class="lp-rel-item"
                :class="{ selected: r === relation }"
                @click="selectRelation(r)"
              >
                <span class="lp-rel-icon" :class="`rel-${r}`">
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(relationIconKeys[r])"></svg>
                </span>
                <span class="lp-rel-label">{{ t(`views.issueDetailModal.links.relation.${r}`) }}</span>
              </button>
            </div>
          </div>
        </div>
        <div class="lp-field">
          <span class="lp-field-label">{{ t('views.issueDetailModal.links.picker.projectLabel') }}</span>
          <ProjectPicker
            v-model="filterProjectId"
            :projects="projects"
            all-option
            :all-label="t('views.issueDetailModal.links.picker.projectAll')"
          />
        </div>
      </div>

      <div class="lp-search-wrap">
        <input
          ref="searchInput"
          v-model="keyword"
          type="text"
          class="lp-search"
          :placeholder="t('views.issueDetailModal.links.picker.searchPlaceholder')"
          @input="onKeywordInput"
        />
        <div class="lp-toolbar">
          <ComboSelect v-model="filterStatus" :options="statusFilterOptions" chip icon="circle-dot" />
          <ComboSelect v-model="sortBy" :options="sortOptions" chip flat />
          <button
            type="button"
            class="lp-sort-dir"
            :title="sortOrder === 'desc' ? t('views.issueDetailModal.links.picker.sortDesc') : t('views.issueDetailModal.links.picker.sortAsc')"
            :aria-label="sortOrder === 'desc' ? t('views.issueDetailModal.links.picker.sortDesc') : t('views.issueDetailModal.links.picker.sortAsc')"
            @click="sortOrder = sortOrder === 'desc' ? 'asc' : 'desc'"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon(sortOrder === 'desc' ? 'chevron-down' : 'chevron-up')"></svg>
            {{ sortOrder === 'desc' ? t('views.issueDetailModal.links.picker.sortDesc') : t('views.issueDetailModal.links.picker.sortAsc') }}
          </button>
        </div>
      </div>

      <div class="lp-list">
        <div v-if="loading && !candidates.length" class="lp-loading">{{ t('views.issueDetailModal.links.picker.loading') }}</div>
        <div v-else-if="!candidates.length" class="ui-empty lp-empty">{{ t('views.issueDetailModal.links.picker.empty') }}</div>
        <button
          v-for="iss in candidates"
          :key="iss.id"
          type="button"
          class="lp-row"
          :class="{ selected: selectedId === iss.id }"
          @click="selectedId = iss.id"
        >
          <span class="lp-code">{{ iss.code }}</span>
          <span class="lp-title-text">{{ iss.title }}</span>
          <span v-if="sortBy === 'priority'" class="pill pill-sm prio-pill" :class="priorityToneMap[iss.priority]">
            <span class="prio-icon" v-html="priorityIcon(iss.priority)"></span>
            {{ priorityLabelMap[iss.priority] }}
          </span>
          <span v-else class="lp-sort-value">{{ fmtSortDate(iss[sortBy]) }}</span>
          <span class="lp-status" :class="statusToneMap[iss.status]" :style="!statusToneMap[iss.status] ? { background: statusHexMap[iss.status] + '18', color: statusHexMap[iss.status] } : {}">
            {{ statusLabelMap[iss.status] }}
          </span>
        </button>
      </div>

      <div v-if="errorMsg" class="lp-error">{{ errorMsg }}</div>

      <div class="lp-footer">
        <button class="btn btn-text" @click="$emit('close')">{{ t('common.cancel') }}</button>
        <button class="btn btn-primary" :disabled="!selectedId || saving" @click="submit">
          <span v-if="saving" class="btn-spin"></span>
          {{ t('views.issueDetailModal.links.picker.addBtn') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import type { Issue, IssueLink, IssueLinkRelation } from '@/types/issue'
import { statusLabelMap, statusToneMap, statusHexMap, priorityLabelMap, priorityIcon } from '@/utils/issue'
import { priorityToneMap } from '@/utils/priority'
import { formatDate } from '@/i18n/format'
import ProjectPicker from '@/components/ProjectPicker.vue'
import ComboSelect from '@/components/ComboSelect.vue'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { actionIcon } from '@/utils/uiIcons'

const props = defineProps<{
  projectId: string
  issueId: string
  existingLinks?: IssueLink[]
}>()
const emit = defineEmits<{ close: []; created: [link: IssueLink] }>()

// ESC/overlay/close — registers in modalStack; nothing is edited.
const { zIndex } = useModalDismiss({ onClose: () => emit('close') })

const { t } = useI18n()
const issueStore = useIssueStore()

const relationOptions: IssueLinkRelation[] = ['blocks', 'blocked-by', 'duplicates', 'duplicated-by', 'relates-to']
const relationIconKeys: Record<IssueLinkRelation, string> = {
  'blocks': 'octagon-alert',
  'blocked-by': 'lock',
  'duplicates': 'copy',
  'duplicated-by': 'copy-reverse',
  'relates-to': 'link',
}

const relation = ref<IssueLinkRelation>('relates-to')
const relOpen = ref(false)
const relWrap = ref<HTMLElement | null>(null)
const selectRelation = (r: IssueLinkRelation) => {
  relation.value = r
  relOpen.value = false
}
const onRelDocClick = (e: MouseEvent) => {
  if (!relOpen.value) return
  const el = (e.target as HTMLElement) || null
  if (el && relWrap.value && relWrap.value.contains(el)) return
  relOpen.value = false
}
watch(relOpen, (v) => {
  if (v) document.addEventListener('click', onRelDocClick)
  else document.removeEventListener('click', onRelDocClick)
})
onBeforeUnmount(() => document.removeEventListener('click', onRelDocClick))
const filterProjectId = ref(props.projectId)
const keyword = ref('')
const loading = ref(false)
const saving = ref(false)
const selectedId = ref('')
const errorMsg = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
const candidates = ref<Issue[]>([])
let searchSeq = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null

const projects = computed(() => issueStore.userProjects)

// Newest first by default — most links point at an issue that was just created.
const filterStatus = ref('')
const sortBy = ref<'createdAt' | 'updatedAt' | 'priority'>('createdAt')
const sortOrder = ref<'asc' | 'desc'>('desc')
const statusFilterOptions = computed(() => [
  { value: '', label: t('views.issueDetailModal.links.picker.statusAll') },
  ...issueStore.statusOptions.map(s => ({ value: s, label: statusLabelMap[s] || s, chipTone: statusToneMap[s] })),
])
// The row shows the field the list is sorted by, so the order is readable.
const fmtSortDate = (ts?: string | null) => (ts ? formatDate(ts, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const sortOptions = computed(() => [
  { value: 'createdAt', label: t('views.issueDetailModal.links.picker.sortCreated') },
  { value: 'updatedAt', label: t('views.issueDetailModal.links.picker.sortUpdated') },
  { value: 'priority', label: t('views.issueDetailModal.links.picker.sortPriority') },
])

// Issues already linked to the current issue (any relation) — excluded from candidates.
const linkedTargetIds = computed(
  () => new Set((props.existingLinks || []).map(l => l.targetIssueId).filter(Boolean)),
)

const load = async () => {
  const seq = ++searchSeq
  loading.value = true
  try {
    const params: Record<string, string | number | undefined> = { pageSize: 30, page: 1 }
    if (keyword.value.trim()) params.keyword = keyword.value.trim()
    if (filterProjectId.value) {
      params.projectId = filterProjectId.value
    } else if (projects.value.length) {
      params.projectId = projects.value.map(p => p.id).join(',')
    }
    if (filterStatus.value) params.status = filterStatus.value
    params.sortBy = sortBy.value
    // The server ranks priority urgent=0 … low=4, so flip it to keep "descending" meaning most urgent first.
    params.sortOrder = sortBy.value === 'priority' ? (sortOrder.value === 'desc' ? 'asc' : 'desc') : sortOrder.value
    const res = await issueStore.searchIssuesPaged(params)
    if (seq !== searchSeq) return
    candidates.value = (res.items as Issue[]).filter(i => i.id !== props.issueId && !linkedTargetIds.value.has(i.id))
  } catch {
    if (seq === searchSeq) candidates.value = []
  } finally {
    if (seq === searchSeq) loading.value = false
  }
}

const onKeywordInput = () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => { load() }, 220)
}

watch([filterProjectId, filterStatus, sortBy, sortOrder], () => { load() })

onMounted(async () => {
  await load()
  await nextTick()
  searchInput.value?.focus()
})

const submit = async () => {
  if (!selectedId.value || saving.value) return
  const target = candidates.value.find(i => i.id === selectedId.value)
  if (!target) return
  if (target.id === props.issueId && target.projectId === props.projectId) {
    errorMsg.value = t('views.issueDetailModal.links.picker.selfError')
    return
  }
  const existing = (props.existingLinks || []).some(l => l.targetIssueId === target.id && l.relation === relation.value)
  if (existing) {
    errorMsg.value = t('views.issueDetailModal.links.picker.duplicateError')
    return
  }
  saving.value = true
  errorMsg.value = ''
  try {
    const link = await issueStore.addIssueLink(props.projectId, props.issueId, {
      relation: relation.value,
      targetProjectId: target.projectId,
      targetIssueId: target.id,
      targetCode: target.code,
    })
    emit('created', link)
    emit('close')
  } catch (e: any) {
    errorMsg.value = e?.message || t('views.issueDetailModal.links.picker.saveError')
  } finally {
    saving.value = false
  }
}
</script>

<style scoped lang="scss">
.lp-overlay {
  padding: var(--space-8);
}

.lp-content {
  background: var(--neutral-0);
  border-radius: var(--radius-lg);
  width: 100%;
  max-width: 620px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.lp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-100);
}

.lp-title {
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-800);
  margin: 0;
}


.lp-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4) var(--space-1);
}

.lp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;

  :deep(.project-picker) { display: block; width: 100%; }
}

.lp-field-label {
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-500);
}

.lp-rel-wrap {
  position: relative;
  display: block;
}

.lp-rel-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px 10px;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  outline: none;
  cursor: pointer;
  text-align: left;
  transition: border-color 0.1s, background 0.1s, box-shadow 0.1s;

  &:hover:not(:disabled) { border-color: var(--neutral-300); background: var(--neutral-25); }
  &:focus-visible {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.12);
  }
}

.lp-rel-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.lp-rel-chevron {
  opacity: 0.4;
  flex-shrink: 0;
  color: var(--neutral-800);
}

.lp-rel-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  color: var(--neutral-500);

  &.rel-blocks { color: var(--danger-dark, #c0392b); }
  &.rel-blocked-by { color: var(--warning-dark, #b07b1f); }
  &.rel-duplicates { color: var(--primary-600, #4f46e5); }
  &.rel-duplicated-by { color: var(--primary-400, #818cf8); }
  &.rel-relates-to { color: var(--neutral-500); }
}

.lp-rel-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 9999;
  max-height: 240px;
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 4px;
  animation: lp-rel-fade 0.12s;
}

@keyframes lp-rel-fade {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}

.lp-rel-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: 7px 10px;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  border: none;
  background: none;
  border-radius: var(--radius-md);
  text-align: left;
  cursor: pointer;
  transition: background 0.1s;

  &:hover { background: var(--neutral-50); }
  &.selected { font-weight: 600; color: var(--neutral-900); background: var(--primary-50); }
}

.lp-search-wrap {
  padding: var(--space-2) var(--space-4);
}

.lp-search {
  width: 100%;
  padding: 8px 10px;
  font-size: var(--text-sm);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  outline: none;

  &:focus { border-color: var(--primary-400); }
}

.lp-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-1);
}

.lp-sort-dir {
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

.lp-list {
  flex: 1;
  overflow-y: auto;
  padding: 0 var(--space-2) var(--space-2);
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-height: 240px;
}

.lp-loading {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  padding: var(--space-3);
  text-align: center;
}
.lp-empty { font-size: var(--text-xs); padding: var(--space-3); }

.lp-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 8px 10px;
  border: 1px solid transparent;
  background: none;
  text-align: left;
  cursor: pointer;
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);

  &:hover { background: var(--neutral-50); }

  &.selected {
    background: var(--primary-50);
    border-color: var(--primary-300);
  }
}

.lp-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  width: 80px;
  flex-shrink: 0;
}

.lp-title-text {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--neutral-800);
}

.lp-sort-value {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.lp-status {
  display: inline-flex;
  align-items: center;
  font-size: var(--text-xxs);
  font-weight: 500;
  padding: 2px 7px;
  border-radius: var(--radius-full);
  white-space: nowrap;
  flex-shrink: 0;

  &.neutral { background: var(--neutral-100); color: var(--neutral-600); }
  &.info { background: var(--info-light); color: var(--info-dark); }
  &.primary { background: var(--primary-50); color: var(--primary-700); }
  &.warning { background: var(--warning-light); color: var(--warning-dark); }
  &.success { background: var(--success-light); color: var(--success-dark); }
  &.danger { background: var(--danger-light); color: var(--danger-dark); }
}

.lp-error {
  padding: 4px var(--space-4) 0;
  font-size: var(--text-xs);
  color: var(--danger-dark);
}

.lp-footer {
  padding: var(--space-3) var(--space-4);
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
}

</style>
