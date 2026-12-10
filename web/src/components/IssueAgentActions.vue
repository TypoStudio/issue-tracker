<template>
  <!--
    AIW-4-4 — summarize and find-duplicates for one issue.

    Separate from AgentActions.vue, which is `v-if="tauri"` because it drives a local CLI runner.
    These two go through the server, so they work in a plain browser — which is where most people
    read an issue.
  -->
  <div v-if="available" class="inline-flex flex-col gap-2">
    <div class="inline-flex gap-2">
      <button
        type="button"
        class="btn btn-sm btn-ghost"
        :disabled="busy"
        @click="summarize"
      >
        {{ t('agentAsk.summarize') }}
      </button>
      <button
        type="button"
        class="btn btn-sm btn-ghost"
        :disabled="busy"
        @click="findDuplicates"
      >
        {{ t('agentAsk.findDuplicates') }}
      </button>
    </div>

    <LoadingInline v-if="busy" :label="t('agentAsk.working')" />

    <p v-if="error" class="m-0 text-xs text-danger">{{ error }}</p>

    <div
      v-if="summary"
      class="max-w-[32rem] rounded-lg border border-neutral-200 bg-neutral-0 p-3"
    >
      <!-- The model answers in markdown; .markup-body styles what v-html renders. -->
      <div class="markup-body [&>*:last-child]:mb-0" v-html="renderMarkup(summary)"></div>
    </div>

    <!-- Every candidate shows the reasons that produced it. A duplicate warning the reader
         cannot check is one they learn to dismiss. -->
    <ul v-if="candidates.length" class="m-0 max-w-[32rem] list-none p-0">
      <li
        v-for="c in candidates"
        :key="c.code"
        class="border-b border-neutral-100 py-2 last:border-b-0"
      >
        <button type="button" class="text-sm text-primary underline" @click="openIssue(c.code)">
          {{ c.code }}
        </button>
        <span class="ml-1 text-sm text-neutral-800">{{ c.title }}</span>
        <p class="m-0 mt-0.5 text-xs text-neutral-500">{{ (c.reasons || []).join(' · ') }}</p>
      </li>
    </ul>
    <p v-else-if="searchedDuplicates" class="m-0 text-xs text-neutral-500">
      {{ t('agentAsk.noDuplicates') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { post } from '@/api/client'
import { useAgentAskStore } from '@/stores/agentAskStore'
import { renderMarkup } from '@/utils/jiraMarkup'
import LoadingInline from '@/components/LoadingInline.vue'

const props = defineProps<{ issueCode: string }>()

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const store = useAgentAskStore()

const busy = ref(false)
const error = ref<string | null>(null)
const summary = ref<string | null>(null)
const candidates = ref<any[]>([])
const searchedDuplicates = ref(false)

// Hidden whenever a local runner is driving the agent. On the desktop, AgentActions above already
// covers this issue's agent work, so showing these too puts two agent controls in one header — and
// these go through the server provider, which the desktop path deliberately leaves unconfigured,
// so they would fail on click. Requires configured === true rather than !== false so they do not
// flash into view while the check is still in flight.
const available = computed(() => store.configured === true && !store.usingLocalRunner)

onMounted(() => { void store.checkConfigured() })

// These call the intent directly rather than going through /agent/ask. The user pressed a button
// labelled "summarize" — routing that through a model turn so it can decide which tool to call
// would add a round trip and a chance of it choosing differently.
async function runIntent(intent: string, params: Record<string, any>) {
  busy.value = true
  error.value = null
  try {
    const res = await post<any>('/agent/intents', { intent, params })
    return res?.result ?? null
  } catch (e: any) {
    error.value = e?.message || t('agentAsk.failed')
    return null
  } finally {
    busy.value = false
  }
}

async function summarize() {
  candidates.value = []
  searchedDuplicates.value = false
  const data = await runIntent('summarize_issue', { issueCode: props.issueCode })
  if (!data) return

  // summarize_issue returns the raw material, not prose — the model writes the summary. Asking
  // for it here keeps that split intact rather than duplicating a summarizer in the client.
  const turn = await store.ask(
    t('agentAsk.summarizePrompt', { code: props.issueCode }),
    { route: String(route.name || ''), issueCode: props.issueCode }
  )
  summary.value = turn?.answer || null
}

async function findDuplicates() {
  summary.value = null
  const data = await runIntent('find_related_issues', { issueCode: props.issueCode, limit: 5 })
  searchedDuplicates.value = true
  candidates.value = data?.candidates || []
}

function openIssue(code: string) {
  router.push({ name: 'issue-detail', params: { ...route.params, code } }).catch(() => {})
}
</script>
