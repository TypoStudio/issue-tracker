// Resident agent session store.
//
// Not desktop-only: every call goes through the chosen execution target (`agentTargetStore`), so
// the same store drives the desktop shell and the relay app on this computer (RLY-2-9/10).
//
// Unlike agentJobsStore — where each turn spawns a CLI process that exits with a final
// answer — a session keeps one CLI process alive. Turns are pushed into its stdin and
// its output arrives continuously as NDJSON events, so tool calls and partial progress
// are visible while the agent is still working, and a running turn can be interrupted.
//
// Events consumed:
//   - `agent://session/update` — session metadata (status, pid, native session id)
//   - `agent://session/event`  — one raw CLI event per stdout line, normalized here
//   - `agent://widget/open`    — a site widget in an external window asking for a conversation
//                                (the retired desktop shell, which put the page context in the event)
//   - the app's widget request    — fetched with `widget_take_pending` when this window gains focus or
//                                its tab becomes visible: the app brings the window forward and sends
//                                no event to a remote page (IST-87, IST-122 D)

import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { agentCan } from '@/stores/agentTargetStore'
import { markSeen } from '@/utils/agentSeen'
import { getAgentTransport } from '@/agent/transport'
import type {
  AgentSession,
  AgentTransport,
  CliSession,
  PermissionRequest,
  SessionProtocol,
  SessionRunner,
  StartSessionArgs,
  WidgetAgentContext,
} from '@/agent/transport'
import { i18n } from '@/i18n'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { onThisServer } from '@/utils/windowSession'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import { reportSessionEnded, reportSessionRestarted } from '@/utils/agentSessionReport'
import { get } from '@/api/client'
import { invoke as tauriInvoke, isTauri } from '@/utils/tauri'

// The wire types this store used to define now belong to the transport contract. Re-exported
// here so every component that imports them from this store keeps working.
export type {
  AgentQuestion,
  AgentSession,
  AuthMethod,
  CliSession,
  PermissionOption,
  PermissionRequest,
  SessionMode,
  SessionProtocol,
  SessionRunner,
  SessionStatus,
  StartSessionArgs,
  WidgetAgentContext,
} from '@/agent/transport'

/** Protocols where the agent asks for approval mid-turn instead of being told up front. */
export function asksDuringRun(protocol: SessionProtocol | null | undefined): boolean {
  return protocol === 'acp' || protocol === 'app-server'
}

/**
 * Selectable `--permission-mode` values.
 *
 * Chosen at launch, but not fixed there: the CLI also accepts `set_permission_mode` as an
 * out-of-band control request, so widening what the agent may do takes effect from the next
 * turn without disturbing the one running. In print mode it still has no way to ask for approval
 * mid-run — a call needing a permission it lacks is denied outright and reported afterwards.
 * `manual` is omitted: it can only ask, which is impossible here, so everything is denied.
 */
export const PERMISSION_MODES = ['', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'] as const

// One icon per permission mode, shared by the quick chat and the work chat pickers. The picker is
// read at a glance while the agent is working, and a shield on every row says only "this is about
// permissions" — not which one is in force.
export const PERMISSION_ICON: Record<string, string> = {
  '': 'shield',
  plan: 'list-checks',
  acceptEdits: 'edit',
  auto: 'zap',
  dontAsk: 'play',
  bypassPermissions: 'alert',
}

/**
 * Thinking effort each protocol takes (IST-111), lowest first. Empty for a protocol with no way to
 * set it — ACP has no call for it, so the picker is not shown there.
 * - stream-json (claude): `--effort` / `apply_flag_settings.effortLevel` — `claude --help` lists these five.
 * - app-server (codex): `turn/start.effort`; the levels every current codex model advertises.
 */
export function effortLevelsFor(protocol: SessionProtocol | null | undefined): string[] {
  if (protocol === 'stream-json') return ['low', 'medium', 'high', 'xhigh', 'max']
  if (protocol === 'app-server') return ['low', 'medium', 'high', 'xhigh']
  return []
}

/** How old an end may be and still be reported when a window first sees it (IST-50). */
const LATE_END_REPORT_MS = 7 * 24 * 3600 * 1000

/** A dead session whose CLI-side history can be reattached with --resume. */
export function isResumable(s: AgentSession): boolean {
  return (s.status === 'exited' || s.status === 'failed') && !!s.nativeSessionId
}

/** A normalized entry in the session timeline. */
export interface SessionItem {
  kind:
    | 'user'
    | 'assistant'
    | 'thinking'
    | 'tool'
    | 'toolResult'
    | 'result'
    | 'error'
    | 'permission'
    | 'elided'
    | 'raw'
  /** One-line summary. For a tool call this is the most telling input value. */
  text: string
  /** tool only */
  toolName?: string
  /** Correlates a tool call with its result. */
  toolUseId?: string
  /** tool only — full input, pretty printed, shown when the row is expanded. */
  input?: string
  /** toolResult only — false when the tool reported an error */
  ok?: boolean
  /** tool only — result text, merged in once the matching tool_result arrives. */
  result?: string
  /** tool only — false when the merged result reported an error. */
  resultOk?: boolean
  /** Id of the message being streamed. Consecutive entries sharing one are appended to a
   *  single row, so token-by-token deltas render as one growing paragraph. */
  streamId?: string
  /** user only — files sent with the message, as this browser attached them (IST-7). */
  attachments?: SentAttachment[]
}

/** A file shown on the message it was sent with. `preview` is an image URL when there is one. */
export interface SentAttachment {
  name: string
  preview?: string
}

/** Cap on timeline entries kept per session. The full transcript stays on disk (session.log). */
const MAX_ITEMS = 2000
/** Entries kept from the start when the cap is hit. The opening prompt is the one row that says
 *  what the session was for, so trimming purely from the front throws away the most useful one. */
const HEAD_ITEMS = 20
/** Cap on a single expanded tool input/result. The untruncated text stays in session.log. */
const MAX_DETAIL_CHARS = 20_000

/**
 * Replaces string values that are themselves JSON with the parsed thing.
 *
 * Some tools pass structured arguments as a JSON string — AskUserQuestion sends its whole
 * `questions` array that way. Re-serializing that leaves the inner string exactly as it arrived,
 * `\uXXXX` escapes and all, so a Korean question renders as a wall of `\uc9c8\ubb38`. Parsing it
 * first is what turns it back into readable text.
 */
function decodeEmbedded(value: unknown, depth = 0): unknown {
  if (depth > 4) return value
  if (typeof value === 'string') {
    const t = value.trim()
    if (!t.startsWith('{') && !t.startsWith('[')) return value
    try {
      return decodeEmbedded(JSON.parse(t), depth + 1)
    } catch (_) {
      return value
    }
  }
  if (Array.isArray(value)) return value.map((v) => decodeEmbedded(v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = decodeEmbedded(v, depth + 1)
    }
    return out
  }
  return value
}

/** Renders a tool call's input as a short one-line hint (path, command, pattern…). */
function toolHint(input: unknown): string {
  const decoded = decodeEmbedded(input)
  if (!decoded || typeof decoded !== 'object') return ''
  const o = decoded as Record<string, unknown>
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt']) {
    const v = o[key]
    if (typeof v === 'string' && v.trim()) {
      const line = v.split('\n')[0] ?? ''
      return line.length > 120 ? `${line.slice(0, 120)}…` : line
    }
  }
  // A question the agent is putting to the user is the most telling thing its row can carry.
  const first = Array.isArray(o.questions) ? (o.questions[0] as Record<string, unknown>) : null
  const q = first && typeof first.question === 'string' ? first.question : ''
  if (q.trim()) return q.length > 120 ? `${q.slice(0, 120)}…` : q
  return ''
}

