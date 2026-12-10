<template>
  <!--
    Shows what a run actually did: which tools were called with which arguments, who approved
    what, and what changed. The browser equivalent of AgentLiveDialog, which needs Tauri and a
    local CLI process and therefore cannot serve this.
  -->
  <div class="modal-overlay" :style="{ zIndex }" @click.self="requestClose">
    <div class="bg-neutral-0 rounded-lg shadow-xl w-[36rem] max-w-[92vw] flex flex-col overflow-hidden" role="dialog" aria-modal="true">
      <header class="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
        <div>
          <h2 class="m-0 text-sm font-semibold">{{ t('agentAsk.runTitle') }}</h2>
          <p v-if="store.runStatus" class="m-0 text-xs text-neutral-500">
            {{ store.runStatus }}
            <span v-if="totalTokens"> · {{ t('agentAsk.tokens', { n: totalTokens.toLocaleString() }) }}</span>
          </p>
        </div>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <div class="max-h-[60vh] overflow-y-auto px-4 py-3">
        <LoadingInline v-if="loading" block :label="t('common.loadingDefault')" />

        <!-- Pending changes come first and stay until answered. Everything below is history;
             this is the only part that needs a decision. -->
        <section
          v-else-if="store.runStatus === 'awaiting_approval' && store.runProposals.length"
          class="mb-4 rounded-lg border border-warning bg-warning-light/20 p-3"
        >
          <h3 class="m-0 mb-2 text-xs font-semibold text-neutral-800">
            {{ t('agentAsk.pendingTitle', { n: store.runProposals.length }) }}
          </h3>
          <ul class="m-0 mb-3 list-none p-0">
            <li v-for="(row, i) in proposalRows" :key="i" class="py-1">
              <!-- The subject first: a list of tool names is the same row repeated when a turn
                   drafted eleven creations, and there is nothing there to approve on. -->
              <span class="text-xs font-medium text-neutral-800" :title="row.tool">
                <template v-if="row.code">{{ row.code }} · </template>{{ row.text }}
              </span>
              <span v-if="row.meta.length" class="ml-2 text-xs text-neutral-500">{{ row.meta.join(' · ') }}</span>
              <!-- AIW-2-9: said before the click, not after. Approving in the belief that it can
                   be undone, and then finding the comment still posted, is the interface
                   misleading the user rather than the agent. -->
              <span v-if="row.irreversible" class="ml-2 text-xs text-warning">
                {{ t('agentAsk.irreversible') }}<template v-if="row.undoReason"> · {{ row.undoReason }}</template>
              </span>
              <pre class="mt-1 overflow-x-auto rounded bg-neutral-0 p-2 text-xs text-neutral-700">{{ pretty(row.input) }}</pre>
            </li>
          </ul>
          <div class="flex gap-2">
            <button type="button" class="btn btn-sm btn-primary" :disabled="acting" @click="approve">
              {{ t('agentAsk.approve') }}
            </button>
            <button type="button" class="btn btn-sm btn-ghost" :disabled="acting" @click="reject">
              {{ t('agentAsk.reject') }}
            </button>
          </div>
        </section>

        <p v-else-if="!store.runEvents.length" class="text-sm text-neutral-500">
          {{ t('agentAsk.runEmpty') }}
        </p>

        <ol v-else class="m-0 list-none p-0">
          <li
            v-for="ev in store.runEvents"
            :key="ev.seq"
            class="border-b border-neutral-100 py-2 last:border-b-0"
          >
            <div class="flex items-baseline gap-2">
              <span class="text-xs font-medium" :class="labelClass(ev.type)">{{ label(ev.type) }}</span>
              <span class="text-xs text-neutral-400">{{ formatTime(ev.createdAt) }}</span>
            </div>

            <!-- Arguments verbatim. A summary here would be the agent describing itself, which is
                 exactly what the user is trying to check. -->
            <div v-if="ev.type === 'tool_call'" class="mt-1">
              <code class="text-xs text-neutral-800">{{ ev.name }}</code>
              <pre class="mt-1 overflow-x-auto rounded bg-neutral-50 p-2 text-xs text-neutral-600">{{ pretty(ev.input) }}</pre>
            </div>

            <p v-else-if="ev.type === 'status'" class="m-0 mt-1 text-xs text-neutral-600">
              {{ ev.from }} → {{ ev.to }}<span v-if="ev.reason"> · {{ ev.reason }}</span>
            </p>

            <p v-else-if="ev.type === 'approval'" class="m-0 mt-1 text-xs text-neutral-600">
              {{ ev.decision }} · {{ ev.source }}<span v-if="ev.target"> · {{ ev.target }}</span>
            </p>

            <div v-else-if="ev.type === 'result'" class="mt-1">
              <p v-if="ev.summary" class="m-0 whitespace-pre-wrap text-xs text-neutral-700">{{ ev.summary }}</p>
              <p v-if="ev.reversible === false" class="m-0 mt-1 text-xs text-warning">
                {{ t('agentAsk.irreversible') }}
              </p>
            </div>

            <p v-else-if="ev.type === 'error'" class="m-0 mt-1 text-xs text-danger">
              {{ ev.message }}
            </p>
          </li>
        </ol>

        <!-- Per-event reversibility, not a single verdict for the whole run. A user who approves
             a change believing they can undo it, then finds the comment still posted, was misled
             by the interface rather than by the agent. -->
        <section v-if="changes.length" class="mt-4 border-t border-neutral-200 pt-3">
          <h3 class="m-0 mb-2 text-xs font-semibold text-neutral-700">{{ t('agentAsk.result') }}</h3>
          <ul class="m-0 list-none p-0">
            <li v-for="c in changes" :key="c.eventId" class="py-1 text-xs">
              <span class="text-neutral-700">{{ c.eventType }}</span>
              <span v-if="c.issueId" class="text-neutral-400"> · {{ c.issueId }}</span>
              <span v-if="!c.reversible" class="ml-1 text-warning">{{ c.irreversibleReason }}</span>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentAskStore } from '@/stores/agentAskStore'
