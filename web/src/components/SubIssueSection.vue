<template>
  <div v-if="shouldShow" class="mt-2 pt-2 border-t border-x-0 border-b-0 border-solid border-neutral-100">
    <div class="flex items-center justify-start gap-2 mb-1 flex-wrap">
      <button type="button" class="si-toggle" @click="collapsed = !collapsed">
        <svg class="si-toggle-chev" :class="{ 'is-collapsed': collapsed }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="text-xs font-semibold text-neutral-500 flex items-center gap-1">
          {{ labelText }}
          <span v-if="visibleIssues.length" class="font-mono text-xxs text-neutral-500 bg-neutral-50 px-1.5 rounded-full">{{ visibleIssues.length }}</span>
          <span v-if="loading" class="si-spin" :title="t('views.subIssue.loading')"></span>
        </span>
      </button>
      <div class="inline-flex items-center gap-1 flex-1 justify-between">
        <button v-if="mode === 'children' && !issueStore.readOnly" class="si-add-btn" @click="showCreate = true">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
          {{ t('views.subIssue.add') }}
        </button>
        <slot name="header-extra" />
      </div>
    </div>

    <div v-if="!collapsed && visibleIssues.length" class="flex flex-col gap-px">
      <div v-for="sub in visibleIssues" :key="sub.id" class="si-row" :class="{ 'is-current': sub.id === currentId }" @click="sub.id === currentId ? null : emit('openSubIssue', sub)">
        <span v-if="sub.id === currentId" class="font-mono text-xs text-primary w-[72px] shrink-0 inline-flex items-center justify-start" aria-hidden="true">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-right-double')"></svg>
        </span>
        <span v-else class="font-mono text-xs text-neutral-500 w-[72px] shrink-0">{{ sub.code }}</span>
        <span v-if="sub.tags && sub.tags.length" class="title-tag-chip si-tag" :title="sub.tags[0]">{{ sub.tags[0] }}</span>
        <!-- Badge hugs the title; a long title truncates and pushes it to the right edge (IST-108). -->
        <span class="flex-1 min-w-0 flex items-center gap-1">
          <span class="si-title">{{ sub.title }}</span>
          <span v-if="issueCommentCount(sub)" class="comment-badge" :title="t('issue.comments')"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('message')"></svg>{{ issueCommentCount(sub) > 1 ? issueCommentCount(sub) : '' }}</span>
        </span>
        <div class="relative shrink-0" @click.stop>
          <!-- Public (read-only): a static badge in place of the status dropdown -->
          <span v-if="!canEditSub(sub)" class="pill si-status-btn" :class="statusToneMap[sub.status]" :style="!statusToneMap[sub.status] ? { background: statusHexMap[sub.status] + '18', color: statusHexMap[sub.status] } : {}">
            {{ statusLabelMap[sub.status] }}
          </span>
          <HeaderFilter v-else :model-value="sub.status" @update:model-value="(v) => onStatusSelect(sub, v)" :open="statusDropOpen === sub.id" @update:open="(v) => statusDropOpen = v ? sub.id : null" :options="statusHFOptions" align-end teleport :title="t('views.issueDetailModal.status')" :search-placeholder="t('views.headerFilter.searchPlaceholder')">
            <template #trigger="{ toggle: tg }">
              <button type="button" class="pill si-status-btn" :class="statusToneMap[sub.status]" :style="!statusToneMap[sub.status] ? { background: statusHexMap[sub.status] + '18', color: statusHexMap[sub.status] } : {}" @click.stop="tg">
                {{ statusLabelMap[sub.status] }}
                <svg class="opacity-60" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="9" height="9" v-html="actionIcon('chevron-down')"></svg>
              </button>
            </template>
            <template #item="{ opt }">
              <span class="pill" :style="statusHexMap[opt.value] ? { background: statusHexMap[opt.value] + '18', color: statusHexMap[opt.value] } : {}">
                <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="statusCatIcon(opt.value)"></svg>{{ opt.label }}
              </span>
            </template>
          </HeaderFilter>
        </div>
        <span class="text-xs text-neutral-500 shrink-0" :class="{ 'opacity-50 italic': issueStore.isAssigneeInactive(sub.assigneeId) }">{{ issueStore.getAssigneeName(sub.assigneeId) }}</span>
        <button v-if="canDeleteSub(sub)" class="si-del icon-btn" @click.stop="confirmDelete(sub)" :title="t('views.subIssue.deleteTitle')">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
        </button>
      </div>
    </div>

    <div v-if="!collapsed && !visibleIssues.length" class="ui-empty si-empty" :class="{ 'is-placeholder': loading }">{{ emptyText }}</div>

    <!-- sub-issue register modal -->
    <IssueRegisterModal v-if="showCreate" :parent-issue="parentIssue" @close="showCreate = false" @save="onSubCreated" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import { useIssueStore } from '@/stores/issueStore'
import type { Issue, IssueStatus } from '@/types/issue'
import { statusLabelMap, statusToneMap, statusHexMap, statusCatIcon, issueCommentCount } from '@/utils/issue'
import HeaderFilter from '@/components/HeaderFilter.vue'
import { actionIcon } from '@/utils/uiIcons'
import { useDialog } from '@/stores/dialogStore'
import { useIssuePermission } from '@/composables/useIssuePermission'
const dialog = useDialog()

const IssueRegisterModal = defineAsyncComponent(() => import('@/components/IssueRegisterModal.vue'))

