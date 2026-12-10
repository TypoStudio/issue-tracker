<template>
  <div class="issue-detail-page panel">
    <LoadingInline v-if="loading" block />
    <div v-else-if="notFound" class="issue-detail-missing">
      <p>{{ t('views.issueDetail.notFound') }}</p>
      <button class="issue-detail-back" @click="goBack">{{ t('views.issueDetail.backToList') }}</button>
    </div>
    <IssueDetailModal
      v-else-if="issue"
      :issue="issue"
      :read-only="readOnly"
      :page-mode="true"
      :start-in-edit="startInEdit"
      @close="goBack"
      @switch-issue="goIssue"
      @delete="goBack"
      @filter-tag="goTag"
      @back-to-list="onBack"
      @exit-edit="clearEditQuery"
      @refresh="reload"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { get } from '@/api/client'
import LoadingInline from '@/components/LoadingInline.vue'
import type { Issue } from '@/types/issue'

// Reuses the modal component as-is without its chrome (page-mode), so the comment and history logic isn't duplicated.
const IssueDetailModal = defineAsyncComponent(() => import('@/components/IssueDetailModal.vue'))

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const issueStore = useIssueStore()
const issueViewStore = useIssueViewStore()

const issue = ref<Issue | null>(null)
const loading = ref(true)
const notFound = ref(false)
// Whether to open straight into edit mode on entry. Decided once, from the store's one-shot flag plus ?edit=1 for compatibility.
const startInEdit = ref(false)

// Whether this is read-only (public/anonymous) — the router guard sets issueStore.readOnly.
const readOnly = computed(() => route.meta.readOnly === true || issueStore.readOnly)

// Fetch a single issue by code. Read-only mode uses the public endpoint, since the authenticated /issues/:code 401s for anonymous users.
async function fetchByCode(code: string): Promise<any> {
  const path = readOnly.value
    ? `/public/issues/${encodeURIComponent(code)}`
    : `/issues/${encodeURIComponent(code)}`
  return get<any>(path)
}

async function load() {
  const code = String(route.params.code || '')
  loading.value = true
  notFound.value = false
  issue.value = null
  // Top up the meta needed to resolve assignee, status and type names, covering direct entry and refresh. Public meta is preloaded by the guard.
  if (!readOnly.value && !issueStore.projects.length) {
    try { await issueStore.loadMeta(true) } catch { /* ignore */ }
  }
  try {
    const data = await fetchByCode(code)
    if (data) issue.value = data as Issue
    else notFound.value = true
  } catch {
    notFound.value = true
  }
  loading.value = false
}

// Refresh button in the detail toolbar: re-fetch the same record in place (no loading flash) so the
// body, comments and history all show the latest.
async function reload() {
  const code = String(route.params.code || '')
  if (!code) return
  const data = await fetchByCode(code).catch(() => null)
  if (data && String(route.params.code || '') === code) issue.value = data as Issue
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push({ name: 'issues' })
}
// Navigating to a parent, sub or related issue swaps only the code on this same page, preserving the back stack.
function goIssue(i: Issue) {
  if (i?.code) router.push({ name: 'issue-detail', params: { code: i.code } })
}
// Clicking a tag goes to the list with that tag filtered.
function goTag(tag: string) {
  router.push({ name: 'issues', query: { tag } })
}
// On leaving edit (save or cancel) and returning to view mode, drop ?edit=1 from the URL without adding a history entry.
function clearEditQuery() {
  if (route.query.edit === undefined) return
  const { edit, ...rest } = route.query
  void edit
  router.replace({ query: rest })
}
// "< back to list" returns to the list position you came from, filters intact. Without one (a deep link or refresh) it falls back to the issue list.
function goList() {
  const ret = issueViewStore.listReturn
  if (ret) router.push({ path: ret.path, query: ret.query })
  else router.push({ name: 'issues' })
}
// ← back: from a sub-issue, go up one level to the parent; from a top-level issue, go to the list.
// Going up uses router.back to return to the existing parent page in history, keeping the stack clean. When there's no
// history — direct entry, say — the parent code is derived from the issue code (<parent>-<n>) and navigated to.
function onBack() {
  const cur = issue.value
  if (cur?.parentId) {
    if (window.history.length > 1) { router.back(); return }
    const segs = (cur.code || '').split('-')
    if (segs.length > 2) {
      router.push({ name: 'issue-detail', params: { code: segs.slice(0, -1).join('-') } })
      return
    }
  }
  goList()
}

onMounted(() => {
  // Work out the entry intent, then load. The modal mounts once after loading completes, so deciding here is enough.
  startInEdit.value = issueViewStore.consumePendingEdit() || route.query.edit === '1'
  load()
})
watch(() => route.params.code, (c, p) => { if (c && c !== p) load() })
</script>

<style scoped>
.issue-detail-page { height: 100%; display: flex; flex-direction: column; }
.issue-detail-missing {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  height: 100%;
  padding: var(--space-8);
  color: var(--neutral-500);
}
.issue-detail-back {
  padding: 6px 16px;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-700);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
}
.issue-detail-back:hover { background: var(--neutral-50); }


/* Transparent background for the bottom action bar. IssueRegisterModal's .inline-form .modal-footer rule
   has higher specificity, so it's overridden with !important. */
.issue-detail-page :deep(.inline-form .modal-footer) {
  bottom: calc(var(--space-3) * -1) !important;
}
</style>
