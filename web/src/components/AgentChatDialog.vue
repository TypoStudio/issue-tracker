<template>
  <!-- `onBackdrop`, not a bare close: a resize drag that ends over the backdrop is not a
       click on the backdrop (RLY-5-58). The pointer left the dialog because the corner it
       was holding could not keep up, and closing on that threw the conversation away. -->
  <div
    v-if="job"
    class="modal-overlay ac-bg"
    :class="overlayClass"
    :style="{ zIndex: overlayZ }"
    @click.self="onBackdrop"
    @pointerdown="raiseOnPress(modalStackId, $event)"
  >
    <div class="ac-modal it-shell" :class="boxClass" ref="modalEl" @click="onIssueLinkClick">
      <header class="dp-header" v-drag-handle="dragEnabled">
        <div class="dp-header-left">
          <button type="button" class="ac-code" :title="t('agent.dialog.openIssue')" @click="openIssue">
            {{ job.issueCode }}
          </button>
          <span class="ac-mode">{{ job.mode === 'design' ? t('agent.mode.design') : t('agent.mode.execute') }}</span>
          <span class="ac-meta">{{ runnerName }} · {{ job.model }}</span>
          <!-- Which computer ran it, and whether that computer is still answering (design §2). -->
          <!-- RLY-5-6: 30 s 진단 refresh, only while this dialog is mounted. -->
          <AgentTargetStatusChip allow-reconnect live />
          <span v-if="currentJob.sessionId" class="ac-session" :title="t('agent.chat.sessionTitle')">
            ⟳ {{ t('agent.chat.sessionLabel', { id: currentJob.sessionId.slice(0, 8) }) }}
          </span>
          <span v-if="currentJob.pid" class="ac-pid" :title="t('agent.chat.pidTitle')">
            {{ t('agent.chat.pidBadge', { pid: currentJob.pid }) }}
          </span>
          <span v-if="currentJob.detached" class="ac-detached" :title="t('agent.chat.detachedTitle')">
            ⏳ {{ t('agent.chat.detachedBadge') }}
          </span>
          <span class="ac-tokens" :class="tokenLevel" :title="t('agent.chat.tokensTitle', { n: tokenEstimate.toLocaleString() })">
            {{ t('agent.chat.tokensShort', { n: tokenEstimate.toLocaleString() }) }}
          </span>
        </div>
        <div class="dp-header-actions">
          <button
            v-if="currentJob.stdoutLog || currentJob.stderrLog"
            class="header-btn ac-head-btn"
            :class="{ 'is-on': showLog }"
            @click="toggleLog"
          >
            {{ showLog ? t('agent.chat.hideLog') : t('agent.chat.showLog') }}
          </button>
          <button
            class="header-btn ac-head-btn header-btn-danger"
            :class="{ 'ac-confirming': confirmingDelete }"
            :title="t('agent.chat.deleteTitle')"
            @click="deleteJobHistory"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('trash')"></svg>
            {{ confirmingDelete ? t('agent.chat.deleteConfirming') : t('agent.chat.delete') }}
          </button>
          <button
            type="button"
            class="header-btn ac-head-btn"
            :title="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
            :aria-label="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
            @click="toggleExpand"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(expanded ? 'minimize' : 'maximize')"></svg>
          </button>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="$emit('close')">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
      </header>

      <section v-if="showLog" class="ac-log">
        <div class="ac-log-bar">
          <div class="ac-log-tabs">
            <button
              class="ac-log-tab"
              :class="{ active: logStream === 'stdout' }"
              @click="selectLogStream('stdout')"
            >{{ t('agent.chat.logStdout') }}</button>
            <button
              class="ac-log-tab"
              :class="{ active: logStream === 'stderr' }"
              @click="selectLogStream('stderr')"
            >{{ t('agent.chat.logStderr') }}</button>
          </div>
          <button class="ac-log-refresh" :disabled="logLoading" @click="refreshLog">
            {{ logLoading ? t('agent.chat.logRefreshing') : t('agent.chat.logRefresh') }}
          </button>
        </div>
        <div v-if="logPath" class="ac-log-path" :title="logPath">{{ t('agent.chat.logPath', { path: logPath }) }}</div>
        <pre class="ac-log-body">{{ logContent || (logLoading ? '…' : t('agent.chat.logEmpty')) }}</pre>
        <div v-if="logError" class="ac-log-err">{{ t('agent.chat.logReadFailed', { error: logError }) }}</div>
      </section>

      <div ref="scrollEl" class="ac-body">
        <div v-if="!messages.length" class="ac-empty muted">{{ t('agent.chat.empty') }}</div>
        <div
          v-for="(rm, idx) in renderedMessages"
          :key="idx"
          class="ac-msg"
          :class="'role-' + rm.role"
        >
          <div class="ac-msg-role">{{ roleLabel(rm.role) }}</div>
          <div class="ac-msg-body">
            <template v-if="rm.subissues">
              <div v-if="rm.preHtml" class="ac-rendered" v-html="rm.preHtml"></div>
              <ol class="ac-subissue-list">
                <li v-for="(s, i) in rm.subissues" :key="i" class="ac-subissue">
                  <span class="ac-subissue-num">{{ i + 1 }}</span>
                  <div class="ac-subissue-main">
                    <div class="ac-subissue-head">
                      <span class="ac-subissue-title">{{ s.title }}</span>
                      <span v-if="s.type" class="ac-subissue-type">{{ s.type }}</span>
                    </div>
                    <div v-if="s.description" class="ac-subissue-desc ac-rendered" v-html="renderHTML(s.description)"></div>
                  </div>
                </li>
              </ol>
              <div v-if="rm.postHtml" class="ac-rendered" v-html="rm.postHtml"></div>
            </template>
            <div v-else class="ac-rendered" v-html="rm.html"></div>
          </div>
        </div>
        <div v-if="latestRunning" class="ac-msg role-assistant pending">
          <div class="ac-msg-role">{{ t('agent.role.assistant') }}</div>
          <div class="ac-pulse"></div>
          <pre v-if="liveTail" ref="liveEl" class="ac-live">{{ liveTail }}</pre>
        </div>
        <div v-if="latestError" class="ac-msg role-error">
          <div class="ac-msg-role">{{ t('agent.role.error') }}</div>
          <pre class="ac-msg-body">{{ latestError }}</pre>
        </div>
      </div>

      <footer class="ac-foot">
        <div v-if="parsedSubissues.length && job.mode === 'design'" class="ac-apply">
          <span class="ac-apply-info">{{ t('agent.chat.subissuesDetected', { n: parsedSubissues.length }) }}</span>
          <button class="btn btn-primary ac-btn-primary" :disabled="applying || isCurrentTurnApplied" @click="applyToIssue()">
            {{ applying ? t('agent.chat.applying') : isCurrentTurnApplied ? t('agent.chat.applied') : t('agent.chat.applyBtn') }}
          </button>
        </div>
        <div v-if="applyMsg" class="ac-apply-msg" :class="applyMsgKind">{{ applyMsg }}</div>

        <!-- §2, last row: the record and the half-written follow-up stay; sending does not. -->
        <div v-if="targetStore.offline" class="ac-offline">
          <span class="ac-offline-badge">{{ t(`agent.target.status.${targetStore.status}`) }}</span>
          <span class="ac-offline-msg">{{ t('agent.relay.offline') }}</span>
          <button
            type="button"
            class="btn ac-offline-retry btn-primary"
            :disabled="reconnecting"
            @click="onReconnect"
          >
            {{ t('agent.relay.reconnect') }}
          </button>
        </div>
        <!-- A follow-up is a new dispatch, so a target with no job runner has nothing to send to.
             Said out loud rather than left as a button that does nothing (design §3). -->
        <div v-else-if="jobsNote" class="ac-gate-note">{{ jobsNote }}</div>

        <div class="ac-input-row">
          <textarea
            ref="inputEl"
            class="ac-input"
            v-model="draft"
            rows="2"
            :placeholder="placeholder"
            :disabled="sending || latestRunning"
            @keydown.enter.exact.prevent="onSend"
            @keydown.enter.shift.exact="() => {}"
          ></textarea>
          <button
            class="btn btn-primary ac-btn-primary"
            :disabled="!canSend"
            @click="onSend"
          >
            {{ sending ? t('agent.chat.sending') : t('agent.chat.send') }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialogWindow } from '@/composables/useDialogWindow'
