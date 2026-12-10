<template>
  <div class="plugins-wrap">
    <section class="card">
      <header class="card-head">
        <h2 class="card-title">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('puzzle')"></svg>
          {{ t('pages.plugins.title') }}
          <span class="card-count">{{ plugins.length }}</span>
        </h2>
        <div class="flex items-center gap-2">
          <button class="btn btn-primary" type="button" @click="pickInstallFiles">+ {{ t('views.plugins.installFolder') }}</button>
          <button class="btn btn-ghost" type="button" @click="pickInstallZip">{{ t('views.plugins.installZip') }}</button>
          <button class="btn btn-ghost" type="button" @click="openCreateWithAgent">{{ t('views.plugins.agent.newButton') }}</button>
        </div>
      </header>
      <p class="card-desc">{{ t('pages.plugins.subtitle') }}</p>
      <!-- The native file dialog cannot carry a hint, so say it before it opens. -->
      <p class="plugin-notice is-info">{{ t('views.plugins.pickAllHint') }}</p>
      <!-- One hidden folder picker serves both install and bundle replacement: the plugin folder
           holds manifest.json and its pages, so picking the folder brings every file at once. -->
      <input ref="fileInput" type="file" multiple class="hidden" @change="onFilesPicked" />
      <input ref="zipInput" type="file" accept=".zip,application/zip" class="hidden" @change="onZipPicked" />

      <LoadingInline v-if="loading" block :label="t('views.plugins.loading')" />
      <div v-else-if="loadError" class="ui-empty">{{ loadError }}</div>
      <div v-else-if="!plugins.length" class="ui-empty">{{ t('views.plugins.empty') }}</div>

      <ul v-else class="plugin-list">
        <li v-for="pl in plugins" :key="pl.id" class="plugin-row">
          <div class="plugin-row-main">
            <span class="plugin-name">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('puzzle')"></svg>
              {{ pl.name }}
            </span>
            <span class="chip">v{{ pl.version }}</span>
            <span class="chip" :class="pl.status === 'pending' ? 'is-pending' : 'is-active'">{{ t(`views.plugins.status.${pl.status}`) }}</span>
            <span class="chip mono">{{ pl.id }}</span>
            <label class="plugin-toggle" :title="t('views.plugins.enabled')">
              <input type="checkbox" :checked="pl.enabled" :disabled="busyId === pl.id" @change="toggleEnabled(pl)" />
              {{ t('views.plugins.enabled') }}
            </label>
          </div>

          <div class="plugin-row-meta">
            <span class="meta-label">{{ t('views.plugins.pages') }}:</span>
            <span v-for="pg in pl.manifest.pages" :key="pg.key" class="chip">
              {{ pg.title }}<template v-if="pg.menu"> · {{ t('views.plugins.menu') }}</template>
            </span>
          </div>
          <div class="plugin-row-meta">
            <span class="meta-label">{{ t('views.plugins.permissions') }}:</span>
            <span v-for="perm in pl.approvedPermissions" :key="perm" class="chip" :title="permDesc(perm)">{{ permLabel(perm) }}</span>
            <span v-if="!pl.approvedPermissions.length" class="chip off">{{ t('views.plugins.noPermissions') }}</span>
          </div>
          <div class="plugin-row-meta">
            <span class="meta-label">{{ t('views.plugins.settings.audience') }}:</span>
            <span class="chip">{{ audienceSummary(pl) }}</span>
            <span class="meta-label">{{ t('views.plugins.settings.projects') }}:</span>
            <span class="chip">{{ projectSummary(pl) }}</span>
            <template v-if="pl.settings.teamIds?.length">
              <span class="meta-label">{{ t('views.plugins.settings.targetTeams') }}:</span>
              <span class="chip">{{ pl.settings.teamIds.map((id) => issueStore.getTeamName(id) || id).join(', ') }}</span>
            </template>
          </div>

          <div v-if="pl.status === 'pending'" class="plugin-notice is-warn">
            {{ t('views.plugins.pendingNotice') }}
            <template v-if="pl.addedPermissions.length">
              <span v-for="perm in pl.addedPermissions" :key="perm" class="chip">{{ permLabel(perm) }}</span>
            </template>
          </div>
          <ul v-if="pl.warnings.length" class="plugin-warnings">
            <li v-for="(w, i) in pl.warnings" :key="i">{{ w }}</li>
          </ul>

          <div class="plugin-actions">
            <button v-if="pl.status === 'pending'" type="button" class="btn btn-primary btn-sm" :disabled="busyId === pl.id" @click="approve(pl)">{{ t('views.plugins.approve') }}</button>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="busyId === pl.id" @click="openSettings(pl)">{{ t('views.plugins.editSettings') }}</button>
            <!-- One button for a new version: a folder picker cannot pick a zip, so it asks which. -->
            <div class="replace-wrap">
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="busyId === pl.id"
                aria-haspopup="menu"
                :aria-expanded="replaceMenuFor === pl.id"
                @click.stop="replaceMenuFor = replaceMenuFor === pl.id ? null : pl.id"
              >{{ t('views.plugins.replaceBundle') }} ▾</button>
              <div v-if="replaceMenuFor === pl.id" class="replace-menu" role="menu">
                <button type="button" role="menuitem" @click="replaceMenuFor = null; pickReplaceFiles(pl)">{{ t('views.plugins.replaceFromFolder') }}</button>
                <button type="button" role="menuitem" @click="replaceMenuFor = null; pickReplaceZip(pl)">{{ t('views.plugins.replaceFromZip') }}</button>
              </div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="busyId === pl.id" @click="editWithAgent(pl)">{{ t('views.plugins.agent.editButton') }}</button>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="busyId === pl.id" @click="download(pl.id)">{{ t('views.plugins.download') }}</button>
            <button type="button" class="btn btn-ghost btn-sm plugin-delete" :disabled="busyId === pl.id" @click="remove(pl)">{{ t('common.delete') }}</button>
          </div>
        </li>
      </ul>
    </section>

    <PluginDraftsCard :plugins="plugins" @installed="onDraftInstalled" />
    <PluginSampleCard />

    <PluginAgentModal v-if="creatingWithAgent" @close="creatingWithAgent = false" />

    <!-- Install: review the manifest, then set who and what it applies to. -->
    <BaseModal v-if="install" :title="t('views.plugins.installTitle')" width="720px" teleport :closable="!saving" :dirty="true" @close="install = null">
      <div class="pl-modal-body">
        <div class="pl-manifest">
          <div class="pl-manifest-head">
            <strong>{{ install.bundle.manifest.name || '—' }}</strong>
            <span class="chip">v{{ install.bundle.manifest.version || '?' }}</span>
            <span class="chip mono">{{ install.bundle.manifest.id || '?' }}</span>
          </div>
          <div class="ps-sub">{{ t('views.plugins.pages') }}</div>
          <ul class="pl-pages">
            <li v-for="pg in install.bundle.manifest.pages || []" :key="pg.key">
              {{ pg.title }} <span class="mono text-neutral-400">({{ pg.file }})</span>
              <span v-if="!install.bundle.pages[pg.file]" class="pl-missing">{{ t('views.plugins.fileMissing') }}</span>
            </li>
          </ul>
          <!-- Picking only manifest.json is common; let the missing pages be added here instead of starting over. -->
          <div v-if="missingPageFiles.length" class="plugin-notice is-warn">
            <span>{{ t('views.plugins.filesMissingHint', { files: missingPageFiles.join(', ') }) }}</span>
            <button type="button" class="btn btn-ghost btn-sm" @click="pageInput?.click()">{{ t('views.plugins.addPageFiles') }}</button>
          </div>
          <input ref="pageInput" type="file" multiple accept=".html,.htm,text/html" class="hidden" @change="onPageFilesPicked" />
          <div class="ps-sub">{{ t('views.plugins.permissionsRequested') }}</div>
          <ul class="pl-perms">
            <li v-for="perm in install.bundle.manifest.permissions || []" :key="perm">
              <strong>{{ permLabel(perm) }}</strong> — {{ permDesc(perm) }}
            </li>
            <li v-if="!(install.bundle.manifest.permissions || []).length" class="text-neutral-400">{{ t('views.plugins.noPermissions') }}</li>
          </ul>
          <template v-if="(install.bundle.manifest.updateFields || []).length">
            <div class="ps-sub">{{ t('views.plugins.updateFields') }}</div>
            <div class="flex flex-wrap gap-1">
              <span v-for="f in install.bundle.manifest.updateFields" :key="f" class="chip mono">{{ f }}</span>
            </div>
          </template>
        </div>
        <PluginSettingsForm v-model="install.settings" />
      </div>
      <template #footer="{ close }">
        <button type="button" class="btn btn-ghost" :disabled="saving" @click="close()">{{ t('common.cancel') }}</button>
        <button type="button" class="btn btn-primary" :disabled="saving || !canInstall" @click="submitInstall">{{ t('views.plugins.installSubmit') }}</button>
      </template>
    </BaseModal>

    <BaseModal v-if="editing" :title="t('views.plugins.settingsTitle', { name: editing.name })" width="640px" teleport :closable="!saving" :dirty="editingDirty" @close="editing = null">
      <div class="pl-modal-body">
        <PluginSettingsForm v-model="editing.settings" />
      </div>
      <template #footer="{ close }">
        <button type="button" class="btn btn-ghost" :disabled="saving" @click="close()">{{ t('common.cancel') }}</button>
        <button type="button" class="btn btn-primary" :disabled="saving || !audienceOk(editing.settings)" @click="submitSettings">{{ t('common.save') }}</button>
      </template>
    </BaseModal>
  </div>
