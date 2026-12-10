<template>
  <!-- Sits above the audit log panel (z-1100) and the account workbench, so it keeps CsvRangeModal's level. -->
  <BaseModal
    teleport
    :title="title || t('privacy.reasonTitle')"
    :closable="!busy"
    @close="emit('close')"
  >
    <p class="m-0 mb-3 text-xs text-neutral-500">{{ hint || t('privacy.reasonHint') }}</p>

    <label class="block text-xs font-semibold text-neutral-600 mb-1">{{ t('privacy.reasonLabel') }}</label>
    <textarea
      ref="inputEl"
      v-model="reason"
      class="field w-full"
      rows="3"
      :maxlength="REASON_MAX"
      :placeholder="t('privacy.reasonPlaceholder')"
      @keydown.ctrl.enter="confirm"
      @keydown.meta.enter="confirm"
    ></textarea>

    <!-- Offered only where a masked file is a real option; the reveal is what makes the record sensitive.
         Checking it raises a warning pill — the design system's only content-area use of a semantic color. -->
    <label v-if="allowReveal" class="flex items-start gap-2 mt-4 text-sm text-neutral-600 cursor-pointer">
      <input v-model="reveal" type="checkbox" class="mt-[3px] cursor-pointer" />
      <span class="min-w-0">
        <span class="inline-flex items-center gap-2">
          {{ t('privacy.includeRaw') }}
          <span v-if="reveal" class="pill pill-sm warning">{{ t('privacy.rawPill') }}</span>
        </span>
        <span class="block text-xs text-neutral-500 mt-[2px]">{{ t('privacy.includeRawHint') }}</span>
      </span>
    </label>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !valid" @click="confirm">
        <span v-if="busy" class="btn-spin"></span>{{ confirmLabel || t('common.confirm') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
/*
 * The reason prompt in front of every personal-data reveal and download.
 *
 * The reason is not a formality: the server rejects the request without one and stores it in the
 * audit log, so a later review can tell a support lookup from a bulk harvest. This component only
 * collects it — the caller performs the request and reports failures.
 */
import { ref, computed, onMounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'

const props = defineProps<{
  title?: string
  hint?: string
  confirmLabel?: string
  /** Show the "include originals" checkbox — for exports that can also be produced masked. */
  allowReveal?: boolean
  busy?: boolean
}>()
const emit = defineEmits<{ close: []; confirm: [payload: { reason: string; reveal: boolean }] }>()

const { t } = useI18n()

// Mirrors the server-side bounds in privacyAudit.js, so the button disables before a round trip fails.
const REASON_MIN = 2
const REASON_MAX = 500

const reason = ref('')
const reveal = ref(false)
const inputEl = ref<HTMLTextAreaElement | null>(null)

const valid = computed(() => reason.value.trim().length >= REASON_MIN)

function confirm() {
  if (props.busy || !valid.value) return
  emit('confirm', { reason: reason.value.trim(), reveal: reveal.value })
}

onMounted(async () => {
  await nextTick()
  inputEl.value?.focus()
})
</script>
