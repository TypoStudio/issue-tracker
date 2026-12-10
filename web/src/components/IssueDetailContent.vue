<template>
  <div class="ic-wrap">
    <div v-if="showTitle" class="ic-header">
      <div v-if="issue.tags?.length" class="ic-title-tags">
        <span v-for="tg in issue.tags" :key="tg" class="ic-tag" @click="emit('filterTag', tg)">{{ tg }}</span>
      </div>
      <h2 class="ic-title">{{ issue.title }}</h2>
    </div>

    <!-- body (moved below title) -->
    <div v-if="issue.description" class="ic-description">
      <button type="button" class="collapsible-header" @click="collapsed.desc = !collapsed.desc">
        <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed.desc }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="ic-section-label">{{ t('issue.description') }}</span>
      </button>
      <div v-show="!collapsed.desc" class="description" v-html="renderedDescription" @click="onDescClick"></div>
    </div>

    <!-- CRM resolution info (resolved-at, handling time, resolution note) — it can run long, so it sits below the body description rather than in the narrow right summary. -->
    <CrmInfoSection v-if="isCrmIssue && hasResolutionInfo" :issue="issue" variant="resolution" class="ic-crm-resolution" />

    <!-- Resolution note — a fixed slot right under the body so progress/completion detail is on screen
         without scrolling a comment thread. Sub-issue notes roll up here on the parent. -->
    <div v-if="showResolution" class="ic-resolution">
      <button type="button" class="collapsible-header" @click="collapsed.resolution = !collapsed.resolution">
        <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed.resolution }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="ic-section-label">{{ t('issue.resolutionNote') }}</span>
        <span v-if="resolvedAtText" class="ic-res-time">{{ resolvedAtText }}</span>
      </button>
      <div v-show="!collapsed.resolution" class="ic-res-body">
        <div v-if="renderedResolution" class="description markup-body" v-html="renderedResolution" @click="onDescClick"></div>
        <div v-else class="ui-empty ic-res-empty">{{ t('views.issueDetailModal.resolutionEmptyWithSubs') }}</div>

        <!-- sub-issue rollup -->
        <div v-if="subResolutions.length" class="ic-res-subs">
          <span class="ic-res-subs-label">{{ t('views.issueDetailModal.subResolutionLabel') }}</span>
          <div v-for="sub in subResolutions" :key="sub.issue.id" class="ic-res-sub" @click="emit('openSubIssue', sub.issue)">
            <span class="ic-res-sub-code">{{ sub.issue.code }}</span>
            <span class="pill" :class="statusToneMap[sub.issue.status]">{{ statusLabelMap[sub.issue.status] }}</span>
            <span class="ic-res-sub-text">{{ sub.text }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- attachments (below description) -->
    <FileAttachments v-if="(issue.attachments || []).length" class="ic-attachments" :issue-id="issue.id" :project-id="issue.projectId" :issue-code="issue.code" :attachments="issue.attachments || []" :editable="false" />

    <!-- info panel (narrow screens only — shown in the modal right panel on wide screens).
         CRM 티켓 정보는 본문 아래가 아니라 이 정보 섹션의 맨 위에 붙인다(넓은 화면은 우측 패널이 담당). -->
    <div v-if="showInfo" class="ic-info-inline">
      <CrmInfoSection v-if="isCrmIssue" :issue="issue" class="ic-crm" />
      <IssueInfoProps :issue="issue" @filter-tag="(tag) => emit('filterTag', tag)" />
    </div>

    <!-- parent issue -->
    <div v-if="issue.parentId && parentIssue" class="pi-wrap">
      <div class="pi-header">
        <button type="button" class="collapsible-header" @click="collapsed.parent = !collapsed.parent">
          <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed.parent }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
          <span class="ic-section-label">{{ t('views.issueDetailModal.parentIssue') }}</span>
        </button>
        <button v-if="canEdit" class="pi-action-btn sub-btn" @click="convertToTopLevel" :disabled="parentChanging" :title="t('views.issueDetailModal.convertToTopLevel')">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevrons-left')"></svg>
          {{ t('views.issueDetailModal.convertToTopLevel') }}
        </button>
      </div>
      <div v-show="!collapsed.parent" class="pi-row" @click="emit('openParent', parentIssue)">
        <span class="pi-code">{{ parentIssue.code }}</span>
        <span class="pi-title">{{ parentIssue.title }}</span>
        <span class="pill" :class="statusToneMap[parentIssue.status]">{{ statusLabelMap[parentIssue.status] }}</span>
        <span class="pi-assignee" :class="{ 'opacity-50 italic': issueStore.isAssigneeInactive(parentIssue.assigneeId) }">{{ issueStore.getAssigneeName(parentIssue.assigneeId) }}</span>
        <span class="pi-trail-spacer" aria-hidden="true"></span>
      </div>
    </div>

    <!-- grouped issues -->
    <SubIssueSection v-if="issue.parentId && parentIssue" ref="siblingSectionRef" :parent-issue="parentIssue" :current-id="issue.id" mode="siblings" @open-sub-issue="(sub) => emit('openSubIssue', sub)" />

    <!-- related issues (Phase 5-1) -->
    <IssueLinkSection :issue="issue" @navigate-issue-by-code="(code) => emit('navigateIssueByCode', code)" />

    <!-- linked PR/commit/branch (git integration) -->
    <GitRefSection :issue="issue" />

    <!-- sub-issues -->
    <SubIssueSection v-if="!issue.parentId" ref="subIssueSectionRef" :parent-issue="issue" @open-sub-issue="(sub) => emit('openSubIssue', sub)">
      <template v-if="!hasOwnChildren && canEdit" #header-extra>
        <button class="si-move-btn sub-btn" @click="openMoveToParent" :disabled="parentChanging" :title="t('views.issueDetailModal.moveToParent')">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevrons-right')"></svg>
          {{ t('views.issueDetailModal.moveToParent') }}
        </button>
      </template>
    </SubIssueSection>

    <!-- parent selection modal -->
    <MoveToParentModal v-if="moveToParentOpen" :project-id="issue.projectId" :exclude-id="issue.id" @select="onSelectNewParent" @close="moveToParentOpen = false" />

    <!-- image lightbox -->
    <ImageLightbox v-if="lightboxSrc" :src="lightboxSrc" :name="lightboxName" :type="lightboxType" @close="closeLightbox" />
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import type { Issue } from '@/types/issue'
import { statusLabelMap, statusToneMap } from '@/utils/issue'
import { renderMarkup, highlightMentions } from '@/utils/jiraMarkup'
import { actionIcon } from '@/utils/uiIcons'
import SubIssueSection from '@/components/SubIssueSection.vue'
import IssueInfoProps from '@/components/IssueInfoProps.vue'
import FileAttachments from '@/components/FileAttachments.vue'
import IssueLinkSection from '@/components/IssueLinkSection.vue'
import GitRefSection from '@/components/GitRefSection.vue'
import CrmInfoSection from '@/components/CrmInfoSection.vue'
import { useDialog } from '@/stores/dialogStore'
import { useIssuePermission } from '@/composables/useIssuePermission'
const dialog = useDialog()

