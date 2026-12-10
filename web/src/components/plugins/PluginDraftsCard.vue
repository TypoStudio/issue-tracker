<template>
  <section v-if="drafts.length" class="card">
    <header class="card-head">
      <h2 class="card-title">
        {{ t('views.plugins.drafts.title') }}
        <span class="card-count">{{ drafts.length }}</span>
      </h2>
    </header>
    <p class="card-desc">{{ t('views.plugins.drafts.desc') }}</p>

    <ul class="draft-list">
      <li v-for="d in drafts" :key="d.id" class="draft-row">
        <div class="draft-row-main">
          <span class="draft-name">{{ d.name }}</span>
          <span class="chip">v{{ d.version }}</span>
          <span class="chip mono">{{ d.id }}</span>
          <span class="chip" :class="d.installed ? 'is-update' : 'is-new'">
            {{ d.installed ? t('views.plugins.drafts.update', { from: installedVersion(d) }) : t('views.plugins.drafts.new') }}
          </span>
          <RouterLink v-if="d.issueCode" class="chip mono draft-issue" :to="{ name: 'issue-detail', params: { orgSlug: route.params.orgSlug, code: d.issueCode } }">
            {{ d.issueCode }}
          </RouterLink>
          <span class="draft-time">{{ t('views.plugins.drafts.updated', { time: formatDateTime(d.updatedAt || ''), by: userName(d.updatedBy) }) }}</span>
        </div>
        <div v-if="d.installed && d.addedPermissions.length" class="plugin-notice is-warn">
          {{ t('views.plugins.drafts.addedPermissions') }}
          <span v-for="perm in d.addedPermissions" :key="perm" class="chip" :title="permDesc(perm)">{{ permLabel(perm) }}</span>
        </div>
        <ul v-if="d.warnings.length" class="draft-warnings">
          <li v-for="(w, i) in d.warnings" :key="i">{{ w }}</li>
        </ul>
        <div class="draft-actions">
          <button type="button" class="btn btn-ghost btn-sm" :disabled="busyId === d.id" @click="previewing = d">{{ t('views.plugins.drafts.preview') }}</button>
          <button type="button" class="btn btn-ghost btn-sm" :disabled="busyId === d.id" @click="editWithAgent(d)">{{ t('views.plugins.agent.editButton') }}</button>
          <button type="button" class="btn btn-ghost btn-sm" :disabled="busyId === d.id" @click="download(d)">{{ t('views.plugins.download') }}</button>
          <button type="button" class="btn btn-primary btn-sm" :disabled="busyId === d.id" @click="installDraft(d)">
            {{ d.installed ? t('views.plugins.drafts.apply') : t('views.plugins.drafts.install') }}
          </button>
          <button type="button" class="btn btn-ghost btn-sm draft-delete" :disabled="busyId === d.id" @click="remove(d)">{{ t('common.delete') }}</button>
        </div>
      </li>
    </ul>
  </section>

  <PluginDraftPreview v-if="previewing" :draft="previewing" @close="previewing = null" />

  <!-- A new plugin needs its settings (audience first) before it can be installed. -->
  <BaseModal v-if="installing" :title="t('views.plugins.installTitle')" width="720px" teleport :closable="!saving" :dirty="true" @close="installing = null">
    <div class="draft-modal-body">
      <div class="draft-manifest">
        <div class="draft-row-main">
          <strong>{{ installing.draft.name }}</strong>
          <span class="chip">v{{ installing.draft.version }}</span>
          <span class="chip mono">{{ installing.draft.id }}</span>
        </div>
        <div class="draft-sub">{{ t('views.plugins.permissionsRequested') }}</div>
        <ul class="draft-perms">
          <li v-for="perm in installing.draft.manifest.permissions || []" :key="perm">
            <strong>{{ permLabel(perm) }}</strong> — {{ permDesc(perm) }}
          </li>
          <li v-if="!(installing.draft.manifest.permissions || []).length" class="text-neutral-400">{{ t('views.plugins.noPermissions') }}</li>
        </ul>
      </div>
      <PluginSettingsForm v-model="installing.settings" />
    </div>
    <template #footer="{ close }">
      <button type="button" class="btn btn-ghost" :disabled="saving" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="saving || !audienceOk(installing.settings)" @click="submitInstall">{{ t('views.plugins.installSubmit') }}</button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// Plugin drafts an agent saved through MCP save_plugin_draft (IST-60). Polled while the screen is
// open so each save shows up as the agent works; the admin previews, then installs or applies it.
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import BaseModal from '@/components/BaseModal.vue'
import PluginDraftPreview from '@/components/plugins/PluginDraftPreview.vue'
import { startPluginEditSession } from '@/plugins-host/startPluginSession'
import { downloadPluginBundle } from '@/plugins-host/downloadBundle'
import PluginSettingsForm from '@/components/plugins/PluginSettingsForm.vue'
import {
  defaultPluginSettings,
  deletePluginDraft,
  installPluginDraft,
  listPluginDrafts,
  PLUGIN_PERMISSIONS,
  type Plugin,
  type PluginDraft,
  type PluginSettings,
} from '@/api/plugins'
import { useDialog } from '@/stores/dialogStore'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import { formatDateTime } from '@/utils/issue'

const props = defineProps<{ plugins: Plugin[] }>()
const emit = defineEmits<{ (e: 'installed', plugin: Plugin): void }>()

const { t } = useI18n()
const route = useRoute()
const dialog = useDialog()
const issueStore = useIssueStore()
const orgStore = useOrgStore()

