<template>
  <div class="widget-wrap">
    <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('integrations') }">
      <header class="card-head sec-head">
        <h2 class="card-title sec-toggle" @click="toggleSec('integrations')">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('code')"></svg>
          {{ t('pages.widget.title') }}
          <span class="card-count">{{ integrations.length }}</span>
        <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <div class="head-actions">
          <button class="btn btn-primary" type="button" @click="openCreate">
            + {{ t('views.widget.newIntegration') }}
          </button>
        </div>
      </header>
      <p class="card-desc">{{ t('pages.widget.subtitle') }}</p>

      <LoadingInline v-if="loading" block :label="t('views.widget.loading')" />

      <div v-else-if="!integrations.length" class="ui-empty empty">
        {{ t('views.widget.empty') }}
      </div>

      <ul v-else class="integration-list">
        <li v-for="it in integrations" :key="it.id" class="integration-row">
          <div class="integration-row-main">
            <span class="name">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('code')"></svg>
              {{ it.name || t('views.widget.untitled') }}
            </span>
            <span class="proj-chip">
              <span class="proj-dot" :style="{ background: projectColor(it.projectId) }"></span>
              {{ projectName(it.projectId) }}
            </span>
          </div>
          <div class="integration-row-meta">
            <span class="meta-label">{{ t('views.widget.allowedOrigins') }}:</span>
            <template v-if="it.allowedOrigins.length">
              <span v-for="origin in it.allowedOrigins" :key="origin" class="origin-chip">
                <span class="origin-text">{{ origin }}</span>
                <button
                  v-if="isTauriEnv"
                  type="button"
                  class="origin-open"
                  :title="t('views.widget.openInDesktop')"
                  :aria-label="t('views.widget.openInDesktop')"
                  @click="openOrigin(origin)"
                >
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('external-link')"></svg>
                </button>
              </span>
            </template>
            <span v-else class="chip off">{{ t('views.widget.noOrigins') }}</span>
          </div>
          <div class="integration-row-meta">
            <span class="meta-label">{{ t('views.widget.issueCount') }}:</span>
            <span class="chip">{{ it.issueCount ?? 0 }}</span>
            <span class="meta-label">{{ t('views.widget.updatedAt') }}:</span>
            <span class="chip">{{ formatUpdated(it.updatedAt) }}</span>
          </div>
          <div class="integration-row-actions">
            <label class="row-enable foot-enable" :title="it.enabled ? t('views.widget.enabled') : t('views.widget.disabled')">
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
            {{ form.id ? t('views.widget.editTitle') : t('views.widget.createTitle') }}
          </h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseForm()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>

        <div class="modal-body">
          <div class="field-row">
            <label class="field-label">{{ t('views.widget.name') }}</label>
            <input v-model="form.name" class="field" :placeholder="t('views.widget.namePlaceholder')" />
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.widget.project') }}</label>
            <ProjectPicker v-model="form.projectId" :projects="projects" :placeholder="t('views.widget.selectProject')" />
            <p class="field-desc">{{ t('views.widget.projectHint') }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.widget.allowedOrigins') }}</label>
            <textarea v-model="originsInput" class="field origins-input" rows="3" placeholder="https://admin.example.com"></textarea>
            <p class="field-desc">{{ t('views.widget.allowedOriginsHint') }}</p>
            <p v-if="originError" class="field-error">{{ originError }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.widget.defaultsSection') }}</label>
            <p class="field-desc">{{ t('views.widget.defaultsHint') }}</p>
            <div class="defaults-grid">
              <!-- The same control the issue form uses for these two fields, rather than a native
                   select that looks like nothing else in the app. -->
              <div class="defaults-item">
                <label class="defaults-label">{{ t('views.widget.defaultType') }}</label>
                <HeaderFilter
                  :model-value="form.defaults.type || ''"
                  :options="typeHFOptions"
                  :open="openMenu === 'type'"
                  :searchable="false"
                  :title="t('views.widget.defaultType')"
                  @update:model-value="(v) => { form.defaults.type = (v as string) || null }"
                  @update:open="(v) => { openMenu = v ? 'type' : null }"
                >
                  <template #trigger="{ toggle }">
                    <button type="button" class="picker-trigger" @click.stop="toggle">
                      <svg v-if="form.defaults.type" class="picker-icon" viewBox="0 0 24 24" :style="{ color: typeHexMap[form.defaults.type] || '' }" v-html="typeIcon(form.defaults.type)"></svg>
                      <span class="picker-label">{{ form.defaults.type ? (typeLabelMap[form.defaults.type] || form.defaults.type) : t('views.widget.defaultNone') }}</span>
                      <svg class="picker-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                  </template>
                  <template #item="{ opt }">
                    <span class="picker-item">
                      <svg v-if="opt.value" class="picker-icon" viewBox="0 0 24 24" :style="{ color: typeHexMap[opt.value] || '' }" v-html="typeIcon(opt.value)"></svg>
                      <span v-else class="picker-icon"></span>
                      {{ opt.label }}
                    </span>
                  </template>
                </HeaderFilter>
              </div>
              <div class="defaults-item">
                <label class="defaults-label">{{ t('views.widget.defaultPriority') }}</label>
                <HeaderFilter
                  :model-value="form.defaults.priority || ''"
                  :options="priorityHFOptions"
                  :open="openMenu === 'priority'"
                  :searchable="false"
                  :title="t('views.widget.defaultPriority')"
                  @update:model-value="(v) => { form.defaults.priority = (v as string) || null }"
                  @update:open="(v) => { openMenu = v ? 'priority' : null }"
                >
                  <template #trigger="{ toggle }">
                    <button type="button" class="picker-trigger" @click.stop="toggle">
                      <span v-if="form.defaults.priority" class="prio-icon" :class="priorityToneMap[form.defaults.priority as IssuePriority]" v-html="priorityIcon(form.defaults.priority)"></span>
                      <span class="picker-label">{{ form.defaults.priority ? (priorityLabelMap[form.defaults.priority as IssuePriority] || form.defaults.priority) : t('views.widget.defaultNone') }}</span>
                      <svg class="picker-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                  </template>
                  <template #item="{ opt }">
                    <span class="picker-item">
                      <span class="prio-icon" :class="opt.tone" v-html="opt.value ? priorityIcon(opt.value) : ''"></span>
                      {{ opt.label }}
                    </span>
                  </template>
                </HeaderFilter>
              </div>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.widget.defaultTags') }}</label>
            <input v-model="tagsInput" class="field" :placeholder="t('views.widget.defaultTagsPlaceholder')" />
            <div v-if="tagSuggestions.length" class="multibox-chips">
              <button v-for="tg in tagSuggestions" :key="tg" type="button" class="multi-chip" @click="addTag(tg)">{{ tg }}</button>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t('views.widget.urlRuleSection') }}</label>
            <label class="check-row">
              <input type="checkbox" v-model="form.urlRule.stripQuery" />
              <span>
                {{ t('views.widget.stripQuery') }}
                <span class="check-desc">{{ t('views.widget.stripQueryHint') }}</span>
              </span>
            </label>
            <label class="check-row">
              <input type="checkbox" v-model="form.urlRule.collapseIds" />
              <span>
                {{ t('views.widget.collapseIds') }}
                <span class="check-desc">{{ t('views.widget.collapseIdsHint') }}</span>
              </span>
            </label>
          </div>

          <div ref="snippetRef" class="field-row">
            <label class="field-label">{{ t('views.widget.snippet') }}</label>
            <template v-if="form.key">
              <div class="snippet-row">
                <code class="snippet-value">{{ snippet }}</code>
                <button type="button" class="btn-copy" @click="copySnippet">{{ copied ? t('views.widget.copied') : t('views.widget.copy') }}</button>
              </div>
              <p v-if="relayStore.available" class="field-desc">{{ t('views.widget.relayHint') }}</p>
              <p class="field-desc">{{ t('views.widget.maskHint') }}</p>
              <p class="field-desc">{{ t('views.widget.visibilityHint') }}</p>
              <div class="rotate-row">
                <button type="button" class="btn-copy danger-text" :disabled="rotating" @click="rotateKey">
                  <span v-if="rotating" class="btn-spin"></span>
                  {{ t('views.widget.rotateKey') }}
                </button>
                <span class="field-desc">{{ t('views.widget.rotateKeyHint') }}</span>
              </div>
            </template>
            <p v-else class="field-desc">{{ t('views.widget.snippetPending') }}</p>
          </div>
        </div>

        <footer class="modal-foot">
          <label class="foot-enable">
            <input type="checkbox" v-model="form.enabled" />
            <span class="foot-enable-track"></span>
            <span>{{ t('views.widget.enable') }}</span>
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
import HeaderFilter from '@/components/HeaderFilter.vue'
import { useDialog } from '@/stores/dialogStore'
import { priorityLabelMap, typeLabelMap, typeIcon, typeHexMap, priorityIcon, priorityToneMap } from '@/utils/issue'
import type { IssuePriority } from '@/types/issue'
import { actionIcon } from '@/utils/uiIcons'
import { formatDate } from '@/i18n/format'
import { isTauri, openExternal } from '@/utils/tauri'
import LoadingInline from '@/components/LoadingInline.vue'
import ProjectPicker from '@/components/ProjectPicker.vue'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'
import { useRelayPairingStore } from '@/stores/relayPairingStore'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('widget-settings-collapsed')

