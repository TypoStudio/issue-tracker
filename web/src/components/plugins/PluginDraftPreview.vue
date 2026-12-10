<template>
  <BaseModal
    width="98vw"
    max-height="96vh"
    :card-class="expanded ? 'plugin-preview-card is-expanded' : 'plugin-preview-card'"
    body-class="flex flex-col overflow-hidden px-5 pb-3 gap-2"
    teleport
    @close="emit('close')"
  >
    <template #header>
      <div class="flex flex-1 items-center gap-2 min-w-0">
        <h2 class="m-0 mr-auto text-lg font-bold text-neutral-800 truncate">
          {{ t('views.plugins.preview.title', { name: draft.name, version: draft.version }) }}
        </h2>
        <button
          type="button"
          class="modal-close"
          :title="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
          :aria-label="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
          @click="expanded = !expanded"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon(expanded ? 'minimize' : 'maximize')"></svg>
        </button>
      </div>
    </template>
    <PluginPreviewPane :draft="draft" class="flex-1" />
  </BaseModal>
</template>

<script setup lang="ts">
// The draft preview popup (IST-60). The preview itself is PluginPreviewPane, shared with the side of
// a plugin build conversation.
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import PluginPreviewPane from '@/components/plugins/PluginPreviewPane.vue'
import type { PluginDraft } from '@/api/plugins'
import { actionIcon } from '@/utils/uiIcons'

defineProps<{ draft: PluginDraft }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const { t } = useI18n()

// Expanded fills the screen; otherwise the card can be dragged larger from its bottom-right corner.
const expanded = ref(false)
</script>
<style lang="scss">
/* Unscoped: the card is BaseModal's inner element (teleported), out of reach of scoped styles.
   The width/height below are defaults — native `resize` writes inline sizes over them, capped by
   BaseModal's max-width/max-height (98vw × 96vh). Expanded wins over a dragged size with !important,
   and the dragged size comes back on shrink. */
.modal-overlay .plugin-preview-card {
  width: min(1100px, 94vw);
  height: 85vh;
  min-width: 480px;
  min-height: 360px;
  resize: both;

  &.is-expanded {
    width: 98vw !important;
    height: 96vh !important;
    resize: none;
  }
}
</style>