const ImageLightbox = defineAsyncComponent(() => import('@/components/ImageLightbox.vue'))
const MoveToParentModal = defineAsyncComponent(() => import('@/components/MoveToParentModal.vue'))

const props = withDefaults(defineProps<{ issue: Issue; showTitle?: boolean; showInfo?: boolean }>(), { showTitle: true, showInfo: true })
const emit = defineEmits<{
  filterTag: [tag: string]
  openParent: [parent: Issue]
  openSubIssue: [issue: Issue]
  navigateIssueByCode: [code: string]
}>()

const { t } = useI18n()
const issueStore = useIssueStore()
const router = useRouter()
const { canEditIssue } = useIssuePermission()
// Re-parenting changes this issue, so it needs edit rights (IST-72).
const canEdit = computed(() => !issueStore.readOnly && canEditIssue(props.issue))

// Issues in a CRM project show the CRM info section.
const isCrmIssue = computed(() => issueStore.getProjectById(props.issue.projectId)?.template === 'crm')
// The resolution block appears only when there's something to put in it — a resolved time or a note.
const hasResolutionInfo = computed(() => !!(props.issue.resolvedAt || props.issue.crm?.resolutionNote))

const collapsed = reactive({ parent: false, desc: false, resolution: false })
const subIssueSectionRef = ref<{ reload: () => Promise<void> } | null>(null)
const siblingSectionRef = ref<{ reload: () => Promise<void> } | null>(null)
const parentChanging = ref(false)
const moveToParentOpen = ref(false)