const { t } = useI18n()
const issueStore = useIssueStore()
const dialog = useDialog()
// Only for the manifest's `relay` block — whether this server offers the relay at all (D6).
const relayStore = useRelayPairingStore()
const isTauriEnv = isTauri()

interface Integration {
  id: string
  name: string
  key: string
  projectId: string
  allowedOrigins: string[]
  defaults: { type: string | null; priority: string | null; tags: string[] }
  urlRule: { stripQuery: boolean; collapseIds: boolean }
  enabled: boolean
  issueCount: number
  createdAt?: string
  updatedAt?: string
}

const projects = computed(() => issueStore.projects || [])
// Which dropdown is open — HeaderFilter is a controlled component, as in the issue form.
const openMenu = ref<'type' | 'priority' | null>(null)
const NONE = { value: '', label: '' }
const typeHFOptions = computed(() => [
  { ...NONE, label: t('views.widget.defaultNone') },
  ...(issueStore.typeOptions || []).map((ty) => ({ value: ty as string, label: typeLabelMap[ty] || ty })),
])
const priorityHFOptions = computed(() => [
  { ...NONE, label: t('views.widget.defaultNone') },
  ...(issueStore.priorityOptions || []).map((p) => ({
    value: p as string,
    label: priorityLabelMap[p as IssuePriority] || p,
    tone: priorityToneMap[p as IssuePriority],
  })),
])
const typeOptions = computed(() => issueStore.typeOptions || [])
const priorityOptions = computed(() => issueStore.priorityOptions || [])