const props = withDefaults(defineProps<{ parentIssue: Issue; mode?: 'children' | 'siblings'; currentId?: string }>(), {
  mode: 'children',
  currentId: '',
})
const emit = defineEmits<{ openSubIssue: [issue: Issue] }>()

const issueStore = useIssueStore()
const { canEditIssue, canDeleteIssue } = useIssuePermission()
// Each row's status/delete follows that sub-issue's own rights (IST-72, IST-95); adding a sub-issue stays open.
const canEditSub = (sub: Issue) => !issueStore.readOnly && canEditIssue(sub)
const canDeleteSub = (sub: Issue) => !issueStore.readOnly && canDeleteIssue(sub)
const labelText = computed(() => props.mode === 'siblings' ? t('views.subIssue.siblingLabel') : t('views.subIssue.label'))
const emptyText = computed(() => props.mode === 'siblings' ? t('views.subIssue.siblingEmpty') : t('views.subIssue.empty'))
const showCreate = ref(false)
const loading = ref(false)
const collapsed = ref(false)
const statusDropOpen = ref<string | null>(null)
const statusHFOptions = computed(() => (issueStore.statusOptions as string[]).map((s) => ({
  value: s,
  label: statusLabelMap[s] || s,
})))
const changeStatus = (sub: Issue, s: string) => {
  statusDropOpen.value = null
  if (sub.status === s) return
  issueStore.updateIssue(sub.id, { status: s as IssueStatus }, sub.projectId).catch(console.error)
}
const onStatusSelect = (sub: Issue, v: string | string[]) => {
  if (typeof v === 'string') changeStatus(sub, v)
}
const closeStatusDrop = () => { statusDropOpen.value = null }
onMounted(() => { document.addEventListener('click', closeStatusDrop) })
let reloadTimer: ReturnType<typeof setTimeout> | null = null
const scheduleLoadSubs = () => {
  if (reloadTimer) clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    loadSubs()
  }, 300)
}
onBeforeUnmount(() => {
  document.removeEventListener('click', closeStatusDrop)
  if (reloadTimer) clearTimeout(reloadTimer)
})

// load sub-issues from server (merged into issues.value)
const loadSubs = async () => {
  if (!props.parentIssue?.id) return
  loading.value = true
  try {
    await issueStore.searchIssuesPaged({ parentId: props.parentIssue.id, includeSubIssues: 'true', pageSize: 100, page: 1 })
  } catch { /* ignore */ } finally {
    loading.value = false
  }
}
onMounted(loadSubs)
watch(() => props.parentIssue?.id, loadSubs)
watch(() => props.parentIssue?.updatedAt, scheduleLoadSubs)

const visibleIssues = computed(() => issueStore.getSubIssues(props.parentIssue.id))

const shouldShow = computed(() => {
  if (props.mode !== 'siblings') return true
  return visibleIssues.value.some(i => i.id !== props.currentId)
})

const onSubCreated = () => { showCreate.value = false; loadSubs() }

defineExpose({ reload: loadSubs })

const confirmDelete = async (sub: Issue) => {
  if (await dialog.confirm({ message: t('views.subIssue.deleteConfirm', { code: sub.code, title: sub.title }), danger: true })) {
    await issueStore.deleteIssue(sub.id)
  }
}
</script>

<style scoped lang="scss">
.si-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;

  &:hover .si-toggle-chev {
    color: var(--neutral-700);
  }
}

.si-toggle-chev {
  color: var(--neutral-400);
  transition: transform .15s;
  flex-shrink: 0;

  &.is-collapsed {
    transform: rotate(-90deg);
  }
}

.si-spin {
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--neutral-200);
  border-top-color: var(--neutral-500);
  border-radius: 50%;
  animation: btnSpin 0.7s linear infinite;
}

.si-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--primary-500);
  padding: 2px 8px;
  border-radius: var(--radius-md);
  border: none;
  background: none;
  transition: background .1s;

  &:hover {
    background: var(--primary-50);
  }
}

.si-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2);
  cursor: pointer;
  font-size: var(--text-sm);
  border-radius: var(--radius-sm);

  &:hover {
    background: var(--neutral-25);

    .si-del {
      opacity: 1;
    }
  }

  &+.si-row {
    border-top: 1px solid var(--neutral-50);
  }

  &.is-current {
    background: var(--primary-50);
    cursor: default;

    &:hover {
      background: var(--primary-50);
    }

    .si-title {
      color: var(--neutral-900);
      font-weight: 500;
    }
  }
}

/* Global .title-tag-chip is inline-flex, which can't ellipsize its text; the row gap replaces its margin. */
.si-tag {
  display: block;
  margin-right: 0;
}

.si-title {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--neutral-800);
}

/* Same look as the comment badge on the issue list (IssueListView .comment-badge). */
.comment-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  flex-shrink: 0;
}

.si-del {
  border: none;
  background: none;
  color: var(--neutral-300);
  cursor: pointer;
  padding: 0 2px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  opacity: 0;
  transition: all .15s;

  &:hover {
    color: var(--danger-base);
  }
}

/* no hover on mobile — always show the delete button */
@media (max-width: 768px) {
  .si-del {
    opacity: 1;
  }
}

.si-empty {
  text-align: left;
  font-size: var(--text-xs);
  padding: 0;

  &.is-placeholder {
    visibility: hidden;
  }
}

.si-status-btn {
  border: none;
  cursor: pointer;
  gap: 3px;

  &:hover {
    filter: brightness(0.95);
  }
}

.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 0;
  flex-shrink: 0;
}
</style>
