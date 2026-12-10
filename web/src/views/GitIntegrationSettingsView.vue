<template>
  <div class="git-wrap">
    <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('integrations') }">
      <header class="card-head sec-head">
        <h2 class="card-title sec-toggle" @click="toggleSec('integrations')">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('git-branch')"></svg>
          {{ t('pages.gitIntegration.title') }}
          <span class="card-count">{{ integrations.length }}</span>
        <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <div class="head-actions">
          <button class="btn btn-primary" type="button" @click="openCreate">
            + {{ t('views.gitIntegration.newIntegration') }}
          </button>
        </div>
      </header>
      <p class="card-desc">{{ t('pages.gitIntegration.subtitle') }}</p>

      <LoadingInline v-if="loading" block :label="t('views.gitIntegration.loading')" />

      <div v-else-if="!integrations.length" class="ui-empty empty">
        {{ t('views.gitIntegration.empty') }}
      </div>

      <ul v-else class="integration-list">
        <li v-for="it in integrations" :key="it.id" class="integration-row">
          <div class="integration-row-main">
            <span class="provider">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="providerIcon(it.provider)"></svg>
              {{ providerLabel(it.provider) }}
            </span>
            <span v-if="it.repo" class="chip repo">{{ it.repo }}</span>
          </div>
          <div class="integration-row-meta">
            <span class="meta-label">{{ t('views.triggers.projects') }}:</span>
            <span v-if="!it.projectIds.length" class="chip all">{{ t('views.gitIntegration.allProjects') }}</span>
            <span v-for="pid in it.projectIds" :key="pid" class="proj-chip">
              <span class="proj-dot" :style="{ background: projectColor(pid) }"></span>
              {{ projectName(pid) }}
            </span>
          </div>
          <div class="integration-row-meta">
            <span class="meta-label">{{ t('views.gitIntegration.autoTransition') }}:</span>
            <template v-if="statusMapChips(it).length">
              <span v-for="c in statusMapChips(it)" :key="c.key" class="chip status">{{ c.label }}</span>
            </template>
            <span v-else class="chip off">{{ t('views.gitIntegration.autoTransitionNone') }}</span>
          </div>
          <div v-if="it.autoBranchStatus" class="integration-row-meta">
            <span class="meta-label">{{ t('views.gitIntegration.autoBranchLabel') }}:</span>
            <span class="chip status">{{ statusLabelMap[it.autoBranchStatus] || it.autoBranchStatus }}</span>
          </div>
          <div class="integration-row-actions">
            <label class="row-enable foot-enable" :title="it.enabled ? t('views.gitIntegration.enabled') : t('views.gitIntegration.disabled')">
              <input type="checkbox" :checked="it.enabled" :disabled="busyEnable === it.id" @change="toggleEnabled(it)" />
              <span class="foot-enable-track"></span>
            </label>
            <button class="btn-action act-edit icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="openEdit(it)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
            </button>
            <button class="btn-action act-delete danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="busyDelete === it.id" @click="removeIntegration(it)">
              <span v-if="busyDelete === it.id" class="btn-spin"></span>
              <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- create/edit modal -->
    <div v-if="formOpen" class="modal-overlay" :style="{ zIndex: formZ }" @click.self="requestCloseForm()">
      <form class="modal" @submit.prevent="save">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">
            {{ form.id ? t('views.gitIntegration.editTitle') : t('views.gitIntegration.createTitle') }}
          </h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseForm()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>

        <div class="modal-body">
          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.provider') }}</label>
            <select v-model="form.provider" class="field">
              <option v-for="prov in PROVIDERS" :key="prov" :value="prov">{{ providerLabel(prov) }}</option>
            </select>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.repo') }}</label>
            <input v-model="form.repo" class="field" placeholder="owner/name" />
            <p class="field-desc">{{ t('views.gitIntegration.repoHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.baseUrl') }}</label>
            <input v-model="form.baseUrl" class="field" placeholder="https://gitea.example.com" />
            <p class="field-desc">{{ t('views.gitIntegration.baseUrlHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.baseBranch') }}</label>
            <input v-model="form.baseBranch" class="field" placeholder="main" />
            <p class="field-desc">{{ t('views.gitIntegration.baseBranchHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.branchTemplate') }}</label>
            <input v-model="form.branchTemplate" class="field" placeholder="{code}-{slug}" />
            <p class="field-desc">{{ t('views.gitIntegration.branchTemplateHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">
              {{ t('views.triggers.fieldProjects') }}
              <span class="hint">{{ t('views.triggers.projectsHint') }}</span>
            </label>
            <div class="multibox">
              <div class="multibox-chips">
                <label class="multi-chip multibox-all" :class="{ active: form.projectIds.length === 0 }">
                  <input ref="allProjectsInputRef" type="checkbox" v-model="allProjectsSelected" />
                  {{ t('views.gitIntegration.allProjects') }}
                </label>
                <label v-for="proj in projects" :key="proj.id" class="multi-chip" :class="{ active: form.projectIds.includes(proj.id) }">
                  <input type="checkbox" :checked="form.projectIds.includes(proj.id)" @change="toggleProject(proj.id)" />
                  <span class="multi-dot" :style="{ background: proj.color }"></span>
                  {{ proj.name }}
                </label>
              </div>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.secret') }}</label>
            <input v-model="form.secret" type="password" class="field" autocomplete="off" :placeholder="secretPlaceholder" />
            <p class="field-desc">{{ t('views.gitIntegration.secretHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.token') }}</label>
            <input v-model="form.token" type="password" class="field" autocomplete="off" :placeholder="tokenPlaceholder" />
            <p class="field-desc">{{ t('views.gitIntegration.tokenHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.statusMapSection') }}</label>
            <p class="field-desc">{{ t('views.gitIntegration.statusMapHint') }}</p>
            <div class="statusmap-grid">
              <div v-for="ev in STATUS_EVENTS" :key="ev" class="statusmap-item">
                <label class="statusmap-label">{{ t(`views.gitIntegration.event.${ev}`) }}</label>
                <select v-model="form.statusMap[ev]" class="field">
                  <option :value="null">{{ t('views.gitIntegration.autoTransitionOff') }}</option>
                  <option v-for="s in statusOptions" :key="s" :value="s">{{ statusLabelMap[s] || s }}</option>
                </select>
              </div>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.autoBranchStatus') }}</label>
            <p class="field-desc">{{ t('views.gitIntegration.autoBranchHint') }}</p>
            <select v-model="form.autoBranchStatus" class="field">
              <option :value="null">{{ t('views.gitIntegration.autoTransitionOff') }}</option>
              <option v-for="s in statusOptions" :key="s" :value="s">{{ statusLabelMap[s] || s }}</option>
            </select>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.gitIntegration.webhookUrl') }}</label>
            <div v-if="form.id" class="webhook-row">
              <code class="webhook-value">{{ webhookUrl }}</code>
              <button type="button" class="btn-copy" @click="copyWebhookUrl">{{ copied ? t('views.gitIntegration.copied') : t('views.gitIntegration.copy') }}</button>
            </div>
            <p v-else class="field-desc">{{ t('views.gitIntegration.webhookPending') }}</p>
            <p v-if="form.id" class="field-desc">{{ t('views.gitIntegration.webhookUrlHint') }}</p>
          </div>
        </div>

        <footer class="modal-foot">
          <label class="foot-enable">
            <input type="checkbox" v-model="form.enabled" />
            <span class="foot-enable-track"></span>
            <span>{{ t('views.gitIntegration.enable') }}</span>
          </label>
          <button type="button" class="btn btn-text" @click="requestCloseForm()">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="saving">
            <span v-if="saving" class="btn-spin"></span>
            {{ form.id ? t('common.save') : t('common.create') }}
          </button>
        </footer>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useToggleModalDismiss } from '@/composables/useModalDismiss'
import { useI18n } from 'vue-i18n'
import { get, post, patch, del } from '@/api/client'
import { useIssueStore } from '@/stores/issueStore'
import { useDialog } from '@/stores/dialogStore'
import { statusLabelMap } from '@/utils/issue'
import { actionIcon } from '@/utils/uiIcons'
import LoadingInline from '@/components/LoadingInline.vue'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('git-settings-collapsed')

const { t } = useI18n()
const issueStore = useIssueStore()
const dialog = useDialog()

type Provider = 'github' | 'gitlab' | 'gitea' | 'gogs' | 'bitbucket' | 'gitee' | 'azuredevops'
const PROVIDERS: Provider[] = ['github', 'gitlab', 'gitea', 'gogs', 'bitbucket', 'gitee', 'azuredevops']

// Linear-style automatic status transitions per event. Each value is a status key, or null for off.
const STATUS_EVENTS = ['prOpened', 'prMerged', 'prClosed', 'commit'] as const
type StatusEvent = (typeof STATUS_EVENTS)[number]
type StatusMap = Record<StatusEvent, string | null>
const emptyStatusMap = (): StatusMap => ({ prOpened: null, prMerged: null, prClosed: null, commit: null })

interface Integration {
  id: string
  provider: Provider
  repo: string
  baseUrl?: string | null
  baseBranch?: string | null
  branchTemplate?: string | null
  projectIds: string[]
  statusMap?: Partial<StatusMap>
  autoBranchStatus?: string | null
  enabled: boolean
  hasSecret: boolean
  hasToken: boolean
  createdAt?: string
  updatedAt?: string
}

const projects = computed(() => issueStore.projects || [])
const statusOptions = computed(() => issueStore.statusOptions || [])

const integrations = ref<Integration[]>([])
const loading = ref(false)
const saving = ref(false)
const busyDelete = ref<string | null>(null)
const busyEnable = ref<string | null>(null)
const copied = ref(false)

const emptyForm = () => ({
  id: '',
  provider: 'github' as Provider,
  repo: '',
  baseUrl: '',
  baseBranch: '',
  branchTemplate: '',
  projectIds: [] as string[],
  secret: '',
  token: '',
  statusMap: emptyStatusMap(),
  autoBranchStatus: null as string | null,
  enabled: true,
  hasSecret: false,
  hasToken: false,
})
const form = ref(emptyForm())
const formOpen = ref(false)

const API_BASE = String((import.meta as any).env?.VITE_API_URL || 'http://localhost:4000/api').replace(/\/$/, '')
// The webhook route is global, so an integrationId query is required to find the target integration (a backend contract).
const webhookUrl = computed(() => `${API_BASE}/git/${form.value.provider}/webhook?integrationId=${encodeURIComponent(form.value.id)}`)

const providerLabel = (prov: Provider): string => t(`views.gitIntegration.providers.${prov}`)
const providerIcon = (prov: Provider): string => actionIcon(`git-${prov}`)
const projectName = (id: string): string => projects.value.find((p) => p.id === id)?.name || id
const projectColor = (id: string): string => projects.value.find((p) => p.id === id)?.color || 'var(--neutral-300)'

// List row: the configured per-event mappings as short chips (`open→in progress`). An empty array when everything is off.
function statusMapChips(it: Integration): { key: StatusEvent; label: string }[] {
  const map = it.statusMap || {}
  return STATUS_EVENTS.filter((ev) => map[ev]).map((ev) => {
    const status = map[ev] as string
    return { key: ev, label: `${t(`views.gitIntegration.eventShort.${ev}`)}→${statusLabelMap[status] || status}` }
  })
}

const secretPlaceholder = computed(() =>
  form.value.hasSecret ? t('views.gitIntegration.secretSet') : t('views.gitIntegration.secretEmpty'),
)
const tokenPlaceholder = computed(() =>
  form.value.hasToken ? t('views.gitIntegration.secretSet') : t('views.gitIntegration.secretEmpty'),
)

async function loadAll() {
  loading.value = true
  try {
    const data = await get<{ integrations: Integration[] }>('/git/integrations')
    integrations.value = Array.isArray(data?.integrations) ? data.integrations : []
  } catch (e: any) {
    integrations.value = []
    await dialog.alert({ message: e?.message || t('views.gitIntegration.loadError') })
  } finally {
    loading.value = false
  }
}

onMounted(loadAll)

function openCreate() {
  form.value = emptyForm()
  copied.value = false
  formOpen.value = true
}

function openEdit(i: Integration) {
  form.value = {
    id: i.id,
    provider: i.provider,
    repo: i.repo || '',
    baseUrl: i.baseUrl || '',
    baseBranch: i.baseBranch || '',
    branchTemplate: i.branchTemplate || '',
    projectIds: [...(i.projectIds || [])],
    secret: '',
    token: '',
    statusMap: {
      prOpened: i.statusMap?.prOpened ?? null,
      prMerged: i.statusMap?.prMerged ?? null,
      prClosed: i.statusMap?.prClosed ?? null,
      commit: i.statusMap?.commit ?? null,
    },
    autoBranchStatus: i.autoBranchStatus ?? null,
    enabled: !!i.enabled,
    hasSecret: !!i.hasSecret,
    hasToken: !!i.hasToken,
  }
  copied.value = false
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
}

// ESC/overlay/cancel — registers in modalStack and confirms when there are changes.
const snapForm = () => JSON.stringify(form.value)
const formSnapshot = ref('')
watch(formOpen, (open) => { if (open) formSnapshot.value = snapForm() })
const { requestClose: requestCloseForm, zIndex: formZ } = useToggleModalDismiss(formOpen, {
  onClose: closeForm,
  isDirty: () => formOpen.value && snapForm() !== formSnapshot.value,
})

// "All projects" toggle — clicking it again while already selected doesn't clear it; only picking an individual project does.
// With the model unchanged Vue won't resync the DOM checkbox, so it's forced back through the ref.
const allProjectsInputRef = ref<HTMLInputElement | null>(null)
const allProjectsSelected = computed<boolean>({
  get: () => form.value.projectIds.length === 0,
  set: (v: boolean) => {
    if (v) {
      form.value.projectIds = []
    } else if (form.value.projectIds.length === 0) {
      nextTick(() => {
        if (allProjectsInputRef.value) allProjectsInputRef.value.checked = true
      })
    }
  },
})
function toggleProject(id: string) {
  const idx = form.value.projectIds.indexOf(id)
  if (idx >= 0) form.value.projectIds.splice(idx, 1)
  else form.value.projectIds.push(id)
}

async function copyWebhookUrl() {
  try {
    await navigator.clipboard.writeText(webhookUrl.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}

async function save() {
  if (saving.value) return
  const body: Record<string, unknown> = {
    provider: form.value.provider,
    repo: form.value.repo.trim(),
    baseUrl: form.value.baseUrl.trim() || null,
    baseBranch: form.value.baseBranch.trim() || null,
    branchTemplate: form.value.branchTemplate.trim() || null,
    projectIds: form.value.projectIds,
    statusMap: form.value.statusMap,
    autoBranchStatus: form.value.autoBranchStatus || null,
    enabled: form.value.enabled,
  }
  // An empty secret or token isn't sent — the server keeps the existing value.
  if (form.value.secret) body.secret = form.value.secret
  if (form.value.token) body.token = form.value.token

  saving.value = true
  try {
    if (form.value.id) {
      await patch(`/git/integrations/${encodeURIComponent(form.value.id)}`, body)
    } else {
      await post('/git/integrations', body)
    }
    closeForm()
    await loadAll()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.gitIntegration.saveError') })
  } finally {
    saving.value = false
  }
}

async function toggleEnabled(it: Integration) {
  if (busyEnable.value) return
  const next = !it.enabled
  it.enabled = next // optimistic update
  busyEnable.value = it.id
  try {
    await patch(`/git/integrations/${encodeURIComponent(it.id)}`, { enabled: next })
  } catch (e: any) {
    it.enabled = !next // roll back
    await dialog.alert({ message: e?.message || t('views.gitIntegration.saveError') })
  } finally {
    busyEnable.value = null
  }
}

async function removeIntegration(it: Integration) {
  if (busyDelete.value) return
  if (!(await dialog.confirm({
    message: t('views.gitIntegration.deleteConfirm', { repo: it.repo || it.provider, provider: providerLabel(it.provider) }),
    danger: true,
  }))) return
  busyDelete.value = it.id
  try {
    await del(`/git/integrations/${encodeURIComponent(it.id)}`)
    await loadAll()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.gitIntegration.deleteError') })
  } finally {
    busyDelete.value = null
  }
}
</script>

<style scoped lang="scss">
.git-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
}

.card-head { margin-bottom: var(--space-2); }
.card-title { margin: 0; }

.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.integration-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.integration-row {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
  display: grid;
  gap: 6px;
}

.integration-row-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.provider {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-900);
}

.chip {
  font-size: var(--text-xs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-700);
  border: 1px solid var(--neutral-100);
  white-space: nowrap;

  &.repo {
    color: var(--primary-700);
    background: var(--primary-50);
    border-color: var(--primary-200);
    font-family: var(--font-mono);
  }

  &.status {
    color: var(--purple-dark);
    background: var(--purple-light);
    border: none;
  }

  &.all {
    color: var(--neutral-500);
  }

  &.off {
    color: var(--neutral-500);
    background: var(--neutral-100);
    border: none;
  }
}

.proj-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--neutral-50);
  font-size: var(--text-xs);
  white-space: nowrap;
}