const integrations = ref<Integration[]>([])
const loading = ref(false)
const saving = ref(false)
const rotating = ref(false)
const busyDelete = ref<string | null>(null)
const busyEnable = ref<string | null>(null)
const copied = ref(false)
// Scrolled to after a create, so the snippet is on screen rather than below the fold.
const snippetRef = ref<HTMLElement | null>(null)
const knownTags = ref<string[]>([])

const emptyForm = () => ({
  id: '',
  name: '',
  key: '',
  projectId: '',
  defaults: { type: null as string | null, priority: null as string | null },
  urlRule: { stripQuery: true, collapseIds: true },
  enabled: true,
})
const form = ref(emptyForm())
const formOpen = ref(false)
// Origins and tags are edited as free text (one origin per line, comma-separated tags) and parsed on save.
const originsInput = ref('')
const tagsInput = ref('')

// The loader is served from the tracker front-end origin, which is where this settings screen runs.
//
// `data-relay` is added when this org has the relay enabled (RLY-3-9). It is what makes the widget
// emit a `sitk://draft` link in an ordinary browser instead of reaching for the desktop
// shell's bridge, which only exists inside the desktop app. The desktop path is unchanged: with no
// relay the snippet is exactly what it was, and inside the shell the bridge still wins.
const snippet = computed(() => {
  const relay = relayStore.available ? relayStore.relay?.deploymentOrigin ?? '' : ''
  const relayAttr = relay ? ` data-relay="${relay}"` : ''
  return `<script src="${window.location.origin}/widget.js" data-key="${form.value.key}"${relayAttr} async><\/script>`
})

const projectName = (id: string): string => projects.value.find((p) => p.id === id)?.name || id
const projectColor = (id: string): string => projects.value.find((p) => p.id === id)?.color || 'var(--neutral-300)'
const formatUpdated = (v?: string): string =>
  v ? formatDate(v, { year: 'numeric', month: '2-digit', day: '2-digit' }) : '-'