/**
 * Structured data as indented `key: value` lines rather than JSON.
 *
 * The expanded row is read by a person deciding whether the call did the right thing. Braces,
 * quotes and `\n` escapes are noise to that reader, and a multi-line command or answer escaped
 * onto one line is the thing they most need to read.
 */
function readableLines(value: unknown, indent: string): string[] {
  if (value === null || value === undefined) return [`${indent}-`]
  if (typeof value !== 'object') {
    const text = String(value)
    return text.split('\n').map((line) => `${indent}${line}`)
  }
  if (Array.isArray(value)) {
    if (!value.length) return [`${indent}-`]
    return value.flatMap((v) => {
      const lines = readableLines(v, `${indent}  `)
      // The first line takes the bullet; the rest stay under it.
      lines[0] = `${indent}- ${lines[0]!.slice(indent.length + 2)}`
      return lines
    })
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length) return [`${indent}-`]
  return entries.flatMap(([k, v]) => {
    if (v !== null && typeof v === 'object') return [`${indent}${k}:`, ...readableLines(v, `${indent}  `)]
    const text = v === null || v === undefined ? '-' : String(v)
    if (!text.includes('\n')) return [`${indent}${k}: ${text}`]
    return [`${indent}${k}:`, ...readableLines(text, `${indent}  `)]
  })
}

/** Tool input or result for the expanded view: plain text as is, anything structured as lines. */
function toolInputText(input: unknown): string {
  if (input === undefined || input === null) return ''
  try {
    const decoded = decodeEmbedded(input)
    const text = typeof decoded === 'string' ? decoded : readableLines(decoded, '').join('\n')
    return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS)}…` : text
  } catch (_) {
    return ''
  }
}

/** Flattens a CLI content block array into plain text. */
function blocksToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => {
      if (typeof b === 'string') return b
      const o = b as Record<string, unknown>
      return typeof o?.text === 'string' ? o.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

/**
 * Converts one raw CLI event into timeline entries.
 * Bookkeeping events (init, hooks, rate limits, control responses) yield nothing.
 */
/**
 * ACP `session/update` notification → timeline entries.
 * Shapes verified against gemini-cli: agent_message_chunk, agent_thought_chunk, tool_call,
 * tool_call_update. Anything else (command lists, plans) is bookkeeping and yields nothing.
 */
function normalizeAcpUpdate(update: Record<string, unknown>): SessionItem[] {
  const kind = update?.sessionUpdate
  const contentText = (c: unknown): string => {
    if (!c || typeof c !== 'object') return ''
    const o = c as Record<string, unknown>
    return typeof o.text === 'string' ? o.text : ''
  }
  if (kind === 'agent_message_chunk') {
    const text = contentText(update.content)
    return text.trim() ? [{ kind: 'assistant', text }] : []
  }
  if (kind === 'agent_thought_chunk') {
    const text = contentText(update.content)
    return text.trim() ? [{ kind: 'thinking', text }] : []
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const id = typeof update.toolCallId === 'string' ? update.toolCallId : undefined
    const title = typeof update.title === 'string' ? update.title : ''
    const status = update.status
    // A tool_call_update carries the outcome; push it as a result so it merges into the
    // call row already on the timeline.
    if (kind === 'tool_call_update' && (status === 'completed' || status === 'failed')) {
      const blocks = Array.isArray(update.content) ? (update.content as Record<string, unknown>[]) : []
      const text = blocks
        .map((b) => contentText((b as Record<string, unknown>).content))
        .filter(Boolean)
        .join('\n')
      return [{ kind: 'toolResult', toolUseId: id, ok: status === 'completed', text }]
    }
    if (kind === 'tool_call') {
      return [
        {
          kind: 'tool',
          toolUseId: id,
          toolName: typeof update.kind === 'string' ? update.kind : 'tool',
          text: title,
          input: '',
        },
      ]
    }
  }
  return []
}

/**
 * Codex app-server notification → timeline entries.
 *
 * Text and reasoning arrive as token deltas, so they are emitted with the item id as
 * streamId and merged into one row on the way in; the matching item/completed carries the
 * same text again and is therefore dropped. Tool-shaped items (commands, patches, MCP
 * calls) use the lifecycle instead: started opens the row, completed fills in its result.
 */
function normalizeCodexEvent(method: string, params: Record<string, unknown>): SessionItem[] {
  const delta = typeof params.delta === 'string' ? params.delta : ''
  const itemId = typeof params.itemId === 'string' ? params.itemId : undefined
  if (method === 'item/agentMessage/delta') {
    return delta ? [{ kind: 'assistant', text: delta, streamId: itemId }] : []
  }
  if (method === 'item/reasoning/summaryTextDelta') {
    return delta ? [{ kind: 'thinking', text: delta, streamId: itemId }] : []
  }

  const item = (params.item || {}) as Record<string, unknown>
  const id = typeof item.id === 'string' ? item.id : undefined
  const started = method === 'item/started'
  const failed = item.status === 'failed' || item.status === 'declined'
  const str = (k: string): string => (typeof item[k] === 'string' ? (item[k] as string) : '')

  if (item.type === 'commandExecution') {
    if (started) {
      return [{ kind: 'tool', toolUseId: id, toolName: 'shell', text: str('command'), input: str('cwd') }]
    }
    return [{ kind: 'toolResult', toolUseId: id, ok: !failed, text: str('aggregatedOutput') }]
  }
  if (item.type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? (item.changes as Record<string, unknown>[]) : []
    const paths = changes.map((c) => (typeof c.path === 'string' ? c.path : '')).filter(Boolean)
    if (started) {
      return [{ kind: 'tool', toolUseId: id, toolName: 'edit', text: paths.join(', ') }]
    }
    const diff = changes.map((c) => (typeof c.diff === 'string' ? c.diff : '')).filter(Boolean).join('\n')
    return [{ kind: 'toolResult', toolUseId: id, ok: !failed, text: diff }]
  }
  if (item.type === 'mcpToolCall') {
    if (started) {
      return [
        {
          kind: 'tool',
          toolUseId: id,
          toolName: `${str('server')}/${str('tool')}`,
          text: toolHint(item.arguments),
          input: toolInputText(item.arguments),
        },
      ]
    }
    return [{ kind: 'toolResult', toolUseId: id, ok: !failed, text: toolInputText(item.result) }]
  }
  // userMessage is already on the timeline from the prompt record, and agentMessage /
  // reasoning were streamed as deltas — re-emitting either would duplicate it.
  return []
}

export function normalizeEvent(ev: Record<string, unknown>): SessionItem[] {
  const type = ev?.type
  if (type === 'codex') {
    const method = typeof ev.method === 'string' ? ev.method : ''
    const params = (ev.params || {}) as Record<string, unknown>
    return method ? normalizeCodexEvent(method, params) : []
  }
  if (type === 'acp') {
    const update = ev.update
    return update && typeof update === 'object'
      ? normalizeAcpUpdate(update as Record<string, unknown>)
      : []
  }
  if (type === 'raw') {
    const text = typeof ev.text === 'string' ? ev.text : ''
    return text ? [{ kind: 'raw', text }] : []
  }
  // The relay app publishes turns and channels, not CLI frames (RLY-2-10). `streamId` is what
  // makes a run of `conversation.delta` grow one paragraph instead of stacking a row per token.
  if (type === 'relay') {
    const text = typeof ev.text === 'string' ? ev.text : ''
    const channel = typeof ev.channel === 'string' ? ev.channel : 'assistant'
    const streamId = typeof ev.streamId === 'string' ? ev.streamId : undefined
    if (channel === 'rejected') {
      // The code is the actionable part, so it decides the sentence; an unknown one still says
      // which command was refused rather than vanishing.
      const code = typeof ev.code === 'string' ? ev.code : ''
      const key = `agent.relay.rejected.${code}`
      const known = code && i18n.global.te(key)
      return [
        {
          kind: 'error',
          text: known
            ? (i18n.global.t(key) as string)
            : (i18n.global.t('agent.relay.rejected.generic', {
                code: code || 'unknown',
                message: text,
              }) as string),
        },
      ]
    }
    // RLY-5-66. The call and its answer, as the runner made them. These carry no `text` of their
    // own — the summary line is built here from the arguments, the same way a CLI `tool_use` block
    // is below — so they are read before the empty-text guard.
    if (channel === 'tool-call') {
      const truncated = ev.truncated === true
      const detail = toolInputText(ev.input)
      return [
        {
          kind: 'tool',
          toolName: typeof ev.toolName === 'string' ? ev.toolName : 'tool',
          toolUseId: typeof ev.toolUseId === 'string' ? ev.toolUseId : undefined,
          text: toolHint(ev.input),
          // The app trims before sending; `…` is what a trim looks like everywhere else here.
          input: truncated && detail ? `${detail}…` : detail,
        },
      ]
    }
    if (channel === 'tool-result') {
      // `push()` folds this into the call row by id. It only arrives over loopback: on the relayed
      // road the app leaves results out, so those rows keep their arguments and gain no output.
      return [
        {
          kind: 'toolResult',
          toolUseId: typeof ev.toolUseId === 'string' ? ev.toolUseId : undefined,
          ok: ev.ok !== false,
          // A trimmed result is no longer valid JSON, so it is shown as it came.
          text: ev.truncated === true && text ? `${text}…` : toolInputText(text),
        },
      ]
    }
    if (!text) return []
    if (channel === 'thinking' || channel === 'reasoning') {
      return [{ kind: 'thinking', text, streamId }]
    }
    if (channel === 'user') return [{ kind: 'user', text, streamId }]
    // RLY-5-64. The app sends what the runner is *doing* on its own channel, as `이름 · 인자`
    // (`bridge::text_of`). It used to fall through to the line below and be rendered as the agent
    // *speaking* — and because every tool call of a turn carried the same `streamId`, the merge
    // that makes token deltas into one growing paragraph glued them all into a single block of
    // shell. The timeline has a row for exactly this; it was simply never produced.
    // An app older than RLY-5-66 still sends the display string. The browser is served by the
    // deployment and the app is installed on the user's computer, so the two update separately —
    // this is the version skew that actually happens, and the row is better than nothing.
    if (channel === 'tool') {
      const [toolName, hint] = text.split(' · ')
      return [{ kind: 'tool', toolName: toolName || 'tool', text: hint ?? '', streamId }]
    }
    return [{ kind: 'assistant', text, streamId }]
  }
  if (type === 'system' && ev.subtype === 'permission_denied') {
    // The CLI has no interactive approval channel in print mode: it denies the call and
    // reports it. Surfaced so the user can widen the permission mode and resume.
    return [
      {
        kind: 'permission',
        toolName: typeof ev.tool_name === 'string' ? ev.tool_name : 'tool',
        text: typeof ev.message === 'string' ? ev.message : '',
      },
    ]
  }
  if (type === 'assistant') {
    const msg = ev.message as Record<string, unknown> | undefined
    const content = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : []
    const out: SessionItem[] = []
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.push({ kind: 'assistant', text: block.text })
      } else if (block?.type === 'thinking') {
        const th = typeof block.thinking === 'string' ? block.thinking : ''
        if (th.trim()) out.push({ kind: 'thinking', text: th })
      } else if (block?.type === 'tool_use') {
        out.push({
          kind: 'tool',
          toolName: typeof block.name === 'string' ? block.name : 'tool',
          toolUseId: typeof block.id === 'string' ? block.id : undefined,
          text: toolHint(block.input),
          input: toolInputText(block.input),
        })
      }
    }
    return out
  }
  if (type === 'user') {
    // Three sources share this type: tool results the CLI emits on stdout, the prompt records the
    // sidecar appends to the transcript (the CLI never echoes those back), and the turns of a
    // sub-agent the Task tool started.
    //
    // Only the middle one is the person speaking. A sub-agent's turn carries `parent_tool_use_id`,
    // and its text is the brief the parent handed it — already on screen as that tool call's own
    // input. Rendering it again in the user's bubble put words in their mouth.
    const fromSubagent = !!ev.parent_tool_use_id
    const msg = ev.message as Record<string, unknown> | undefined
    const content = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : []
    const out: SessionItem[] = []
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        if (fromSubagent) continue
        out.push({ kind: 'user', text: block.text })
      } else if (block?.type === 'tool_result') {
        // A result that is itself JSON (most MCP tools answer that way) reads like an input.
        const text = toolInputText(blocksToText(block.content))
        out.push({
          kind: 'toolResult',
          toolUseId: typeof block.tool_use_id === 'string' ? block.tool_use_id : undefined,
          ok: block.is_error !== true,
          text: text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS)}…` : text,
        })
      }
    }
    return out
  }
  // The sidecar cut the middle out of an oversized transcript. Rendered rather than skipped —
  // a replay with a silent hole reads as a shorter session than it was.
  if (type === 'elided') {
    return [{ kind: 'elided', text: '' }]
  }
  if (type === 'result') {
    if (ev.is_error === true) {
      const text = typeof ev.result === 'string' && ev.result
        ? ev.result
        : String(ev.subtype ?? 'error')
      return [{ kind: 'error', text }]
    }
    // The final text was already streamed as assistant blocks — mark the turn boundary only.
    return [{ kind: 'result', text: '' }]
  }
  return []
}