import LoadingInline from '@/components/LoadingInline.vue'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { describeProposal } from '@/utils/agentProposal'

const props = defineProps<{ runId: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const { t } = useI18n()
// Joining the modal stack is what makes ESC close this — and what makes the palette underneath
// yield its window-level keys while this is the dialog on top.
const { requestClose, zIndex } = useModalDismiss({ onClose: () => emit('close') })
const store = useAgentAskStore()
const loading = ref(false)
const acting = ref(false)
const changes = ref<any[]>([])

const totalTokens = computed(() => {
  const u = store.runTokenUsage
  if (!u) return 0
  return (u.inputTokens || 0) + (u.outputTokens || 0) + (u.cacheReadTokens || 0) + (u.cacheWriteTokens || 0)
})

async function load() {
  loading.value = true
  try {
    const data = await store.loadRun(props.runId)
    changes.value = data?.changes?.events || []
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.runId, load)

async function approve() {
  acting.value = true
  try {
    await store.approveRun(props.runId)
    changes.value = (await store.loadRun(props.runId))?.changes?.events || []
  } finally {
    acting.value = false
  }
}

async function reject() {
  acting.value = true
  try {
    await store.rejectRun(props.runId)
  } finally {
    acting.value = false
  }
}

function label(type: string) {
  switch (type) {
    case 'tool_call': return t('agentAsk.toolCall')
    case 'approval': return t('agentAsk.approval')
    case 'result': return t('agentAsk.result')
    case 'error': return t('agentAsk.error')
    default: return t('agentAsk.statusChange')
  }
}

function labelClass(type: string) {
  if (type === 'error') return 'text-danger'
  if (type === 'approval') return 'text-warning'
  if (type === 'result') return 'text-primary'
  return 'text-neutral-600'
}

// The preview the server stored carries the executor's own verdict when it has one; otherwise the
// tool table answers. Both come from the same classification the run record uses, so the warning
// shown here and the record written afterwards cannot disagree.
function undoable(pr: any): boolean | null {
  const v = pr?.preview?.reversible
  return typeof v === 'boolean' ? v : store.toolReversible(pr?.tool)
}

function undoReason(pr: any): string | null {
  return pr?.preview?.irreversibleReason || store.toolIrreversibleReason(pr?.tool) || null
}

// One readable line per pending change, with the raw input still below it for the cases where the
// exact arguments are the question.
const proposalRows = computed(() =>
  store.runProposals.map((pr) => ({
    ...describeProposal(pr, t),
    tool: pr.tool,
    input: pr.input,
    irreversible: undoable(pr) === false,
    undoReason: undoReason(pr),
  })),
)

function pretty(v: unknown) {
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

function formatTime(iso: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString()
}
</script>
