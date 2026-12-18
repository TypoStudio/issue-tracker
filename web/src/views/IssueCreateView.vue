<template>
  <div class="issue-create-page panel">
    <div class="issue-create-head">
      <button class="back-to-list-btn" @click="goList" :title="t('views.issueDetail.backToList')">
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('chevron-left')"></svg>
      </button>
      <h2 class="issue-create-title">{{ isCrmProject ? t('views.crm.form.createTitle') : t('views.issueListView.newIssue') }}</h2>
    </div>
    <div class="issue-create-body">
      <LoadingInline v-if="!metaReady" block :label="t('common.loading')" />
      <CrmTicketFormModal v-else-if="isCrmProject && defaultProjectId" :inline="true" :project-id="defaultProjectId" @close="goList" />
      <IssueRegisterModal
        v-else
        :key="route.fullPath"
        :inline="true"
        :default-project-id="defaultProjectId"
        :default-title="queryText('title')"
        :default-description="queryText('description')"
        :default-assignee-ids="defaultAssigneeIds"
        @close="goList"
        @save="goList"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useAuthStore } from '@/stores/authStore'
import LoadingInline from '@/components/LoadingInline.vue'
import { actionIcon } from '@/utils/uiIcons'

// The page-mode new-issue screen — it reuses the form component inline.
// A CRM (support) project mounts the dedicated intake form inline instead of the regular create form.
const IssueRegisterModal = defineAsyncComponent(() => import('@/components/IssueRegisterModal.vue'))
const CrmTicketFormModal = defineAsyncComponent(() => import('@/components/CrmTicketFormModal.vue'))

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const issueStore = useIssueStore()
const issueViewStore = useIssueViewStore()

// Entering with ?project=<prefix> makes that project the default; without it the form falls back to the first accessible project.
const defaultProjectId = computed<string | undefined>(() => {
  const p = route.query.project
  if (!p) return undefined
  const byPrefix = issueStore.projects.find(x => (x.prefix || '').toUpperCase() === String(p).toUpperCase())
  return byPrefix?.id || String(p)
})

// ?title= / ?description= prefill the form (quick chat's /write). Keyed on the URL so a second
// /write while this page is open remounts the form with the new values.
function queryText(key: 'title' | 'description'): string | undefined {
  const v = route.query[key]
  return typeof v === 'string' && v ? v : undefined
}

// ?assignee=me makes the signed-in person the assignee (the app's 이슈로 기능 고치기: a personal
// trigger only fires on its owner's issues).
const authStore = useAuthStore()
const defaultAssigneeIds = computed<string[] | undefined>(() =>
  route.query.assignee === 'me' && authStore.currentUser?.userId ? [authStore.currentUser.userId] : undefined
)

// Whether this is a CRM (support) project — it can't be decided without the project meta, so the form renders only after metaReady.
const isCrmProject = computed(
  () => !!defaultProjectId.value && issueStore.getProjectById(defaultProjectId.value)?.template === 'crm'
)

// Top up the meta (assignees, projects, status options) to cover direct entry and refresh.
const metaReady = ref(!!issueStore.projects.length)
onMounted(async () => {
  if (!metaReady.value) {
    try { await issueStore.loadMeta(true) } catch { /* ignore */ }
    metaReady.value = true
  }
})

// After saving or cancelling, return to the list you came from with filters intact, defaulting to the issue list.
function goList() {
  const ret = issueViewStore.listReturn
  if (ret) router.push({ path: ret.path, query: ret.query })
  else router.push({ name: 'issues' })
}
</script>

<style scoped>
/* Hallmark · pre-emit critique: P4 H5 E4 S5 R5 V4
 * genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app
 * contrast: pass (40–41) · tokens: pass (48) · responsive: static pass (49–57)
 */
.issue-create-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.issue-create-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3);
  border-bottom: 1px solid var(--neutral-50);
  background: var(--neutral-0);
  color: var(--neutral-900);
}

.issue-create-title {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
  margin: 0;
}

.back-to-list-btn {
  flex-shrink: 0;
  height: 28px;
  width: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 2px;
  color: var(--neutral-500);
  background: none;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-default), background-color var(--duration-fast) var(--ease-default);
}

.back-to-list-btn:hover {
  color: var(--primary-500);
  background: var(--primary-50);
}

.issue-create-body {
  flex: 1 1 auto;
  overflow: auto;
  padding: var(--space-4) var(--space-4) var(--space-3);
  background: var(--neutral-0);
}

/* The description input gets a white surface; the tokens handle dark mode on their own. */
.issue-create-body :deep(.editor-content) {
  background: var(--neutral-0);
}

/* Transparent background for the bottom action bar. IssueRegisterModal's .inline-form .modal-footer rule
   우선순위가 높아 important 로 덮어쓴다. */
.issue-create-body :deep(.inline-form .modal-footer) {
  bottom: calc(var(--space-3) * -1) !important;
}

@media (max-width: 48rem) {
  .issue-create-body { padding: var(--space-3); }
}
</style>
