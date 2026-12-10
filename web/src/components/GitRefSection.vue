<template>
  <!-- Linked PRs, commits and branches — the whole section hides when empty, but shows while loading or when a branch action is available. -->
  <div v-if="loading || refs.length || showBranchActions" class="mt-2 pt-2 border-t border-x-0 border-b-0 border-solid border-neutral-100">
    <div class="flex items-center justify-between gap-2 mb-1">
      <button type="button" class="collapsible-header" @click="collapsed = !collapsed">
        <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="text-xs font-semibold text-neutral-500">{{ t('views.issueDetailModal.gitRefs.title') }}</span>
        <span v-if="refs.length > 0" class="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 ml-1 text-xxs font-semibold text-neutral-600 bg-neutral-100 rounded-full">{{ refs.length }}</span>
      </button>

      <div v-if="showBranchActions" class="gr-branch-actions">
        <button type="button" class="gr-branch-btn" :disabled="busyBranch" @click.stop="onCreateClick">
          <span v-if="busyBranch" class="gr-branch-spin"></span>
          <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('git-branch')"></svg>
          {{ t('views.issueDetailModal.gitRefs.createBranch') }}
        </button>
        <button type="button" class="gr-branch-btn" @click.stop="onCopyClick">
          {{ copiedName ? t('views.issueDetailModal.gitRefs.copied') : t('views.issueDetailModal.gitRefs.copyBranchName') }}
        </button>

        <template v-if="menuMode">
          <div class="gr-branch-backdrop" @click="menuMode = null"></div>
          <div class="gr-branch-menu">
            <button
              v-for="ig in branchIntegrations"
              :key="ig.id"
              type="button"
              class="gr-branch-menu-item"
              @click="onPickIntegration(ig.id)"
            >
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(`git-${ig.provider}`)"></svg>
              <span class="gr-branch-menu-name">{{ ig.repo || providerLabel(ig.provider) }}</span>
            </button>
          </div>
        </template>
      </div>
    </div>

    <div v-show="!collapsed" class="flex flex-col gap-2 pt-1">
      <LoadingInline v-if="loading" block :label="t('views.issueDetailModal.gitRefs.loading')" />
      <template v-else>
        <a
          v-for="r in refs"
          :key="r.id"
          class="gr-row"
          :href="r.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          <svg class="gr-provider-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" :title="r.provider" v-html="providerIcon(r.provider)"></svg>
          <span class="gr-kind">{{ kindLabel(r.kind) }}</span>
          <span class="gr-ref font-mono">{{ refIdent(r) }}</span>
          <span class="gr-title">{{ r.title || refIdent(r) }}</span>
          <span v-if="r.state" class="gr-state" :class="stateTone(r.state)">{{ stateLabel(r.state) }}</span>
          <button
            v-if="!issueStore.readOnly"
            type="button"
            class="gr-remove"
            :title="t('views.issueDetailModal.gitRefs.remove')"
            @click.stop.prevent="removeRef(r)"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('close')"></svg>
            <span class="gr-remove-label">{{ t('views.issueDetailModal.gitRefs.remove') }}</span>
          </button>
        </a>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { get, post, del } from '@/api/client'
import { useIssueStore } from '@/stores/issueStore'
import { useDialog } from '@/stores/dialogStore'
import { actionIcon } from '@/utils/uiIcons'
import LoadingInline from '@/components/LoadingInline.vue'
import type { Issue } from '@/types/issue'

// The shared contract (GITREF) — exactly the API's response shape.
type GitRefKind = 'pr' | 'commit' | 'branch'
type GitRefProvider = 'github' | 'gitlab' | 'gitea'
interface GitRef {
  id: string
  provider: GitRefProvider
  kind: GitRefKind
  number?: number | null
  sha?: string | null
  branch?: string | null
  url: string
  title?: string | null
  state?: 'open' | 'merged' | 'closed' | null
  repo?: string
  createdAt?: string
}

const props = defineProps<{ issue: Issue }>()

const { t } = useI18n()
const issueStore = useIssueStore()
const dialog = useDialog()

const collapsed = ref(false)
const loading = ref(false)
const refs = ref<GitRef[]>([])

async function load() {
  if (!props.issue.projectId || !props.issue.id) return
  loading.value = true
  try {
    const data = await get<GitRef[]>(
      `/git/refs?projectId=${encodeURIComponent(props.issue.projectId)}&issueId=${encodeURIComponent(props.issue.id)}`,
      { silent: true },
    )
    refs.value = Array.isArray(data) ? data : []
  } catch {
    refs.value = []
  } finally {
    loading.value = false
  }
}

// Integrations scoped to this issue's projectId, as branch targets. Empty projectIds means all projects.
interface BranchIntegration { id: string; provider: string; repo: string; projectIds: string[] }
const branchIntegrations = ref<BranchIntegration[]>([])
const menuMode = ref<'create' | 'copy' | null>(null)
const busyBranch = ref(false)
const copiedName = ref(false)

const showBranchActions = computed(() => !issueStore.readOnly && branchIntegrations.value.length > 0)

async function loadIntegrations() {
  branchIntegrations.value = []
  menuMode.value = null
  if (!props.issue.projectId || issueStore.readOnly) return
  try {
    const data = await get<{ integrations: BranchIntegration[] }>('/git/integrations', { silent: true })
    const list = Array.isArray(data?.integrations) ? data.integrations : []
    branchIntegrations.value = list.filter(
      (ig) => !ig.projectIds?.length || ig.projectIds.includes(props.issue.projectId),
    )
  } catch {
    branchIntegrations.value = []
  }
}

watch(() => props.issue.id, () => { load(); loadIntegrations() }, { immediate: true })