import { marked } from 'marked'
import { sanitizeHtml, linkBareIssueCodes } from '@/utils/jiraMarkup'
import { addCodeCopyButtons, onCodeCopyClick } from '@/utils/codeCopy'
import { raiseOnPress } from '@/utils/modalStack'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()

const modalEl = ref<HTMLElement | null>(null)
/** Shared with AgentLiveDialog so both agent dialogs open at the size last chosen. */
const EXPAND_KEY = 'agent-dialog-expanded'
// A floating window like the issue popup — stack, window bar, expand, resize grip (IST-119).
const { modalStackId, overlayZ, isTop, raise, expanded, toggleExpand, overlayClass, boxClass, dragEnabled, onBackdrop } = useDialogWindow({
  el: modalEl,
  prefix: 'chat',
  kind: 'chat',
  label: () => currentJob.value.issueCode || '',
  close: () => emit('close'),
  placementKey: 'it-agent-chat-dialog-box',
  expandKey: EXPAND_KEY,
})
import { useAgentJobsStore, type Job, type ChatMessage, type JobLogStream } from '@/stores/agentJobsStore'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import AgentTargetStatusChip from '@/components/AgentTargetStatusChip.vue'
import {
  listRunners,
  listProjectMappings,
  mappingTarget,
  type Runner,
  type ProjectMapping,
} from '@/utils/localAgent'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useRoute, useRouter } from 'vue-router'
import type { Issue } from '@/types/issue'

// marked: GFM enabled, line break = <br>, smartypants OFF
marked.use({ gfm: true, breaks: true })