</template>

<script setup lang="ts">
// 플러그인 — org admin screen (IST-60 §8): install, settings, enable, replace, approve, delete.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import PluginSettingsForm from '@/components/plugins/PluginSettingsForm.vue'
import PluginSampleCard from '@/components/plugins/PluginSampleCard.vue'
import PluginDraftsCard from '@/components/plugins/PluginDraftsCard.vue'
import PluginAgentModal from '@/components/plugins/PluginAgentModal.vue'
import { ensureAgentConnected, startPluginEditSession } from '@/plugins-host/startPluginSession'
import { downloadPluginBundle } from '@/plugins-host/downloadBundle'
import {
  approvePlugin,
  defaultPluginSettings,
  deletePlugin,
  installPlugin,
  listManagedPlugins,
  readBundleFiles,
  readBundleZip,
  replacePluginBundle,
  updatePlugin,
  PLUGIN_PERMISSIONS,
  type Plugin,
  type PluginBundle,
  type PluginSettings,
} from '@/api/plugins'
import { useDialog } from '@/stores/dialogStore'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import { usePluginStore } from '@/stores/pluginStore'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()
const dialog = useDialog()
const issueStore = useIssueStore()
const orgStore = useOrgStore()
const pluginStore = usePluginStore()

const plugins = ref<Plugin[]>([])
const loading = ref(true)
const loadError = ref('')
const busyId = ref<string | null>(null)
const saving = ref(false)

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const list = await listManagedPlugins()
    plugins.value = Array.isArray(list) ? list.map(normalize) : []
  } catch (e: any) {
    loadError.value = e?.message || t('views.plugins.loadFailed')
  } finally {
    loading.value = false
  }
}
watch(() => orgStore.activeOrgId, () => void load(), { immediate: true })

