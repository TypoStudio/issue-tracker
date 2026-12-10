<template>
  <Teleport to="body" :disabled="!teleport">
    <div class="modal-overlay" :style="{ zIndex }" @click.self="requestClose()">
      <div
        class="bg-neutral-0 rounded-lg shadow-xl w-full flex flex-col overflow-hidden"
        :class="cardClass"
        :style="{ maxWidth: width, maxHeight }"
        role="dialog"
        aria-modal="true"
      >
        <div :class="headerClass" v-drag-handle>
          <slot name="header">
            <h2 class="m-0 text-lg font-bold text-neutral-800">{{ title }}</h2>
          </slot>
          <button type="button" class="modal-close" :disabled="!closable" :aria-label="t('common.close')" @click="requestClose()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>

        <div class="flex-1 min-h-0" :class="bodyClass">
          <slot :close="requestClose" />
        </div>

        <div
          v-if="$slots.footer"
          class="flex justify-end items-center gap-2 shrink-0 py-3 px-4 bg-neutral-25 border-t border-x-0 border-b-0 border-solid border-neutral-100"
        >
          <slot name="footer" :close="requestClose" />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
// The app's shared modal shell: backdrop, card, title bar with a close button, scrolling body and footer band.
// Mounting it means being open — drive it with v-if and let it emit `close`.
//
// It owns the dismiss contract too (useModalDismiss): ESC on the topmost modal, backdrop click, the X button
// and `close` from the footer slot all run through one requestClose, so the dirty confirmation can never be skipped.
//   <BaseModal :title="t('...')" :dirty="isDirty" @close="emit('close')">
//     body
//     <template #footer="{ close }"><button @click="close()">…</button></template>
//   </BaseModal>
// Use the `header` slot when the title bar needs more than a title; `bodyClass` when the body needs different padding.
import { useI18n } from 'vue-i18n'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { actionIcon } from '@/utils/uiIcons'

const props = withDefaults(defineProps<{
  title?: string
  /** Card max width. The card stays fluid below it. */
  width?: string
  maxHeight?: string
  /** Render into <body>. Needed when an ancestor clips or transforms. */
  teleport?: boolean
  /** When false, ESC, the backdrop and the X button stop closing (while saving, say). */
  closable?: boolean
  /** Unsaved changes — confirms before closing. */
  dirty?: boolean
  /** Body padding and scrolling. Replaces the default entirely, so keep an overflow rule. */
  bodyClass?: string
  /** Added to the card. For wearing another shell's skin — `it-shell` and its rounding, say,
   *  when this modal opens next to a panel that uses it and should not look like a stranger. */
  cardClass?: string
  /** Title-bar layout. Replaces the default, so keep it a flex row with something pushing the
   *  close button to the end. */
  headerClass?: string
}>(), {
  width: '440px',
  maxHeight: '85vh',
  teleport: false,
  closable: true,
  bodyClass: 'overflow-y-auto px-5 pb-2',
  cardClass: '',
  headerClass: 'flex items-center justify-between shrink-0 px-5 pt-5 pb-4',
})

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

// The overlay's z-index comes from the modal stack (IST-8): the one opened last is on top, so a
// caller never has to guess a number above whatever it might open over.
const { requestClose, zIndex } = useModalDismiss({
  onClose: () => emit('close'),
  isDirty: () => !!props.dirty,
  canDismiss: () => props.closable,
})

defineExpose({ requestClose })
</script>