const drafts = ref<PluginDraft[]>([])
const busyId = ref<string | null>(null)
const saving = ref(false)
const previewing = ref<PluginDraft | null>(null)
async function download(d: PluginDraft) {
  try {
    await downloadPluginBundle(d.id, { draft: true })
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.downloadFailed'), message: e?.message || String(e) })
  }
}
// Straight into the conversation, with the draft previewed beside it.
async function editWithAgent(d: PluginDraft) {
  busyId.value = d.id
  try {
    await startPluginEditSession({ pluginId: d.id, name: d.name, draftVersion: d.version })
  } finally {
    busyId.value = null
  }
}
const installing = ref<{ draft: PluginDraft; settings: PluginSettings } | null>(null)

let loadingNow = false
async function load() {
  if (loadingNow) return
  loadingNow = true
  try {
    const list = await listPluginDrafts()
    drafts.value = (Array.isArray(list) ? list : []).map((d) => ({
      ...d,
      warnings: d.warnings || [],
      addedPermissions: d.addedPermissions || [],
      manifest: { ...d.manifest, pages: d.manifest?.pages || [], permissions: d.manifest?.permissions || [], updateFields: d.manifest?.updateFields || [] },
    }))
  } catch {
    // Polling: a failed round keeps the last list; the next one tries again.
  } finally {
    loadingNow = false
  }
}

const POLL_MS = 8000
let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => { timer = setInterval(() => void load(), POLL_MS) })
onUnmounted(() => { if (timer) clearInterval(timer) })
watch(() => orgStore.activeOrgId, () => { drafts.value = []; void load() }, { immediate: true })

const isKnownPerm = (perm: string) => (PLUGIN_PERMISSIONS as readonly string[]).includes(perm)
const permKey = (perm: string) => `views.plugins.perm.${perm.replace(':', '_')}`
const permLabel = (perm: string) => (isKnownPerm(perm) ? t(`${permKey(perm)}.label`) : perm)
const permDesc = (perm: string) => (isKnownPerm(perm) ? t(`${permKey(perm)}.desc`) : t('views.plugins.unknownPermission'))
const audienceOk = (s: PluginSettings) => s.audience.all || s.audience.teamIds.length > 0 || s.audience.userIds.length > 0
const installedVersion = (d: PluginDraft) => props.plugins.find((p) => p.id === d.id)?.version || '?'
const userName = (id?: string) => (id ? issueStore.getAssigneeById(id)?.name || id : '—')

async function installDraft(d: PluginDraft) {
  if (!d.installed) {
    installing.value = { draft: d, settings: defaultPluginSettings() }
    return
  }
  const added = d.addedPermissions.map((p) => `• ${permLabel(p)} — ${permDesc(p)}`).join('\n')
  const ok = await dialog.confirm({
    title: t('views.plugins.drafts.applyTitle', { name: d.name }),
    message: t('views.plugins.drafts.applyConfirm', { name: d.name, from: installedVersion(d), to: d.version })
      + (added ? `\n\n${t('views.plugins.drafts.applyAddedPermissions')}\n${added}` : ''),
    confirmLabel: t('views.plugins.drafts.apply'),
  })
  if (!ok) return
  busyId.value = d.id
  try {
    emit('installed', await installPluginDraft(d.id))
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.drafts.applyFailed'), message: e?.message || '' })
  } finally {
    busyId.value = null
    await load()
  }
}

async function submitInstall() {
  const i = installing.value
  if (!i || saving.value) return
  saving.value = true
  try {
    const created = await installPluginDraft(i.draft.id, i.settings)
    installing.value = null
    emit('installed', created)
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.installFailed'), message: e?.message || '' })
  } finally {
    saving.value = false
    await load()
  }
}

async function remove(d: PluginDraft) {
  const ok = await dialog.confirm({ message: t('views.plugins.drafts.deleteConfirm', { name: d.name }), danger: true, confirmLabel: t('common.delete') })
  if (!ok) return
  busyId.value = d.id
  try {
    await deletePluginDraft(d.id)
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.plugins.saveFailed') })
  } finally {
    busyId.value = null
    await load()
  }
}
</script>

<style scoped lang="scss">
.draft-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.draft-row {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
  display: grid;
  gap: 6px;
}
.draft-row-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.draft-name {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-900);
}
.draft-time {
  margin-left: auto;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.chip {
  font-size: var(--text-xs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-700);
  border: 1px solid var(--neutral-100);
  white-space: nowrap;
  &.is-new {
    background: var(--success-light);
    color: var(--success-dark);
    border-color: transparent;
  }
  &.is-update {
    background: var(--info-light);
    color: var(--info-dark);
    border-color: transparent;
  }
}
.draft-issue {
  text-decoration: none;
  color: var(--primary-600);
  &:hover {
    text-decoration: underline;
  }
}
.mono {
  font-family: var(--font-mono, monospace);
}
.plugin-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  &.is-warn {
    background: var(--warning-light);
    color: var(--warning-dark);
  }
}
.draft-warnings {
  margin: 0;
  padding-left: var(--space-5);
  font-size: var(--text-xs);
  color: var(--warning-dark);
}
.draft-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}
.draft-delete {
  color: var(--danger-dark);
}
.draft-modal-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding-bottom: var(--space-3);
}
.draft-manifest {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--neutral-25);
  border: 1px solid var(--neutral-100);
  font-size: var(--text-sm);
}
.draft-sub {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  margin-top: 4px;
}
.draft-perms {
  margin: 0;
  padding-left: var(--space-5);
  color: var(--neutral-700);
}
</style>