// Tolerate partially filled records so one odd row cannot break the screen.
function normalize(p: Plugin): Plugin {
  const d = defaultPluginSettings()
  const s: Partial<PluginSettings> = p.settings || {}
  return {
    ...p,
    approvedPermissions: p.approvedPermissions || [],
    addedPermissions: p.addedPermissions || [],
    warnings: p.warnings || [],
    manifest: { ...p.manifest, pages: p.manifest?.pages || [], permissions: p.manifest?.permissions || [], updateFields: p.manifest?.updateFields || [] },
    settings: {
      audience: { ...d.audience, ...(s.audience || {}) },
      projectIds: s.projectIds || [],
    },
  }
}

function afterChange(updated: Plugin) {
  const n = normalize(updated)
  const i = plugins.value.findIndex((p) => p.id === n.id)
  if (i >= 0) plugins.value.splice(i, 1, n)
  else plugins.value.push(n)
  void pluginStore.loadMenus()
}

// i18n keys spell the permission with '_' for ':' (issues:read → issues_read).
const permKey = (perm: string) => `views.plugins.perm.${perm.replace(':', '_')}`
const isKnownPerm = (perm: string) => (PLUGIN_PERMISSIONS as readonly string[]).includes(perm)
const permLabel = (perm: string) => (isKnownPerm(perm) ? t(`${permKey(perm)}.label`) : perm)
const permDesc = (perm: string) => (isKnownPerm(perm) ? t(`${permKey(perm)}.desc`) : t('views.plugins.unknownPermission'))