const lightboxSrc = ref('')
const lightboxName = ref('')
const lightboxType = ref('')
const closeLightbox = () => { lightboxSrc.value = ''; lightboxName.value = ''; lightboxType.value = '' }

const parentIssue = computed(() => props.issue.parentId ? issueStore.getIssueById(props.issue.parentId) : null)
// Bodies tag @mentions of registered users (.mention-tag) just as comments do.
const renderedDescription = computed(() =>
  highlightMentions(renderMarkup(props.issue.description || ''), issueStore.assignees)
)
const hasOwnChildren = computed(() => issueStore.getSubIssueCount(props.issue.id) > 0)

// Resolution note: strip tags to tell real content from an empty editor's <p></p>.
const plainText = (html?: string | null) => (html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim()
const renderedResolution = computed(() =>
  plainText(props.issue.resolutionNote)
    ? highlightMentions(renderMarkup(props.issue.resolutionNote || ''), issueStore.assignees)
    : ''
)
// Sub-issue rollup — the parent shows each child's status plus a one-line excerpt of its note,
// so the whole handling state reads on one screen. Sub-issues themselves show only their own note.
const subResolutions = computed(() => {
  if (props.issue.parentId) return []
  return issueStore.getSubIssues(props.issue.id)
    .map((sub) => ({ issue: sub, text: plainText(sub.resolutionNote) }))
    .filter((s) => !!s.text)
    .map((s) => ({ ...s, text: s.text.length > 140 ? s.text.slice(0, 140) + '…' : s.text }))
})
const showResolution = computed(() => !isCrmIssue.value && (!!renderedResolution.value || subResolutions.value.length > 0))
const resolvedAtText = computed(() => {
  if (!props.issue.resolvedAt) return ''
  const d = new Date(props.issue.resolvedAt)
  return isNaN(d.getTime()) ? '' : d.toLocaleString()
})

const convertToTopLevel = async () => {
  if (parentChanging.value || !props.issue.parentId) return
  if (!(await dialog.confirm({ message: t('views.issueDetailModal.convertToTopLevelConfirm') }))) return
  const oldParentId = props.issue.parentId
  parentChanging.value = true
  try {
    await issueStore.updateIssue(props.issue.id, { parentId: '' } as any, props.issue.projectId)
    if (oldParentId) {
      await issueStore.searchIssuesPaged({ parentId: oldParentId, includeSubIssues: 'true', pageSize: 100, page: 1 }).catch(() => { })
    }
  } catch (e: any) {
    console.error(e)
    dialog.alert({ message: e?.message || t('views.issueDetailModal.parentChangeFailed') })
  } finally { parentChanging.value = false }
}
const openMoveToParent = () => {
  if (parentChanging.value) return
  moveToParentOpen.value = true
}
const onSelectNewParent = async (target: Issue) => {
  if (parentChanging.value) return
  moveToParentOpen.value = false
  parentChanging.value = true
  try {
    await issueStore.updateIssue(props.issue.id, { parentId: target.id } as any, props.issue.projectId)
    await issueStore.searchIssuesPaged({ parentId: target.id, includeSubIssues: 'true', pageSize: 100, page: 1 }).catch(() => { })
    subIssueSectionRef.value?.reload?.()
    siblingSectionRef.value?.reload?.()
  } catch (e: any) {
    console.error(e)
    dialog.alert({ message: e?.message || t('views.issueDetailModal.parentChangeFailed') })
  } finally { parentChanging.value = false }
}
const onDescClick = (e: MouseEvent) => {
  const target = e.target as HTMLElement
  // Clicking a mention tag opens that user's profile (a click on the avatar child resolves up to .mention-tag)
  const mentionName = (target.closest('.mention-tag') as HTMLElement | null)?.dataset?.mention
  if (mentionName) {
    e.preventDefault()
    const u = issueStore.assignees.find(a => a.name === mentionName)
    if (u) router.push({ name: 'profile', params: { id: u.id } })
    return
  }
  if (target.tagName === 'IMG' && target.getAttribute('src')) {
    e.preventDefault()
    lightboxSrc.value = target.getAttribute('src')!
    return
  }
  const anchor = target.closest('a') as HTMLAnchorElement | null
  const href = anchor?.getAttribute('href')
  if (!anchor || !href) return
  let inAppPath: string | null = null
  try {
    const url = new URL(href, window.location.origin)
    if (url.origin === window.location.origin) inAppPath = url.pathname + url.search + url.hash
  } catch {
    if (href.startsWith('/')) inAppPath = href
  }
  if (inAppPath) {
    e.preventDefault()
    const issueCodeFromPath = inAppPath.match(/^\/issue\/([^/?#]+)/)?.[1]
    let issueCodeFromQuery: string | null = null
    try {
      const u = new URL(inAppPath, window.location.origin)
      if (u.pathname === '/issues') issueCodeFromQuery = u.searchParams.get('code')
    } catch { /* ignore */ }
    const code = issueCodeFromPath || issueCodeFromQuery
    if (code) {
      emit('navigateIssueByCode', code)
      return
    }
    router.push(inAppPath)
    return
  }
  e.preventDefault()
  window.open(href, '_blank')
}

defineExpose({
  reload: async () => {
    await Promise.all([
      subIssueSectionRef.value?.reload?.(),
      siblingSectionRef.value?.reload?.(),
    ])
  },
})
</script>

<style scoped lang="scss">
.ic-wrap {
  display: flex;
  flex-direction: column;
}

.ic-header {
  background: var(--neutral-0);
  /* Pin to the top of the scroll container (modal-body / dp-body, both bg neutral-0).
     The containers zero their top padding so this pins flush to the top; the header
     supplies its own top spacing via padding-top. No horizontal bleed — it spans the
     content column (content never enters the container's side padding), which keeps it
     robust across breakpoints whose horizontal padding differs. */
  position: sticky;
  top: calc(var(--space-4) * -1);
  z-index: 5;
  margin: 0 0 var(--space-3);
  padding: 0 0 var(--space-2);
  border-bottom: 1px solid var(--neutral-100);
}
.ic-title {
  font-size: var(--text-lg);
  font-weight: 600;
  color: var(--neutral-900);
  line-height: 1.3;
  margin: 0;
}
.ic-title-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: var(--space-2);
}
.ic-tag {
  font-size: var(--text-xs);
  padding: 2px 8px;
  background: var(--neutral-50);
  border-radius: var(--radius-full);
  color: var(--neutral-600);
  cursor: pointer;
}
.ic-tag:hover {
  background: var(--neutral-100);
}

.ic-description {
  margin: var(--space-2) 0;
}

.ic-crm {
  margin-bottom: var(--space-3);
}

.ic-crm-resolution {
  margin: var(--space-2) 0;
}

.ic-resolution {
  margin: var(--space-2) 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--neutral-25);
  border: 1px solid var(--neutral-100);

  .description {
    padding: 0;
  }
}

.ic-res-time {
  font-size: var(--text-xs);
  color: var(--neutral-400);
  margin-left: var(--space-1);
}

.ic-res-empty {
  text-align: left;
  font-size: var(--text-xs);
  padding: 0;
}

.ic-res-subs {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--neutral-100);
}

.ic-res-subs-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

.ic-res-sub {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: var(--text-sm);

  &:hover {
    background: var(--neutral-50);
  }

  .pill {
    align-self: center;
    flex-shrink: 0;
  }
}

.ic-res-sub-code {
  font-family: monospace;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  flex-shrink: 0;
}

.ic-res-sub-text {
  flex: 1;
  min-width: 0;
  color: var(--neutral-700);
  word-break: break-word;
}

.ic-divider {
  height: 1px;
  margin: var(--space-3) 0;
  background: var(--neutral-100);
}

.ic-section-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

.collapsible-header {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;
  margin-bottom: var(--space-1);

  &:hover .collapsible-chev {
    color: var(--neutral-700);
  }
}

.collapsible-chev {
  color: var(--neutral-400);
  transition: transform .15s;
  flex-shrink: 0;

  &.is-collapsed {
    transform: rotate(-90deg);
  }
}

.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 4px;
  flex-shrink: 0;
}