function tryParseJson(text: string): unknown | null {
  const t = text.trim()
  if (!t) return null
  if (!t.startsWith('{') && !t.startsWith('[')) return null
  try {
    return JSON.parse(t)
  } catch (_) {
    return null
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderHTML(content: string): string {
  try {
    // The model's output is markdown, and marked passes embedded HTML straight through — so it is
    // untrusted markup by the time it reaches v-html. Same sanitizer the issue bodies use.
    const html = sanitizeHtml(marked.parse(content, { async: false }) as string)
    // After sanitizing, so the link's data attribute is ours and not the model's.
    return addCodeCopyButtons(
      linkBareIssueCodes(html, issueStore.projects.map((p) => p.prefix)),
      t('agent.dialog.copyCode'),
    )
  } catch (_) {
    return `<pre class="ac-codeblock">${escapeHtml(content)}</pre>`
  }
}

/** Number of trailing lines kept in the in-chat live output block. */
const LIVE_TAIL_LINES = 40


interface ParsedSubissue {
  title: string
  description?: string
  type?: string
}

interface RenderedMsg {
  role: ChatMessage['role']
  /** list of sub-issues extracted from the design response. rendered as structured cards if present. */
  subissues: ParsedSubissue[] | null
  /** rendered HTML of the text before the JSON code block */
  preHtml: string
  /** rendered HTML of the text after the JSON code block */
  postHtml: string
  /** fallback when no subissues are present */
  html: string
}

function parseAssistantMessage(content: string): RenderedMsg['subissues'] extends infer S ? {
  subissues: ParsedSubissue[] | null
  preHtml: string
  postHtml: string
  html: string
} : never {
  // pattern 1: ```json { "subissues": [...] } ``` code block
  const fence = content.match(/^([\s\S]*?)```(?:json)?\s*([\s\S]*?)```([\s\S]*)$/)
  if (fence) {
    const before = fence[1] ?? ''
    const body = fence[2] ?? ''
    const after = fence[3] ?? ''
    try {
      const obj = JSON.parse(body)
      if (Array.isArray(obj?.subissues)) {
        return {
          subissues: obj.subissues,
          preHtml: before.trim() ? renderHTML(before) : '',
          postHtml: after.trim() ? renderHTML(after) : '',
          html: '',
        }
      }
    } catch (_) { /* fallthrough */ }
  }
  // pattern 2: entire content is raw JSON
  const trimmed = content.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const obj = JSON.parse(trimmed)
      if (Array.isArray((obj as any)?.subissues)) {
        return {
          subissues: (obj as any).subissues,
          preHtml: '',
          postHtml: '',
          html: '',
        }
      }
      // no subissues but valid JSON — wrap in a code block for readability
      const pretty = JSON.stringify(obj, null, 2)
      return {
        subissues: null,
        preHtml: '',
        postHtml: '',
        html: `<pre class="ac-codeblock"><code class="lang-json">${escapeHtml(pretty)}</code></pre>`,
      }
    } catch (_) { /* fallthrough */ }
  }
  // pattern 3: plain markdown
  return { subissues: null, preHtml: '', postHtml: '', html: renderHTML(content) }
}

const props = defineProps<{ job: Job }>()
const emit = defineEmits<{ close: [] }>()

const jobsStore = useAgentJobsStore()
const issueStore = useIssueStore()
const issueViewStore = useIssueViewStore()
const router = useRouter()
const route = useRoute()

const draft = ref('')
const sending = ref(false)
const applying = ref(false)
const applyMsg = ref('')
const applyMsgKind = ref<'ok' | 'err' | ''>('')
const scrollEl = ref<HTMLDivElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)

// In page mode the dialog gets out of the way and navigates; in modal mode it stays put
// and the issue opens on top of it via the app-level host.
function openIssue() {
  return openIssueCode(currentJob.value.issueCode)
}

async function openIssueCode(code: string | undefined) {
  if (!code) return
  if (issueViewStore.mode === 'page') {
    emit('close')
    router.push({
      name: 'issue-detail',
      params: { orgSlug: route.params.orgSlug, code },
    })
    return
  }
  try {
    const cached = issueStore.issues.find((i: Issue) => i.code === code)
    await issueViewStore.openIssueByCode(code, cached)
  } catch (e) {
    applyMsg.value = t('agent.dialog.openIssueFailed', { error: String(e) })
    applyMsgKind.value = 'err'
  }
}

/** Issue codes linked in the messages open like the header code. Modified clicks keep the browser's own handling. */
function onIssueLinkClick(e: MouseEvent) {
  if (onCodeCopyClick(e, t('agent.dialog.codeCopied'))) return
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-issue-code]')
  if (!link) return
  e.preventDefault()
  openIssueCode(link.dataset.issueCode)
}

const targetStore = useAgentTargetStore()
const currentJob = ref<Job>(props.job)
const allRunners = ref<Runner[]>([])
const mappings = ref<ProjectMapping[]>([])
const reconnecting = ref(false)

