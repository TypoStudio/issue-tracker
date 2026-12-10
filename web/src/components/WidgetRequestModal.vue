<template>
  <BaseModal teleport width="520px" :title="t('agent.widget.request.title')" @close="sessionStore.dismissWidgetRequest()">
    <p class="m-0 mb-4 text-sm text-neutral-700">{{ t('agent.widget.request.intro') }}</p>

    <dl class="m-0 mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      <dt class="text-neutral-500">{{ t('agent.widget.request.origin') }}</dt>
      <dd class="m-0 min-w-0 break-all font-mono font-bold text-neutral-900" data-test="observed-origin">{{ observedOrigin }}</dd>
      <template v-if="claimDiffers">
        <dt class="text-neutral-500">{{ t('agent.widget.request.claimed') }}</dt>
        <dd class="m-0 min-w-0 flex items-center gap-2">
          <span class="break-all font-mono text-neutral-700">{{ request.context.claimedHostOrigin }}</span>
          <span class="pill pill-sm warning shrink-0">{{ t('agent.widget.request.claimedPill') }}</span>
        </dd>
      </template>
      <template v-if="request.widgetName">
        <dt class="text-neutral-500">{{ t('agent.widget.request.widget') }}</dt>
        <dd class="m-0 min-w-0 break-all text-neutral-800">{{ request.widgetName }}</dd>
      </template>
    </dl>

    <p class="m-0 mb-1 text-xs font-semibold text-neutral-600">{{ t('agent.widget.request.preview') }}</p>
    <pre
      class="m-0 mb-2 max-h-60 overflow-auto whitespace-pre-wrap break-words p-3 rounded-md border border-solid border-neutral-200 bg-neutral-25 text-xs text-neutral-800"
      data-test="preview"
    >{{ request.text }}</pre>
    <p class="m-0 text-xs text-neutral-500">{{ t('agent.widget.request.hint') }}</p>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="!armed" data-test="accept" @click="accept">
        {{ t('agent.widget.request.accept') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// IST-87. The one way a site widget's request reaches a conversation: the user reads where it came
// from and what it says, and accepts it. The origin shown is the one the desktop shell observed for
// the calling document — the page's own claim is shown only beside it, and only when they differ.
//
// Accept is held for a moment after the prompt appears. The page can raise it without the user doing
// anything, and a prompt that pops up under a click already on its way must not be accepted by it.

import { onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import { useAgentSessionStore, type WidgetRequest } from '@/stores/agentSessionStore'

/** How long accept stays disabled after the prompt appears. */
const ARM_DELAY_MS = 800

const { t } = useI18n()
const sessionStore = useAgentSessionStore()

// Read once, and handed back on accept: the store accepts only the request that was shown.
const request = sessionStore.widgetRequest as WidgetRequest
const observedOrigin = request.context.hostOrigin || ''
const claimDiffers = !!request.context.claimedHostOrigin && request.context.claimedHostOrigin !== observedOrigin

const armed = ref(false)
let armTimer: ReturnType<typeof setTimeout> | null = null
onMounted(() => {
  armTimer = setTimeout(() => { armed.value = true }, ARM_DELAY_MS)
})
onUnmounted(() => {
  if (armTimer) clearTimeout(armTimer)
})

function accept() {
  if (!armed.value) return
  sessionStore.acceptWidgetRequest(request)
}
</script>
