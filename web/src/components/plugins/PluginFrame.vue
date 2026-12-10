<template>
  <div class="plugin-frame">
    <LoadingInline v-if="loading" block :label="t('views.plugins.host.loading')" />
    <div v-else-if="error" class="ui-empty plugin-frame-error">{{ error }}</div>
    <!-- Never allow-same-origin / allow-top-navigation / allow-popups: the page must stay an
         opaque origin with no token, cookies, storage or way out (design §3).
         allow-forms is needed for the `submit` event to fire at all — without it the browser drops
         the submission before any handler runs, so a converted <form> page could never save. A real
         submission still goes nowhere: the injected CSP has form-action 'none', and a frame that
         navigates away anyway loses the bridge (onFrameLoad). -->
    <iframe
      v-else
      ref="frameEl"
      class="plugin-frame-iframe"
      :srcdoc="srcdoc"
      sandbox="allow-scripts allow-forms allow-modals allow-downloads"
      referrerpolicy="no-referrer"
      :title="pageTitle"
      @load="onFrameLoad"
    />
  </div>
</template>

<script setup lang="ts">
// One sandboxed plugin page plus its bridge. Used by the host view and by the it.ui.openPage modal.
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import LoadingInline from '@/components/LoadingInline.vue'
import { api } from '@/api/client'
import { getPluginPage, pluginHeaders, type PluginContext } from '@/api/plugins'
import { buildPluginSrcdoc, PLUGIN_MESSAGE_TAG } from '@/plugins-host/sdk'
import { createPluginBridge, isPluginRequest, toBridgeError } from '@/plugins-host/bridge'
import { useWorkloadCheck } from '@/composables/useWorkloadCheck'
import { createPreviewHttp } from '@/plugins-host/previewHttp'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'

const props = defineProps<{
  pluginId: string
  pageKey: string
  context: PluginContext
  params?: Record<string, unknown>
  /** Draft preview: writes are answered locally and reported as toasts, never sent. */
  preview?: boolean
  /** Where the page HTML comes from. Defaults to the installed plugin's page. */
  loadPage?: (pageKey: string) => Promise<{ title?: string; html: string }>
}>()
const emit = defineEmits<{
  (e: 'open-page', pageKey: string, params: Record<string, unknown>): void
  (e: 'open-calendar'): void
  (e: 'toast', message: string): void
  (e: 'not-found'): void
  (e: 'title', title: string): void
}>()

const { t } = useI18n()
const { checkWorkload } = useWorkloadCheck()
const issueStore = useIssueStore()
const issueViewStore = useIssueViewStore()

const loading = ref(true)
const error = ref('')
const srcdoc = ref('')
const pageTitle = ref('')
const frameEl = ref<HTMLIFrameElement | null>(null)

const headers = () => pluginHeaders(props.pluginId)
const serverHttp = {
  get: (path: string) => api(path, { headers: headers(), silent: true }),
  post: (path: string, body: unknown) => api(path, { method: 'POST', body: JSON.stringify(body), headers: headers(), silent: true }),
  patch: (path: string, body: unknown) => api(path, { method: 'PATCH', body: JSON.stringify(body), headers: headers(), silent: true }),
  put: (path: string, body: unknown) => api(path, { method: 'PUT', body: JSON.stringify(body), headers: headers(), silent: true }),
  del: (path: string) => api(path, { method: 'DELETE', headers: headers(), silent: true }),
}
const http = props.preview
  ? createPreviewHttp(serverHttp, (method, what) => emit('toast', t('views.plugins.preview.writeToast', { method, what })))
  : serverHttp

let bridge = makeBridge()
function makeBridge() {
  return createPluginBridge({
    pluginId: props.pluginId,
    context: props.context,
    params: props.params || {},
    http,
    users: () =>
      issueStore.assignees
        .filter((a) => a.active && a.actorType !== 'device')
        .map((a) => ({ id: a.id, name: a.name, teamId: a.teamId, color: a.color })),
    teams: () => issueStore.teams.map((tm) => ({ id: tm.id, name: tm.name, color: tm.color })),
    openPage: (pageKey, params) => emit('open-page', pageKey, params),
    openCalendar: () => emit('open-calendar'),
    toast: (message) => emit('toast', message),
    // In preview the issue does not exist; say what would have opened instead.
    openIssue: (code, issue) =>
      props.preview
        ? emit('toast', t('views.plugins.preview.openIssueToast', { code }))
        : void issueViewStore.openIssueByCode(code, issue),
    // IST-65: schedule/assignee changes made by an extension get the same daily quota check.
    // Preview runs against fake data, so it has none.
    checkWorkload: props.preview ? undefined : checkWorkload,
  })
}

async function load() {
  loading.value = true
  error.value = ''
  frameLoads = 0
  frameLeft = false
  bridge = makeBridge()
  try {
    const page = props.loadPage ? await props.loadPage(props.pageKey) : await getPluginPage(props.pluginId, props.pageKey)
    pageTitle.value = page.title || props.pageKey
    emit('title', pageTitle.value)
    srcdoc.value = buildPluginSrcdoc(page.html || '')
  } catch (e: any) {
    if (e?.statusCode === 404) emit('not-found')
    error.value = e?.statusCode === 404 ? t('views.plugins.host.notFound') : (e?.message || t('views.plugins.host.loadFailed'))
  } finally {
    loading.value = false
  }
}

// The sandbox does not stop a frame from navigating itself (location = …, meta refresh). The new
// document keeps the same contentWindow and the same "null" origin, so the source check alone would
// let an external page drive the bridge with the user's session. The srcdoc document is the frame's
// first load; any later load means it left, so the bridge goes dead and the frame is dropped.
let frameLoads = 0
let frameLeft = false
function onFrameLoad() {
  frameLoads += 1
  if (frameLoads > 1) {
    frameLeft = true
    srcdoc.value = ''
    error.value = t('views.plugins.host.loadFailed')
  }
}

// Replies leave as plain JSON: Vue proxies cannot be structured-cloned, and nothing but data
// should cross into the page.
function reply(target: Window, msg: Record<string, unknown>) {
  if (frameLeft) return
  target.postMessage(JSON.parse(JSON.stringify(msg)), '*')
}

async function onMessage(event: MessageEvent) {
  const win = frameEl.value?.contentWindow
  // The sandboxed page's origin is "null", so the source window is the only thing to check.
  if (frameLeft || !win || event.source !== win) return
  if (!isPluginRequest(event.data)) return
  const { id, method, params } = event.data
  try {
    const result = await bridge.call(method, params)
    reply(win, { it: PLUGIN_MESSAGE_TAG, id, result: result === undefined ? null : result })
  } catch (e) {
    reply(win, { it: PLUGIN_MESSAGE_TAG, id, error: toBridgeError(e) })
  }
}

onMounted(() => {
  window.addEventListener('message', onMessage)
  void load()
})
onUnmounted(() => window.removeEventListener('message', onMessage))
watch(() => [props.pluginId, props.pageKey, props.params, props.context], () => void load())
</script>

<style scoped lang="scss">
.plugin-frame {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.plugin-frame-iframe {
  flex: 1;
  width: 100%;
  min-height: 0;
  border: 0;
  background: var(--neutral-0);
}
.plugin-frame-error {
  margin: var(--space-6) auto;
}
</style>