/** §2: re-ask the target. Never a silent switch to a different one. */
async function onReconnect() {
  reconnecting.value = true
  try {
    await targetStore.refresh()
  } finally {
    reconnecting.value = false
  }
}

// track the id of the currently displayed job — updated on each new dispatch
watch(
  () => jobsStore.list,
  (jobs) => {
    const j = jobs.find((x) => x.id === currentJob.value.id)
    if (j) currentJob.value = j
  },
  { deep: true },
)

const messages = computed<ChatMessage[]>(() => currentJob.value.messages || [])

const renderedMessages = computed<RenderedMsg[]>(() =>
  messages.value.map((m) => ({
    role: m.role,
    ...parseAssistantMessage(m.content),
  })),
)

const tokenEstimate = computed(() => {
  const totalChars = messages.value.reduce((acc, m) => acc + (m.content?.length || 0), 0)
  return Math.round(totalChars / 4)
})
const tokenLevel = computed<'low' | 'warn' | 'high'>(() => {
  const t = tokenEstimate.value
  if (t >= 32000) return 'high'
  if (t >= 16000) return 'warn'
  return 'low'
})

const confirmingDelete = ref(false)
let confirmDeleteTimer: number | undefined

async function deleteJobHistory() {
  if (!confirmingDelete.value) {
    // first click — enter confirm mode, auto-cancel after 3 seconds
    confirmingDelete.value = true
    if (confirmDeleteTimer) window.clearTimeout(confirmDeleteTimer)
    confirmDeleteTimer = window.setTimeout(() => {
      confirmingDelete.value = false
    }, 3000)
    return
  }
  // second click — execute
  if (confirmDeleteTimer) window.clearTimeout(confirmDeleteTimer)
  confirmingDelete.value = false
  const id = currentJob.value.id
  await jobsStore.dismiss(id)
  emit('close')
}

const latestRunning = computed(() =>
  currentJob.value.status === 'queued' || currentJob.value.status === 'running',
)

// ---------- live output (stdout streamed while the job runs) ----------
const liveEl = ref<HTMLPreElement | null>(null)
/** Tail of the live stdout. Capped for display — the full text stays in the log panel. */
const liveTail = computed(() => {
  if (!latestRunning.value) return ''
  const raw = jobsStore.streamOf(currentJob.value.id)
  if (!raw) return ''
  const lines = raw.split('\n').filter((l) => l.trim())
  return lines.slice(-LIVE_TAIL_LINES).join('\n')
})

// keep the live block pinned to the newest output
watch(liveTail, () => {
  nextTick(() => {
    const el = liveEl.value
    if (el) el.scrollTop = el.scrollHeight
    scrollBottom()
  })
})
const latestError = computed(() =>
  currentJob.value.status === 'failed' ? currentJob.value.error : '',
)

const runnerName = computed(() => {
  const r = allRunners.value.find((x) => x.id === currentJob.value.runnerId)
  return r?.name || currentJob.value.runnerId.slice(0, 8)
})

const projectPrefix = computed(() => currentJob.value.issueCode.split('-')[0] ?? '')
const mapping = computed<ProjectMapping | undefined>(() =>
  mappings.value.find((m) => m.prefix === projectPrefix.value),
)
/**
 * Whether a checkout has to be named at all.
 *
 * The desktop shell dispatches into an absolute path, so without a mapping there is nowhere to
 * run and the send is refused. The relay app addresses a workspace it holds itself and falls back
 * to its own directory, so requiring a mapping there disabled the composer forever — the target
 * has no `projects` command to produce one with.
 */
const needsMapping = computed(() => targetStore.supports('projects') === 'direct')
const jobSupport = computed(() => targetStore.supports('jobs'))
/** Why a follow-up cannot be sent, when the reason is the target rather than the job. */
const jobsNote = computed(() => {
  if (jobSupport.value === 'native') return t('agent.target.needsTargetComputer')
  if (jobSupport.value === 'unsupported') return t('agent.target.unsupported')
  return ''
})
const canSend = computed(
  () =>
    !!draft.value.trim() &&
    !sending.value &&
    !latestRunning.value &&
    !targetStore.offline &&
    jobSupport.value === 'direct' &&
    (!needsMapping.value || !!mapping.value),
)

const placeholder = computed(() =>
  currentJob.value.mode === 'design'
    ? t('agent.chat.designPlaceholder')
    : t('agent.chat.executePlaceholder'),
)

function roleLabel(role: ChatMessage['role']): string {
  return t(`agent.role.${role}`)
}

// ---------- log panel (CLI transport stdout/stderr preview) ----------
const showLog = ref(false)
const logStream = ref<JobLogStream>('stdout')
const logContent = ref('')
const logLoading = ref(false)
const logError = ref('')

const logPath = computed(() => {
  return logStream.value === 'stdout'
    ? (currentJob.value.stdoutLog || '')
    : (currentJob.value.stderrLog || '')
})