.proj-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.integration-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--text-xs);

  .meta-label {
    color: var(--neutral-500);
  }
}

.integration-row-actions {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: flex-end;
}

.btn-action {
  &.act-edit {
    background: transparent;
    color: var(--neutral-500);
    border-color: transparent;

    &:hover:not(:disabled) {
      background: var(--neutral-100);
      color: var(--neutral-800);
      border-color: transparent;
    }
  }

  &.act-delete {
    background: transparent;
    /* Red before the hover, matching .btn-action.danger in main.scss. */
    color: var(--danger-base);
    border-color: transparent;

    &:hover:not(:disabled) {
      background: var(--danger-light);
      color: var(--danger-base);
      border-color: transparent;
      filter: none;
    }
  }
}

.modal {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  width: min(560px, 100%);
  max-height: 90vh;
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-height: 0;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.modal-title {
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-900);
  margin: 0;
}

.modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
  margin: 0 calc(var(--space-5) * -1) calc(var(--space-5) * -1);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
}

.field-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-label {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-700);

  .hint {
    font-weight: 400;
    color: var(--neutral-500);
    margin-left: 4px;
    font-size: var(--text-xs);
  }
}

.field-desc {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin: 0;
}

.statusmap-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}

.statusmap-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.statusmap-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
}

