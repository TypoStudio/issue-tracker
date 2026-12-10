<template>
  <BaseModal
    :title="t('views.plugins.host.calendarTitle', { name: pluginName })"
    width="98vw"
    max-height="96vh"
    card-class="plugin-calendar-card"
    body-class="flex flex-col overflow-hidden px-5 pb-4"
    teleport
    @close="emit('close')"
  >
    <GanttView :embed="{ pluginId }" />
  </BaseModal>
</template>

<script setup lang="ts">
// it.ui.openCalendar (IST-60): the tracker's own calendar — the timeline page in calendar mode —
// over a plugin page, so a plugin never draws one. It shows the plugin's target projects and the
// target teams' work in any project (GET /plugins/:id/calendar).
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import GanttView from '@/views/GanttView.vue'
import { usePluginStore } from '@/stores/pluginStore'

const props = defineProps<{ pluginId: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const { t } = useI18n()
const pluginStore = usePluginStore()
const pluginName = computed(() => pluginStore.menus.find((p) => p.id === props.pluginId)?.name || props.pluginId)
</script>

<style lang="scss">
/* Unscoped: the card is BaseModal's inner element (teleported). The page's own wrapper sizes
   itself to its parent, so the card gets a fixed height for it to fill. */
.modal-overlay .plugin-calendar-card {
  width: min(1400px, 98vw);
  height: 90vh;
  .gantt-wrap { flex: 1; min-height: 0; height: auto; }
}
</style>
