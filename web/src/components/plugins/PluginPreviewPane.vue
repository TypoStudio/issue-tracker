<template>
  <div class="preview-pane">
    <div class="preview-banner">{{ t('views.plugins.preview.banner') }}</div>
    <div v-if="pages.length > 1" class="preview-tabs" role="tablist">
      <button
        v-for="pg in pages"
        :key="pg.key"
        type="button"
        role="tab"
        class="preview-tab"
        :class="{ 'is-active': pg.key === active.pageKey }"
        :aria-selected="pg.key === active.pageKey"
        @click="openPage(pg.key, {})"
      >
        {{ pg.title }}
      </button>
    </div>
    <div class="preview-frame">
      <PluginFrame
        v-if="settingsLoaded"
        :key="seq"
        :plugin-id="draft.id"
        :page-key="active.pageKey"
        :params="active.params"
        :context="context"
        :load-page="loadPage"
        preview
        @open-page="openPage"
        @open-calendar="calendarOpen = true"
        @toast="showToast"
      />
      <PluginCalendarModal v-if="calendarOpen" :plugin-id="draft.id" @close="calendarOpen = false" />
      <TransitionGroup name="preview-toast" tag="div" class="preview-toasts">
        <div v-for="toast in toasts" :key="toast.id" class="preview-toast">{{ toast.message }}</div>
      </TransitionGroup>
    </div>
  </div>
</template>

<script setup lang="ts">
// Runs a plugin draft before it is installed (IST-60). Same frame and bridge as an installed plugin,
// but with a synthetic context (everything the manifest asks for is granted) and writes that never
// leave the browser — see plugins-host/previewHttp.ts. Shown in the preview popup and beside a
// plugin build conversation. The frame reloads when the draft is saved again (`updatedAt`).
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import PluginFrame from '@/components/plugins/PluginFrame.vue'
import PluginCalendarModal from '@/components/plugins/PluginCalendarModal.vue'
import { getDraftPage, listManagedPlugins, type PluginContext, type PluginDraft } from '@/api/plugins'
import { useAuthStore } from '@/stores/authStore'
import { useIssueStore } from '@/stores/issueStore'

type PageLoader = (pageKey: string) => Promise<{ pageKey: string; title: string; html: string }>
// `loadPage` overrides where the pages come from — the side of a build conversation passes the
// installed bundle's pages while there is no draft yet.
const props = defineProps<{ draft: PluginDraft; loadPage?: PageLoader }>()

const { t, locale } = useI18n()
const authStore = useAuthStore()
const issueStore = useIssueStore()

const pages = computed(() => props.draft.manifest?.pages || [])

// An installed plugin runs inside the target projects of its install settings (see getContext on the
// server); the preview of a draft for it keeps to the same projects. The frame waits for them, so
// it is not first drawn over every project. Not installed (or settings unavailable): every project.
const targetProjectIds = ref<Set<string> | null>(null)
const settingsLoaded = ref(false)
watch(
  () => [props.draft.id, props.draft.installed] as const,
  async ([id, installed]) => {
    targetProjectIds.value = null
    settingsLoaded.value = !installed
    if (!installed) return
    const ids = (await listManagedPlugins().catch(() => []))?.find((p) => p.id === id)?.settings?.projectIds
    if (props.draft.id !== id) return
    if (ids) targetProjectIds.value = new Set(ids)
    settingsLoaded.value = true
  },
  { immediate: true },
)

const context = computed<PluginContext>(() => {
  const m = props.draft.manifest
  const me = authStore.currentUser
  return {
    plugin: {
      id: props.draft.id,
      name: props.draft.name,
      version: props.draft.version,
      pages: pages.value.map((pg) => ({ key: pg.key, title: pg.title, menu: pg.menu })),
      permissions: m?.permissions || [],
      updateFields: m?.updateFields || [],
    },
    me: { userId: me?.userId || '', name: me?.name || '', email: me?.email || '' },
    roles: { audience: true, operator: true },
    projects: issueStore.projects
      .filter((p) => !targetProjectIds.value || targetProjectIds.value.has(p.id))
      .map((p) => ({ id: p.id, name: p.name, prefix: p.prefix, teamId: p.teamId })),
    lang: String(locale.value || 'ko'),
  }
})

const loadPage = (pageKey: string) => (props.loadPage ? props.loadPage(pageKey) : getDraftPage(props.draft.id, pageKey))

// it.ui.openPage inside the preview switches to that draft page in place.
const active = ref<{ pageKey: string; params: Record<string, unknown> }>({ pageKey: pages.value[0]?.key || '', params: {} })
const seq = ref(0)
function openPage(pageKey: string, params: Record<string, unknown>) {
  seq.value++
  active.value = { pageKey, params }
}
// A new save of the same draft: reload, staying on the open page while the draft still has it.
watch(
  () => props.draft.updatedAt,
  () => {
    const keep = pages.value.some((pg) => pg.key === active.value.pageKey)
    openPage(keep ? active.value.pageKey : pages.value[0]?.key || '', keep ? active.value.params : {})
  },
)

// it.ui.openCalendar shows the real calendar even in preview: it only reads, and dragging is off.
const calendarOpen = ref(false)

const toasts = ref<{ id: number; message: string }[]>([])
let toastSeq = 0
function showToast(message: string) {
  if (!message) return
  const id = ++toastSeq
  toasts.value = [...toasts.value, { id, message }].slice(-3)
  setTimeout(() => {
    toasts.value = toasts.value.filter((x) => x.id !== id)
  }, 4000)
}
</script>

<style scoped lang="scss">
.preview-pane {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-height: 0;
}
.preview-banner {
  padding: 6px 10px;
  border-radius: var(--radius-md);
  background: var(--warning-light);
  color: var(--warning-dark);
  font-size: var(--text-xs);
  font-weight: 600;
}
.preview-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.preview-tab {
  padding: 4px 12px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-100);
  background: var(--neutral-0);
  color: var(--neutral-600);
  font-size: var(--text-xs);
  cursor: pointer;
  &.is-active {
    background: var(--primary-50);
    border-color: var(--primary-200);
    color: var(--primary-700);
    font-weight: 600;
  }
}
.preview-frame {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.preview-toasts {
  position: absolute;
  right: var(--space-4);
  bottom: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  pointer-events: none;
}
.preview-toast {
  max-width: 360px;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--neutral-800);
  color: var(--neutral-0);
  font-size: var(--text-sm);
  box-shadow: var(--shadow-md);
  white-space: pre-wrap;
  word-break: break-word;
}
.preview-toast-enter-active,
.preview-toast-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}
.preview-toast-enter-from,
.preview-toast-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