async function refreshLog() {
  if (!currentJob.value.id) return
  logLoading.value = true
  logError.value = ''
  try {
    // limit to 256KB tail — prevents UI freeze on very long output.
    const text = await jobsStore.readLog(currentJob.value.id, logStream.value, 262144)
    logContent.value = text
  } catch (e) {
    logError.value = String((e as any)?.message || e)
  } finally {
    logLoading.value = false
  }
}

function selectLogStream(s: JobLogStream) {
  if (logStream.value === s) return
  logStream.value = s
  void refreshLog()
}

async function toggleLog() {
  showLog.value = !showLog.value
  if (showLog.value) await refreshLog()
}

// auto-refresh the displayed log whenever job ID, status, or detached flag changes.
watch(
  () => [currentJob.value.id, currentJob.value.status, currentJob.value.detached] as const,
  () => { if (showLog.value) void refreshLog() },
)

async function onSend(e?: KeyboardEvent | MouseEvent) {
  // The same IME rule as the live dialog (RLY-5-67): the Enter that accepts a 한글 composition is
  // not the Enter that sends. Here `sending` would have swallowed the duplicate, but the first of
  // the two presses is the one that should do nothing — otherwise a half-typed word is sent.
  if (e && 'isComposing' in e && e.isComposing) return
  const text = draft.value.trim()
  if (!canSend.value) return
  sending.value = true
  try {
    const newJob = await jobsStore.dispatch({
      issueCode: currentJob.value.issueCode,
      mode: currentJob.value.mode,
      runnerId: currentJob.value.runnerId,
      model: currentJob.value.model,
      prompt: text,
      // Absent on a target that maps no folders — it runs the job in the workspace it already
      // holds for the conversation.
      cwd: mappingTarget(mapping.value) || undefined,
      // In native session mode the sidecar ignores the transcript so an empty array is fine,
      // but OpenAI-compatible/Anthropic use messages as-is — pass the accumulated history for both cases safely.
      messages: currentJob.value.messages || [],
      previousSessionId: currentJob.value.sessionId,
    })
    currentJob.value = newJob
    // The follow-up is the same conversation: this window is handed the new job, so opening it
    // from elsewhere brings this window forward instead of a second one (IST-57).
    jobsStore.openChat(newJob.id, { replace: props.job.id })
    draft.value = ''
    scrollBottom()
  } catch (e) {
    applyMsg.value = t('agent.chat.sendFailed', { error: agentErrorMessage(e) })
    applyMsgKind.value = 'err'
  } finally {
    sending.value = false
  }
}