const parseOrigins = (raw: string): string[] =>
  raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)

// An origin is scheme://host[:port] — anything with a path, query or hash would not match what the
// browser reports as `event.origin`, so it is rejected here rather than silently never matching.
function isValidOrigin(value: string): boolean {
  try {
    const u = new URL(value)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (u.search || u.hash) return false
    if (u.pathname !== '' && u.pathname !== '/') return false
    return u.origin === value.replace(/\/$/, '')
  } catch {
    return false
  }
}

const invalidOrigins = computed(() => parseOrigins(originsInput.value).filter((o) => !isValidOrigin(o)))
const originError = computed(() =>
  invalidOrigins.value.length ? t('views.widget.originInvalid', { origins: invalidOrigins.value.join(', ') }) : '',
)

const parseTags = (raw: string): string[] => raw.split(',').map((s) => s.trim()).filter(Boolean)
const tagSuggestions = computed(() => {
  const chosen = new Set(parseTags(tagsInput.value))
  return knownTags.value.filter((tg) => !chosen.has(tg)).slice(0, 12)
})
function addTag(tag: string) {
  const next = parseTags(tagsInput.value)
  next.push(tag)
  tagsInput.value = next.join(', ')
}

async function loadAll() {
  loading.value = true
  try {
    const data = await get<{ integrations: Integration[] }>('/widget/integrations')
    integrations.value = Array.isArray(data?.integrations) ? data.integrations : []
  } catch (e: any) {
    integrations.value = []
    await dialog.alert({ message: e?.message || t('views.widget.loadError') })
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await loadAll()
  // Decides one attribute of the snippet, so it is silent and its failure is "no relay".
  void relayStore.loadManifest()
  try {
    knownTags.value = await issueStore.loadTags()
  } catch { /* tag suggestions are optional */ }
})

function openCreate() {
  form.value = emptyForm()
  originsInput.value = ''
  tagsInput.value = ''
  copied.value = false
  formOpen.value = true
}

function openEdit(i: Integration) {
  form.value = {
    id: i.id,
    name: i.name || '',
    key: i.key || '',
    projectId: i.projectId || '',
    defaults: { type: i.defaults?.type ?? null, priority: i.defaults?.priority ?? null },
    urlRule: {
      stripQuery: i.urlRule?.stripQuery !== false,
      collapseIds: i.urlRule?.collapseIds !== false,
    },
    enabled: !!i.enabled,
  }
  originsInput.value = (i.allowedOrigins || []).join('\n')
  tagsInput.value = (i.defaults?.tags || []).join(', ')
  copied.value = false
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
}

// ESC/overlay/cancel — registers in modalStack and confirms when there are changes.
const snapForm = () => JSON.stringify([form.value, originsInput.value, tagsInput.value])
const formSnapshot = ref('')
watch(formOpen, (open) => { if (open) formSnapshot.value = snapForm() })
const { requestClose: requestCloseForm, zIndex: formZ } = useToggleModalDismiss(formOpen, {
  onClose: closeForm,
  isDirty: () => formOpen.value && snapForm() !== formSnapshot.value,
})