@media (max-width: 768px) {
  .statusmap-grid {
    grid-template-columns: 1fr;
  }
}

.multibox {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.multibox-all {
  font-size: var(--text-xs);
  color: var(--neutral-700);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.multibox-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.multi-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  font-size: var(--text-xs);
  cursor: pointer;
  user-select: none;

  input {
    margin: 0;
  }

  &.active {
    background: var(--primary-50);
    border-color: var(--primary-300);
    color: var(--primary-700);
  }
}

.multi-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.webhook-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.webhook-value {
  flex: 1;
  display: flex;
  align-items: center;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  word-break: break-all;
  background: var(--neutral-0);
  padding: 6px 8px;
  min-height: 30px;
  box-sizing: border-box;
  border-radius: var(--radius-sm);
  border: 1px solid var(--neutral-200);
  color: var(--neutral-900);
}

.btn-copy {
  display: inline-flex;
  align-items: center;
  height: 32px;
  box-sizing: border-box;
  padding: 0 14px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-50);
  color: var(--neutral-700);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  white-space: nowrap;

  &:hover {
    background: var(--neutral-100);
    border-color: var(--neutral-300);
  }
}

.foot-enable {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-right: auto;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;
  user-select: none;

  input { position: absolute; opacity: 0; width: 0; height: 0; }
}

/* Inline toggle on a list row — left of the bottom action row (edit/delete sit right), unlabeled */
.row-enable {
  margin-right: auto;
  margin-left: 0;
}

.foot-enable-track {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: var(--radius-full);
  background: var(--neutral-300);
  transition: background 0.15s;
  flex-shrink: 0;

  &::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--neutral-0);
    transition: transform 0.15s;
  }
}
.foot-enable input:checked + .foot-enable-track { background: var(--primary-500); }
.foot-enable input:checked + .foot-enable-track::after { transform: translateX(16px); }
.foot-enable input:disabled + .foot-enable-track { opacity: 0.6; }

.empty {
  color: var(--neutral-500);
  padding: var(--space-5);
  background: var(--neutral-50);
  border-radius: var(--radius-md);
}

@media (max-width: 768px) {
  .modal-overlay {
    padding: 0;
  }

  .modal {
    width: 100%;
    max-width: 100%;
    max-height: 100vh;
    height: 100vh;
    border-radius: 0;
  }

  .integration-row-actions .btn-action.icon-only {
    padding: 5px;
  }
}
</style>