function audienceSummary(pl: Plugin) {
  const a = pl.settings.audience
  if (a.all) return t('views.plugins.settings.audienceAll')
  const names = [
    ...a.teamIds.map((id) => issueStore.getTeamName(id) || id),
    ...a.userIds.map((id) => issueStore.getAssigneeById(id)?.name || id),
  ]
  return names.length ? names.join(', ') : '—'
}
function projectSummary(pl: Plugin) {
  const names = pl.settings.projectIds.map((id) => issueStore.getProjectById(id)?.name || id)
  return names.length ? names.join(', ') : '—'
}
const audienceOk = (s: PluginSettings) => s.audience.all || s.audience.teamIds.length > 0 || s.audience.userIds.length > 0

// ── File picking (install or replace) ──
const fileInput = ref<HTMLInputElement | null>(null)
// Set as a property: `webkitdirectory` is not a typed template attribute, but every current browser supports it.
onMounted(() => { if (fileInput.value) fileInput.value.webkitdirectory = true })
const pickTarget = ref<Plugin | null>(null)
/** The row whose "새 버전 올리기" menu is open. Any other click or Escape closes it. */
const replaceMenuFor = ref<string | null>(null)
const closeReplaceMenu = (e: Event) => {
  if (e instanceof KeyboardEvent && e.key !== 'Escape') return
  replaceMenuFor.value = null
}
onMounted(() => {
  document.addEventListener('click', closeReplaceMenu)
  document.addEventListener('keydown', closeReplaceMenu)
})
onUnmounted(() => {
  document.removeEventListener('click', closeReplaceMenu)
  document.removeEventListener('keydown', closeReplaceMenu)
})
function pickInstallFiles() {
  pickTarget.value = null
  fileInput.value?.click()
}
function pickReplaceFiles(pl: Plugin) {
  pickTarget.value = pl
  fileInput.value?.click()
}
// The same bundle can arrive as a zip of the plugin folder.
const zipInput = ref<HTMLInputElement | null>(null)
function pickInstallZip() {
  pickTarget.value = null
  zipInput.value?.click()
}
function pickReplaceZip(pl: Plugin) {
  pickTarget.value = pl
  zipInput.value?.click()
}
async function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (files.length) await useBundle(() => readBundleFiles(files))
}
async function onZipPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await useBundle(() => readBundleZip(file))
}
const READ_ERRORS: Record<string, string> = { MANIFEST_MISSING: 'manifestMissing', ZIP_INVALID: 'zipInvalid' }
async function useBundle(read: () => Promise<PluginBundle>) {
  let bundle: PluginBundle
  try {
    bundle = await read()
  } catch (err: any) {
    pickTarget.value = null
    await dialog.alert({ message: t(`views.plugins.${READ_ERRORS[err?.message] || 'manifestInvalid'}`) })
    return
  }
  const target = pickTarget.value
  pickTarget.value = null
  if (target) await replaceBundle(target, bundle)
  else install.value = { bundle, settings: defaultPluginSettings() }
}

