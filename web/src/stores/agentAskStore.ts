// The floating agent's state — one question at a time, plus the run it produced.
//
// Deliberately separate from agentSessionStore and agentJobsStore, which drive the desktop's
// local CLI runners. Those need Tauri; this one talks to the server and works in a plain browser,
// which is the whole reason it exists rather than reusing AgentLiveDialog.

import { defineStore, acceptHMRUpdate } from 'pinia'
import { ref, computed, watch } from 'vue'
import { get, post } from '@/api/client'
import { agentCan } from '@/stores/agentTargetStore'
import {
  listRunners,
  listProjectMappings,
  getSessionSettings,
  readAttachmentPreview,
  stageDroppedFile,
  CLI_MODEL_FLAG,
  CLI_MODEL_SUGGESTIONS,
  mappingTarget,
  mappingIsReady,
  type ProjectMapping,
  type CliType,
} from '@/utils/localAgent'
import { useAgentSessionStore, isResumable, effortLevelsFor, type SentAttachment } from '@/stores/agentSessionStore'
import { toBase64 } from '@/composables/useAgentAttachments'
import { useOrgStore } from '@/stores/orgStore'
import { useIssueStore } from '@/stores/issueStore'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { usePaletteOpen, openPalette } from '@/composables/useCommandPalette'
import { startIssueWork, type StartIssueWorkDirective } from '@/utils/agentIssueWork'
import { i18n } from '@/i18n'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import {
  runLocalAgentLoop,
  sessionSender,
  oneShotSender,
  type LocalLoopPhase,
  type LocalLoopStep,
  type LocalLoopResult,
} from '@/utils/agentLocalLoop'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { browserTabId } from '@/agent/relay/tabs'
import { RelayCommandRejectedError } from '@/agent/relay/transportShared'
import {
  runsQuickChat,
  type AgentTransport,
  type Unsubscribe,
} from '@/agent/transport/AgentTransport'

export type AgentStatus =
  | 'idle'
  | 'notice'
  | 'thinking'
  | 'awaiting_approval'
  | 'done'
  | 'error'

export interface AgentToolCall {
  name: string
  input: Record<string, any>
}

export interface AgentNavigation {
  target: string
  route: string
  label: string
  reason: string
  params: Record<string, any>
  filters: Record<string, any> | null
}

export interface AgentProposal {
  tool: string
  input: Record<string, any>
  preview: Record<string, any>
  /**
   * Set when the proposal is held by the relay app rather than by the run record (RLY-3-6).
   *
   * The two are decided differently — a run is approved by its id, a relay proposal by its own —
   * so the id is what tells the approval box which of the two it is looking at.
   */
  proposalId?: string
}

export interface AgentTurn {
  question: string
  /** Files sent with the question, for its bubble (IST-7). `preview` is an image URL. */
  attachments?: { name: string; preview?: string }[]
  answer: string
  runId: string | null
  toolCalls: AgentToolCall[]
  /** Live view of the tool calls: rows appear as 'running' and settle in place. */
  steps: LocalLoopStep[]
  proposals: AgentProposal[]
  navigation: AgentNavigation | null
  refusalCategory: string | null
  /** Set while the turn is in flight, cleared when it settles. */
  phase: LocalLoopPhase | null
  /** The runner's latest line of reasoning, when it reports one (RLY-5-25). Shown instead of the
   *  generic 생각하는 중, which said nothing for the minutes a CLI run can take. */
  thought?: string
  at: number
  /** The runner session whose timeline carries this turn's own activity (tool calls, thinking). */
  liveSessionId?: string | null
  /** Timeline index range of that activity — from the prompt to the settled reply. */
  liveFrom?: number
  liveTo?: number
  /** Ended by the user before the answer arrived. */
  stopped?: boolean
  /**
   * Started by another tab and only watched here (RLY-5-2). Nothing in this tab is waiting on it,
   * so it has no settle promise and the screen labels it as somebody else's.
   */
  foreign?: boolean
}

/** Thrown out of the tool loop once the user has asked for the turn to end. */
class TurnCancelled extends Error {
  cancelled = true
}

export interface AgentRunEvent {
  seq: number
  type: 'tool_call' | 'approval' | 'result' | 'error' | 'status'
  createdAt: string
  [k: string]: any
}

/**
 * Issue code recorded on a palette conversation's session.
 *
 * Deliberately not the issue the user happens to be looking at. Passing that made the
 * conversation indistinguishable from an agent working on that issue's code — it showed up in the
 * sidebar's agent-work list under that code and opened the work dialog, which is a different
 * thing with its own session, working directory and tools. The open issue is context for the
 * answer, not what the session is.
 */
export const PALETTE_SESSION_CODE = 'AGENT'

/**
 * One streamed `relay` event applied to the turn it belongs to (RLY-5-76).
 *
 * Answers whether it consumed the event. Lifted out of `onStream` so that what the palette draws
 * while a runner works can be tested without a subscription, a transport and a live turn — the
 * reason it went unnoticed that RLY-5-66 had moved tool calls onto their own events and left this
 * reading a channel nothing sends any more.
 */
export function applyRelayChannel(turn: AgentTurn, inner: any): boolean {
  if (inner.type === 'relay' && inner.channel === 'assistant' && inner.text) {
    turn.answer += inner.text
    return true
  }
  // What the runner is doing, rather than only that it is doing something (RLY-5-25). A CLI run
  // is mostly tool calls, and the app now forwards them; dropping every channel but `assistant`
  // is what left the panel showing 생각하는 중 for minutes at a time.
  //
  // RLY-5-76: the call and its result arrive as themselves since RLY-5-66, so the row opens as
  // `running` and settles in place — which is what `LocalLoopStep.status` was always for. This
  // store was still reading only the old display-string channel, so from RLY-5-66 until now the
  // palette drew **no tool rows at all** for a relay runner.
  if (inner.type === 'relay' && inner.channel === 'tool-call') {
    turn.steps.push({
      tool: typeof inner.toolName === 'string' ? inner.toolName : 'tool',
      input: (inner.input ?? {}) as Record<string, any>,
      result: null,
      error: null,
      status: 'running',
      callId: typeof inner.toolUseId === 'string' ? inner.toolUseId : undefined,
    })
    turn.phase = 'tool'
    return true
  }
  if (inner.type === 'relay' && inner.channel === 'tool-result') {
    // Settled in place, by id. Searched from the end: a turn can call the same tool many times,
    // and the newest open row is the one this answers.
    const open = [...turn.steps]
      .reverse()
      .find((step) => step.callId === inner.toolUseId && step.status === 'running')
    if (open) {
      open.status = inner.ok === false ? 'failed' : 'done'
      open.result = inner.text ? { output: inner.text } : null
      open.error = inner.ok === false ? String(inner.text || '') : null
    }
    return true
  }
  // An app older than RLY-5-66 still sends the display string. Same version skew as the
  // timeline's: the browser is served by the deployment, the app is installed on the machine.
  if (inner.type === 'relay' && inner.channel === 'tool' && inner.text) {
    const [tool, subject] = String(inner.text).split(' · ')
    turn.steps.push({
      tool: tool || 'tool',
      input: subject ? { subject } : {},
      result: null,
      error: null,
      status: 'done',
    })
    turn.phase = 'tool'
    return true
  }
  if (inner.type === 'relay' && inner.channel === 'thought' && inner.text) {
    turn.thought = String(inner.text).trim().split('\n').pop() || turn.thought
    return true
  }
  return false
}

/**
 * Sends a quick-chat prompt, and starts a new conversation if the app has lost the old one
 * (RLY-5-100).
 *
 * The conversation id is kept across reloads on purpose — the loop runs on the app's side, so a
 * fresh id would abandon a turn still in flight. But the app can lose the row (a reconnection that
 * does not carry the conversations over is enough), and then every send is refused with `scope`
 * and the palette showed only "이 연결에는 그 대상에 접근할 권한이 없습니다" — which reads as a
 * permission problem the user cannot act on, while the app is running and connected right there.
 *
 * The app is deliberately not asked to tell "not this deployment's conversation" from "browser not
 * approved" apart; `reject::SCOPE` says why — that answer would be a probe. It does not have to:
 * this browser is plainly approved, because the app took the command and answered, so what is left
 * is the conversation. Nothing is lost by starting another: a rejected prompt never ran.
 *
 * Exactly one retry. A second refusal is a real refusal and is raised.
 */
export async function sendQuickPromptRecovering(opts: {
  conversationId: string
  send: (conversationId: string) => Promise<void>
  start: () => Promise<string>
  resubscribe: (conversationId: string) => Promise<void>
}): Promise<string> {
  try {
    await opts.send(opts.conversationId)
    return opts.conversationId
  } catch (e) {
    if (!(e instanceof RelayCommandRejectedError) || e.rejectionCode !== 'scope') throw e
    const fresh = await opts.start()
    await opts.resubscribe(fresh)
    await opts.send(fresh)
    return fresh
  }
}

/**
 * Which conversation a quick-chat prompt goes to, given the runner picked now (RLY-5-102).
 *
 * The one the tab holds, when it was started on that runner; nothing otherwise, so the caller
 * starts a new one. A conversation on the app runs every turn on the runner named when it began,
 * and `conversation.prompt` names none — so before this the picker was a label: switching from a
 * runner that could not answer to one that could sent the next question to the same process and
 * got the same failure, which is what "러너 상관없이 작동을 안한다" looked like.
 *
 * A conversation with no runner recorded (started before this was written down) is kept — that is
 * the case on every reload from an older tab, and throwing the thread away there would be a
 * regression, not a fix.
 */
export function quickConversationFor(
  current: string | null,
  startedWith: string | null,
  picked: string,
): string | null {
  if (!current) return null
  if (startedWith === null) return current
  return startedWith === picked ? current : null
}

