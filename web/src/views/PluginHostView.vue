<template>
  <div class="plugin-host">
    <LoadingInline v-if="loading" block :label="t('views.plugins.host.loading')" />
    <div v-else-if="notFound" class="ui-empty plugin-host-empty">
      <p class="m-0 font-semibold">{{ t('views.plugins.host.notFound') }}</p>
      <p class="m-0 mt-1 text-sm text-neutral-500">{{ t('views.plugins.host.notFoundHint') }}</p>
    </div>
    <div v-else-if="loadError" class="ui-empty plugin-host-empty">{{ loadError }}</div>
    <template v-else-if="context">
      <div class="plugin-host-bar">
        <span class="plugin-host-name">{{ context.plugin.name }}</span>
        <span class="plugin-host-ver">v{{ context.plugin.version }}</span>
        <span v-if="frameTitle" class="plugin-host-page">· {{ frameTitle }}</span>
      </div>
      <PluginFrame
        :key="`${pluginId}/${pageKey}`"
        class="plugin-host-frame"
        :plugin-id="pluginId"
        :page-key="pageKey"
        :context="context"
        @title="frameTitle = $event"
        @not-found="notFound = true"
        @open-page="openModalPage"
        @open-calendar="calendarOpen = true"
        @toast="showToast"
      />
    </template>
    <PluginCalendarModal v-if="calendarOpen" :plugin-id="pluginId" @close="calendarOpen = false" />

    <BaseModal
      v-if="modalPage && context"
      :title="modalTitle || context.plugin.name"
      width="min(1100px, 94vw)"
      max-height="90vh"
      body-class="flex overflow-hidden h-[75vh]"
      teleport
      @close="modalPage = null"
    >
      <PluginFrame
        :key="modalSeq"
        :plugin-id="pluginId"
        :page-key="modalPage.pageKey"
        :params="modalPage.params"
        :context="context"
        @title="modalTitle = $event"
        @open-page="openModalPage"
        @toast="showToast"
      />
    </BaseModal>

    <TransitionGroup name="plugin-toast" tag="div" class="plugin-toasts">
      <div v-for="toast in toasts" :key="toast.id" class="plugin-toast">{{ toast.message }}</div>
    </TransitionGroup>
  </div>
</template>

<script setup lang="ts">
// Runs a plugin page at /:orgSlug/p/:pluginId/:pageKey (IST-60 §3).
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import PluginFrame from '@/components/plugins/PluginFrame.vue'
import PluginCalendarModal from '@/components/plugins/PluginCalendarModal.vue'
import { getPluginContext, type PluginContext } from '@/api/plugins'
import { useOrgStore } from '@/stores/orgStore'

const { t } = useI18n()
const route = useRoute()
const orgStore = useOrgStore()

const pluginId = computed(() => String(route.params.pluginId || ''))
const pageKey = computed(() => String(route.params.pageKey || ''))

const loading = ref(true)
const notFound = ref(false)
const loadError = ref('')
const context = ref<PluginContext | null>(null)
const frameTitle = ref('')
// it.ui.openPage — one modal level; opening another page from inside it replaces its content.
const modalPage = ref<{ pageKey: string; params: Record<string, unknown> } | null>(null)
const modalTitle = ref('')
const modalSeq = ref(0)
// it.ui.openCalendar — the tracker's calendar over the plugin's target projects and teams, over the page.
const calendarOpen = ref(false)

async function load() {
  if (!pluginId.value) return
  loading.value = true
  notFound.value = false
  loadError.value = ''
  context.value = null
  frameTitle.value = ''
  modalPage.value = null
  try {
    const ctx = await getPluginContext(pluginId.value)
    if (!ctx.plugin.pages.some((p) => p.key === pageKey.value)) notFound.value = true
    else context.value = ctx
  } catch (e: any) {
    if (e?.statusCode === 404 || e?.statusCode === 403) notFound.value = true
    else loadError.value = e?.message || t('views.plugins.host.loadFailed')
  } finally {
    loading.value = false
  }
}

watch(() => [pluginId.value, pageKey.value, orgStore.activeOrgId], () => void load(), { immediate: true })

function openModalPage(key: string, params: Record<string, unknown>) {
  modalSeq.value++
  modalTitle.value = ''
  modalPage.value = { pageKey: key, params }
}

// it.ui.toast — plain text, drawn by the host.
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
.plugin-host {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.plugin-host-empty {
  margin: var(--space-8) auto;
  text-align: center;
}
.plugin-host-bar {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  padding: 0 0 var(--space-2);
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.plugin-host-name {
  font-weight: 600;
  color: var(--neutral-700);
}
.plugin-host-frame {
  flex: 1;
  min-height: 0;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.plugin-toasts {
  position: fixed;
  right: var(--space-6);
  bottom: var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  z-index: 3000;
  pointer-events: none;
}
.plugin-toast {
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
.plugin-toast-enter-active,
.plugin-toast-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}
.plugin-toast-enter-from,
.plugin-toast-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