function scrollBottom() {
  nextTick(() => {
    const el = scrollEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

watch(messages, scrollBottom, { flush: 'post' })

// extract JSON code block from the latest assistant message → subissues array
const parsedSubissues = computed<ParsedSubissue[]>(() => {
  const lastAssistant = [...messages.value].reverse().find((m) => m.role === 'assistant')
  if (!lastAssistant) return []
  return extractSubissues(lastAssistant.content)
})

// prevent duplicate application within the same turn (= same last assistant response).
// key: jobId + assistant response count — a new key is generated each time a new response is added.
const appliedTurnKeys = ref<Set<string>>(new Set())
const currentTurnKey = computed(() => {
  const id = currentJob.value.id
  if (!id) return ''
  const assistantCount = messages.value.filter((m) => m.role === 'assistant').length
  return `${id}:${assistantCount}`
})
const isCurrentTurnApplied = computed(
  () => !!currentTurnKey.value && appliedTurnKeys.value.has(currentTurnKey.value),
)

function extractSubissues(text: string): ParsedSubissue[] {
  // same logic as parseAssistantMessage — extract data for the apply button
  const fence = text.match(/^([\s\S]*?)```(?:json)?\s*([\s\S]*?)```([\s\S]*)$/)
  if (fence && fence[2]) {
    try {
      const obj = JSON.parse(fence[2])
      if (Array.isArray(obj?.subissues)) return obj.subissues
    } catch (_) { /* fallthrough */ }
  }
  try {
    const obj = JSON.parse(text)
    if (Array.isArray(obj?.subissues)) return obj.subissues
  } catch (_) { /* ignore */ }
  return []
}

function buildAddIssuePayload(parentIssue: Issue, s: ParsedSubissue): any {
  return {
    projectId: parentIssue.projectId,
    parentId: parentIssue.id,
    title: s.title || t('common.untitled'),
    description: s.description || '',
    type: s.type || 'task',
    status: 'todo',
    priority: 'medium',
    category: 'task',
    assigneeId: '',
    assigneeIds: [],
    watcherIds: [],
    reporterId: '',
    startDate: '',
    endDate: '',
    progress: 0,
    estimatePoints: 0,
    tags: [],
    releaseId: '',
  }
}

async function applyToIssue(opts: { silent?: boolean } = {}) {
  void opts
  // prevent duplicate application in the same turn — silently skip if already applied.
  if (isCurrentTurnApplied.value) {
    applyMsg.value = t('agent.chat.alreadyApplied')
    applyMsgKind.value = 'err'
    return { ok: 0, fail: 0 }
  }
  const items = parsedSubissues.value
  if (!items.length) {
    applyMsg.value = t('agent.chat.noSubissues')
    applyMsgKind.value = 'err'
    return { ok: 0, fail: 0 }
  }
  const parentIssue = issueStore.issues.find((x: Issue) => x.code === currentJob.value.issueCode)
  if (!parentIssue) {
    applyMsg.value = t('agent.chat.parentNotFound', { code: currentJob.value.issueCode })
    applyMsgKind.value = 'err'
    return { ok: 0, fail: items.length }
  }
  // confirm() not used (does not work in Tauri webview). button click is already an explicit intent.
  applying.value = true
  applyMsg.value = ''
  const turnKey = currentTurnKey.value
  let ok = 0
  let fail = 0
  const errors: string[] = []
  for (const s of items) {
    try {
      await issueStore.addIssue(buildAddIssuePayload(parentIssue, s))
      ok++
    } catch (e) {
      fail++
      errors.push(String((e as any)?.message || e))
      console.error('applyToIssue addIssue 실패', e, s)
    }
  }
  applying.value = false
  if (ok > 0 && turnKey) {
    appliedTurnKeys.value = new Set([...appliedTurnKeys.value, turnKey])
  }
  applyMsg.value =
    fail > 0
      ? t('agent.chat.applyPartial', { ok, fail, error: errors[0] || '' })
      : t('agent.chat.applyDone', { ok })
  applyMsgKind.value = fail > 0 ? 'err' : 'ok'
  return { ok, fail }
}

// automatically apply the first design response to the issue when it arrives.
// (responses after a follow-up from the user, e.g. "revise it", are not auto-applied — prevents duplicates)
const autoAppliedJobs = ref<Set<string>>(new Set())

watch(
  () => [currentJob.value.id, currentJob.value.status, currentJob.value.messages?.length] as const,
  async ([jobId, status, msgCount]) => {
    if (!jobId || status !== 'succeeded') return
    if (currentJob.value.mode !== 'design') return
    if (autoAppliedJobs.value.has(jobId)) return
    // auto-apply only on the first turn — when messages has exactly 2 entries [user, assistant]
    if ((msgCount ?? 0) !== 2) return
    if (!parsedSubissues.value.length) return
    autoAppliedJobs.value.add(jobId)
    const res = await applyToIssue({ silent: true })
    if (res.ok > 0) {
      applyMsg.value = res.fail > 0
        ? t('agent.chat.autoApplyPartial', { ok: res.ok, fail: res.fail })
        : t('agent.chat.autoApplyDone', { ok: res.ok })
      applyMsgKind.value = res.fail > 0 ? 'err' : 'ok'
    }
  },
  { immediate: false },
)

// Asked forward from elsewhere — a session opened from the issue list, say, while this dialog
// sits under the issue modal.
watch(() => issueViewStore.frontSeq, () => {
  if (issueViewStore.frontLayer === 'agent' && issueViewStore.frontKey === `job:${props.job.id}`) {
    raise()
  }
})
const onKeydown = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return
  if (!isTop()) return
  e.stopPropagation()
  emit('close')
}
onMounted(async () => {
  // The app may have been restarted since this page loaded, which leaves the target offline and
  // this screen inert with no way back short of a reload (RLY-5-57).
  await targetStore.recoverIfOffline()
  window.addEventListener('keydown', onKeydown)
  try {
    allRunners.value = await listRunners()
    // `listProjectMappings` throws on a target that has no such command, which would take the
    // runner names down with it.
    if (needsMapping.value) mappings.value = await listProjectMappings()
  } catch (_) { /* ignore */ }
  scrollBottom()
  inputEl.value?.focus()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<style lang="scss" scoped>
.ac-modal {
  width: 720px; max-width: 92vw;
  height: 80vh;
  /* Frame, resize grip and expanded size are the shared `.win-box` (main.scss). */
}
.ac-code {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-900);
  padding: 1px 4px;
  margin-left: -4px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  cursor: pointer;
  &:hover { background: var(--primary-50); color: var(--primary-700); text-decoration: underline; }
}
.ac-mode {
  font-size: var(--text-xs);
  font-weight: 500;
  background: var(--primary-50);
  color: var(--primary-700);
  padding: 2px 8px;
  border-radius: var(--radius-full);
}
.ac-meta { font-size: var(--text-xs); color: var(--neutral-500); }
.ac-session {
  font-size: var(--text-xs);
  font-weight: 500;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--success-light);
  color: var(--success-dark);
}
.ac-tokens {
  font-size: var(--text-xs);
  font-weight: 500;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  &.low { background: var(--neutral-100); color: var(--neutral-600); }
  &.warn { background: var(--warning-light); color: var(--warning-dark); }
  &.high { background: var(--danger-light); color: var(--danger-dark); }
}
.ac-pid {
  font-size: var(--text-xs);
  font-weight: 500;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-700);
}
.ac-detached {
  font-size: var(--text-xs);
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--warning-light);
  color: var(--warning-dark);
}
/* Only what the shared `header-btn` has no equivalent for: the disabled tone, and the
   two-step delete confirmation below. Size, border and states come from the shared class. */