export const useAgentAskStore = defineStore('agentAsk', () => {
  const status = ref<AgentStatus>('idle')
  const configured = ref<boolean | null>(null)
  const error = ref<string | null>(null)

  const turns = ref<AgentTurn[]>([])
  const pendingNavigation = ref<AgentNavigation | null>(null)

  // Whether the palette should reopen into the conversation instead of into search. Kept here
  // rather than in CommandPalette because that component unmounts every time the palette closes,
  // which is precisely when this has to survive.
  const conversing = ref(false)

  // Local runners, from the catalog Local Agent Settings already maintains (probe_runners →
  // runners.json). Not a server-side list: the binaries are on this machine, and the server has
  // neither access to them nor any way to know what is installed.
  //
  // Empty in a browser, which is correct — there are no local runners there, and the store falls
  // back to the server provider.
  const runners = ref<
    {
      id: string
      label: string
      kind: 'cli' | 'http'
      models: string[]
      streamable: boolean
      takesModel: boolean
    }[]
  >([])
  const selectedRunnerId = ref<string | null>(null)
  // Whether the runner on screen was chosen here. Until it is, the conversation follows the
  // default set in Local Agent Settings — otherwise marking a runner as the default changes
  // nothing for anyone who has already talked to the agent once, which is not what "default" says.
  const runnerPinned = ref(false)
  // Empty means "whatever the runner defaults to" — a CLI signed into a subscription picks its
  // own, and naming one here would override a choice the user already made outside this app.
  const selectedModel = ref('')
  // Thinking effort (IST-111). Empty is the runner's — or the project's — default.
  const selectedEffort = ref('')
  // How much the agent may do without asking. Empty means the CLI's own configuration, which is
  // the only value that does not override a decision the user made outside this app.
  const permissionMode = ref('')
  // Set when the running child refused the mode out of band: it has to be relaunched to pick the
  // new one up, which happens at the start of the next turn.
  const modeRestartPending = ref(false)
  // Absolute paths, not file contents. The runner is a process on this machine: handing it a path
  // lets it read the image or the log itself, at whatever size, instead of us inlining bytes into
  // a prompt. Cleared once the question that carried them has been sent.
  //
  // `preview` is a data URL, and only for images small enough to inline — the webview cannot open
  // a local path, so a thumbnail has to travel through the IPC like everything else.
  //
  // On the relay (IST-7) there is no path yet: the file has to be uploaded into the conversation
  // it is sent with, and the quick chat's conversation may not exist until the first question. So
  // the chip holds the `File` itself, `path` is only a key, and `ask` uploads it at send time.
  const attachments = ref<{ path: string; name: string; preview?: string; file?: File }[]>([])
  let fileCounter = 0

  /** Files from this browser, for a relay quick chat (IST-7). Images preview from memory. */
  function addFiles(files: File[]) {
    const next = [...attachments.value]
    for (const file of files) {
      next.push({
        path: `file:${++fileCounter}:${file.name}`,
        name: file.name,
        file,
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : '',
      })
    }
    attachments.value = next
  }

  function addAttachments(paths: string[]) {
    const next = [...attachments.value]
    for (const path of paths) {
      if (!path || next.some((a) => a.path === path)) continue
      next.push({ path, name: path.split(/[\\/]/).pop() || path })
    }
    attachments.value = next
    // Fetched after the chips are on screen: an attachment appearing instantly and filling in a
    // moment later reads better than a pause with nothing to show for it.
    for (const a of attachments.value) {
      if (a.preview !== undefined) continue
      void readAttachmentPreview(a.path)
        .then((url) => {
          const hit = attachments.value.find((x) => x.path === a.path)
          if (hit) hit.preview = url || ''
        })
        .catch(() => {
          const hit = attachments.value.find((x) => x.path === a.path)
          if (hit) hit.preview = ''
        })
    }
  }
  function removeAttachment(path: string) {
    const gone = attachments.value.find((a) => a.path === path)
    if (gone?.file && gone.preview) URL.revokeObjectURL(gone.preview)
    attachments.value = attachments.value.filter((a) => a.path !== path)
  }
  const localSessionId = ref<string | null>(null)
  /**
   * The palette conversation when it runs as a work session — the issue work dialog's machinery,
   * drawn inside the 빠른 검색 frame.
   *
   * The quick-chat loop kept misbehaving where the work dialog did not, so the palette now starts
   * the same kind of session the work dialog runs: the runner with its own tools and the tracker's
   * MCP server, answered through the same dialog. The quick loop stays for the one case it alone
   * can serve — no local runner, where the server's model answers.
   */
  const workSessionId = ref<string | null>(null)
  /**
   * The `conv_…` this browser's quick chat runs in on the relay app (RLY-3-6).
   *
   * Persisted with the rest of the thread so a reload rejoins the conversation the app is already
   * holding — the loop runs over there, so a new id would abandon a turn that is still going.
   */
  const relayConversationId = ref<string | null>(null)
  /**
   * The runner `relayConversationId` was started with (RLY-5-102). A conversation on the app runs
   * every turn on the runner named at `conversation.start` — `conversation.prompt` carries none —
   * so a runner picked later has to mean a new conversation, or the picker changes nothing.
   */
  const relayConversationRunnerId = ref<string | null>(null)
  /** Set by cancel(); read by the loop between steps so it stops instead of asking again. */
  let cancelRequested = false

  const activeRunId = ref<string | null>(null)
  const runEvents = ref<AgentRunEvent[]>([])
  const runStatus = ref<string | null>(null)
  const runTokenUsage = ref<Record<string, number> | null>(null)
  const runProposals = ref<AgentProposal[]>([])

  // True when the turn will run on this machine's CLI rather than the server's provider.
  const usingLocalRunner = computed(() => runners.value.length > 0 && !!selectedRunnerId.value)

  // ── Working folder of the palette conversation (IST-6) ──
  //
  // null follows the context (see `pickMapping`); otherwise the user chose a project or a folder in
  // the palette. `path` is whatever the target starts a conversation with — an absolute path on the
  // desktop, a `fld_` handle on a relay — and `label` is what the picker shows for it. Kept in memory
  // only: both targets allow a picked folder for the run of the app that showed the dialog, so a
  // remembered one would outlive the permission it depends on.
  const cwdPick = ref<{ prefix?: string; path?: string; label?: string } | null>(null)
  /** Project mappings of the active organization that have a folder, for the palette's picker. */
  const cwdMappings = ref<ProjectMapping[]>([])

  async function loadCwdMappings() {
    const orgId = useOrgStore().activeOrgId
    try {
      cwdMappings.value = (await listProjectMappings()).filter(
        (m) => m.orgId === orgId && mappingIsReady(m),
      )
    } catch {
      cwdMappings.value = []
    }
  }

  /**
   * Changes where the next turn runs. A running CLI keeps the folder it started in, so a
   * conversation already under way is archived and the next question starts a fresh one there.
   */
  function pickCwd(pick: { prefix?: string; path?: string; label?: string } | null) {
    if (busy.value) return
    if (JSON.stringify(pick) === JSON.stringify(cwdPick.value)) return
    cwdPick.value = pick
    // A session keeps the folder it was started in, so a new folder is a new conversation.
    if (turns.value.length || localSessionId.value || workSessionId.value) void newConversation()
  }

  /**
   * Keeps the model choice valid for whichever runner is selected.
   *
   * An HTTP endpoint rejects a request with no model, so one is picked for it; a CLI signed into a
   * subscription is better left to its own default, so empty stays empty there.
   */
  function alignModelToRunner() {
    const r = runners.value.find((x) => x.id === selectedRunnerId.value)
    if (!r || !r.takesModel) {
      selectedModel.value = ''
      return
    }
    if (r.models.includes(selectedModel.value)) return
    selectedModel.value = r.kind === 'http' ? (r.models[0] ?? '') : ''
  }

  /**
   * Change what the agent may do without asking.
   *
   * Applied to a session already running rather than only to the next one: a mode picked because
   * the agent just got blocked is useless if it only takes effect after the conversation is
   * abandoned. stream-json and ACP both switch in place; anything else keeps the value for the
   * next start.
   */
  async function pickPermissionMode(mode: string) {
    if (mode === permissionMode.value) return
    permissionMode.value = mode
    const id = localSessionId.value
    if (!id) return
    const sessions = useAgentSessionStore()
    try {
      await sessions.setMode(id, mode)
      modeRestartPending.value = false
    } catch {
      // No in-place form for this runner and mode — `bypassPermissions` on the Claude CLI and
      // every mode on app-server are launch arguments only. The child is relaunched under the
      // new mode at the start of the next turn rather than here: stopping it while an answer is
      // streaming would throw that answer away for a setting meant to apply from the next
      // question on.
      modeRestartPending.value = true
    }
  }

  /** The picker on screen. Marks the choice as the user's, so the default stops overriding it. */
  function pickRunner(id: string) {
    if (id === selectedRunnerId.value) return
    runnerPinned.value = true
    selectedRunnerId.value = id
    alignModelToRunner()
  }

  /** Effort levels the selected runner takes (IST-111). Empty hides the picker. */
  const runnerEfforts = computed(() =>
    selectedRunnerId.value
      ? effortLevelsFor(useAgentSessionStore().protocolOf(selectedRunnerId.value))
      : [],
  )
  // A level the new runner does not take falls back to its default rather than being sent anyway.
  watch(runnerEfforts, (levels) => {
    if (selectedEffort.value && !levels.includes(selectedEffort.value)) selectedEffort.value = ''
  })

  /** Models the selected runner declares, and can actually be told to use. Empty otherwise. */
  const runnerModels = computed(() => {
    const r = runners.value.find((x) => x.id === selectedRunnerId.value)
    return r?.takesModel ? r.models : []
  })

  const lastTurn = computed(() => turns.value[turns.value.length - 1] || null)
  const busy = computed(() => status.value === 'thinking')

  // ── Persistence ──
  //
  // sessionStorage, not localStorage: the thread only means anything alongside the resident CLI
  // process that holds its context, and that process does not outlive the app. Storing it for
  // longer would show a conversation the model has no memory of.
  const STORE_KEY = 'it-agent-conversation'

  /** A finished conversation, kept so the palette can offer it back. */
  interface ArchivedConversation {
    id: string
    title: string
    turns: AgentTurn[]
    /** The resident process it ran in. Gone once the app restarts, which is why the archive
     *  lives in sessionStorage with everything else: a thread the model no longer remembers
     *  is a transcript, not a conversation to continue. */
    sessionId: string | null
    at: number
  }
  const ARCHIVE_MAX = 8
  const archive = ref<ArchivedConversation[]>([])

  /** Moves the current thread into the archive. No-op when there is nothing to keep. */
  function archiveCurrent() {
    if (!turns.value.length) return
    archive.value = [
      {
        id: `c${Date.now()}`,
        // The opening question, which is what someone scanning the list is looking for.
        title: turns.value[0]!.question,
        turns: turns.value.slice(),
        sessionId: localSessionId.value,
        at: Date.now(),
      },
      ...archive.value,
    ].slice(0, ARCHIVE_MAX)
  }

  /** Reopens an archived thread, parking whatever is on screen first. */
  function resumeConversation(id: string) {
    const found = archive.value.find((c) => c.id === id)
    if (!found) return
    archiveCurrent()
    archive.value = archive.value.filter((c) => c.id !== id)
    turns.value = found.turns.slice()
    // Reattaching to a process that has since exited is handled where sessions are started:
    // an id the session store does not know is dropped and a fresh one takes its place.
    localSessionId.value = found.sessionId
    status.value = 'idle'
    error.value = null
    conversing.value = true
  }

  function persist() {
    try {
      sessionStorage.setItem(
        STORE_KEY,
        JSON.stringify({
          turns: turns.value,
          conversing: conversing.value,
          localSessionId: localSessionId.value,
          workSessionId: workSessionId.value,
          relayConversationId: relayConversationId.value,
          relayConversationRunnerId: relayConversationRunnerId.value,
          selectedRunnerId: selectedRunnerId.value,
          selectedModel: selectedModel.value,
          selectedEffort: selectedEffort.value,
          permissionMode: permissionMode.value,
          modeRestartPending: modeRestartPending.value,
          runnerPinned: runnerPinned.value,
          archive: archive.value,
        }),
      )
    } catch {
      // Quota or a private-mode restriction — the conversation still works in memory.
    }
  }

  function restore() {
    let saved: any
    try {
      saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null')
    } catch {
      return
    }
    if (!saved) return
    turns.value = Array.isArray(saved.turns) ? saved.turns : []
    // A turn that was mid-flight when the page went away cannot be resumed; leaving it marked
    // running would spin forever. The tool rows need the same treatment for the same reason — a
    // row that still reads "실행 중" hours later is describing a loop that stopped existing when
    // the page did.
    for (const t of turns.value) {
      if (t.phase && t.phase !== 'done') t.phase = null
      for (const step of t.steps || []) {
        if (step.status === 'running') {
          step.status = 'failed'
          step.error = '페이지가 새로고침되어 중단됨'
        }
      }
    }
    // Restored as saved, thread or no thread: the palette reopens in whichever mode it was left
    // in. Requiring turns here meant tabbing into the conversation, closing without asking
    // anything, and reopening into search — the mode the user chose, silently discarded.
    conversing.value = !!saved.conversing
    localSessionId.value = saved.localSessionId || null
    workSessionId.value = saved.workSessionId || null
    relayConversationId.value = saved.relayConversationId || null
    relayConversationRunnerId.value = saved.relayConversationRunnerId || null
    if (saved.selectedRunnerId) selectedRunnerId.value = saved.selectedRunnerId
    if (saved.selectedModel) selectedModel.value = saved.selectedModel
    if (saved.selectedEffort) selectedEffort.value = saved.selectedEffort
    if (saved.permissionMode) permissionMode.value = saved.permissionMode
    // The relaunch outlives a reload: the session it applies to does, and losing the flag here
    // would leave the conversation running under the mode the picker no longer shows.
    modeRestartPending.value = !!saved.modeRestartPending
    runnerPinned.value = !!saved.runnerPinned
    archive.value = Array.isArray(saved.archive) ? saved.archive : []
  }

  restore()
  watch(
    [
      turns,
      conversing,
      localSessionId,
      workSessionId,
      relayConversationId,
      archive,
      selectedModel,
      selectedEffort,
      permissionMode,
      modeRestartPending,
    ],
    persist,
    { deep: true },
  )

  // Switching runners has to end the process, not just change a label: the session is reused
  // for every turn, so without this the next answer still comes from the old runner while the
  // header names the new one. Only the process goes — the thread on screen is the user's.
  watch(selectedRunnerId, async (next, prev) => {
    if (!prev || next === prev || !localSessionId.value) return
    const id = localSessionId.value
    localSessionId.value = null
    try {
      await useAgentSessionStore().stop(id)
    } catch {
      // Already gone.
    }
  })

  // Tool-level reversibility, for the approval screen. Comes from /agent/permissions, which is
  // the same classification the run record writes — so the warning shown before the click and the
  // record written after it cannot disagree.
  //
  // Loaded once and cached: the tool table changes with a deployment, not within a session.
  const toolInfo = ref<Map<string, { reversible: boolean; irreversibleReason: string | null }>>(
    new Map(),
  )

  async function loadToolInfo() {
    if (toolInfo.value.size) return
    try {
      const res = await get<any>('/agent/permissions', { silent: true })
      const next = new Map<string, { reversible: boolean; irreversibleReason: string | null }>()
      for (const t of res?.tools || []) {
        next.set(t.tool, {
          reversible: t.reversible !== false,
          irreversibleReason: t.irreversibleReason || null,
        })
      }
      toolInfo.value = next
    } catch {
      // The panel falls back to saying nothing, which is better than guessing "reversible".
    }
  }

  function toolReversible(tool?: string): boolean | null {
    if (!tool) return null
    const info = toolInfo.value.get(tool)
    return info ? info.reversible : null
  }

  function toolIrreversibleReason(tool?: string): string | null {
    return (tool && toolInfo.value.get(tool)?.irreversibleReason) || null
  }

  // Whether the agent entry point should appear at all. A deployment with no model configured
  // hides it rather than offering a button that fails on click.
  /**
   * Re-read the local runner catalog.
   *
   * Separate from checkConfigured, and deliberately NOT cached: registering or deleting a runner
   * in Local Agent Settings has to reach the palette without a page reload. Folding this into the
   * cached check meant the list was read once per page load and then kept — delete every runner
   * and the picker still offered them, which reads as "these three are built in".
   */
  async function refreshRunners() {
    if (!agentCan('runners')) {
      runners.value = []
      return runners.value
    }
    try {
      const sessions = useAgentSessionStore()
      await sessions.refreshStreamingRunners().catch(() => {})
      // Every CLI runner is offered. Ones that can hold a resident session use it; the rest fall
      // back to a fresh process per turn. That is slower and re-pays context every turn, but a
      // runner the user took the trouble to register should not vanish from the picker with no
      // explanation — which is exactly how it read before.
      const streamable = new Set(sessions.sessionRunners.map((r: any) => r.runnerId))
      const all = await listRunners().catch(() => [])
      // HTTP runners included: an endpoint answers a prompt exactly as a CLI does, the sidecar
      // already routes to it, and excluding them meant a runner marked as the default was
      // silently skipped here.
      runners.value = all
        .map((r: any) => ({
          id: r.id,
          label: r.name,
          kind: r.kind as 'cli' | 'http',
          // Registered CLI runners carry an empty list unless someone filled one in by hand, so
          // the picker would never appear. The per-CLI suggestions stand in for that.
          models: (Array.isArray(r.models) && r.models.length
            ? (r.models as string[])
            : r.kind === 'cli'
              ? CLI_MODEL_SUGGESTIONS[r.type as CliType]
              : []) ?? [],
          streamable: streamable.has(r.id),
          // A resident session always passes --model. A one-shot job only carries it where the
          // runner's argsTemplate spells {{model}} — the presets for codex/gemini/cursor-agent do
          // not, so offering a picker there would be a control that changes nothing.
          // An HTTP request names the model in its body — there is no version of that call that
          // does not carry one.
          takesModel:
            r.kind === 'http' ||
            streamable.has(r.id) ||
            !!CLI_MODEL_FLAG[r.type as CliType] ||
            (Array.isArray(r.argsTemplate) && r.argsTemplate.join(' ').includes('{{model}}')),
        }))
    } catch {
      runners.value = []
    }
    // The configured default wins unless the picker here was used. It also covers a selection
    // pointing at a runner that has since been deleted, which would otherwise start the wrong
    // process or none. Landing on whichever runner is listed first is the last resort — that order
    // is one nobody chose, and it used to decide every conversation.
    const stale = !runners.value.some((r) => r.id === selectedRunnerId.value)
    if (stale || !runnerPinned.value) {
      const preferred = await getSessionSettings()
        .then((s) => s.defaultRunnerId || '')
        .catch(() => '')
      const next =
        (runners.value.find((r) => r.id === preferred)?.id ??
          (stale ? runners.value[0]?.id : selectedRunnerId.value)) || null
      if (next !== selectedRunnerId.value) selectedRunnerId.value = next
    }
    alignModelToRunner()
    return runners.value
  }

  // Whether the agent entry point should appear at all. A deployment with no model configured
  // hides it rather than offering a button that fails on click.
  async function checkConfigured() {
    await refreshRunners()
    if (runners.value.length) {
      configured.value = true
      return true
    }
    // No local runner — fall back to whatever the server has. Only this half is cached: it is a
    // network call, and a deployment does not gain a model key mid-session.
    if (configured.value === null) {
      try {
        const res = await get<{ configured: boolean }>('/agent/usage', { silent: true })
        configured.value = !!res?.configured
      } catch {
        configured.value = false
      }
    }
    return configured.value
  }

  // Told to whoever is not watching. `visible` is the palette's own open state, so an answer that
  // arrived while the user was reading it produces nothing.
  function announce(question: string, answer: string, failed: boolean) {
    useAgentNotifyStore().agentFinished({
      source: 'palette',
      title: failed ? '에이전트 요청 실패' : '에이전트 답변이 도착했습니다',
      body: failed ? answer : question,
      failed,
      visible: usePaletteOpen().value,
      action: () => openPalette(),
    })
  }

  /**
   * Re-run the availability check, discarding the cached answer.
   *
   * `checkConfigured` returns early once it has decided, which is right for repeated opens of
   * the palette and wrong the moment the answer changes — registering the first runner is
   * exactly that moment.
   */
  async function recheckConfigured() {
    configured.value = null
    return checkConfigured()
  }

  /** Opens a fresh conversation view. The palette renders it; this only sets the state. */
  function beginConversation() {
    conversing.value = true
    error.value = null
  }

  /**
   * Point the palette at one particular local session — the row clicked in the activity list or in
   * agent management. Those rows used to call beginConversation(), which says nothing about which
   * session was meant, so every one of them opened whatever conversation happened to be current.
   *
   * The thread shown is this app run's own record of it, taken from the archive when it is there.
   * The CLI process holds the real context either way, so the next question continues that
   * conversation whether or not the transcript could be rebuilt here.
   */
  async function openLocalSession(sessionId: string) {
    conversing.value = true
    error.value = null
    if (localSessionId.value === sessionId) return
    status.value = 'idle'
    archiveCurrent()
    const found = archive.value.find((c) => c.sessionId === sessionId)
    if (found) archive.value = archive.value.filter((c) => c.id !== found.id)
    turns.value = found ? found.turns.slice() : []
    localSessionId.value = sessionId
    if (!found) turns.value = await rebuildFromTranscript(sessionId)
  }

  /**
   * Points the palette at a quick conversation the app holds (RLY-5-103).
   *
   * The relay road's twin of `openLocalSession`: 에이전트 관리 lists a relayed 빠른 검색 as a
   * conversation with no issue, and opening it used to go to the work dialog — a surface offering
   * actions the conversation was never started for. The palette can continue it because the next
   * question is sent to `relayConversationId`, and the runner it was started with comes along so
   * the picker does not quietly start another one (RLY-5-102).
   */
  async function openRelayConversation(conversationId: string, runnerId: string) {
    conversing.value = true
    error.value = null
    if (relayConversationId.value === conversationId) return
    status.value = 'idle'
    archiveCurrent()
    localSessionId.value = null
    void unsubscribeRelay()
    relayConversationId.value = conversationId
    relayConversationRunnerId.value = runnerId || ''
    // Subscribed on opening, not only on asking (RLY-5-103). A conversation opened from the
    // sidebar — or carried across a reload — goes on working in the app: an approved tool runs,
    // the answer streams. None of it reached this tab, because subscribing happened inside `ask`,
    // so approving a prompt here looked like it had done nothing at all.
    const openedTransport = useAgentTargetStore().transport()
    if (openedTransport && runsQuickChat(openedTransport)) {
      resumedConversation = true
      await subscribeRelay(openedTransport, conversationId)
    }
    if (runnerId) {
      selectedRunnerId.value = runnerId
      runnerPinned.value = true
    }
    turns.value = await rebuildFromTranscript(conversationId, { plainQuestions: true })
  }

  /**
   * Rebuilds the visible thread from the transcript the desktop keeps for the session.
   *
   * The thread on screen lives in sessionStorage, which does not outlive the app run, so a
   * conversation from an earlier run opened to an empty panel — the questions were on disk the
   * whole time, just nowhere the palette looked.
   *
   * Tool rows are left out on purpose: the transcript records that a tool was called, not whether
   * the change it drafted was ever approved, and a restored row claiming either would be a guess.
   */
  async function rebuildFromTranscript(
    sessionId: string,
    opts: { plainQuestions?: boolean } = {},
  ): Promise<AgentTurn[]> {
    const sessions = useAgentSessionStore()
    try {
      await sessions.restoreTimeline(sessionId)
    } catch {
      // No transcript (an old session whose folder is gone, or a non-desktop build).
      return []
    }
    const out: AgentTurn[] = []
    for (const item of sessions.timelineOf(sessionId)) {
      if (item.kind === 'user') {
        // A turn is sent as one prompt ending in `[user] <question>`; everything before it is the
        // preamble and the tool catalogue. Continuation prompts carry a tool result instead and
        // belong to the turn already open.
        //
        // A relayed conversation is the other shape (RLY-5-104): the app records the question the
        // person typed on the `user` channel and nothing else — the preamble and every tool result
        // go to the runner only — so there is no `[user]` marker to find, and reading it as a
        // continuation dropped every question. The thread came back empty, which is what opening
        // a 빠른 검색 from 에이전트 관리 showed.
        const m = /\[user\]\s*([\s\S]*)$/.exec(item.text)
        const question = (m?.[1] ?? (opts.plainQuestions ? item.text : '')).trim()
        if (!question) continue
        out.push({
          question,
          answer: '',
          runId: null,
          toolCalls: [],
          steps: [],
          proposals: [],
          navigation: null,
          refusalCategory: null,
          phase: null,
          at: 0,
        })
        continue
      }
      if (item.kind !== 'assistant' || !out.length) continue
      const text = item.text.trim()
      if (!text || isToolCallText(text)) continue
      const turn = out[out.length - 1]!
      turn.answer = turn.answer ? `${turn.answer}\n${text}` : text
    }
    return out
  }

  /** A tool call the loop already acted on, not prose meant for the user. */
  function isToolCallText(text: string): boolean {
    if (!text.startsWith('{')) return false
    try {
      const v = JSON.parse(text)
      return !!v && typeof v === 'object' && typeof (v as any).tool === 'string'
    } catch {
      return false
    }
  }

  /**
   * @param opts.allowWrites  Offer the model the write tools as well.
   *
   * Off by default, and the default is about the surface rather than about safety: a write always
   * stops at a preview the server stores, so the risk is not an unapproved change but a proposal
   * left in a view with no way to answer it. Only callers that render the approval box turn it on.
   * The local-runner path is unaffected — /agent/run/open hands out every tool either way.
   */
  async function ask(
    question: string,
    context: { route?: string; projectId?: string; issueCode?: string } = {},
    { allowWrites = false }: { allowWrites?: boolean } = {}
  ) {
    if (!question.trim() || busy.value) return null
    status.value = 'thinking'
    error.value = null
    pendingNavigation.value = null
    conversing.value = true
    cancelRequested = false

    // Pushed before the work starts, so the question is on screen immediately and the tool rows
    // can fill in underneath it as they happen. Waiting until the end left a spinner and nothing
    // else for the length of the turn.
    const attached = attachments.value.filter((a) => !a.file).map((a) => a.path)
    const files = attachments.value.filter((a) => a.file).map((a) => a.file as File)
    // Shown on the question's bubble (IST-7). The previews move there with them, so a blob URL is
    // not revoked here — the conversation is still showing it.
    const shown = attachments.value.map((a) => ({ name: a.name, preview: a.preview || undefined }))
    attachments.value = []
    // What the user typed is what the thread shows; the runner gets the paths folded in.
    const typed = question
    if (attached.length) {
      question = `[첨부 파일 — 아래 경로를 직접 읽어서 답하세요]\n${attached.join('\n')}\n\n${question}`
    }

    turns.value.push({
      question: typed,
      ...(shown.length ? { attachments: shown } : {}),
      answer: '',
      runId: null,
      toolCalls: [],
      steps: [],
      proposals: [],
      navigation: null,
      refusalCategory: null,
      phase: 'asking',
      at: Date.now(),
    })

    // Read back through the array to get Vue's reactive proxy. `push` stores the raw object, and
    // mutating THAT object goes around the proxy's set trap — so every live update below would be
    // invisible until some unrelated ref changed and forced a re-render. Which is exactly what
    // happened: the tool rows all appeared at once, already finished, when the turn ended.
    const turn = turns.value[turns.value.length - 1]!

    try {
      const data = usingRelayQuickChat()
        ? await askRelay(question, context, turn, files)
        : usingLocalRunner.value
          ? await askLocal(question, context, turn)
          : await post<any>('/agent/ask', { question, context, allowWrites })

      const alreadyMoved = !!turn.navigation
      turn.answer = data.answer || ''
      turn.runId = data.runId || null
      turn.toolCalls = data.toolCalls || turn.steps.map((s) => ({ name: s.tool, input: s.input }))
      turn.proposals = data.proposals || []
      turn.navigation = turn.navigation || data.navigation || null
      turn.refusalCategory = data.refusalCategory || null
      turn.phase = null
      activeRunId.value = turn.runId

      // Applied by whoever is showing the conversation, which keeps the router out of this store.
      // The palette moves the page behind itself and stays open, so the answer and the screen it
      // refers to are visible together. Skipped when the local path already moved mid-turn.
      if (turn.navigation && !alreadyMoved) pendingNavigation.value = turn.navigation

      // A turn that produced proposals is not done — it is waiting on the user. The button says
      // so, because an answer bubble that auto-dismisses would hide a pending decision.
      status.value = turn.refusalCategory
        ? 'error'
        : turn.proposals.length
          ? 'awaiting_approval'
          : 'done'
      if (turn.refusalCategory) {
        error.value = '이 요청은 안전 정책에 따라 처리할 수 없습니다.'
      }
      announce(turn.question, turn.answer, false)
      return turn
    } catch (e: any) {
      // The turn stays in the thread with whatever tool rows it managed to produce — those are
      // the record of how far it got, and dropping them hides the evidence.
      turn.phase = null
      if (e?.cancelled) {
        // Asked for, not a failure: the rows stay, the turn is marked, and the next question
        // continues the same session.
        turn.stopped = true
        status.value = 'idle'
        return turn
      }
      status.value = 'error'
      // The two failures a user can actually act on get their own wording; everything else falls
      // through to the server's message.
      if (e?.errorCode === 'AI_NOT_CONFIGURED') {
        configured.value = false
        error.value = 'AI 모델이 설정되지 않았습니다. 관리자에게 문의하세요.'
      } else if (e?.errorCode === 'AI_BUDGET_EXCEEDED') {
        error.value = '이 요청이 토큰 한도를 넘었습니다. 질문을 더 좁혀서 다시 시도해 주세요.'
      } else {
        // `agentErrorMessage` first (RLY-5-76): a refusal from the app arrives as
        // `RelayCommandRejectedError`, whose `message` is the raw `code: 문장` pair — which is how
        // `preempted: 이 대화의 이전 질문이 아직 끝나지 않았습니다.` reached the screen looking like
        // a log line. The mapper turns a known code into the sentence the issue dialog shows.
        //
        // Tauri rejects with a plain String, so `e.message` is undefined for every failure coming
        // out of the local runner — reading only that turned "Claude Code: 프로젝트 sourcePath가
        // 설정되지 않았습니다" into a blank "요청을 처리하지 못했습니다", which is the one message
        // that tells nobody anything.
        error.value =
          agentErrorMessage(e) ||
          e?.message ||
          (typeof e === 'string' && e.trim() ? e : null) ||
          '요청을 처리하지 못했습니다.'
      }
      announce(question, error.value || '', true)
      return null
    }
  }

  function projectPrefixOf(projectId: unknown): string {
    const key = String(projectId || '')
    if (!key) return ''
    const projects = useIssueStore().projects
    const byId = projects.find((p) => p.id === key)
    if (byId?.prefix) return byId.prefix
    // `?project=FON` already carries the prefix.
    return projects.find((p) => p.prefix === key)?.prefix || ''
  }

  // Working directory for the local CLI.
  //
  // The palette conversation is not tied to one issue, so there is no single right answer. The
  // order below goes from most specific to least: the project in context, then the project the
  // active organization has a source path for. Returns null when nothing is registered, which
  // lets start() fail with a message the user can act on rather than a path they never chose.
  async function resolveCwd(context: Record<string, any>): Promise<string | null> {
    // A folder picked in the palette wins over everything the context would suggest (IST-6).
    if (cwdPick.value?.path) return cwdPick.value.path
    let mappings: ProjectMapping[]
    try {
      mappings = await listProjectMappings()
    } catch {
      return null
    }
    if (!mappings.length) return null
    // A relay target names a workspace rather than a directory (RLY-3-11); the caller passes whichever
    // it gets straight back as a `cwd`, and the transport resolves it on its own side.
    return mappingTarget(pickMapping(mappings, context)) || null
  }

  /**
   * The mapping a palette turn runs in: the project picked in the palette, else the one in context,
   * else any project of the active organization. Shared with the palette's picker, so the folder it
   * shows as the default is the folder the turn actually gets.
   */
  function pickMapping(all: ProjectMapping[], context: Record<string, any>): ProjectMapping | null {
    // A relay lists a project whose folder was never chosen too; a turn started there would only
    // be refused, so it is not a candidate.
    const mappings = all.filter(mappingIsReady)
    if (!mappings.length) return null

    const orgId = useOrgStore().activeOrgId
    // Same rule the settings screen and the setup check use. Three places disagreeing about
    // which mappings count is how the check stayed silent about a folder the screen would not
    // even list.
    const inOrg = (m: ProjectMapping) => m.orgId === orgId

    // From an issue code (FON-12 → FON), else from the project in the route. `projectId` carries
    // an id on a project route and a prefix in `?project=`, so both are accepted.
    const prefix =
      cwdPick.value?.prefix ||
      String(context.issueCode || '').split('-')[0] ||
      projectPrefixOf(context.projectId)

    const byPrefix = prefix ? mappings.filter((m) => m.prefix === prefix) : []
    return byPrefix.find(inOrg) ?? byPrefix[0] ?? mappings.find(inOrg) ?? null
  }

  /**
   * Ends the child and waits for the supervisor to report it gone.
   *
   * Relaunching without the wait races a process that is still shutting down — the CLI holds its
   * own session file while it exits, and `--resume` against it comes back empty.
   */
  async function stopAndWait(id: string, timeoutMs = 8000) {
    const sessions = useAgentSessionStore()
    try {
      await sessions.stop(id)
    } catch {
      // Already gone.
    }
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      const s = sessions.sessions.get(id)
      if (!s || s.status === 'exited' || s.status === 'failed') return
      await new Promise((r) => setTimeout(r, 150))
    }
  }

  // Local path: the model runs in a CLI on this machine, the tools run on the server.
  //
  // The run is still opened server-side. That is what keeps the audit trail, the approval gate and
  // the tool-call ceiling identical whichever side the model happens to be on — the run record is
  // the contract between the two, not an artifact of the server having run the loop.
/** Waits for an interrupted turn to actually stop, so the next prompt is not sent mid-turn. */
async function waitForIdle(sessionId: string, timeoutMs = 5000): Promise<void> {
  const sessions = useAgentSessionStore()
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const s = sessions.sessions.get(sessionId)
    if (!s || s.status !== 'running') return
    await new Promise((r) => setTimeout(r, 150))
  }
}

  // ── The relay target (RLY-3-6) ───────────────────────────────────────────────
  //
  // The loop is not here. `conversation.prompt` goes to the app, the app asks the model, calls the
  // tracker's tools with its own login and holds whatever it proposes; what comes back is events.
  // So this half is three things: send the question, render the stream, and settle the turn.
  //
  // Nothing in it cancels on `beforeunload`, and that is the point of the ticket: closing the tab
  // must leave the turn running on the target computer.

  /**
   * This tab's name, read once (RLY-5-2 moved it to `agent/relay/tabs.ts`).
   *
   * Read once rather than per call because it does not change while the tab is open, and because
   * every comparison against `quick.navigate.targetTabId` / `quick.decided.decidedByTabId` has to
   * be against the same value the prompt was sent with.
   */
  const tabId = browserTabId()

  /** True when the selected target runs the quick-chat loop itself. */
  function usingRelayQuickChat(): boolean {
    const target = useAgentTargetStore()
    return target.selected?.kind === 'relay-local' && runsQuickChat(target.transport())
  }

  /** The turn the event handlers are filling in, and how to end it. */
  let relayTurn: AgentTurn | null = null
  /**
   * Turns this tab has already drawn to the end (RLY-5-24).
   *
   * `relayTurn` is cleared the moment a turn's `result` arrives, and every event after that used to
   * fall through to `observedTurn()`, which takes "no current turn" to mean "another tab is
   * talking" and opens a row for it. A trailing delta, or the same turn replayed after a
   * reconnect, therefore drew the answer a second time — two bubbles saying the same thing.
   *
   * Bounded: only the last few matter, because the only events that arrive late are the tail of a
   * turn that has just ended.
   */
  const finishedTurnIds: string[] = []
  /** The turn id this tab's own current turn is being drawn from, once an event names it. */
  let myTurnId: string | null = null
  /**
   * The conversation on screen was opened rather than asked (`openRelayConversation`).
   *
   * What it changes is one label. A turn this tab did not start is normally another tab's, but a
   * conversation reopened here is this browser's own work carrying on — calling that "다른 탭에서
   * 시작한 대화" names the wrong culprit.
   */
  let resumedConversation = false

  /** The turn an event belongs to: on the result directly, on a delta as the `streamId` prefix. */
  function turnIdOf(inner: any): string | null {
    if (typeof inner?.turnId === 'string' && inner.turnId) return inner.turnId
    const streamId = typeof inner?.streamId === 'string' ? inner.streamId : ''
    const at = streamId.indexOf(':')
    return at > 0 ? streamId.slice(0, at) : null
  }

  function rememberFinished(turnId: string | null): void {
    if (!turnId || finishedTurnIds.includes(turnId)) return
    finishedTurnIds.push(turnId)
    if (finishedTurnIds.length > 8) finishedTurnIds.shift()
  }
  /** Resolved when this tab's turn ends — with the failure to report, or null when it succeeded. */
  let settleTurn: ((failure: string | null) => void) | null = null
  /** The last `runtime.error` the app reported for this tab's turn in flight. */
  let turnError: string | null = null
  /**
   * Set by an approve until the app's follow-up turn starts. After applying, the app runs one more
   * assistant turn with the completion report, and nothing in this tab asked for it — without this
   * flag its events would be drawn as another tab's turn.
   */
  let followUpPending = false
  /** That follow-up turn once it has started. No settle promise waits on it; its end sets `status`. */
  let followUpTurn: AgentTurn | null = null
  /** Proposal ids already decided, by any tab. A replayed `quick.proposal` for one is not offered again. */
  const decidedProposals = new Set<string>()
  let relaySubscriptions: Unsubscribe[] = []
  /** The conversation the subscriptions above are attached to. */
  let subscribedTo: string | null = null
  /**
   * A turn this tab is watching rather than running (RLY-5-2, 고아 턴).
   *
   * Every tab subscribed to the conversation hears the events of a turn another tab started. The
   * options were to **render it read-only** or to **adopt it** — take over the settle promise, the
   * status and the cancel button as if this tab had asked. Adoption is not trivial: two tabs would
   * both claim ownership of one turn, `ask()` would have to be resumable from the middle, and
   * `cancel()` would end a turn the person in front of the other tab is waiting for. So this is the
   * smaller half: the stream is drawn, the turn is labelled as somebody else's, and there is no
   * settle promise because nothing in this tab is waiting on one. Its proposals are still
   * answerable — any tab may decide, which is what `quick.decided` then tells the others.
   */
  let foreignTurn: AgentTurn | null = null
  /**
   * The turn that is holding each proposal, by proposal id (RLY-5-126).
   *
   * A decision is reported afterwards as a `quick.tool-result` whose `toolCallId` is the proposal's
   * id and which names **no turn** — the turn ended when it stopped to ask. `observedTurn` rightly
   * refuses an event it cannot attribute (RLY-5-24), so the outcome of 승인하고 적용 was dropped:
   * the box went away and nothing said what had been applied, or that applying failed. This is how
   * the outcome still finds the turn that asked, live or replayed after a reload.
   */
  const proposalTurns = new Map<string, AgentTurn>()
  /**
   * Set when a proposal this tab was showing was decided somewhere else. The palette reads it to
   * say 다른 탭에서 처리됨 instead of leaving an approval box that can no longer be answered.
   */
  const decidedElsewhere = ref(false)

  async function askRelay(
    question: string,
    context: Record<string, any>,
    turn: AgentTurn,
    files: File[] = [],
  ) {
    const target = useAgentTargetStore()
    const transport = target.transport()
    if (!runsQuickChat(transport)) throw new Error(i18n.global.t('agent.target.unsupported'))
    // A `wks_` workspace or a `fld_` folder (IST-6). Read once: a conversation keeps the folder it
    // was started in, and `start` may run again below to recover a lost one.
    const workspaceId = (await resolveCwd(context)) || undefined

    const start = () =>
      transport.startQuickChat({
        orgId: useOrgStore().activeOrgId || '',
        runnerId: selectedRunnerId.value || '',
        model: selectedModel.value,
        permissionMode: permissionMode.value,
        title: Array.from(question.trim()).slice(0, 80).join(''),
        workspaceId,
      })
    // A picked runner is a new conversation; the old one keeps the runner it was started with.
    const picked = selectedRunnerId.value || ''
    if (!quickConversationFor(relayConversationId.value, relayConversationRunnerId.value, picked)) {
      await unsubscribeRelay()
      relayConversationId.value = null
    }
    if (!relayConversationId.value) {
      relayConversationId.value = await start()
      relayConversationRunnerId.value = picked
    }
    let conversationId = relayConversationId.value

    await subscribeRelay(transport, conversationId)
    resumedConversation = false
    relayTurn = turn
    followUpPending = false
    turnError = null
    turn.phase = 'asking'
    decidedElsewhere.value = false

    const settled = new Promise<string | null>((resolve) => {
      settleTurn = resolve
    })
    conversationId = await sendQuickPromptRecovering({
      conversationId,
      // Uploaded inside `send`: the app only resolves ids uploaded to the conversation they are
      // sent in, so a recovery that starts a fresh conversation uploads them again there.
      send: async (id) => {
        await tellEffort(transport, id)
        return transport.sendQuickPrompt(id, question, tabId, await uploadFiles(files, id))
      },
      start,
      resubscribe: async (id) => {
        await unsubscribeRelay()
        await subscribeRelay(transport, id)
        relayTurn = turn
      },
    })
    relayConversationId.value = conversationId
    relayConversationRunnerId.value = picked
    // A failed turn (model, tracker, step cap…) is thrown so `ask` shows it as an error rather than
    // as an empty answer.
    const failure = await settled
    if (failure) throw new Error(failure)

    return {
      answer: turn.answer,
      runId: null,
      toolCalls: turn.steps.map((s) => ({ name: s.tool, input: s.input })),
      proposals: turn.proposals,
      navigation: turn.navigation,
      refusalCategory: null,
    }
  }

  /**
   * The files this tab sent in the current quick chat, by the `att_` id the app gave them (IST-17).
   *
   * An issue the agent creates names its files by that id; the bytes never reach the server, so
   * the browser that approves the creation is the one that uploads them to the issue.
   */
  const chatFiles = new Map<string, File>()

  // The effort the quick conversation was last told (IST-111). `conversation.start` carries none,
  // so a pick reaches the app as `conversation.set-effort` ahead of the prompt it applies to.
  let effortSent: { id: string; effort: string } | null = null
  async function tellEffort(transport: AgentTransport, conversationId: string) {
    const effort = selectedEffort.value
    // A new conversation already starts at the project's or runner's default.
    if (effortSent?.id === conversationId ? effortSent.effort === effort : !effort) return
    await transport.setSessionEffort(conversationId, effort)
    effortSent = { id: conversationId, effort }
  }

  /** Stages each file into `conversationId` on the app and answers the `att_` ids (IST-7). */
  async function uploadFiles(files: File[], conversationId: string): Promise<string[]> {
    const ids: string[] = []
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer())
      let binary = ''
      // Chunked: `String.fromCharCode(...bytes)` blows the argument limit on anything sizeable.
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      }
      const id = await stageDroppedFile(file.name, btoa(binary), {
        mime: file.type || undefined,
        conversationId,
      })
      chatFiles.set(id, file)
      ids.push(id)
    }
    return ids
  }

  async function subscribeRelay(transport: AgentTransport, conversationId: string) {
    if (subscribedTo === conversationId) return
    await unsubscribeRelay()
    relaySubscriptions = [
      await transport.subscribe('quick/tool-result', conversationId, onToolResult),
      await transport.subscribe('quick/proposal', conversationId, onProposal),
      await transport.subscribe('quick/navigate', conversationId, onNavigate),
      // RLY-5-2. Somebody decided — possibly in this tab, possibly not.
      await transport.subscribe('quick/decided', conversationId, onDecided),
      await transport.subscribe('session/event', conversationId, onStream),
    ]
    subscribedTo = conversationId
  }

  function resetTurnTracking() {
    myTurnId = null
    finishedTurnIds.length = 0
  }

  async function unsubscribeRelay() {
    for (const off of relaySubscriptions) off()
    relaySubscriptions = []
    subscribedTo = null
    foreignTurn = null
    proposalTurns.clear()
    decidedProposals.clear()
    followUpPending = false
    followUpTurn = null
    resetTurnTracking()
  }

  /**
   * The turn an incoming event belongs to: this tab's own, or a read-only view of another tab's.
   *
   * `null` only when nothing is subscribed, which means the event is not ours to draw.
   */
  function observedTurn(turnId?: string | null): AgentTurn | null {
    if (relayTurn) return relayTurn
    if (!subscribedTo) return null
    // The turn the app runs after this tab approved: this tab's own, as a new turn under the old
    // one. Not the tail of a turn already drawn, which still counts as nobody's.
    const drawn = !!turnId && (finishedTurnIds.includes(turnId) || turnId === myTurnId)
    if (followUpPending && !drawn) {
      followUpPending = false
      turns.value.push({
        question: i18n.global.t('agentAsk.approve'),
        answer: '',
        runId: null,
        toolCalls: [],
        steps: [],
        proposals: [],
        navigation: null,
        refusalCategory: null,
        phase: 'asking',
        at: Date.now(),
      })
      // The reactive proxy, not the raw object — see `ask`.
      relayTurn = followUpTurn = turns.value[turns.value.length - 1]!
      turnError = null
      status.value = 'thinking'
      return relayTurn
    }
    // A row that says "다른 탭에서 시작한 대화" is a claim about another tab, and it needs evidence:
    // a turn id this tab has not drawn. Without one the event is simply unattributable — the tail
    // of a turn that just ended, a tool result with no turn on it — and inventing a row for it drew
    // the answer a second time (RLY-5-24).
    if (!turnId || finishedTurnIds.includes(turnId) || turnId === myTurnId) return null
    if (foreignTurn) return foreignTurn
    foreignTurn = {
      question: i18n.global.t(resumedConversation ? 'agentAsk.resumedTurn' : 'agentAsk.foreignTurn'),
      answer: '',
      runId: null,
      toolCalls: [],
      steps: [],
      proposals: [],
      navigation: null,
      refusalCategory: null,
      phase: null,
      at: Date.now(),
      foreign: true,
    }
    turns.value.push(foreignTurn)
    return foreignTurn
  }

  /** One settled tool call. The row appears as the app reports it, not when the turn ends. */
  function onToolResult(event: any) {
    if (!event) return
    // The outcome of a decision names the proposal, not a turn (RLY-5-126). Its turn has ended, so
    // the row is added without touching `phase` — a finished turn must not start looking busy again.
    const decided = typeof event.toolCallId === 'string' ? proposalTurns.get(event.toolCallId) : undefined
    const turn = decided ?? observedTurn(turnIdOf(event))
    if (!turn) return
    // `<tool> · <detail>` — split at the first separator only, so a detail (an error sentence) that
    // contains one stays whole. An applied decision reads `<tool> · 적용됨`.
    const summary = String(event.summary || '')
    const at = summary.indexOf(' · ')
    const tool = at < 0 ? summary : summary.slice(0, at)
    const detail = at < 0 ? '' : summary.slice(at + 3)
    turn.steps.push({
      tool: tool || 'tool',
      // Shown as the row's subject, the way the pre-RLY-5-66 `tool` channel's detail is.
      input: event.ok && detail ? { subject: detail } : {},
      result: detail ? { summary: detail } : null,
      error: event.ok ? null : detail || event.summary || '',
      status: event.ok ? 'done' : 'failed',
    })
    if (!decided) turn.phase = 'tool'
  }

  /** A write the app is holding. Rendered by the same approval box as a run's proposals. */
  function onProposal(event: any) {
    // A replay of one that was already decided, which must not come back as an open box.
    if (event?.proposalId && decidedProposals.has(event.proposalId)) return
    const turn = event ? observedTurn(turnIdOf(event)) : null
    if (!turn) return
    decidedElsewhere.value = false
    if (event.proposalId) proposalTurns.set(event.proposalId, turn)
    const preview = { ...(event.payload || {}) } as Record<string, any>
    // Named for the approval box (IST-17). An id this tab did not send stays an id — it cannot be
    // uploaded from here, and the box should not pretend otherwise.
    if (Array.isArray(preview.attachments)) {
      preview.attachmentNames = preview.attachments.map((id: string) => chatFiles.get(id)?.name || id)
    }
    turn.proposals.push({
      tool: event.kind,
      input: {},
      preview,
      proposalId: event.proposalId,
    })
  }

  /**
   * A held write settled — by this tab or by another one (RLY-5-2).
   *
   * The decision is applied once on the target computer (first decision wins), so what is left for
   * the other tabs is to stop offering a box that can no longer be answered. Leaving it up was the
   * actual defect: the button came back `permission_already_decided`, which reads as a failure
   * rather than as "your colleague, or your other tab, already did this".
   *
   * The box is taken off whichever turn holds it, whoever decided — one on an earlier turn is just
   * as unanswerable. One decision settles the whole run, so the turn's other proposals go with it.
   * Only a decision taken elsewhere, on the turn on screen, changes the status; the second event an
   * approved `start_issue_work` records when it launches finds nothing left to clear.
   */
  /** Clears a turn's held proposals and remembers them as decided. */
  function forgetProposals(turn: AgentTurn) {
    for (const p of turn.proposals) if (p.proposalId) decidedProposals.add(p.proposalId)
    turn.proposals = []
  }

  function onDecided(event: any) {
    if (!event?.proposalId) return
    decidedProposals.add(event.proposalId)
    const shown = !!lastTurn.value?.proposals.some((p) => p.proposalId === event.proposalId)
    for (const t of turns.value) {
      if (!t.proposals.some((p) => p.proposalId === event.proposalId)) continue
      forgetProposals(t)
    }
    if (!shown || (event.decidedByTabId && event.decidedByTabId === tabId)) return
    decidedElsewhere.value = true
    status.value = event.decision === 'allow' ? 'done' : 'idle'
  }

  /**
   * A move the agent asked for — applied **only** when this tab is the one that asked.
   *
   * Every approved browser hears every event of the conversation, so a second tab watching the
   * same quick chat would otherwise be dragged to a screen nobody there asked for (design §5).
   */
  function onNavigate(event: any) {
    if (!event || event.targetTabId !== tabId) return
    const navigation: AgentNavigation = {
      target: event.route,
      route: event.route,
      label: event.label || '',
      reason: '',
      params: (event.params || {}) as Record<string, any>,
      filters: (event.filters ?? null) as Record<string, any> | null,
    }
    if (relayTurn) relayTurn.navigation = navigation
    pendingNavigation.value = navigation
  }

  /** The model's prose, and the end of the turn. Both arrive on the conversation stream. */
  function onStream(event: any) {
    const inner = event?.event
    if (!inner) return
    // A turn this tab already finished. Anything still arriving for it is the tail of that turn,
    // not the start of another tab's — and `observedTurn()` would open a second row for it.
    const turnId = turnIdOf(inner)
    const turn = observedTurn(turnId)
    // After `observedTurn`, which may have just opened the follow-up turn as this tab's own.
    if (relayTurn && turnId) myTurnId = turnId
    if (!turn) return
    if (applyRelayChannel(turn, inner)) return
    // `runtime.error` (model, tracker, step cap…). Shown at once — `native_confirm_required` is a
    // question to the user, not the end of the turn — and reported again if the turn then fails.
    if (inner.type === 'raw') {
      if (turn !== foreignTurn && inner.text) error.value = turnError = String(inner.text)
      return
    }
    if (inner.type !== 'result') return
    turn.phase = null
    // Another tab's turn ends here and nothing in this tab was waiting on it: no settle promise to
    // resolve, no status to change. Only the next foreign turn gets its own row.
    rememberFinished(turnId ?? myTurnId)
    if (turn === foreignTurn) {
      foreignTurn = null
      return
    }
    const failure = inner.is_error ? turnError || i18n.global.t('agentAsk.failed') : null
    turnError = null
    relayTurn = null
    myTurnId = null
    // Nothing awaits the follow-up turn, so its end is what settles the status.
    if (turn === followUpTurn) {
      followUpTurn = null
      if (failure) error.value = failure
      status.value = failure ? 'error' : turn.proposals.length ? 'awaiting_approval' : 'done'
      return
    }
    const settle = settleTurn
    settleTurn = null
    settle?.(failure)
  }

  async function askLocal(question: string, context: Record<string, any>, turn: AgentTurn) {
    const sessions = useAgentSessionStore()

    const opened = await post<any>('/agent/run/open', { question, context })
    const runId: string | null = opened?.runId || null
    turn.runId = runId

    // A CLI process does not outlive much — it exits on idle timeouts, on app restarts, on its own
    // errors. Continuing the conversation should not require the user to notice that and press
    // 새 대화: as long as they have not asked for a new conversation, this one continues.
    //
    // Resume first, start second. `resume_session` reattaches through the CLI's own --resume, so
    // the model keeps the thread the user is looking at. Starting fresh keeps the transcript on
    // screen but not in the model, which is the outcome worth avoiding when it is avoidable.

    // A mode the child refused in place only reaches it as a launch argument, so the process has
    // to go. Done here, at the start of a turn, where nothing is in flight to lose — and consumed
    // whether or not there is a process, since a session started from here launches with it.
    const relaunch = modeRestartPending.value
    modeRestartPending.value = false
    if (localSessionId.value) {
      const existing = sessions.sessions.get(localSessionId.value)
      const dead = !!existing && (existing.status === 'exited' || existing.status === 'failed')
      if (!existing) {
        localSessionId.value = null
      } else if (dead || relaunch) {
        // Resume replays the stored session record, so a session created while this loop still
        // withheld MCP would come back without it. A session that does not already match is not
        // worth its context.
        if ((existing as any).connectMcp === false) {
          localSessionId.value = null
        } else {
          if (!dead) await stopAndWait(localSessionId.value)
          const stopped = sessions.sessions.get(localSessionId.value!)
          if (stopped && isResumable(stopped)) {
            try {
              // The mode rides along as a launch argument. Without it the relaunched child comes
              // back under the mode the session record still names — the one being replaced.
              await sessions.resume(
                localSessionId.value!,
                relaunch ? permissionMode.value : undefined,
              )
            } catch {
              // The CLI refused to reattach — its own session store may have rotated. A fresh
              // process is still better than refusing to answer.
              localSessionId.value = null
            }
          } else {
            localSessionId.value = null
          }
        }
      }
    }

    const runner = runners.value.find((r) => r.id === selectedRunnerId.value)
    const cwd = await resolveCwd(context)

    // A runner with no session protocol gets a fresh process per turn instead.
    if (runner && !runner.streamable) {
      const out = await runLocalAgentLoop({
        send: oneShotSender({
          issueCode: PALETTE_SESSION_CODE,
          runnerId: runner.id,
          model: selectedModel.value,
          cwd,
        }),
        runId,
        systemPrompt: opened?.systemPrompt || '',
        tools: opened?.tools || [],
        question,
        onStep: (step, index) => {
          turn.steps[index] = { ...step }
          if (step.tool === 'navigate_to' && step.status === 'done' && step.result) {
            turn.navigation = step.result as AgentNavigation
            pendingNavigation.value = turn.navigation
          }
        },
        onPhase: (phase) => { turn.phase = phase === 'done' ? null : phase },
      })
      return await closeRun(runId, out)
    }

    // A reload kills the loop that was driving a turn, but not the process it was driving. What is
    // left behind is a session mid-turn, waiting on a tool result from a page that no longer
    // exists — it will never finish, and a prompt sent into it lands behind that stall. So the
    // session is checked before it is reused: interrupt a turn nobody is listening to, and drop
    // the id entirely if the process is gone, which starts a fresh session instead of talking to
    // something that cannot answer.
    if (localSessionId.value) {
      const live = sessions.sessions.get(localSessionId.value)
      if (!live || live.status === 'exited' || live.status === 'failed') {
        localSessionId.value = null
      } else if (live.status === 'running') {
        try {
          await sessions.interrupt(localSessionId.value)
          await waitForIdle(localSessionId.value)
        } catch {
          // Could not be interrupted — start over rather than queue behind a stalled turn.
          localSessionId.value = null
        }
      }
    }

    if (!localSessionId.value) {
      const s = await sessions.start({
        issueCode: PALETTE_SESSION_CODE,
        // Without this the session is labelled with the first line of what is actually sent —
        // the system preamble — so every palette conversation appeared under the same name and
        // the list could not say which question started which.
        title: Array.from(question.trim()).slice(0, 80).join(''),
        runnerId: selectedRunnerId.value!,
        model: selectedModel.value,
        // Required even though every tool this loop calls runs on the server: CLI runners with
        // cwdRequired (Claude Code among them) refuse to start without a working directory, and
        // the desktop only permits directories registered as a project source.
        cwd,
        permissionMode: permissionMode.value || undefined,
        // Without this the runner reaches this product through whatever issue-tracker MCP its
        // own config names, which points wherever that config says — a session attached to a
        // local server answered out of production that way. Isolation plus the injected server
        // below leaves exactly one MCP route: the server the desktop is connected to.
        isolated: true,
        // Always, regardless of the app setting: a palette conversation must be able to work the
        // connected server's issues and documents directly, not only through the prompt tools.
        connectMcp: true,
      } as any)
      localSessionId.value = s.id
    }

    const sessionId = localSessionId.value
    const send = sessionSender(sessionId)
    // Where this turn's own activity starts in the session timeline, so the conversation can show
    // the runner's tool calls and thinking as they happen — not only the server-side tool rows.
    turn.liveSessionId = sessionId
    turn.liveFrom = sessions.timelineOf(sessionId).length
    turn.liveTo = undefined

    let out: LocalLoopResult
    try {
      out = await runLocalAgentLoop({
        // Checked on both sides of the wait: a cancel that lands mid-reply is honoured before the
        // reply is parsed into another tool call.
        send: async (prompt) => {
          if (cancelRequested) throw new TurnCancelled()
          const text = await send(prompt)
          if (cancelRequested) throw new TurnCancelled()
          return text
        },
        runId,
        systemPrompt: opened?.systemPrompt || '',
        tools: opened?.tools || [],
        question,
        // Same object the loop mutates, spliced in by index so a row goes running → done in place.
        onStep: (step, index) => {
          turn.steps[index] = { ...step }
          // Move the page the moment the tool resolves, not after the closing sentence. The agent
          // narrates in the past tense ("문서관리 화면을 열었습니다"), so waiting until the answer
          // arrives means the claim is on screen before it is true.
          if (step.tool === 'navigate_to' && step.status === 'done' && step.result) {
            turn.navigation = step.result as AgentNavigation
            pendingNavigation.value = turn.navigation
          }
        },
        onPhase: (phase) => {
          turn.phase = phase === 'done' ? null : phase
        },
      })
    } catch (e) {
      turn.liveTo = sessions.timelineOf(sessionId).length
      if ((e as any)?.cancelled && runId) {
        // Best effort: the run record should say the user ended it, not sit open forever.
        void post(`/agent/run/${runId}/close`, {
          answer: '',
          steps: turn.steps.map((s) => ({ tool: s.tool, input: s.input })),
          stoppedBy: 'interrupted',
        }).catch(() => {})
      }
      throw e
    }
    turn.liveTo = sessions.timelineOf(sessionId).length

    // The server closes the run: it is the only side that knows whether a proposal is waiting.
    return await closeRun(runId, out)
  }

  /**
   * Ends the turn in flight. The runner is interrupted, which keeps its process and context, and
   * the loop stops at the next step instead of feeding the interrupted reply back as a tool call.
   */
  async function cancel() {
    if (!busy.value) return
    cancelRequested = true
    // The relay target's loop is on the other computer, so stopping it is a command rather than a
    // flag. The turn settles when the app reports the interrupted `turn.ended`.
    if (usingRelayQuickChat() && relayConversationId.value) {
      const transport = useAgentTargetStore().transport()
      if (runsQuickChat(transport)) {
        try {
          await transport.interruptQuickChat(relayConversationId.value)
        } catch {
          // Already idle, or the app went away — the turn is settled either way when it reports.
        }
      }
      return
    }
    const id = localSessionId.value
    if (!id) return
    try {
      await useAgentSessionStore().interrupt(id)
    } catch {
      // Already idle — the loop's own check ends the turn.
    }
  }

  // The server closes the run whichever transport ran it: it is the only side that knows whether
  // a proposal is waiting, and a client reporting "nothing to approve" about itself is not
  // something to take at face value.
  async function closeRun(runId: string | null, out: LocalLoopResult) {
    const closed = await post<any>(`/agent/run/${runId}/close`, {
      answer: out.answer,
      steps: out.steps.map((s) => ({ tool: s.tool, input: s.input })),
      stoppedBy: out.stoppedBy,
    })

    return {
      runId,
      answer: out.answer,
      stopReason: out.stoppedBy,
      refusalCategory: null,
      navigation: out.steps.find((s) => s.tool === 'navigate_to')?.result || null,
      toolCalls: out.steps.map((s) => ({ name: s.tool, input: s.input })),
      proposals: closed?.proposals || [],
      usage: {},
      steps: out.steps.length,
    }
  }

  function consumeNavigation(): AgentNavigation | null {
    const nav = pendingNavigation.value
    pendingNavigation.value = null
    return nav
  }

  function dismissNavigation() {
    pendingNavigation.value = null
  }

  // Apply what the user approved. The request carries only the run id — the changes come from
  // the proposals the server stored when it showed the preview, so what is applied cannot differ
  // from what was shown.
  async function approveRun(runId: string) {
    const data = await post<any>(`/agent/runs/${runId}/approve`, {})
    status.value = 'done'
    // The lists behind the palette reload on the mutation counter, as after any CRUD.
    useIssueStore().bumpIssueMutation()
    await loadRun(runId)
    await applyApproved(Array.isArray(data?.applied) ? data.applied : [])
    return data
  }

  // IST-2 — what an approved change leaves the client to finish.
  //
  // Both halves live on this side because the server cannot do either: the runners are on this
  // machine, and the screen behind the palette is ours. The server applied the proposals in the
  // order the model made them, so a `start_issue_work` that named a code the preview could only
  // predict is resolving an issue `create_issue_with_setup` has already created.
  async function applyApproved(applied: { tool: string; result: any }[]) {
    // The issue opens behind the palette rather than in front of it: the conversation is still
    // the thing being used, and the created issue is the evidence, not the next task.
    // A CRM ticket is an issue too, so it opens the same way.
    const createdCode = applied.find(
      (a) => (a.tool === 'create_issue_with_setup' || a.tool === 'create_ticket') && a.result?.issue?.code
    )?.result.issue.code as string | undefined

    if (createdCode) {
      pendingNavigation.value = {
        target: 'issue_detail',
        route: 'issue-detail',
        label: createdCode,
        reason: i18n.global.t('agentAsk.work.opened', { code: createdCode }),
        params: { code: createdCode },
        filters: null,
      }
    }

    for (const a of applied) {
      if (a.tool !== 'start_issue_work' || !a.result?.issueCode) continue
      try {
        await startIssueWork(a.result as StartIssueWorkDirective)
      } catch (e: any) {
        // The change itself landed — only the launch did not. Saying which is the difference
        // between "retry the approval" and "go and register a source folder".
        error.value = i18n.global.t('agentAsk.work.startFailed', {
          code: a.result.issueCode,
          error: e?.message || (typeof e === 'string' ? e : String(e)),
        })
        status.value = 'error'
      }
    }

    // IST-19 — the batch form. One issue failing must not stop the others, so every launch is
    // attempted and the failures, the server's (not found, not visible) and ours (no source
    // folder, no runner), are reported together once the batch is through.
    for (const a of applied) {
      if (a.tool !== 'start_issues_work') continue
      const failed: string[] = (Array.isArray(a.result?.failed) ? a.result.failed : []).map(
        (f: { issueCode: string; error: string }) => `${f.issueCode}: ${f.error}`,
      )
      const started: StartIssueWorkDirective[] = Array.isArray(a.result?.started) ? a.result.started : []
      for (const d of started) {
        try {
          await startIssueWork(d)
        } catch (e: any) {
          failed.push(`${d.issueCode}: ${e?.message || (typeof e === 'string' ? e : String(e))}`)
        }
      }
      if (failed.length) {
        error.value = i18n.global.t('agentAsk.work.someFailed', {
          n: failed.length,
          list: failed.join(', '),
        })
        status.value = 'error'
      }
    }
  }

  /**
   * Approve whatever the last turn is holding, wherever it is held.
   *
   * Two stores of proposals, decided two ways: the server's run record (`/agent/runs/:id/approve`)
   * and the relay app's own (`quick.approve`). The screen asks the same question either way, so
   * the branch is here rather than in the palette.
   *
   * `start_issue_work` is the one approved change that does not finish on the server — it launches
   * work on the target computer — so it is sent as its own command, once per proposal.
   */
  async function approveCurrent() {
    const turn = lastTurn.value
    const held = turn?.proposals.filter((p) => p.proposalId) ?? []
    if (!held.length) {
      const runId = turn?.runId
      if (!runId) return null
      return approveRun(runId)
    }
    const transport = useAgentTargetStore().transport()
    if (!runsQuickChat(transport) || !relayConversationId.value) return null
    const conversationId = relayConversationId.value

    // One decision settles the run the proposals came from, so the first is the one that is sent.
    // The tab id rides along so the other tabs can tell this decision from their own (RLY-5-2).
    await transport.approveQuickProposal(conversationId, held[0]!.proposalId!, 'allow', tabId)
    // The app has applied the run by the time this returns; the lists behind the palette reload
    // on the mutation counter, as after any CRUD.
    useIssueStore().bumpIssueMutation()
    await attachChatFiles(held)
    for (const proposal of held) {
      if (proposal.tool !== 'start_issue_work' && proposal.tool !== 'start_issues_work') continue
      await transport.startQuickIssueWork(conversationId, proposal.proposalId!, tabId)
    }
    status.value = 'done'
    return { applied: held.map((p) => ({ tool: p.tool, result: p.preview })) }
  }

  /**
   * IST-17 — uploads the chat files an approved creation named to the issue it created.
   *
   * The app reports an apply without its result, so the issue is found under the code the preview
   * predicted and checked against the previewed title first: an issue someone else created in
   * between would take that code, and must not receive these files. The issue itself has landed
   * either way, so a failure here is reported rather than thrown.
   */
  async function attachChatFiles(proposals: AgentProposal[]) {
    const failed: string[] = []
    for (const p of proposals) {
      if (p.tool !== 'create_issue_with_setup' && p.tool !== 'create_ticket') continue
      const ids: string[] = Array.isArray(p.preview?.attachments) ? p.preview.attachments : []
      if (!ids.length) continue
      const code = String(p.preview?.wouldCreateCode || '')
      const title = p.preview?.title ?? p.preview?.wouldCreateTicket?.title
      const files = ids.map((id) => chatFiles.get(id)).filter((f): f is File => !!f)
      try {
        if (files.length < ids.length) {
          throw new Error(i18n.global.t('agentAsk.attach.missing', { n: ids.length - files.length }))
        }
        const issue = code ? await get<any>(`/issues/${encodeURIComponent(code)}`, { silent: true }) : null
        if (!issue?.id || issue.title !== title) throw new Error(i18n.global.t('agentAsk.attach.notFound'))
        await useIssueStore().uploadAttachments(issue.id, files, issue.projectId)
      } catch (e: any) {
        failed.push(`${code}: ${e?.message || String(e)}`)
      }
    }
    if (failed.length) {
      error.value = i18n.global.t('agentAsk.attach.failed', { list: failed.join(', ') })
    }
  }

  /** The other half of [`approveCurrent`]. */
  async function rejectCurrent(reason?: string) {
    const turn = lastTurn.value
    const held = turn?.proposals.filter((p) => p.proposalId) ?? []
    if (!held.length) {
      const runId = turn?.runId
      if (!runId) return null
      return rejectRun(runId, reason)
    }
    const transport = useAgentTargetStore().transport()
    if (!runsQuickChat(transport) || !relayConversationId.value) return null
    await transport.approveQuickProposal(
      relayConversationId.value,
      held[0]!.proposalId!,
      'deny',
      tabId,
    )
    status.value = 'idle'
    return { rejected: held.length }
  }

  async function rejectRun(runId: string, reason?: string) {
    const data = await post<any>(`/agent/runs/${runId}/reject`, { reason: reason || null })
    status.value = 'idle'
    await loadRun(runId)
    return data
  }

  async function loadRun(runId: string) {
    const data = await get<any>(`/agent/runs/${runId}`, { silent: true })
    runStatus.value = data?.record?.status || null
    runEvents.value = data?.record?.events || []
    runTokenUsage.value = data?.record?.tokenUsage || null
    runProposals.value = data?.record?.proposals || []
    void loadToolInfo()
    return data
  }

  function reset() {
    status.value = 'idle'
    error.value = null
    turns.value = []
    pendingNavigation.value = null
    activeRunId.value = null
    runEvents.value = []
    runStatus.value = null
    runTokenUsage.value = null
    runProposals.value = []
    decidedElsewhere.value = false
  }

  // Ends the resident CLI process. Clearing the visible thread without this would leave the model
  // still holding every previous turn — the next question would be answered in a context the user
  // believes they discarded, and the process would leak.
  /**
   * Starts the palette conversation as a work session and sends the first message.
   *
   * Everything after this — follow-ups, permissions, model and mode — goes through the work dialog
   * the palette draws, exactly as it does for an issue. The folder is the palette's pick (IST-6),
   * resolved the same way the quick path resolves it; empty lets the app use its default folder.
   */
  async function startWork(
    question: string,
    context: Record<string, any>,
    files: File[] = [],
    shown?: SentAttachment[],
  ): Promise<boolean> {
    const text = question.trim()
    if (!text || !selectedRunnerId.value) return false
    const sessions = useAgentSessionStore()
    error.value = null
    status.value = 'thinking'
    try {
      const s = await sessions.start({
        issueCode: PALETTE_SESSION_CODE,
        runnerId: selectedRunnerId.value,
        model: selectedModel.value || '',
        cwd: (await resolveCwd(context)) || undefined,
        permissionMode: permissionMode.value || undefined,
        title: Array.from(text).slice(0, 80).join(''),
      })
      // Before the first prompt, so the first turn already runs at it (IST-111).
      if (selectedEffort.value) await sessions.setEffort(s.id, selectedEffort.value)
      workSessionId.value = s.id
      conversing.value = true
      // Uploaded into the conversation just started: the app only resolves ids sent where they live.
      const ids: string[] = []
      for (const file of files) {
        ids.push(await stageDroppedFile(file.name, await toBase64(file), {
          mime: file.type || undefined,
          conversationId: s.id,
        }))
      }
      await sessions.send(s.id, text, ids, ids.length ? shown : undefined)
      status.value = 'idle'
      return true
    } catch (e: any) {
      status.value = 'error'
      error.value = agentErrorMessage(e) || String(e)
      return false
    }
  }

  /** Reopens a palette work session — from 이전 대화, the sidebar, or 에이전트 관리. */
  function openWorkSession(sessionId: string) {
    workSessionId.value = sessionId
    conversing.value = true
    error.value = null
    // The dialog's runner picker names the runner the next message goes to (IST-46). Left on the
    // palette's last pick, a reopened conversation on another runner would read as a pending
    // switch and its next message would start a new conversation instead of continuing this one.
    const sessions = useAgentSessionStore()
    const runnerId = (sessions.sessions.get(sessionId) ?? sessions.list.find((s) => s.id === sessionId))?.runnerId
    if (runnerId) {
      selectedRunnerId.value = runnerId
      runnerPinned.value = true
    }
  }

  async function newConversation() {
    const id = localSessionId.value
    // Left running, like a relay quick chat: 새 대화 is a new conversation, not a stop. The old one
    // stays in 이전 대화 and the sidebar, and ending it here would end a turn left on purpose.
    workSessionId.value = null
    archiveCurrent()
    localSessionId.value = null
    // A new quick chat is a new conversation on the target computer; the old one is left alone.
    // Stopping it here would end a turn the user walked away from on purpose, which is the thing
    // moving the loop into the app was for.
    relayConversationId.value = null
    relayConversationRunnerId.value = null
    chatFiles.clear()
    void unsubscribeRelay()
    reset()
    if (!id) return
    try {
      await useAgentSessionStore().stop(id)
    } catch {
      // Already gone — the process may have exited on its own.
    }
  }

  return {
    conversing,
    workSessionId,
    startWork,
    openWorkSession,
    archive,
    resumeConversation,
    status,
    configured,
    error,
    turns,
    runners,
    selectedRunnerId,
    pickRunner,
    selectedModel,
    runnerModels,
    selectedEffort,
    runnerEfforts,
    permissionMode,
    pickPermissionMode,
    attachments,
    addAttachments,
    removeAttachment,
    localSessionId,
    usingLocalRunner,
    addFiles,
    cwdPick,
    cwdMappings,
    loadCwdMappings,
    pickCwd,
    pickMapping,
    lastTurn,
    busy,
    pendingNavigation,
    activeRunId,
    runEvents,
    runStatus,
    runTokenUsage,
    runProposals,
    toolReversible,
    toolIrreversibleReason,
    relayConversationId,
    usingRelayQuickChat,
    browserTabId: () => tabId,
    decidedElsewhere,
    approveCurrent,
    rejectCurrent,
    checkConfigured,
    recheckConfigured,
    beginConversation,
    openLocalSession,
    openRelayConversation,
    refreshRunners,
    ask,
    cancel,
    consumeNavigation,
    dismissNavigation,
    loadRun,
    approveRun,
    rejectRun,
    reset,
    newConversation,
  }
})

// Without this the already-instantiated store keeps running the old code after an edit, so a fix
// looks like it did nothing until a full reload.
if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useAgentAskStore, import.meta.hot))