/** How long a site widget's request waits for the user's answer before it is dropped (IST-87). */
export const WIDGET_REQUEST_TTL_MS = 5 * 60_000
/** Caps on what a page may put in front of the user. The app cuts to the same lengths; the retired
 *  desktop shell does not, so they are applied here as well. */
export const WIDGET_MAX_SELECTION_CHARS = 4_000
export const WIDGET_MAX_TITLE_CHARS = 300
const WIDGET_TOKEN = /^[A-Za-z0-9_-]{1,128}$/

/** A site widget's request waiting for the user to accept or dismiss it (IST-87). */
export interface WidgetRequest {
  context: WidgetAgentContext
  /** The integration's name, from the tracker's own record of the key — not from the page. */
  widgetName: string | null
  /** Exactly what accepting puts in the composer, so the approval shows what will be used. */
  text: string
  expiresAt: number
}

function cutText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? Array.from(trimmed).slice(0, max).join('') : null
}

/**
 * The request as far as it can be checked without asking the server: addressed to this server,
 * observed on an http(s) origin by the shell, on a page of that same origin, and within the caps.
 * Null for anything else, which is dropped without a word — an error shown for a page's malformed
 * request would itself be something a page could make this window do.
 */
export function checkWidgetContext(c: WidgetAgentContext | null | undefined, ownOrigin: string): WidgetAgentContext | null {
  if (!c || typeof c !== 'object') return null
  if (c.trackerOrigin !== ownOrigin) return null
  if (typeof c.hostOrigin !== 'string' || typeof c.pageUrl !== 'string') return null
  if (typeof c.key !== 'string' || !WIDGET_TOKEN.test(c.key)) return null
  let page: URL
  try {
    page = new URL(c.pageUrl)
  } catch {
    return null
  }
  if (page.protocol !== 'http:' && page.protocol !== 'https:') return null
  if (page.origin !== c.hostOrigin) return null
  const issueCode = cutText(c.issueCode, 64)
  if (issueCode && !WIDGET_TOKEN.test(issueCode)) return null
  return {
    trackerOrigin: c.trackerOrigin,
    key: c.key,
    hostOrigin: c.hostOrigin,
    claimedHostOrigin: typeof c.claimedHostOrigin === 'string' ? c.claimedHostOrigin : '',
    pageUrl: c.pageUrl,
    pageTitle: cutText(c.pageTitle, WIDGET_MAX_TITLE_CHARS),
    issueCode,
    selection: cutText(c.selection, WIDGET_MAX_SELECTION_CHARS),
  }
}