// ── Install ──
const install = ref<{ bundle: PluginBundle; settings: PluginSettings } | null>(null)
const pageInput = ref<HTMLInputElement | null>(null)
const missingPageFiles = computed(() => {
  const i = install.value
  if (!i) return []
  return (i.bundle.manifest.pages || []).map((pg) => pg.file).filter((f) => !i.bundle.pages[f])
})
async function onPageFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (!install.value) return
  for (const f of files) {
    if (/\.html?$/i.test(f.name)) install.value.bundle.pages[f.name] = await f.text()
  }
}
const canInstall = computed(() => {
  const i = install.value
  if (!i || !audienceOk(i.settings)) return false
  const pages = i.bundle.manifest.pages || []
  return pages.length > 0 && pages.every((pg) => !!i.bundle.pages[pg.file])
})
async function submitInstall() {
  if (!install.value || saving.value) return
  saving.value = true
  try {
    const created = await installPlugin({ ...install.value.bundle, settings: install.value.settings })
    install.value = null
    afterChange(created)
    await showWarnings(created)
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.installFailed'), message: e?.message || '' })
  } finally {
    saving.value = false
  }
}
async function showWarnings(p: Plugin) {
  if (p.warnings?.length) {
    await dialog.alert({ title: t('views.plugins.warningsTitle'), message: p.warnings.map((w) => `• ${w}`).join('\n') })
  }
}

// ── Agent-built drafts ──
// null plugin = build a new one; a plugin = change that one.
const creatingWithAgent = ref(false)
async function openCreateWithAgent() {
  if (await ensureAgentConnected()) creatingWithAgent.value = true
}
async function download(id: string, draft = false) {
  try {
    await downloadPluginBundle(id, { draft })
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.downloadFailed'), message: e?.message || String(e) })
  }
}
// Straight into the conversation, with the plugin previewed beside it — the change is asked for there.
async function editWithAgent(pl: Plugin) {
  busyId.value = pl.id
  try {
    await startPluginEditSession({ pluginId: pl.id, name: pl.name, installedVersion: pl.version })
  } finally {
    busyId.value = null
  }
}
async function onDraftInstalled(p: Plugin) {
  afterChange(p)
  if (p.status === 'pending') {
    await dialog.alert({
      title: t('views.plugins.pendingTitle'),
      message: `${t('views.plugins.pendingNotice')}\n${(p.addedPermissions || []).map((x) => `• ${permLabel(x)} — ${permDesc(x)}`).join('\n')}`,
    })
  }
  await showWarnings(p)
}

// ── Settings ──
const editing = ref<{ id: string; name: string; settings: PluginSettings; original: string } | null>(null)
const editingDirty = computed(() => !!editing.value && JSON.stringify(editing.value.settings) !== editing.value.original)
function openSettings(pl: Plugin) {
  const settings = JSON.parse(JSON.stringify(pl.settings)) as PluginSettings
  editing.value = { id: pl.id, name: pl.name, settings, original: JSON.stringify(settings) }
}
async function submitSettings() {
  if (!editing.value || saving.value) return
  saving.value = true
  try {
    const updated = await updatePlugin(editing.value.id, { settings: editing.value.settings })
    editing.value = null
    afterChange(updated)
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.plugins.saveFailed') })
  } finally {
    saving.value = false
  }
}

// ── Row actions ──
async function toggleEnabled(pl: Plugin) {
  busyId.value = pl.id
  try {
    afterChange(await updatePlugin(pl.id, { enabled: !pl.enabled }))
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.plugins.saveFailed') })
  } finally {
    busyId.value = null
  }
}

