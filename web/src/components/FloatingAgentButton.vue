<template>
  <!--
    Mounted once in the App shell. Hidden entirely when the deployment has no model configured —
    a button that fails on click is worse than no button.
  -->
  <div v-if="visible" class="fixed left-4 bottom-4 z-[900] flex flex-col items-start gap-2">
    <!-- Navigation consent. The agent proposes; the user moves. -->
    <div
      v-if="store.pendingNavigation"
      class="max-w-[20rem] rounded-lg border border-neutral-200 bg-neutral-0 p-3 shadow-md"
      role="alertdialog"
      aria-labelledby="agent-nav-reason"
    >
      <p id="agent-nav-reason" class="m-0 text-sm text-neutral-800">
        {{ store.pendingNavigation.reason }}
      </p>
      <p class="mt-1 mb-2 text-xs text-neutral-500">
        {{ t('agentAsk.moveTo', { label: store.pendingNavigation.label }) }}
      </p>
      <div class="flex gap-2">
        <button type="button" class="btn btn-sm btn-primary" @click="void applyNavigation()">
          {{ t('agentAsk.go') }}
        </button>
        <button type="button" class="btn btn-sm btn-ghost" @click="store.dismissNavigation()">
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>

    <!-- Answer bubble. Auto-dismisses so it never sits on top of the work; anything that needs a
         decision (an error, a navigation proposal) stays until it is answered. -->
    <div
      v-else-if="localOnlyNotice"
      class="max-w-[20rem] rounded-lg border border-neutral-200 bg-neutral-0 p-3 shadow-md"
      role="status"
      aria-live="polite"
    >
      <p class="m-0 text-sm text-neutral-700">{{ localOnlyNotice }}</p>
    </div>

    <div
      v-else-if="bubble"
      class="max-w-[20rem] rounded-lg border border-neutral-200 bg-neutral-0 p-3 shadow-md"
      role="status"
      aria-live="polite"
    >
      <!-- The model answers in markdown; .markup-body styles what v-html renders. -->
      <div class="markup-body [&>*:last-child]:mb-0" v-html="renderMarkup(bubble)"></div>
      <button
        v-if="store.lastTurn?.runId"
        type="button"
        class="mt-2 text-xs text-primary underline"
        @click="emit('open-run', store.lastTurn!.runId!)"
      >
        {{ t('agentAsk.viewRun') }}
      </button>
    </div>

    <div class="flex items-center gap-2">
      <button
        type="button"
        class="h-11 w-11 rounded-full border border-neutral-200 bg-neutral-0 shadow-md
               flex items-center justify-center transition-colors"
        :class="statusClass"
        :aria-label="t('agentAsk.open')"
        :title="`${t('agentAsk.open')} (${agentHotkey})`"
        :aria-busy="store.busy"
        @click="toggleInput"
      >
        <span
          v-if="store.busy"
          class="h-4 w-4 rounded-full border-2 border-solid border-neutral-200 border-t-primary animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        ></span>
        <svg
          v-else
          width="20" height="20" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3a9 9 0 0 1 9 9 9 9 0 0 1-9 9 9 9 0 0 1-7.8-4.5L3 21l1.5-4.2A9 9 0 0 1 12 3Z" />
        </svg>
      </button>

      <form v-if="inputOpen" class="flex items-center gap-1" @submit.prevent="submit">
        <input
          ref="inputEl"
          v-model="draft"
          type="text"
          class="w-64 rounded-md border border-neutral-200 bg-neutral-0 px-3 py-2 text-sm"
          :placeholder="t('agentAsk.placeholder')"
          :disabled="store.busy"
          @keydown.esc="inputOpen = false"
        />
        <button type="submit" class="btn btn-sm btn-primary" :disabled="store.busy || !draft.trim()">
          {{ t('agentAsk.send') }}
        </button>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useAgentAskStore } from '@/stores/agentAskStore'
import { renderMarkup } from '@/utils/jiraMarkup'
import { useAuthStore } from '@/stores/authStore'
import { applyAgentNavigation } from '@/utils/agentNavigate'
import { agentHotkeyLabel } from '@/composables/useCommandPalette'

const emit = defineEmits<{ (e: 'open-run', runId: string): void }>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const store = useAgentAskStore()
const targetStore = useAgentTargetStore()
const authStore = useAuthStore()
// The shortcut has no other home on screen; the entry point everyone already hovers does.
const agentHotkey = agentHotkeyLabel()

const inputOpen = ref(false)
const inputEl = ref<HTMLInputElement | null>(null)
const draft = ref('')
const localOnlyNotice = ref<string | null>(null)

const visible = computed(() => store.configured !== false)

const statusClass = computed(() => {
  switch (store.status) {
    case 'error':
      return 'text-danger border-danger'
    case 'awaiting_approval':
      return 'text-warning border-warning'
    case 'done':
      return 'text-primary'
    default:
      return 'text-neutral-600'
  }
})

// Errors and refusals persist; a plain answer does not. The bubble sits over the work area, so
// anything that does not need a decision has to get out of the way on its own.
const bubble = ref<string | null>(null)
let bubbleTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => [store.status, store.lastTurn?.at] as const,
  () => {
    if (bubbleTimer) clearTimeout(bubbleTimer)
    if (store.status === 'error') {
      bubble.value = store.error
      return
    }
    if (store.status === 'done' && store.lastTurn) {
      bubble.value = store.lastTurn.answer || null
      if (bubble.value) bubbleTimer = setTimeout(() => { bubble.value = null }, 12000)
    }
  }
)

onMounted(() => {
  void store.checkConfigured()
  // The local-work notice above reads the target's capabilities, which a relay target only
  // answers for once asked.
  void targetStore.refresh()
})

async function toggleInput() {
  inputOpen.value = !inputOpen.value
  if (inputOpen.value) {
    await nextTick()
    inputEl.value?.focus()
  }
}

// The volatile half of the prompt: what the user is looking at right now. It travels in the
// message body rather than the system prompt, which is what keeps the server-side prompt cache
// shared across users instead of split per person.
function currentContext() {
  return {
    route: String(route.name || ''),
    projectId: (route.params.projectId as string) || (route.query.project as string) || undefined,
    issueCode: (route.params.code as string) || undefined,
  }
}

// Local work — files, git, running tests — happens through a CLI runner some machine spawns.
// The desktop shell has one and so does the relay app; the server model has nothing to spawn it
// with, so asking it to try would burn tokens to arrive at "I can't". Caught here instead. The
// question is the target's capability, not the shell (RLY-2-10).
const LOCAL_WORK = /(터미널|테스트 실행|빌드|git|깃|브랜치|커밋|파일 (수정|열)|로컬)/i

async function submit() {
  const q = draft.value.trim()
  if (!q) return
  draft.value = ''

  if (targetStore.supports('session') === 'unsupported' && LOCAL_WORK.test(q)) {
    localOnlyNotice.value = t('agentAsk.desktopOnly')
    return
  }
  localOnlyNotice.value = null
  await store.ask(q, currentContext())
}

async function applyNavigation() {
  const nav = store.consumeNavigation()
  if (!nav) return
  // Was a silent .catch(() => {}) that also merged the whole current params across and used the
  // issue-list query keys for every target — the palette had been fixed for both. Shared now.
  const failure = await applyAgentNavigation(router, nav, {
    orgSlug: route.params.orgSlug,
    currentUserId: authStore.currentUser?.userId,
  })
  if (failure) store.error = failure
}

defineExpose({ focusInput: toggleInput })
</script>