.pi-wrap,
.ic-info-inline {
  margin-top: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--neutral-100);
}

.pi-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-1);
}

.pi-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2);
  font-size: var(--text-sm);
  border-radius: var(--radius-sm);
  cursor: pointer;

  &:hover {
    background: var(--neutral-25);
  }
}

.pi-code {
  width: 72px;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.pi-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--neutral-800);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pi-assignee {
  flex-shrink: 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.pi-trail-spacer {
  width: 17px;
  flex-shrink: 0;
}

.description {
  font-size: var(--text-sm);
  line-height: 1.5;
  color: var(--neutral-700);
  word-break: break-word;
  padding: var(--space-3);

  /* @mention tags in the body — avatar plus name, with the same look as comments. */
  :deep(.mention-tag) {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    vertical-align: middle;
    padding: 0 6px 0 3px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--primary-600);
    background: var(--primary-50);
    border-radius: 999px;
    cursor: pointer;
    transition: background .1s;
  }
  :deep(.mention-tag:hover) {
    background: var(--primary-100);
  }
  :deep(.mention-ava) {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    font-size: 9px;
    font-weight: 600;
    line-height: 1;
    text-transform: uppercase;
  }

  :deep(p) {
    margin: 0 0 var(--space-2) 0;
  }

  :deep(ul),
  :deep(ol) {
    margin: 0 0 var(--space-2) 0;
    padding-left: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  :deep(blockquote) {
    padding-left: var(--space-3);
    color: var(--neutral-500);
    border-left: 3px solid var(--neutral-200);
    margin: 0 0 var(--space-2) 0;
  }

  :deep(code) {
    background: var(--neutral-50);
    padding: 1px 4px;
    border-radius: var(--radius-sm);
    font-size: 0.85em;
  }

  :deep(pre) {
    background: var(--neutral-50);
    padding: var(--space-2);
    border-radius: var(--radius-md);
    overflow: auto;
  }

  :deep(img) {
    max-width: 100%;
    cursor: zoom-in;
  }

  :deep(a) {
    color: var(--primary-600);
    text-decoration: underline;
  }

  :deep(.jira-table),
  :deep(table) {
    margin: var(--space-2) 0;
    font-size: var(--text-sm);
    border-collapse: collapse;

    th,
    td {
      padding: 4px 8px;
      text-align: left;
      border: 1px solid var(--neutral-200);
    }

    th {
      font-weight: 600;
      background: var(--neutral-50);
    }
  }
}
</style>
