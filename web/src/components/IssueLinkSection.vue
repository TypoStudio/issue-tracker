<template>
  <div class="mt-2 pt-2 border-t border-x-0 border-b-0 border-solid border-neutral-100">
    <div class="flex items-center justify-start gap-2 mb-1">
      <button type="button" class="collapsible-header" @click="collapsed = !collapsed">
        <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="text-xs font-semibold text-neutral-500">{{ t('views.issueDetailModal.links.title') }}</span>
        <span v-if="totalCount > 0" class="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 ml-1 text-xxs font-semibold text-neutral-600 bg-neutral-100 rounded-full">{{ totalCount }}</span>
        <span v-if="issue.isBlocked" class="inline-flex items-center px-1.5 ml-1.5 text-xxs font-semibold text-danger-dark bg-danger-light rounded-full">{{ t('views.issueDetailModal.links.blockedBadge') }}</span>
      </button>
      <button v-if="canEdit" type="button" class="il-add-btn" @click="pickerOpen = true">
        <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
        {{ t('views.issueDetailModal.links.addBtn') }}
      </button>
    </div>

    <div v-show="!collapsed" class="flex flex-col gap-2 pt-1">
      <div v-if="!totalCount" class="text-xs text-neutral-500 px-3 py-2">{{ t('views.issueDetailModal.links.empty') }}</div>
      <template v-else>
        <div v-for="group in groupedLinks" :key="group.relation" class="flex flex-col gap-0.5">
          <div class="text-xs font-semibold text-neutral-500 px-2">{{ t(`views.issueDetailModal.links.relation.${group.relation}`) }}</div>
          <div class="flex flex-col gap-px">
            <div v-for="link in group.items" :key="link.id" class="il-row" :class="{ 'il-row-unresolved': isUnresolved(link) }" @click="openTarget(link, $event)">
              <span class="w-[72px] shrink-0 font-mono text-xs text-neutral-500">{{ displayCode(link) }}</span>
              <!-- Badge hugs the title; a long title truncates and pushes it to the right edge (IST-108). -->
              <span class="flex-1 min-w-0 flex items-center gap-1">
                <span class="min-w-0 overflow-hidden text-neutral-800 text-ellipsis whitespace-nowrap" :class="{ 'text-neutral-500 italic': isUnresolved(link) }">{{ displayTitle(link) }}</span>
                <span v-if="commentCount(link)" class="comment-badge" :title="t('issue.comments')"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('message')"></svg>{{ commentCount(link) > 1 ? commentCount(link) : '' }}</span>
              </span>
              <span v-if="releaseName(link)" class="il-release">{{ releaseName(link) }}</span>
              <span v-if="targetStatus(link)" class="il-status" :class="statusToneMap[targetStatus(link)!]" :style="!statusToneMap[targetStatus(link)!] ? { background: (statusHexMap[targetStatus(link)!] || '#888') + '18', color: (statusHexMap[targetStatus(link)!] || '#888') } : {}">
                {{ statusLabelMap[targetStatus(link)!] || targetStatus(link) }}
              </span>
              <button v-if="canEdit" type="button" class="il-remove" :title="t('views.issueDetailModal.links.remove')" @click.stop="removeLink(link)">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('close')"></svg>
                <span class="il-remove-label">{{ t('views.issueDetailModal.links.remove') }}</span>
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <IssueLinkPickerModal
      v-if="pickerOpen"
      :project-id="issue.projectId"
      :issue-id="issue.id"
      :existing-links="issue.links || []"
      @close="pickerOpen = false"
      @created="pickerOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import { useDialog } from '@/stores/dialogStore'
import type { Issue, IssueLink, IssueLinkRelation, IssueStatus } from '@/types/issue'
import { statusLabelMap, statusToneMap, statusHexMap, issueCommentCount } from '@/utils/issue'
import { actionIcon } from '@/utils/uiIcons'
import { openExternal } from '@/utils/tauri'
import { linkTargetForEvent } from '@/utils/linkOpen'
import { useIssuePermission } from '@/composables/useIssuePermission'

const IssueLinkPickerModal = defineAsyncComponent(() => import('@/components/IssueLinkPickerModal.vue'))

const props = defineProps<{ issue: Issue }>()
const emit = defineEmits<{ 'navigate-issue-by-code': [code: string] }>()

const { t } = useI18n()
const issueStore = useIssueStore()
const dialog = useDialog()
const { canEditIssue } = useIssuePermission()
// Adding/removing links edits the issue (IST-72).
const canEdit = computed(() => !issueStore.readOnly && canEditIssue(props.issue))

const collapsed = ref(false)
const pickerOpen = ref(false)

const RELATION_ORDER: IssueLinkRelation[] = ['blocks', 'blocked-by', 'duplicates', 'duplicated-by', 'relates-to']

const totalCount = computed(() => (props.issue.links || []).length)