const providerLabel = (provider: string): string => t(`views.gitIntegration.providers.${provider}`)

const providerIcon = (provider: string): string => actionIcon(`git-${provider}`)

function onCreateClick() {
  if (busyBranch.value) return
  const only = branchIntegrations.value.length === 1 ? branchIntegrations.value[0] : null
  if (only) createBranch(only.id)
  else menuMode.value = menuMode.value === 'create' ? null : 'create'
}

function onCopyClick() {
  const only = branchIntegrations.value.length === 1 ? branchIntegrations.value[0] : null
  if (only) copyBranchName(only.id)
  else menuMode.value = menuMode.value === 'copy' ? null : 'copy'
}

function onPickIntegration(id: string) {
  const mode = menuMode.value
  if (mode === 'create') createBranch(id)
  else if (mode === 'copy') copyBranchName(id)
}

async function createBranch(id: string) {
  if (busyBranch.value) return
  menuMode.value = null
  busyBranch.value = true
  try {
    const data = await post<{ name: string; url: string }>(
      `/git/integrations/${encodeURIComponent(id)}/branch`,
      { issueCode: props.issue.code },
    )
    await load()
    await dialog.alert({ message: t('views.issueDetailModal.gitRefs.branchCreated', { name: data?.name || '' }) })
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.issueDetailModal.gitRefs.branchError') })
  } finally {
    busyBranch.value = false
  }
}

async function copyBranchName(id: string) {
  menuMode.value = null
  try {
    const data = await get<{ name: string }>(
      `/git/integrations/${encodeURIComponent(id)}/branch-name?issueCode=${encodeURIComponent(props.issue.code)}`,
      { silent: true },
    )
    if (!data?.name) throw new Error()
    await navigator.clipboard.writeText(data.name)
    copiedName.value = true
    setTimeout(() => { copiedName.value = false }, 1500)
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.issueDetailModal.gitRefs.branchNameError') })
  }
}

const kindLabel = (kind: GitRefKind): string => t(`views.issueDetailModal.gitRefs.kind.${kind}`)

const refIdent = (r: GitRef): string => {
  if (r.kind === 'commit') return (r.sha || '').slice(0, 7)
  if (r.kind === 'branch') return r.branch || ''
  return r.number != null ? `#${r.number}` : (r.branch || '')
}

const stateLabel = (state: string): string => t(`views.issueDetailModal.gitRefs.state.${state}`)

const stateTone = (state: string): string => {
  switch (state) {
    case 'open': return 'is-open'
    case 'merged': return 'is-merged'
    case 'closed': return 'is-closed'
    default: return 'is-neutral'
  }
}

async function removeRef(r: GitRef) {
  if (!(await dialog.confirm({ message: t('views.issueDetailModal.gitRefs.deleteConfirm') }))) return
  try {
    await del(`/git/refs/${encodeURIComponent(r.id)}?projectId=${encodeURIComponent(props.issue.projectId)}&issueId=${encodeURIComponent(props.issue.id)}`)
    refs.value = refs.value.filter((x) => x.id !== r.id)
  } catch (e: any) {
    dialog.alert({ message: e?.message || t('views.issueDetailModal.gitRefs.deleteError') })
  }
}
</script>

<style scoped lang="scss">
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

.gr-branch-actions {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  flex-shrink: 0;
}

.gr-branch-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-700);
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  cursor: pointer;
  white-space: nowrap;

  &:hover:not(:disabled) {
    background: var(--neutral-50);
    border-color: var(--neutral-300);
  }

  &:disabled {
    opacity: 0.6;
    cursor: default;
  }
}

.gr-branch-spin {
  width: 12px;
  height: 12px;
  border: 2px solid var(--neutral-300);
  border-top-color: var(--primary-500);
  border-radius: 50%;
  animation: gr-branch-spin 0.6s linear infinite;
}

@keyframes gr-branch-spin {
  to { transform: rotate(360deg); }
}

.gr-branch-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10;
}

.gr-branch-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 11;
  min-width: 180px;
  max-width: 260px;
  padding: var(--space-1);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.gr-branch-menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: none;
  background: none;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  color: var(--neutral-700);
  cursor: pointer;
  text-align: left;

  &:hover {
    background: var(--neutral-50);
  }
}

.gr-branch-menu-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gr-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-2);
  font-size: var(--text-sm);
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-decoration: none;
  color: inherit;

  &:hover {
    background: var(--neutral-25);
  }
}

.gr-provider-icon {
  flex-shrink: 0;
  color: var(--neutral-600);
}

.gr-kind {
  flex-shrink: 0;
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-600);
  border: 1px solid var(--neutral-100);
}

.gr-ref {
  flex-shrink: 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.gr-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--neutral-800);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gr-state {
  display: inline-flex;
  align-items: center;
  font-size: var(--text-xxs);
  font-weight: 500;
  padding: 2px 7px;
  border-radius: var(--radius-full);
  white-space: nowrap;
  flex-shrink: 0;

  &.is-open { background: var(--success-light); color: var(--success-dark); }
  &.is-merged { background: var(--purple-light); color: var(--purple-dark); }
  &.is-closed { background: var(--danger-light); color: var(--danger-dark); }
  &.is-neutral { background: var(--neutral-100); color: var(--neutral-600); }
}

.gr-remove {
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

.gr-remove-label {
  display: none;
  font-size: var(--text-xs);
}

@media (max-width: 768px) {
  .gr-remove {
    padding: 4px 8px;
    color: var(--danger-dark);
    background: var(--danger-light);
  }

  .gr-remove-label {
    display: inline;
    font-size: var(--text-xxs);
  }
}
</style>