/**
 * Whether `key` is an integration of this tracker registered for `origin`, and its name. Asked of
 * the server with the origin the shell observed, so a page cannot borrow another site's key.
 */
async function widgetKeyFor(key: string, origin: string): Promise<{ ok: boolean; name: string | null }> {
  try {
    const config = await get<{ originAllowed?: boolean; name?: string | null; projectName?: string | null }>(
      `/widget/config?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(origin)}`,
      { silent: true },
    )
    return { ok: config?.originAllowed === true, name: config?.name || config?.projectName || null }
  } catch {
    return { ok: false, name: null }
  }
}

/** The prompt a widget request turns into. Translated: the reader is the one who sends it. */
function widgetPrompt(c: WidgetAgentContext): string {
  const t = i18n.global.t
  const lines = [t('agent.widget.draftIntro') as string]
  lines.push(
    (c.pageTitle
      ? t('agent.widget.draftPage', { url: c.pageUrl, title: c.pageTitle })
      : t('agent.widget.draftPageBare', { url: c.pageUrl })) as string,
  )
  if (c.issueCode) lines.push(t('agent.widget.draftIssue', { code: c.issueCode }) as string)
  if (c.selection) lines.push('', c.selection)
  return lines.join('\n')
}

export const useAgentSessionStore = defineStore('agentSessions', () => {
  const sessions = ref<Map<string, AgentSession>>(new Map())
  /** sessionId → normalized timeline */
  const timelines = ref<Map<string, SessionItem[]>>(new Map())
  /** sessionId → epoch ms the current turn started, for the elapsed-time readout */
  const turnStartedAt = ref<Map<string, number>>(new Map())
  /** Sessions this window asked to stop — their end reads as 중단 rather than a normal exit. */
  const stopRequested = new Set<string>()
  /**
   * Sessions sent a prompt from this window that have not visibly started on it yet (RLY-5-127).
   *
   * The app reports `running` only once the turn starts — after it has reached or launched the
   * runner, which is seconds over the relay and longer for a cold CLI. Until then the dialog said
   * 대기 and read as though nothing had been asked. Set on send; cleared by the first sign of the
   * turn (a `running` status, any output or error from the agent, the session ending) or by the send
   * failing.
   */
  const awaitingReply = ref<Set<string>>(new Set())
  function setAwaiting(sessionId: string, on: boolean) {
    if (awaitingReply.value.has(sessionId) === on) return
    const next = new Set(awaitingReply.value)
    if (on) next.add(sessionId)
    else next.delete(sessionId)
    awaitingReply.value = next
  }
  /** Sessions whose transcript has already been replayed into the timeline. */
  const restored = ref<Set<string>>(new Set())
  /**
   * Whether a restored timeline has older turns still to page in (IST-26). Absent until the
   * restore has finished, and for a transport that cannot page — both read as "nothing older".
   */
  const olderState = ref<Map<string, 'more' | 'loading' | 'done'>>(new Map())
  /** sessionId → permission requests the agent is blocked on. */
  const permissions = ref<Map<string, PermissionRequest[]>>(new Map())
  /**
   * `<sessionId>::<requestId>` → what happened to an answer this browser sent (RLY-4-7).
   *
   * Only on a transport that decides on its own event stream, and only between the answer leaving
   * and the decision coming back. `sent` is "delivered and accepted, not yet decided" — design §8
   * keeps those apart ("서버의 일반 전달 확인만으로 … 도구 승인을 표시하지 않는다") — and `pending` is
   * "the target has not fetched it yet", which is not a failure and leaves the box answerable.
   */
  const permissionSendStates = ref<Map<string, 'sent' | 'pending'>>(new Map())
  const initialized = ref(false)
  /**
   * Conversation windows, oldest first — one per session (IST-57). `win` is the window's own key, so
   * a window handed to another session (a runner switch) keeps its component.
   */
  const openSessionWindows = ref<{ win: number; id: string }[]>([])
  let windowSeq = 0
  /** Runners that support a resident session, with the protocol each speaks. */
  const sessionRunners = ref<SessionRunner[]>([])
  /** The page context of the last site widget request the user accepted. */
  const widgetContext = ref<WidgetAgentContext | null>(null)
  /** A site widget's request waiting for the user's answer — see `onWidgetOpen` (IST-87). */
  const widgetRequest = ref<WidgetRequest | null>(null)
  let widgetRequestTimer: ReturnType<typeof setTimeout> | null = null
  /** A prompt waiting to be typed into a conversation. Filled, never sent. Only this app's own
   *  screens and an accepted widget request put one here. A null `sessionId` means no conversation
   *  was open to put it in yet. */
  const widgetDraft = ref<{ sessionId: string | null; text: string } | null>(null)
  let stopUpdate: (() => void) | null = null
  let stopEvent: (() => void) | null = null
  let stopPermission: (() => void) | null = null
  let stopPermissionDone: (() => void) | null = null
  let stopWidget: (() => void) | null = null
  let stopWidgetPending: (() => void) | null = null

  /** Every session on this machine, whichever server it was started against. Only the
   *  에이전트 관리 screen's 전체 scope wants this — everything else reads `list`. */
  const allList = computed(() => {
    const arr = Array.from(sessions.value.values())
    arr.sort((a, b) => b.createdAt - a.createdAt)
    return arr
  })

  /** Sessions started against this window's server. The filter sits here rather than at each
   *  surface because a missed one does not look like a bug — it looks like someone else's agent
   *  working on your issue. See `onThisServer`. */
  const list = computed(() => allList.value.filter((s) => onThisServer(s.server)))

  /** The open windows and their sessions. A removed session closes its window. */
  const openSessions = computed<{ win: number; session: AgentSession }[]>(() =>
    openSessionWindows.value.flatMap((w) => {
      const session = sessions.value.get(w.id)
      return session ? [{ win: w.win, session }] : []
    }),
  )

  function isOpen(sessionId: string): boolean {
    return openSessionWindows.value.some((w) => w.id === sessionId)
  }

  /**
   * Whether an event belongs to the server this window is on.
   *
   * The shell already addresses these to the windows of one server, but a Tauri `listen()`
   * registers with the `Any` target, so this check is what actually guarantees that two windows
   * on two servers never see each other's sessions. Same reasoning as `trackerOrigin` below.
   */
  function isOurs(p: { server?: string | null } | null): boolean {
    return !!p?.server && p.server === window.location.origin
  }

  function upsert(s: AgentSession) {
    // Stamp the start of a turn on the idle→running edge. Kept here rather than in the
    // dialog so the elapsed time survives closing and reopening the window.
    const prev = sessions.value.get(s.id)
    if (s.status === 'running' && prev?.status !== 'running') {
      // On the first sight of a session (app/webview restart) the turn is already in
      // flight, so date it from the last recorded activity rather than from now.
      turnStartedAt.value.set(s.id, prev ? Date.now() : s.lastActivityAt || Date.now())
    }
    if (s.status === 'running' || s.status === 'exited' || s.status === 'failed') {
      setAwaiting(s.id, false)
    }
    // IST-50: the issue's history gets the end. A session first seen already ended (this window
    // was closed when it ended) is dated by its last activity rather than by now — unless it ended
    // so long ago that it predates anything worth reporting, which keeps a first load from sending
    // one request per stored session.
    const ended = s.status === 'exited' || s.status === 'failed'
    const wasEnded = prev?.status === 'exited' || prev?.status === 'failed'
    const recent = !!prev || Date.now() - (s.lastActivityAt || 0) < LATE_END_REPORT_MS
    if (ended && !wasEnded && recent && s.issueCode && onThisServer(s.server)) {
      const reason = stopRequested.has(s.id) ? 'stopped' : s.status === 'failed' ? 'failed' : 'exited'
      const late = !prev
      reportSessionEnded(s.issueCode, s.id, reason, late ? s.lastActivityAt || Date.now() : Date.now(), late)
      stopRequested.delete(s.id)
    }
    // …and a restart, when an ended session comes back because somebody wrote into it. The server
    // keeps it only for a session whose history it has.
    if (!ended && wasEnded && s.issueCode && onThisServer(s.server)) {
      reportSessionRestarted(s.issueCode, s.id)
    }
    sessions.value.set(s.id, s)
  }

  function push(sessionId: string, items: SessionItem[]) {
    if (!items.length) return
    const next = fold(timelines.value.get(sessionId) || [], items)
    timelines.value.set(sessionId, next.length > MAX_ITEMS ? trimMiddle(next) : next)
  }

  /** `base` with `items` appended under the merge rules the live timeline uses. */
  function fold(base: SessionItem[], items: SessionItem[]): SessionItem[] {
    const next = base.slice()
    for (const it of items) {
      // A tool result folds into its call row so the timeline shows one line per call.
      if (it.kind === 'toolResult' && it.toolUseId) {
        let merged = false
        for (let i = next.length - 1; i >= 0; i--) {
          const c = next[i]
          if (c && c.kind === 'tool' && c.toolUseId === it.toolUseId) {
            next[i] = { ...c, result: it.text, resultOk: it.ok }
            merged = true
            break
          }
        }
        if (merged) continue
      }
      // A streamed message arrives one token at a time; append it to the row it belongs to
      // instead of adding a line per delta.
      const last = next[next.length - 1]
      if (it.streamId && last && last.streamId === it.streamId && last.kind === it.kind) {
        next[next.length - 1] = { ...last, text: last.text + it.text }
        continue
      }
      next.push(it)
    }
    return next
  }

  /** Drops from the middle, so the opening prompt survives alongside the newest activity. */
  function trimMiddle(items: SessionItem[]): SessionItem[] {
    return [
      ...items.slice(0, HEAD_ITEMS),
      { kind: 'elided' as const, text: '' },
      ...items.slice(items.length - (MAX_ITEMS - HEAD_ITEMS)),
    ]
  }

  function timelineOf(sessionId: string): SessionItem[] {
    return timelines.value.get(sessionId) || []
  }

  /** Epoch ms the in-flight turn started, or null when the session is not running. */
  function turnStartOf(sessionId: string): number | null {
    if (sessions.value.get(sessionId)?.status !== 'running') return null
    return turnStartedAt.value.get(sessionId) ?? null
  }

  /**
   * Picks up conversations that started somewhere this window was not told about — a personal
   * trigger's job, which the relay app starts on its own (IST-28). Live updates only reach
   * conversations already known, so without this such a session appeared only after a reload.
   * Known sessions are left alone: their live state is newer than a list row.
   */
  async function refreshList() {
    if (!initialized.value || !agentCan('session')) return
    try {
      for (const s of await getAgentTransport().listSessions()) {
        if (!sessions.value.has(s.id)) upsert(s)
      }
    } catch (e) {
      console.warn('list_sessions 실패', e)
    }
  }

  /** The transport the live handlers are registered on; see `attach`. */
  let attachedTo: AgentTransport | null = null
  /** The in-flight `init`, so a second caller waits for the subscriptions instead of racing past. */
  let initPromise: Promise<void> | null = null

  function init(): Promise<void> {
    if (initPromise) return initPromise
    if (initialized.value || !agentCan('session')) return Promise.resolve()
    initialized.value = true
    initPromise = load()
    return initPromise
  }

  async function load() {
    try {
      const existing = await getAgentTransport().listSessions()
      for (const s of existing) upsert(s)
    } catch (e) {
      console.warn('list_sessions 실패', e)
    }
    try {
      sessionRunners.value = await getAgentTransport().listSessionRunners()
    } catch (e) {
      console.warn('session_runners 실패', e)
    }
    // Replay live sessions before subscribing. A session that is still working starts
    // emitting immediately, and those entries would otherwise be mistaken for a timeline
    // that needs no restore — leaving everything from before the reload missing.
    // Ended sessions are cheaper to replay lazily when their dialog opens.
    for (const s of sessions.value.values()) {
      if (s.status === 'exited' || s.status === 'failed') continue
      try {
        await restoreTimeline(s.id)
      } catch (e) {
        console.warn('세션 타임라인 복원 실패', s.id, e)
      }
    }
    await attach()
  }

  /**
   * Registers the live handlers on the selected target's transport (IST-58).
   *
   * Subscriptions belong to one transport, and the transport is rebuilt underneath the store — a
   * switch to another computer, or a re-pairing that changes the device, reaches a fresh scope with
   * nobody listening. Subscribing only once in `init` left a quick chat started after such a
   * change with no live events at all: the agent's question never reached the dialog, which sat
   * at 응답을 기다리는 중… until a reload subscribed again. A no-op while the transport is the same.
   */
  async function attach() {
    let transport: AgentTransport
    try {
      transport = getAgentTransport()
    } catch {
      return
    }
    if (transport === attachedTo) return
    detach()
    attachedTo = transport
    try {
      stopUpdate = await transport.subscribe('session/update', null, (payload) => {
        if (payload && typeof payload === 'object') {
          if (!isOurs(payload as { server?: string | null })) return
          upsert(payload as AgentSession)
        }
      })
    } catch (e) {
      console.warn('agent://session/update listen 실패', e)
    }
    try {
      stopPermission = await transport.subscribe('session/permission', null, (payload) => {
        const p = payload as (PermissionRequest & { server?: string | null }) | null
        if (!p?.sessionId) return
        if (!isOurs(p)) return
        addPermission(p)
      })
    } catch (e) {
      console.warn('agent://session/permission listen 실패', e)
    }
    try {
      // Answered somewhere — this window, another one on the same server, or the same request
      // seen twice. Every window on that server was told about the request, so every one of
      // them has to be told it is over.
      stopPermissionDone = await transport.subscribe(
        'session/permission-resolved',
        null,
        (payload) => {
          const p = payload as { sessionId?: string; requestId?: unknown; server?: string | null } | null
          if (!p?.sessionId) return
          if (!isOurs(p)) return
          dropPermission(p.sessionId, p.requestId)
        },
      )
    } catch (e) {
      console.warn('agent://session/permission-resolved listen 실패', e)
    }
    try {
      stopEvent = await transport.subscribe('session/event', null, (payload) => {
        const p = payload as { sessionId?: string; event?: Record<string, unknown>; server?: string | null } | null
        if (!p?.sessionId || !p.event) return
        if (!isOurs(p)) return
        const items = normalizeEvent(p.event)
        // Anything the agent said back, an error included, means the wait is over (RLY-5-127). The
        // prompt's own echo is not an answer.
        if (items.some((item) => item.kind !== 'user')) setAwaiting(p.sessionId, false)
        push(p.sessionId, items)
      })
    } catch (e) {
      console.warn('agent://session/event listen 실패', e)
    }
    try {
      stopWidget = await transport.subscribe('session/widget-open', null, (payload) => {
        void onWidgetOpen(payload as WidgetAgentContext | null)
      })
    } catch (e) {
      console.warn('agent://widget/open listen 실패', e)
    }
    // The app files a widget request under the one server window it is for and brings that window
    // forward; nothing tells the page (no Tauri event reaches a remote page, S-27). So the page asks
    // whenever it comes to the front — the window gaining focus, its tab becoming visible — and once
    // now, for a request filed while it was loading. An app without the command, or a request that is
    // not this window's, answers nothing (IST-87, IST-122 D).
    if (isTauri() && !stopWidgetPending) {
      const takePending = () => {
        if (document.visibilityState === 'hidden') return
        void tauriInvoke<WidgetAgentContext | null>('widget_take_pending')
          .then((c) => onWidgetOpen(c))
          .catch(() => {})
      }
      window.addEventListener('focus', takePending)
      document.addEventListener('visibilitychange', takePending)
      stopWidgetPending = () => {
        window.removeEventListener('focus', takePending)
        document.removeEventListener('visibilitychange', takePending)
      }
      takePending()
    }
  }

  /**
   * A site widget, running in an external window of the desktop app, asked to talk about the page
   * it is sitting on (IST-87). A page we do not control can make this call without the user doing
   * anything, so nothing here touches a conversation: the request is put in front of the user with
   * the origin the *shell* observed, and only `acceptWidgetRequest` moves it into a composer.
   *
   * Dropped without a word when it is not for this server, does not check out, or its key is not
   * registered for the observed origin. While one is waiting a newer one is dropped too — replacing
   * it could swap the text under the user's cursor on the way to the accept button.
   */
  async function onWidgetOpen(c: WidgetAgentContext | null) {
    const checked = checkWidgetContext(c, window.location.origin)
    if (!checked || widgetRequest.value) return
    const key = await widgetKeyFor(checked.key, checked.hostOrigin as string)
    if (!key.ok || widgetRequest.value) return
    widgetRequest.value = {
      context: checked,
      widgetName: key.name,
      text: widgetPrompt(checked),
      expiresAt: Date.now() + WIDGET_REQUEST_TTL_MS,
    }
    if (widgetRequestTimer) clearTimeout(widgetRequestTimer)
    widgetRequestTimer = setTimeout(dismissWidgetRequest, WIDGET_REQUEST_TTL_MS)
  }

  /**
   * The user accepted the waiting request: its prompt goes into the conversation it belongs to —
   * the issue's own when one was named, else the most recent on this server — filled, not sent.
   * Starting a session needs a runner, a model and a mapped checkout, choices that belong to 에이전트
   * 작업, so with none open the prompt waits for the next conversation the user opens. False when
   * there was nothing to accept, it had expired, or it is not the request `shown` to the user.
   */
  function acceptWidgetRequest(shown?: WidgetRequest): boolean {
    const request = widgetRequest.value
    if (shown && shown !== request) return false
    dismissWidgetRequest()
    if (!request || Date.now() > request.expiresAt) return false
    const c = request.context
    widgetContext.value = c
    const target = (c.issueCode ? latestFor(c.issueCode) : null) || list.value[0] || null
    widgetDraft.value = { sessionId: target?.id ?? null, text: request.text }
    if (target) open(target.id)
    return true
  }

  function dismissWidgetRequest() {
    if (widgetRequestTimer) clearTimeout(widgetRequestTimer)
    widgetRequestTimer = null
    widgetRequest.value = null
  }

  /** Puts `text` in this conversation's input when its window opens — filled, not sent (the plugin
   *  build conversation's opening prompt, IST-60). Same slot as the widget prompt. */
  function prefillDraft(sessionId: string, text: string) {
    widgetDraft.value = { sessionId, text }
  }

  /** The pending widget prompt for this conversation, consumed on read so it fills the input once. */
  function takeWidgetDraft(sessionId: string): string | null {
    const d = widgetDraft.value
    if (!d || (d.sessionId && d.sessionId !== sessionId)) return null
    widgetDraft.value = null
    return d.text
  }

  function detach() {
    stopUpdate?.()
    stopEvent?.()
    stopPermission?.()
    stopPermissionDone?.()
    stopWidget?.()
    stopWidgetPending?.()
    stopUpdate = null
    stopEvent = null
    stopPermission = null
    stopPermissionDone = null
    stopWidget = null
    stopWidgetPending = null
    attachedTo = null
  }

  /**
   * Makes sure live events for a conversation about to be started or prompted reach this store:
   * initializes when boot ran before the target could answer, and re-attaches when the transport
   * has been replaced since (IST-58).
   */
  async function ensureLive() {
    if (!initialized.value) await init()
    else if (initPromise) await initPromise
    await attach()
  }

  function dispose() {
    detach()
    initPromise = null
    widgetContext.value = null
    dismissWidgetRequest()
    widgetDraft.value = null
    permissions.value.clear()
    sessions.value.clear()
    timelines.value.clear()
    turnStartedAt.value.clear()
    restored.value.clear()
    initialized.value = false
  }

  /** Whether a live session can be started with the given runner. */
  function supportsStreaming(runnerId: string): boolean {
    return sessionRunners.value.some((r) => r.runnerId === runnerId)
  }

  /** Protocol a runner speaks, or null when it has no resident-session mode. */
  function protocolOf(runnerId: string): SessionProtocol | null {
    return sessionRunners.value.find((r) => r.runnerId === runnerId)?.protocol ?? null
  }

  async function refreshStreamingRunners() {
    if (!agentCan('runners')) return
    try {
      sessionRunners.value = await getAgentTransport().listSessionRunners()
    } catch (e) {
      console.warn('session_runners 실패', e)
    }
  }

  /**
   * Rebuilds the timeline from the transcript on disk. The in-memory timeline only ever
   * lives in the webview, so it is empty after a reload or an app restart even though the
   * session itself survived.
   *
   * Runs at most once per session: replaying a second time would either duplicate entries
   * or discard live ones that arrived in the meantime.
   */
  async function restoreTimeline(sessionId: string): Promise<void> {
    if (!agentCan('session') || restored.value.has(sessionId)) return
    restored.value.add(sessionId)
    const transport = getAgentTransport()
    const text = await transport.readSessionTranscript(sessionId, 4_000_000)
    if (transport.readOlderTranscript) setOlderState(sessionId, 'more')
    if (!text) return
    timelines.value.delete(sessionId)
    // Reuses push() so tool results merge into their calls exactly as they do live.
    push(sessionId, itemsOf(text))
  }

  function itemsOf(transcript: string): SessionItem[] {
    const items: SessionItem[] = []
    for (const line of transcript.split('\n')) {
      const t = line.trim()
      if (!t) continue
      try {
        items.push(...normalizeEvent(JSON.parse(t) as Record<string, unknown>))
      } catch (_) {
        // A truncated or malformed line is skipped rather than failing the whole replay.
      }
    }
    return items
  }

  function setOlderState(sessionId: string, state: 'more' | 'loading' | 'done') {
    const next = new Map(olderState.value)
    next.set(sessionId, state)
    olderState.value = next
  }

  /** `true` while older turns can still be asked for; `'loading'` while a page is in flight. */
  function olderOf(sessionId: string): boolean | 'loading' {
    const state = olderState.value.get(sessionId)
    return state === 'loading' ? 'loading' : state === 'more'
  }

  /**
   * Puts the page of turns before the oldest one on screen in front of the timeline (IST-26).
   *
   * Live entries that arrived while the page was in flight are kept: the timeline is read again
   * after the await, and the page is strictly older than anything in it. The whole timeline is
   * re-folded from the page onward so a turn or tool call cut by the page boundary joins exactly
   * as it does live. Not trimmed — what was just asked for must stay on screen.
   *
   * Resolves `true` when a page was read, so a caller filling the view can ask again; a failure
   * resolves `false` and leaves the next attempt to the next scroll rather than retrying in a loop.
   */
  async function loadOlder(sessionId: string): Promise<boolean> {
    const transport = getAgentTransport()
    if (olderState.value.get(sessionId) !== 'more' || !transport.readOlderTranscript) return false
    setOlderState(sessionId, 'loading')
    let more = true
    try {
      const page = await transport.readOlderTranscript(sessionId)
      more = page.more
      const older = itemsOf(page.text)
      if (older.length) {
        timelines.value.set(sessionId, fold([], [...older, ...timelineOf(sessionId)]))
      }
      return true
    } catch (e) {
      console.warn('이전 대화 불러오기 실패', sessionId, e)
      return false
    } finally {
      setOlderState(sessionId, more ? 'more' : 'done')
    }
  }

  /**
   * Restarts an exited session; the timeline continues rather than starting blank.
   * Passing permissionMode restarts it under different permissions while keeping the
   * conversation — the only way to grant access after the agent was denied.
   */
  function addPermission(req: PermissionRequest) {
    const list = permissions.value.get(req.sessionId) || []
    permissions.value.set(req.sessionId, [...list, req])
  }

  /** Takes a request off the pending list, whoever answered it. */
  function dropPermission(sessionId: string, requestId: unknown) {
    setPermissionSendState(sessionId, requestId, null)
    const list = permissions.value.get(sessionId)
    if (!list) return
    permissions.value.set(
      sessionId,
      list.filter((p) => JSON.stringify(p.requestId) !== JSON.stringify(requestId)),
    )
  }

  function permissionsOf(sessionId: string): PermissionRequest[] {
    return permissions.value.get(sessionId) || []
  }

  function permissionStateKey(sessionId: string, requestId: unknown): string {
    return `${sessionId}::${JSON.stringify(requestId)}`
  }

  /** `''` when this browser has not answered the prompt (or the answer has already been decided). */
  function permissionSendState(sessionId: string, requestId: unknown): 'sent' | 'pending' | '' {
    return permissionSendStates.value.get(permissionStateKey(sessionId, requestId)) ?? ''
  }

  function setPermissionSendState(
    sessionId: string,
    requestId: unknown,
    state: 'sent' | 'pending' | null,
  ) {
    const next = new Map(permissionSendStates.value)
    const key = permissionStateKey(sessionId, requestId)
    if (state) next.set(key, state)
    else next.delete(key)
    permissionSendStates.value = next
  }

  /**
   * Re-reads outstanding permission requests from the sidecar. The events that carried them
   * do not survive a webview reload, and the agent stays blocked until answered — without
   * this the session would hang with nothing on screen to act on.
   */
  async function refreshPermissions(sessionId: string) {
    if (!agentCan('session')) return
    try {
      const list = await getAgentTransport().listPendingPermissions(sessionId)
      permissions.value.set(sessionId, list)
    } catch (e) {
      console.warn('pending_session_permissions 실패', e)
    }
  }

  /**
   * Switches the model without restarting. Claude accepts `/model` as a turn; the name it
   * reports back afterwards is what a later resume will use, so the fix sticks.
   */
  async function setModel(sessionId: string, model: string) {
    if (!agentCan('session')) return
    await getAgentTransport().setSessionModel(sessionId, model)
  }

  /** Thinking effort for the next turns (IST-111). `''` is the runner's default. */
  async function setEffort(sessionId: string, effort: string) {
    if (!agentCan('session')) return
    await getAgentTransport().setSessionEffort(sessionId, effort)
  }

  /**
   * Switches the permission mode in place. Only ACP can do this — for the launch-flag
   * protocols the caller restarts the session instead, via resume(mode).
   */
  async function setMode(sessionId: string, modeId: string) {
    if (!agentCan('session')) return
    await getAgentTransport().setSessionMode(sessionId, modeId)
  }

  /**
   * Signs in with one of the methods the agent offered. The agent runs the flow itself —
   * typically a browser round trip — and reopens the session once it succeeds.
   */
  async function authenticate(sessionId: string, methodId: string) {
    if (!agentCan('session')) return
    await getAgentTransport().authenticateSession(sessionId, methodId)
  }

  /** Answers one request, unblocking the agent. */
  /** `answers` maps each question to the chosen label(s); only questions carry it. */
  /**
   * Answers one blocked request.
   *
   * **Who closes the box depends on the transport** (RLY-4-7). The desktop shell answers the agent
   * in-process, so this call returning *is* the decision and the request is dropped here. A relay
   * target announces the decision on the conversation's event stream — `permission.decided`, which
   * every attached tab reads — and design §8 will not let a delivery stand in for an outcome
   * ("서버의 일반 전달 확인만으로 실행 성공이나 도구 승인을 표시하지 않는다"). There the box stays up,
   * marked `sent`, until `session/permission-resolved` arrives; the same event is what closes it in
   * the tab that did *not* press the button, so one rule covers both.
   *
   * A transport may also resolve without having reached the target at all — a queued envelope on a
   * computer that is asleep. That is `pending`: the box stays answerable and says why.
   */
  async function respondPermission(
    req: PermissionRequest,
    optionId: string,
    answers?: Record<string, string>,
  ) {
    if (!agentCan('session')) return
    const transport = getAgentTransport()
    const onStream = transport.decidesPermissionsOnStream === true
    if (onStream) setPermissionSendState(req.sessionId, req.requestId, 'sent')
    try {
      await transport.respondPermission({
        sessionId: req.sessionId,
        requestId: req.requestId,
        optionId,
        answers: answers ?? null,
      })
    } catch (e) {
      // "Nobody answered" is not "the answer failed": the envelope is queued on the server and the
      // target may fetch it when it wakes. The box stays, says it is waiting, and stays answerable.
      if (onStream && (e as { code?: string })?.code === 'DISCONNECTED') {
        setPermissionSendState(req.sessionId, req.requestId, 'pending')
        return
      }
      // Anything else — a refusal the target actually sent, a native-only prompt — is an outcome the
      // caller has to show, and the prompt goes back to being unanswered.
      if (onStream) setPermissionSendState(req.sessionId, req.requestId, null)
      throw e
    }
    // Delivered and accepted. Whether the prompt is *settled* is `permission.decided`'s to say, so
    // the box stays up marked `sent` until it arrives.
    if (!onStream) dropPermission(req.sessionId, req.requestId)
  }

  async function resume(sessionId: string, permissionMode?: string): Promise<AgentSession> {
    if (!agentCan('session')) throw new Error(i18n.global.t('agent.target.unsupported'))
    const s = await getAgentTransport().resumeSession(sessionId, permissionMode)
    upsert(s)
    return s
  }

  /**
   * Conversations the CLI already has for this checkout.
   *
   * **Throws rather than answering `[]`** (RLY-3-11, D-3). This used to catch everything and return
   * an empty list, and the relay's `listCliSessions` threw `unsupported` while capabilities said
   * `session: direct` — so the gate above was passed, the throw was swallowed, and the screen said
   * "이어서 시작할 대화 없음". A caller now sees the typed error and can say which it is: a workspace
   * with no folder chosen on the target computer is `needsTargetComputer`, and "there is nothing to
   * continue" is the empty array and only the empty array.
   *
   * `target` is whatever the selected transport calls a checkout — an absolute path on the shell, a
   * `wks_` id on a relay (`mappingTarget`).
   */
  async function listCliSessions(target: string, limit = 30): Promise<CliSession[]> {
    if (!agentCan('session')) {
      throw new Error(i18n.global.t('agent.target.unsupported'))
    }
    return getAgentTransport().listCliSessions(target, limit)
  }

  /** Every session recorded for an issue, newest first — including ended ones. */
  function sessionsFor(issueCode: string): AgentSession[] {
    return list.value.filter((s) => s.issueCode === issueCode)
  }

  async function start(args: StartSessionArgs): Promise<AgentSession> {
    if (!agentCan('session')) {
      throw new Error(i18n.global.t('agent.target.unsupported'))
    }
    await ensureLive()
    const s = await getAgentTransport().startSession(args)
    upsert(s)
    return s
  }

  /**
   * `attachmentIds` are the handles the composer collected for this target (RLY-3-5). They are
   * passed through rather than folded into `prompt`, because what a handle *means* — an `att_` id
   * on the relay, a staged path on Tauri — belongs to the transport.
   */
  async function send(
    sessionId: string,
    prompt: string,
    attachmentIds?: string[],
    shown?: SentAttachment[],
  ) {
    // Thrown rather than returned, as `start` does. Silence here produced the worst shape this
    // feature has: a session started, a CLI waiting on stdin, and a dialog saying 대기 중 with an
    // empty transcript — the brief was never sent and nothing anywhere said so.
    if (!agentCan('session')) throw new Error(i18n.global.t('agent.target.unsupported'))
    await ensureLive()
    // Drawn before the round trip so the conversation reacts to the key press, and taken back if
    // the prompt never lands (RLY-5-65). It used to stay: a refused send left a bubble claiming the
    // question had been asked, beside an error saying it had not — which read as the question being
    // echoed, and left the transcript disagreeing with the agent about what it had been asked.
    const before = timelineOf(sessionId).length
    // The files ride on the bubble so the conversation shows what was sent with what (IST-7).
    // Only on this row: the app's record of the question carries the typed text alone, so a reload
    // shows the question without them.
    push(sessionId, [{ kind: 'user', text: prompt, ...(shown?.length ? { attachments: shown } : {}) }])
    setAwaiting(sessionId, true)
    try {
      await getAgentTransport().sendPrompt(sessionId, prompt, attachmentIds)
    } catch (e) {
      setAwaiting(sessionId, false)
      const kept = timelineOf(sessionId)
      // Only what this call added, and only when nothing else has arrived since — an answer that
      // landed in between belongs to the conversation whatever happened to this prompt.
      if (kept.length === before + 1) timelines.value.set(sessionId, kept.slice(0, before))
      // …and the reason takes its place. A caller may be somewhere the user cannot see — the
      // launch popover closes the moment work starts — so the conversation itself has to say why
      // it is empty, rather than sitting at 대기 중 as though nothing had been asked.
      push(sessionId, [
        {
          kind: 'error',
          text: i18n.global.t('agent.chat.sendFailed', { error: agentErrorMessage(e) }) as string,
        },
      ])
      throw e
    }
  }

  /** Aborts the running turn. The process stays alive and accepts the next prompt. */
  async function interrupt(sessionId: string) {
    if (!agentCan('session')) return
    await getAgentTransport().interruptSession(sessionId)
  }

  async function stop(sessionId: string) {
    if (!agentCan('session')) return
    stopRequested.add(sessionId)
    await getAgentTransport().stopSession(sessionId)
  }

  async function remove(sessionId: string) {
    if (!agentCan('session')) return
    await getAgentTransport().removeSession(sessionId)
    sessions.value.delete(sessionId)
    timelines.value.delete(sessionId)
    turnStartedAt.value.delete(sessionId)
    setAwaiting(sessionId, false)
    close(sessionId)
  }

  /**
   * Opens the session's window, or brings it forward when it is already open.
   *
   * `replace` hands an open window over to this session instead of opening another — a runner
   * switch starts a new session for the same conversation, and it belongs in the same window.
   */
  function open(sessionId: string, opts?: { replace?: string }) {
    const list = openSessionWindows.value
    if (!list.some((w) => w.id === sessionId)) {
      const at = opts?.replace ? list.findIndex((w) => w.id === opts.replace) : -1
      openSessionWindows.value =
        at >= 0
          ? list.map((w, i) => (i === at ? { win: w.win, id: sessionId } : w))
          : [...list, { win: ++windowSeq, id: sessionId }]
    }
    // Re-opening an already-open dialog must still raise it above the others,
    // otherwise the click looks like it did nothing.
    useIssueViewStore().bringToFront('agent', `session:${sessionId}`)
    markSeen(sessionId)
  }

  function close(sessionId: string) {
    // What arrived while the window was open was read there too (IST-115-1).
    if (isOpen(sessionId)) markSeen(sessionId)
    openSessionWindows.value = openSessionWindows.value.filter((w) => w.id !== sessionId)
  }

  /** The live session for an issue, if one is still running. */
  function activeFor(issueCode: string): AgentSession | null {
    return (
      list.value.find(
        (s) => s.issueCode === issueCode && s.status !== 'exited' && s.status !== 'failed',
      ) || null
    )
  }

  /** The session to surface for an issue — the live one, else the most recent. */
  function latestFor(issueCode: string): AgentSession | null {
    return activeFor(issueCode) || sessionsFor(issueCode)[0] || null
  }

  // Boot calls `init` before a relay target has answered for its capabilities, so the gate is
  // still closed then and nothing retried it (IST-58). Also re-attaches after a target switch,
  // which closes the gate and opens it again on a new transport.
  watch(
    () => agentCan('session'),
    (ok) => {
      if (ok) void ensureLive().catch((e) => console.warn('[agentSessions]', e))
    },
  )

  return {
    awaitingReply,
    refreshList,
    sessions,
    timelines,
    timelineOf,
    turnStartOf,
    list,
    allList,
    openSessionWindows,
    openSessions,
    isOpen,
    sessionRunners,
    protocolOf,
    supportsStreaming,
    refreshStreamingRunners,
    init,
    dispose,
    restoreTimeline,
    olderOf,
    loadOlder,
    permissions,
    permissionsOf,
    permissionSendState,
    refreshPermissions,
    respondPermission,
    authenticate,
    setModel,
    setEffort,
    setMode,
    resume,
    listCliSessions,
    sessionsFor,
    start,
    send,
    interrupt,
    stop,
    remove,
    open,
    close,
    activeFor,
    latestFor,
    widgetContext,
    widgetRequest,
    acceptWidgetRequest,
    dismissWidgetRequest,
    widgetDraft,
    takeWidgetDraft,
    prefillDraft,
  }
})
