<template>
  <div class="max-w-3xl mx-auto p-6 flex flex-col gap-4">
    <header class="flex flex-col gap-1">
      <h1 class="m-0 text-lg font-bold text-neutral-900">{{ t('agent.draft.title') }}</h1>
      <p class="m-0 text-sm text-neutral-600">{{ t('agent.draft.intro') }}</p>
    </header>

    <LoadingInline v-if="loading" block :label="t('agent.draft.loading')" />

    <!-- The draft itself: an editable composer and a button. Nothing happens until it is pressed. -->
    <template v-else-if="outcome?.status === 'ready'">
      <div class="flex items-center gap-2 text-sm text-neutral-600">
        <span class="font-bold text-neutral-900">{{ t('agent.draft.issue') }}</span>
        <code class="px-2 py-0.5 rounded-sm bg-neutral-50 text-neutral-800">{{ issueCode }}</code>
      </div>
      <p class="m-0 text-xs text-neutral-500">
        {{ outcome.draft.sourceOrigin
          ? t('agent.draft.from', { origin: outcome.draft.sourceOrigin })
          : t('agent.draft.fromUnknown') }}
      </p>
      <textarea
        v-model="text"
        rows="10"
        class="w-full p-3 rounded-md border border-neutral-200 bg-neutral-0 text-sm text-neutral-900"
      ></textarea>
      <div class="flex items-center gap-3">
        <button type="button" class="btn btn-primary" :disabled="!text.trim()" @click="handOff">
          {{ t('agent.draft.send') }}
        </button>
        <span class="text-xs text-neutral-500">{{ t('agent.draft.sendHint') }}</span>
      </div>
    </template>

    <!-- No relay app answered. The draft id stays in the URL, so a retry is a real retry. -->
    <template v-else-if="outcome?.status === 'disconnected'">
      <p class="m-0 text-sm text-danger">{{ t('agent.target.status.disconnected') }}</p>
      <p class="m-0 text-xs text-neutral-500">{{ t('agent.draft.disconnectedHint') }}</p>
      <div class="flex items-center gap-2">
        <!-- An app window connects on its own (`agentTargetStore.isAppWindow`); pairing is a browser's. -->
        <button v-if="!targetStore.isAppWindow" type="button" class="btn btn-primary" @click="connectOpen = true">
          {{ t('agent.draft.connect') }}
        </button>
        <button type="button" class="btn btn-ghost" @click="load">{{ t('agent.draft.retry') }}</button>
      </div>
    </template>

    <p v-else-if="outcome" class="m-0 text-sm text-neutral-700">{{ t(outcome.messageKey) }}</p>

    <RelayConnectDialog v-if="connectOpen" @close="onConnectClosed" />
  </div>
</template>

<script setup lang="ts">
// `/agent/draft` — where a `sitk://draft` link lands (RLY-3-9).
//
// The link itself carried no text: the relay app kept it, and this screen collects it over the
// sealed loopback session. What the screen then does with it is deliberately small — it fills the
// agent composer through the same `widgetDraft` hand-off the desktop widget bridge uses
// (`agentSessionStore.onWidgetOpen`), and the user presses send there. A page we do not control
// must not be able to start a conversation, so nothing here does.

import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'

import LoadingInline from '@/components/LoadingInline.vue'
import RelayConnectDialog from '@/components/RelayConnectDialog.vue'
import { relayDraftDeps, takeDraft, type DraftOutcome } from '@/agent/relay/draft'
import { useAgentSessionStore } from '@/stores/agentSessionStore'
import { useAgentTargetStore } from '@/stores/agentTargetStore'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const sessionStore = useAgentSessionStore()
const targetStore = useAgentTargetStore()

const loading = ref(true)
const outcome = ref<DraftOutcome | null>(null)
const text = ref('')
const connectOpen = ref(false)

const issueCode = computed(() => {
  const found = outcome.value?.status === 'ready' ? outcome.value.draft.issueCode : ''
  // The app's copy wins over the query string: both say the same thing, but only one of them
  // travelled inside the session.
  return found || (typeof route.query.issue === 'string' ? route.query.issue : '')
})

async function load() {
  loading.value = true
  try {
    outcome.value = await takeDraft(route.query.draft, relayDraftDeps())
    if (outcome.value.status === 'ready') text.value = outcome.value.draft.text
  } finally {
    loading.value = false
  }
}

/** Pairing may have just succeeded, so the retry goes through the freshly built transport. */
async function onConnectClosed() {
  connectOpen.value = false
  await targetStore.refresh()
  if (!targetStore.offline) await load()
}

/**
 * Hands the text to the agent composer. `sessionId: null` means "the next conversation opened" —
 * the same rule the desktop widget bridge follows when no conversation is on screen.
 */
function handOff() {
  sessionStore.widgetDraft = { sessionId: null, text: text.value }
  void router.push('/agents')
}

// An app window's agent connection may come up after the page — a first registration the person
// confirms in the app (IST-122 T3). The draft waits for it rather than for a click.
watch(
  () => targetStore.offline,
  (offline) => {
    if (!offline && !loading.value && outcome.value?.status === 'disconnected') void load()
  },
)

onMounted(async () => {
  // Same reason as the dialogs (RLY-5-57): a draft handed over after an app restart found the
  // target offline and quietly loaded nothing.
  await targetStore.recoverIfOffline()
  await load()
})
</script>