async function copySnippet() {
  try {
    await navigator.clipboard.writeText(snippet.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}

async function openOrigin(origin: string) {
  try {
    await openExternal(origin, 'window')
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.widget.openInDesktopError') })
  }
}

async function save() {
  if (saving.value) return
  if (!form.value.projectId) {
    await dialog.alert({ message: t('views.widget.selectProject') })
    return
  }
  if (originError.value) {
    await dialog.alert({ message: originError.value })
    return
  }
  const body: Record<string, unknown> = {
    name: form.value.name.trim(),
    projectId: form.value.projectId,
    allowedOrigins: parseOrigins(originsInput.value),
    defaults: {
      type: form.value.defaults.type || null,
      priority: form.value.defaults.priority || null,
      tags: parseTags(tagsInput.value),
    },
    urlRule: { ...form.value.urlRule },
    enabled: form.value.enabled,
  }

  saving.value = true
  try {
    if (form.value.id) {
      await patch(`/widget/integrations/${encodeURIComponent(form.value.id)}`, body)
      closeForm()
      await loadAll()
    } else {
      // The key does not exist until the widget does, and it is the one thing the user came here
      // for. Closing the form on create hid the snippet behind a second click nobody knew to make —
      // so the form stays open and becomes the created widget's, snippet filled in.
      const created = await post<Integration>('/widget/integrations', body)
      form.value.id = created?.id || ''
      form.value.key = created?.key || ''
      // The widget is saved; the freshly filled key is not an unsaved edit to warn about on close.
      formSnapshot.value = snapForm()
      await loadAll()
      await nextTick()
      snippetRef.value?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.widget.saveError') })
  } finally {
    saving.value = false
  }
}

async function rotateKey() {
  if (rotating.value || !form.value.id) return
  if (!(await dialog.confirm({ message: t('views.widget.rotateConfirm'), danger: true }))) return
  rotating.value = true
  try {
    const updated = await post<Integration>(`/widget/integrations/${encodeURIComponent(form.value.id)}/rotate-key`, {})
    form.value.key = updated?.key || form.value.key
    formSnapshot.value = snapForm() // the new key is already persisted — don't count it as an unsaved edit
    copied.value = false
    await loadAll()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.widget.rotateError') })
  } finally {
    rotating.value = false
  }
}

async function toggleEnabled(it: Integration) {
  if (busyEnable.value) return
  const next = !it.enabled
  it.enabled = next // optimistic update
  busyEnable.value = it.id
  try {
    await patch(`/widget/integrations/${encodeURIComponent(it.id)}`, { enabled: next })
  } catch (e: any) {
    it.enabled = !next // roll back
    await dialog.alert({ message: e?.message || t('views.widget.saveError') })
  } finally {
    busyEnable.value = null
  }
}

async function removeIntegration(it: Integration) {
  if (busyDelete.value) return
  if (!(await dialog.confirm({
    message: t('views.widget.deleteConfirm', { name: it.name || projectName(it.projectId) }),
    danger: true,
  }))) return
  busyDelete.value = it.id
  try {
    await del(`/widget/integrations/${encodeURIComponent(it.id)}`)
    await loadAll()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.widget.deleteError') })
  } finally {
    busyDelete.value = null
  }
}
</script>

<style scoped lang="scss">
.widget-wrap {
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

.name {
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

  &.off {
    color: var(--neutral-500);
    background: var(--neutral-100);
    border: none;
  }
}

.origin-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px 2px 8px;
  border-radius: var(--radius-full);
  background: var(--primary-50);
  border: 1px solid var(--primary-200);
  color: var(--primary-700);
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  max-width: 100%;
}

.origin-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.origin-open {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  border-radius: var(--radius-sm);

  &:hover { background: var(--primary-100); }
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
}

.field-desc {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin: 0;
}

.field-error {
  font-size: var(--text-xs);
  color: var(--danger-base);
  margin: 0;
}

.origins-input {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  resize: vertical;
  min-height: 64px;
}

.defaults-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}

/* Same box as ProjectPicker's trigger, which sits a few rows above in this very form — a tone pill
   read as a value, not as something to open. */
.picker-trigger {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  min-width: 140px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-800);
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
  transition: border-color .1s, background .1s;

  &:hover { border-color: var(--neutral-300); background: var(--neutral-25); }
}
.picker-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-chev { color: var(--neutral-400); flex-shrink: 0; }
.picker-icon { width: 14px; height: 14px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; }
.picker-item { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm); }

/* Outside a pill the tone class carries no colour of its own — .pill.danger and friends are what
   paint it there. Here the arrow is on its own, so the tone is mapped to a colour directly. */
.prio-icon {
  &.danger { color: var(--danger-base); }
  &.warning { color: var(--warning-base); }
  &.purple { color: var(--purple-base); }
  &.primary { color: var(--primary-500); }
  &.success { color: var(--success-base); }
}

.defaults-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  align-items: flex-start;
}

.defaults-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
}

@media (max-width: 768px) {
  .defaults-grid {
    grid-template-columns: 1fr;
  }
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
  color: var(--neutral-700);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
  user-select: none;

  &:hover {
    background: var(--primary-50);
    border-color: var(--primary-300);
    color: var(--primary-700);
  }
}

.check-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;

  input { margin-top: 3px; flex-shrink: 0; }
}

.check-desc {
  display: block;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.snippet-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.snippet-value {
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

.rotate-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.btn-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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

  &.danger-text {
    color: var(--danger-base);

    &:hover {
      background: var(--danger-light);
      border-color: var(--danger-base);
    }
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