const groupedLinks = computed(() => {
  const links = props.issue.links || []
  const byRel = new Map<IssueLinkRelation, IssueLink[]>()
  for (const l of links) {
    const arr = byRel.get(l.relation as IssueLinkRelation) || []
    arr.push(l)
    byRel.set(l.relation as IssueLinkRelation, arr)
  }
  return RELATION_ORDER
    .filter(r => byRel.has(r))
    .map(r => ({ relation: r, items: byRel.get(r) || [] }))
})

const targetIssue = (link: IssueLink): Issue | null => {
  if (!link.targetIssueId) return null
  return issueStore.getIssueById(link.targetIssueId) || null
}

const targetTitle = (link: IssueLink) => {
  const t = targetIssue(link)
  if (t) return t.title
  // Server denormalizes the target title so cross-project / uncached targets render.
  if (link.targetTitle) return link.targetTitle
  if (link.externalRef?.note) return link.externalRef.note
  if (link.externalRef?.url) return link.externalRef.url
  return ''
}

// A link is "unresolved" (dangling/corrupt) when it is an internal link
// with no code, no server-provided title, no loadable target issue and no
// external reference. Guards against legacy orphan links (pre-1.6.3) so a raw
// UUID never shows.
const isUnresolved = (link: IssueLink) =>
  !link.externalRef && !link.targetCode && !link.targetTitle && !targetIssue(link)

// Prefer the resolved target issue's real code (authoritative) over the stored
// denormalized targetCode, which can be stale/wrong; fall back to it when the
// target issue isn't loaded (e.g. cross-project links).
const displayCode = (link: IssueLink) =>
  targetIssue(link)?.code || link.targetCode || '—'

const displayTitle = (link: IssueLink) =>
  isUnresolved(link) ? t('views.issueDetailModal.links.unresolvedTarget') : targetTitle(link)

const targetStatus = (link: IssueLink): IssueStatus | null => {
  const t = targetIssue(link)
  return (t?.status as IssueStatus) || link.targetStatus || null
}

// IST-108: the cached target issue stays current as comments are added or removed; the
// server-denormalized count covers targets not in the cache (cross-project, never fetched).
const commentCount = (link: IssueLink): number => {
  const target = targetIssue(link)
  const cached = target && (typeof target.commentCount === 'number' || Array.isArray(target.comments))
  return cached ? issueCommentCount(target) : (link.targetCommentCount || 0)
}

// IST-11: on a CRM ticket the linked development issues also show the release they ship in — the
// question a support agent actually has. Other issues keep the plain code/title/status row.
const isCrmTicket = computed(() => issueStore.getProjectById(props.issue.projectId)?.template === 'crm')
const releaseName = (link: IssueLink): string => {
  if (!isCrmTicket.value) return ''
  const releaseId = targetIssue(link)?.releaseId || link.targetReleaseId
  if (!releaseId) return ''
  const release = issueStore.getReleaseById(releaseId)
  return release ? `${release.code} ${release.title}`.trim() : ''
}

const openTarget = (link: IssueLink, e?: MouseEvent) => {
  if (link.targetCode) emit('navigate-issue-by-code', link.targetCode)
  // Not an anchor, so the shell's link interceptor never sees it — `window.open` does nothing in
  // the desktop webview, which left external references unopenable there.
  else if (link.externalRef?.url) void openExternal(link.externalRef.url, e ? linkTargetForEvent(e) : 'os')
}

const removeLink = async (link: IssueLink) => {
  if (!(await dialog.confirm({ message: t('views.issueDetailModal.links.deleteConfirm') }))) return
  try {
    await issueStore.deleteIssueLink(props.issue.projectId, props.issue.id, link.id)
  } catch (e: any) {
    dialog.alert({ message: e?.message || t('views.issueDetailModal.links.picker.deleteError') })
  }
}
</script>

<style scoped lang="scss">
.il-add-btn {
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
  cursor: pointer;
  transition: background .1s;

  &:hover {
    background: var(--primary-50);
  }
}

.collapsible-header {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;

  &:hover .collapsible-chev {
    color: var(--neutral-700);
  }
}

.collapsible-chev {
  color: var(--neutral-400);
  transition: transform 0.15s;
  flex-shrink: 0;

  &.is-collapsed {
    transform: rotate(-90deg);
  }
}

.il-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-2);
  font-size: var(--text-sm);
  border-radius: var(--radius-sm);
  cursor: pointer;

  &:hover {
    background: var(--neutral-25);
  }

  &.il-row-unresolved { cursor: default; }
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

.il-release {
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  white-space: nowrap;
  flex-shrink: 0;
}

.il-status {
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

.il-remove {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  padding: 4px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  color: var(--neutral-400);
  flex-shrink: 0;

  &:hover {
    color: var(--danger-dark);
    background: var(--danger-light);
  }
}

/* icon-only on desktop; show the label on mobile */
.il-remove-label {
  display: none;
  font-size: var(--text-xs);
}

@media (max-width: 768px) {
  .il-remove {
    padding: 4px 8px;
    color: var(--danger-dark);
    background: var(--danger-light);
  }

  .il-remove-label {
    display: inline;
    font-size: var(--text-xxs);
  }
}
</style>