.ac-head-btn {
  &:disabled { opacity: 0.4; cursor: default; }
}
.ac-head-btn.ac-confirming-soft {
  background: var(--warning-light);
  color: var(--warning-dark);
  border-color: transparent;
}
/* Armed state of the two-step delete. The resting danger tone is the shared
   `header-btn-danger`; this is only the "click again to confirm" step, which has no shared
   equivalent. `#fff` rather than a token: it reads on the danger fill in both colour modes. */
.ac-head-btn.ac-confirming {
  background: var(--danger-base);
  color: #fff;
  border-color: var(--danger-base);
  animation: ac-confirm-pulse 1s ease-in-out infinite;
}
@keyframes ac-confirm-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(229, 53, 53, 0.5); }
  50% { box-shadow: 0 0 0 6px transparent; }
}

.ac-log {
  border-bottom: 1px solid var(--neutral-200);
  background: var(--neutral-25);
  padding: var(--space-2) var(--space-3);
  display: flex; flex-direction: column; gap: 4px;
  max-height: 35vh;
}
.ac-log-bar {
  display: flex; align-items: center; gap: var(--space-2);
}
.ac-log-tabs { display: inline-flex; gap: 2px; }
.ac-log-tab {
  font: inherit; font-size: var(--text-xs);
  padding: 2px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--neutral-600);
  cursor: pointer;
  &:hover { background: var(--neutral-100); }
  &.active {
    background: var(--neutral-100);
    border-color: var(--neutral-300);
    color: var(--neutral-900);
    font-weight: 600;
  }
}
.ac-log-refresh {
  margin-left: auto;
  font: inherit; font-size: var(--text-xs);
  padding: 2px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--neutral-200);
  background: transparent;
  color: var(--neutral-700);
  cursor: pointer;
  &:hover:not(:disabled) { background: var(--neutral-100); }
  &:disabled { opacity: 0.4; cursor: default; }
}
.ac-log-path {
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ac-log-body {
  margin: 0;
  padding: var(--space-2);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xs);
  color: var(--neutral-800);
  white-space: pre-wrap;
  word-break: break-all;
  overflow: auto;
  flex: 1; min-height: 0;
}
.ac-log-err {
  color: var(--danger-dark);
  font-size: var(--text-xs);
}

.ac-body {
  flex: 1; min-height: 0;
  overflow-y: auto;
  padding: var(--space-4);
  display: flex; flex-direction: column; gap: var(--space-3);
  background: var(--neutral-25);
}
.ac-empty { padding: var(--space-4); text-align: center; }
.ac-msg {
  display: flex; flex-direction: column; gap: 4px;
  max-width: 85%;
  &.role-user { align-self: flex-end; }
  &.role-assistant { align-self: flex-start; }
  &.role-system { align-self: center; max-width: 90%; }
  &.role-error { align-self: flex-start; }
}
.ac-msg-role {
  font-size: var(--text-xxs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--neutral-500);
  padding: 0 var(--space-2);
}
.ac-msg-body {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.55;
  word-break: break-word;
  border: 1px solid var(--neutral-100);
}
/* rendered markdown HTML styles */
.ac-rendered {
  :deep(p) { margin: 0 0 var(--space-2); &:last-child { margin-bottom: 0; } }
  :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) {
    font-family: 'Outfit', 'Pretendard', sans-serif;
    font-weight: 600;
    color: var(--neutral-950);
    margin: var(--space-3) 0 var(--space-2);
    line-height: 1.3;
    &:first-child { margin-top: 0; }
  }
  :deep(h1) { font-size: var(--text-lg); }
  :deep(h2) { font-size: var(--text-md); }
  :deep(h3) { font-size: var(--text-base); }
  :deep(h4), :deep(h5), :deep(h6) { font-size: var(--text-base); }
  :deep(ul), :deep(ol) {
    margin: 0 0 var(--space-2);
    padding-left: 1.4em;
    &:last-child { margin-bottom: 0; }
  }
  :deep(li) { margin: 2px 0; }
  :deep(li > p) { margin: 0; }
  :deep(strong) { font-weight: 600; color: var(--neutral-950); }
  :deep(em) { font-style: italic; }
  :deep(a) {
    color: var(--primary-600);
    text-decoration: underline;
    text-underline-offset: 2px;
    &:hover { color: var(--primary-700); }
  }
  :deep(blockquote) {
    margin: var(--space-2) 0;
    padding: var(--space-1) var(--space-3);
    border-left: 3px solid var(--neutral-200);
    color: var(--neutral-600);
    background: var(--neutral-25);
  }
  :deep(code:not(pre code)) {
    background: var(--neutral-100);
    color: var(--neutral-900);
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 0.85em;
  }
  :deep(pre.ac-codeblock),
  :deep(pre) {
    background: var(--neutral-25);
    border: 1px solid var(--neutral-100);
    border-radius: var(--radius-md);
    padding: var(--space-2) var(--space-3);
    margin: var(--space-2) 0;
    overflow-x: auto;
    font-size: var(--text-xs);
    line-height: 1.5;
    &:first-child { margin-top: 0; }
    &:last-child { margin-bottom: 0; }
    code {
      background: transparent;
      padding: 0;
      font-family: 'JetBrains Mono', ui-monospace, monospace;
      color: var(--neutral-900);
    }
  }
  :deep(table) {
    border-collapse: collapse;
    margin: var(--space-2) 0;
    font-size: var(--text-xs);
    th, td { border: 1px solid var(--neutral-200); padding: 4px 8px; text-align: left; }
    th { background: var(--neutral-50); font-weight: 600; }
  }
  :deep(hr) { border: none; border-top: 1px solid var(--neutral-200); margin: var(--space-3) 0; }
}
.role-user .ac-msg-body { background: var(--primary-50); border-color: var(--primary-100); color: var(--neutral-900); }
.role-assistant .ac-msg-body { background: var(--neutral-0); color: var(--neutral-900); }
.role-system .ac-msg-body { background: transparent; border: 1px dashed var(--neutral-200); color: var(--neutral-600); font-size: var(--text-xs); }
.role-error .ac-msg-body { background: var(--danger-light); border-color: transparent; color: var(--danger-dark); }
.role-assistant .ac-msg-body:has(.ac-subissue-list) { padding: var(--space-2); background: var(--neutral-25); }

