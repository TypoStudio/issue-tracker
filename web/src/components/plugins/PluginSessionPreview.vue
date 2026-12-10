<template>
  <p v-if="draft && installedPages" class="psp-note">{{ t('views.plugins.preview.installedNote', { version: draft.version }) }}</p>
  <PluginPreviewPane v-if="draft" :draft="draft" :load-page="installedPages ? loadInstalledPage : undefined" class="psp-pane" />
  <LoadingInline v-else-if="loading" block />
  <p v-else class="psp-empty">{{ error || t('views.plugins.preview.noDraft') }}</p>
</template>

<script setup lang="ts">
// The draft beside a plugin build conversation (IST-60). Fetched again whenever `refreshKey`
// changes — the conversation bumps it when the agent's turn ends, which is when a save_plugin_draft
// call would have landed. The pane reloads its frame only if the draft actually changed.
// Until there is a draft, an installed plugin shows its installed version, so the conversation
// about changing it has something on screen from the start.
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import LoadingInline from '@/components/LoadingInline.vue'
import PluginPreviewPane from '@/components/plugins/PluginPreviewPane.vue'
import { getPluginSource, listPluginDrafts, type PluginDraft } from '@/api/plugins'

const props = defineProps<{ pluginId: string; refreshKey: number }>()

const { t } = useI18n()
const draft = ref<PluginDraft | null>(null)
const loading = ref(false)
const error = ref('')
/** Set while showing the installed bundle (no draft yet): its pages by file name. */
const installedPages = ref<Record<string, string> | null>(null)

const loadInstalledPage = async (pageKey: string) => {
  const page = draft.value?.manifest.pages.find((p) => p.key === pageKey)
  if (!page || !installedPages.value) throw new Error(pageKey)
  return { pageKey: page.key, title: page.title, html: installedPages.value[page.file] || '' }
}

/** The installed bundle dressed as a draft for the pane, or null for a plugin not installed yet. */
async function installedAsDraft(): Promise<PluginDraft | null> {
  try {
    const src = await getPluginSource(props.pluginId)
    installedPages.value = src.pages
    const m = src.manifest
    return {
      id: m.id, name: m.name, version: m.version, manifest: m, warnings: [], issueCode: null,
      // A key of its own, so the pane reloads when a draft replaces it.
      updatedAt: `installed:${m.version}`, installed: true, addedPermissions: [],
    }
  } catch (e: any) {
    if (e?.errorCode === 'PLUGIN_NOT_FOUND') return null
    throw e
  }
}

async function load() {
  loading.value = true
  try {
    let next = (await listPluginDrafts()).find((d) => d.id === props.pluginId) || null
    if (next) installedPages.value = null
    // Already showing the installed version and still no draft: nothing to fetch again.
    else if (installedPages.value && draft.value) next = draft.value
    else next = await installedAsDraft()
    // Keep the same object while nothing changed, so the frame is not reloaded under the reader.
    if (!next || !draft.value || next.updatedAt !== draft.value.updatedAt) draft.value = next
    error.value = ''
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.refreshKey, load)
// Another conversation in the same window: start over for that plugin.
watch(() => props.pluginId, () => {
  draft.value = null
  installedPages.value = null
  load()
})
</script>

<style scoped lang="scss">
.psp-pane {
  flex: 1;
  padding: var(--space-3);
}
.psp-note {
  margin: var(--space-3) var(--space-3) 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.psp-empty {
  margin: 0;
  padding: var(--space-5);
  font-size: var(--text-sm);
  color: var(--neutral-500);
  text-align: center;
}
</style>