async function replaceBundle(pl: Plugin, bundle: PluginBundle) {
  const ok = await dialog.confirm({
    message: t('views.plugins.replaceConfirm', { name: pl.name, from: pl.version, to: bundle.manifest.version || '?' }),
  })
  if (!ok) return
  busyId.value = pl.id
  try {
    const updated = await replacePluginBundle(pl.id, bundle)
    afterChange(updated)
    if (updated.status === 'pending') {
      await dialog.alert({
        title: t('views.plugins.pendingTitle'),
        message: `${t('views.plugins.pendingNotice')}\n${(updated.addedPermissions || []).map((p) => `• ${permLabel(p)} — ${permDesc(p)}`).join('\n')}`,
      })
    }
    await showWarnings(updated)
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.replaceFailed'), message: e?.message || '' })
  } finally {
    busyId.value = null
  }
}

async function approve(pl: Plugin) {
  const added = pl.addedPermissions.map((p) => `• ${permLabel(p)} — ${permDesc(p)}`).join('\n')
  const ok = await dialog.confirm({
    title: t('views.plugins.approveTitle', { name: pl.name }),
    message: added ? `${t('views.plugins.approveMessage')}\n${added}` : t('views.plugins.approveMessageNoPerms'),
    confirmLabel: t('views.plugins.approve'),
  })
  if (!ok) return
  busyId.value = pl.id
  try {
    afterChange(await approvePlugin(pl.id, pl.bundleId))
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.plugins.saveFailed') })
  } finally {
    busyId.value = null
  }
}

async function remove(pl: Plugin) {
  const ok = await dialog.confirm({ message: t('views.plugins.deleteConfirm', { name: pl.name }), danger: true, confirmLabel: t('common.delete') })
  if (!ok) return
  busyId.value = pl.id
  try {
    await deletePlugin(pl.id)
    plugins.value = plugins.value.filter((p) => p.id !== pl.id)
    void pluginStore.loadMenus()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.plugins.saveFailed') })
  } finally {
    busyId.value = null
  }
}
</script>

<style scoped lang="scss">
.plugins-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
  /* Same card spacing as the other settings pages (.settings-col). */
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}
.plugin-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.plugin-row {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
  display: grid;
  gap: 6px;
}
.plugin-row-main,
.plugin-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.plugin-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-900);
}
.meta-label {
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
  &.off {
    color: var(--neutral-500);
    background: var(--neutral-100);
  }
  &.is-active {
    background: var(--success-light);
    color: var(--success-dark);
    border-color: transparent;
  }
  &.is-pending {
    background: var(--warning-light);
    color: var(--warning-dark);
    border-color: transparent;
  }
}
.mono {
  font-family: var(--font-mono, monospace);
}
.plugin-toggle {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  cursor: pointer;
}
.plugin-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  &.is-info {
    background: var(--info-light);
    color: var(--info-dark);
  }
  &.is-warn {
    background: var(--warning-light);
    color: var(--warning-dark);
  }
}
.plugin-warnings {
  margin: 0;
  padding-left: var(--space-5);
  font-size: var(--text-xs);
  color: var(--warning-dark);
}
.plugin-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}
.replace-wrap { position: relative; }
.replace-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 10;
  min-width: 140px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  button {
    padding: 6px 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--neutral-700);
    font-size: var(--text-xs);
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    &:hover { background: var(--neutral-50); }
  }
}
.plugin-delete {
  color: var(--danger-dark);
}
.pl-modal-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding-bottom: var(--space-3);
}
.pl-manifest {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--neutral-25);
  border: 1px solid var(--neutral-100);
  font-size: var(--text-sm);
}
.pl-manifest-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ps-sub {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  margin-top: 4px;
}
.pl-pages,
.pl-perms {
  margin: 0;
  padding-left: var(--space-5);
  color: var(--neutral-700);
}
.pl-missing {
  margin-left: 6px;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--danger-dark);
}
</style>