/* sub-issue card list */
.ac-subissue-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex; flex-direction: column; gap: var(--space-2);
}
.ac-subissue {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
}
.ac-subissue-num {
  flex: 0 0 auto;
  width: 22px; height: 22px;
  border-radius: var(--radius-full);
  background: var(--primary-50);
  color: var(--primary-700);
  font-size: var(--text-xs); font-weight: 600;
  display: inline-flex; align-items: center; justify-content: center;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
}
.ac-subissue-main { flex: 1; min-width: 0; }
.ac-subissue-head { display: flex; gap: var(--space-2); align-items: baseline; flex-wrap: wrap; }
.ac-subissue-title { font-weight: 600; color: var(--neutral-900); font-size: var(--text-sm); }
.ac-subissue-type {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xxs);
  background: var(--neutral-100);
  color: var(--neutral-600);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
}
.ac-subissue-desc { font-size: var(--text-xs); color: var(--neutral-700); margin-top: 4px; }
.ac-subissue-desc :deep(p) { margin: 0 0 4px; }
.ac-subissue-desc :deep(h1),
.ac-subissue-desc :deep(h2),
.ac-subissue-desc :deep(h3),
.ac-subissue-desc :deep(h4) { font-size: var(--text-xs); margin: var(--space-2) 0 4px; }
.ac-subissue-desc :deep(ul), .ac-subissue-desc :deep(ol) { padding-left: 1.2em; margin: 0; }
.ac-pulse {
  margin: var(--space-2) var(--space-3);
  height: 4px;
  width: 80px;
  background: linear-gradient(90deg, var(--primary-300), var(--primary-500), var(--primary-300));
  background-size: 200% 100%;
  border-radius: var(--radius-full);
  animation: ac-shimmer 1.2s linear infinite;
}
@keyframes ac-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
/* live stdout while the job runs */
.ac-live {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  max-height: 180px;
  overflow: auto;
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xxs);
  line-height: 1.5;
  color: var(--neutral-600);
  white-space: pre-wrap;
  word-break: break-all;
}

.ac-foot {
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--neutral-100);
  display: flex; flex-direction: column; gap: var(--space-2);
  background: var(--neutral-0);
}
.ac-apply {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--neutral-600);
}
.ac-apply-info { background: var(--success-light); color: var(--success-dark); padding: 2px 8px; border-radius: var(--radius-full); }
.ac-apply-msg {
  font-size: var(--text-xs);
  padding: 4px 10px;
  border-radius: var(--radius-md);
  &.ok { background: var(--success-light); color: var(--success-dark); }
  &.err { background: var(--danger-light); color: var(--danger-dark); }
}

/* The connection is gone — sits above the composer, which is the control it takes away. */
.ac-offline {
  display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap;
  font-size: var(--text-xs);
  background: var(--warning-light);
  color: var(--warning-dark);
  padding: 6px 10px;
  border-radius: var(--radius-md);
}
.ac-offline-badge { font-weight: 600; }
.ac-offline-msg { flex: 1 1 auto; }
.ac-offline-retry { height: 24px; padding: 0 10px; font-size: var(--text-xs); }
.ac-gate-note {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  padding: 2px 2px 0;
}

.ac-input-row {
  display: flex; gap: var(--space-2); align-items: flex-end;
}
.ac-input {
  box-sizing: border-box;
  flex: 1;
  padding: 8px 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.5;
  resize: vertical;
  min-height: 40px;
  max-height: 200px;
  &:focus { outline: none; border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
  &::placeholder { color: var(--neutral-400); }
}
.ac-btn-primary { height: 36px; padding: 0 16px; flex: 0 0 auto; }

.muted { color: var(--neutral-500); }
</style>
