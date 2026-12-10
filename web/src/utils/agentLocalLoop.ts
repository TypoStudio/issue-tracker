// The agent tool loop, run against a local CLI runner.
//
// RLY-3-6: this is now the **desktop shell's** copy of the loop. On a relay target the same
// control flow runs inside the app (v1's quick-chat loop, moving to `app/src-tauri/src/tracker/`
// in IST-122 J) so that closing the tab does not take the turn with it; `agentAskStore` routes to the transport there
// and never calls this. The shell's path is deliberately untouched.
//
// Why the loop lives here rather than on the server: the runners are on the user's machine. They
// are discovered by `probe_runners` (which + --version), registered in Local Agent Settings, and
// spawned by sessions.rs as resident processes. The server has no access to any of that and no
// business guessing at it — an earlier attempt to keep a server-side runner catalog reinvented
// runners.json and then could not run a macOS binary from inside a Linux container, which was the
// design telling us so.
//
// So the split is:
//   desktop  — owns the model. One resident CLI process per conversation (sessions.rs).
//   server   — owns the tools, the run record, dry-run enforcement and the approval gate.
//
// The safety machinery stays on the server side of that line. A client-side step cap would be a
// suggestion, because the client is the thing that might loop; the server counts tool calls per
// run (`RUN_TOOL_LIMIT`) and that is the ceiling that actually holds.

import { post } from '@/api/client'
import { useAgentSessionStore } from '@/stores/agentSessionStore'
import { useAgentJobsStore } from '@/stores/agentJobsStore'

export interface LocalLoopStep {
  tool: string
  input: Record<string, any>
  result: unknown
  error: string | null
  /**
   * Reported as 'running' before the tool is dispatched, then settled.
   *
   * 'proposed' is a write that the server ran as a preview and held for approval. It is not
   * 'done': a row reading "완료" next to `add_comment` says the comment was posted, and the
   * approval box arriving after eleven of those reads as being asked about work already finished.
   * The palette settles it to 'done' or 'rejected' once the user has answered.
   */
  status: 'running' | 'done' | 'proposed' | 'rejected' | 'failed'
  /**
   * The runner's own id for this call, when the row came from one (RLY-5-76).
   *
   * Only the relay path sets it, and only so the result can settle the row it belongs to: a turn
   * that calls `Bash` five times has five rows, and "the last one" is not the same as "this one".
   */
  callId?: string
}

/** What the turn is doing right now, for the conversation view to show while it works. */
export type LocalLoopPhase = 'asking' | 'tool' | 'done'

export interface LocalLoopResult {
  answer: string
  steps: LocalLoopStep[]
  stoppedBy: 'answer' | 'max_steps' | 'server_limit'
}

// Matches the server's default. Reaching it locally is a courtesy stop — the authoritative one is
// the server's per-run count, which returns RUN_TOOL_LIMIT.
const MAX_STEPS = 12

/**
 * Ask a local runner and execute whatever tools it names.
 *
 * @param opts.sessionId  A resident session from agentSessionStore.start(). Reused across turns so
 *                        the CLI's own prefix is paid once per conversation rather than per turn.
 * @param opts.runId      The server-side run. Every tool call reports it so the server can bound
 *                        and audit a loop it is not running.
 */
export async function runLocalAgentLoop({
  send,
  runId,
  systemPrompt,
  tools,
  question,
  onStep,
  onPhase,
}: {
  /**
   * One turn in, the assistant's reply out. Supplied by the caller because there are two
   * transports and the loop does not care which it got: a resident session (the CLI process stays
   * up and remembers) or a one-shot dispatch (a fresh process per turn, carrying the conversation
   * forward itself).
   */
  send: (prompt: string) => Promise<string>
  runId: string | null
  systemPrompt: string
  tools: { name: string; description: string; input_schema: any }[]
  question: string
  /**
   * Called twice per tool — once at 'running', once settled — with the step's index, so the
   * conversation can update that row in place rather than waiting for the turn to end.
   */
  onStep?: (step: LocalLoopStep, index: number) => void
  onPhase?: (phase: LocalLoopPhase) => void
}): Promise<LocalLoopResult> {
  const steps: LocalLoopStep[] = []
  /** Prose the model wrote alongside its tool calls, in order. */
  const notes: string[] = []

  // Sent once. The session process holds it; repeating it every turn would re-pay for context the
  // CLI already has.
  let prompt = [
    systemPrompt,
    '',
    '## 사용 가능한 도구',
    '도구를 호출하려면 **JSON 객체 하나만** 출력한다. 설명·코드펜스·앞뒤 문장 금지.',
    '  {"tool": "<도구이름>", "input": { ... }}',
    '도구가 필요 없으면 JSON 대신 사용자에게 보일 답변을 그대로 쓴다.',
    '',
    tools
      .map((t) => `### ${t.name}\n${t.description}\n입력 스키마: ${JSON.stringify(t.input_schema)}`)
      .join('\n\n'),
    '',
    `[user] ${question}`,
  ].join('\n')

  for (let i = 0; i < MAX_STEPS; i++) {
    onPhase?.('asking')
    const text = await send(prompt)
    const call = parseToolCall(text)

    if (!call) {
      onPhase?.('done')
      // Notes are what the model said on the way here. Prepended rather than dropped: "릴리스에
      // 묶여 있지 않네요" belongs to the answer even though it arrived attached to a tool call.
      const answer = [...notes, stripToolJson(text)].filter(Boolean).join('\n\n')
      return { answer, steps, stoppedBy: 'answer' }
    }
    if (call.prose) notes.push(stripToolJson(call.prose))

    // Pushed before dispatch so the row appears while the tool runs, not after. The same object is
    // mutated below, which is what lets the view show running → done without a second list.
    const step: LocalLoopStep = {
      tool: call.tool,
      input: call.input,
      result: null,
      error: null,
      status: 'running',
    }
    const index = steps.push(step) - 1
    onPhase?.('tool')
    onStep?.(step, index)

    try {
      const res = await post<any>('/agent/intents', {
        intent: call.tool,
        params: call.input,
        // The server records this against the run. Once the run passes its ceiling the call is
        // refused and the run is failed — which is how a runaway client-side loop is stopped.
        runId: runId || undefined,
      })
      step.result = res?.result ?? null
      // The server decides this, not the client: a write carrying a run id is always executed as a
      // preview there, whatever this loop asked for.
      step.status = res?.awaitingApproval ? 'proposed' : 'done'
    } catch (e: any) {
      if (e?.errorCode === 'RUN_TOOL_LIMIT') {
        step.status = 'failed'
        step.error = e?.message || 'RUN_TOOL_LIMIT'
        onStep?.(step, index)
        onPhase?.('done')
        return { answer: '', steps, stoppedBy: 'server_limit' }
      }
      // Anything else is handed back to the model rather than aborting: it usually recovers by
      // trying a different tool, and aborting throws away the work already done.
      step.error = e?.message || (typeof e === 'string' ? e : String(e))
      step.status = 'failed'
    }
    onStep?.(step, index)

    // The model is told in as many words that a preview changed nothing, so it reports what it
    // proposed rather than what it did. `dryRun: true` inside the payload was too easy to skim.
    prompt = step.error
      ? `[tool_result error] ${step.error}`
      : step.status === 'proposed'
        ? `[tool_result · 미리보기] 아직 적용되지 않았다. 사용자가 승인해야 반영된다. ${JSON.stringify(step.result)}`
        : `[tool_result] ${JSON.stringify(step.result)}`
  }

  onPhase?.('done')
  return { answer: '', steps, stoppedBy: 'max_steps' }
}

/**
 * Transport 1 — a resident session. The process stays up between turns, so the CLI's own prefix is
 * paid once per conversation instead of once per turn.
 */
export function sessionSender(sessionId: string) {
  const sessions = useAgentSessionStore()
  return (prompt: string) => sendAndAwait(sessions, sessionId, prompt)
}

// One turn in, one assistant reply out.
//
// Two conditions, and the first one is what was missing: the turn has to be seen STARTING before
// its end means anything. Without it the poll fired on the still-idle session, found the timeline
// longer than when the prompt was queued, and resolved with whatever assistant text was already
// there — nothing, on the first turn. The reply then landed after the promise had resolved, so it
// was picked up by the NEXT turn: question one answered blank, question two answered question one.
//
// The second is the index: only items added after this prompt count. Taking the newest assistant
// in the whole timeline is what let a previous turn's answer stand in for this one.
/** How long a runner may go completely quiet before the turn is treated as stuck. */
const IDLE_LIMIT_MS = 180000

/** Says what to do next: the session is still there, and its window shows what it is doing. */
const IDLE_MESSAGE =
  '로컬 러너가 3분 넘게 아무 응답이 없습니다. 에이전트 관리에서 세션을 열어 진행 상황을 확인하거나, 세션을 종료하고 다시 시도하세요.'

function sendAndAwait(
  sessions: ReturnType<typeof useAgentSessionStore>,
  sessionId: string,
  prompt: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    const before = sessions.timelineOf(sessionId).length
    let started = false
    // Once the process is idle again, a reply may still be a poll or two behind. Resolving on the
    // first idle tick would clip a turn that ended with a tool call and no prose.
    let settling = 0
    const SETTLE_TICKS = 5

    // Inactivity, not wall clock. A fixed cap killed turns that were working — a run of tool
    // calls on a large repo passes three minutes without being stuck — and the loop then gave up
    // on a session that was still going, so its answer landed nowhere. What is worth failing on is
    // silence: no status change and nothing added to the timeline.
    let lastActivity = Date.now()
    let seen = before

    const poll = setInterval(() => {
      const session = sessions.sessions.get(sessionId)
      if (!session) return
      const length = sessions.timelineOf(sessionId).length
      if (length !== seen) {
        seen = length
        lastActivity = Date.now()
      }
      if (Date.now() - lastActivity > IDLE_LIMIT_MS) {
        stop()
        reject(new Error(IDLE_MESSAGE))
        return
      }
      if (session.status === 'running') {
        lastActivity = Date.now()
        started = true
        settling = 0
        return
      }
      // Still queued — the CLI has not picked the prompt up yet.
      if (!started) return

      const fresh = sessions.timelineOf(sessionId).slice(before)
      const assistant = [...fresh].reverse().find((m: any) => m.kind === 'assistant')
      if (assistant) {
        stop()
        resolve(String((assistant as any).text || ''))
        return
      }
      // Idle with nothing to say: give the stream a moment, then let the loop decide what to do
      // with an empty reply rather than hanging until the timeout.
      if (++settling >= SETTLE_TICKS) {
        stop()
        resolve('')
      }
    }, 300)

    function stop() {
      clearInterval(poll)
    }

    sessions.send(sessionId, prompt).catch((e) => {
      stop()
      reject(e)
    })
  })
}

/**
 * Transport 2 — one shot per turn, for runners that cannot hold a resident session (Aider has no
 * structured streaming protocol, so sessions.rs has nothing to keep open).
 *
 * The cost is real and worth stating: a fresh process re-reads its own context every turn, which
 * is exactly what the resident session exists to avoid. It is offered because a runner the user
 * registered should be usable, not because it is the better path.
 *
 * The conversation is carried in `messages` rather than by the process, and `previousSessionId`
 * lets a CLI that supports resuming (claude --resume) pick its own thread back up.
 */
export function oneShotSender(opts: {
  issueCode: string
  runnerId: string
  model: string
  cwd: string | null
}) {
  const jobs = useAgentJobsStore()
  const messages: { role: string; content: string }[] = []
  let previousSessionId: string | null = null

  return async (prompt: string): Promise<string> => {
    const job = await jobs.dispatch({
      issueCode: opts.issueCode,
      // Read-only framing: every tool this loop calls runs on the server behind the approval
      // gate, so the CLI has no business editing the checkout it was pointed at.
      mode: 'design',
      runnerId: opts.runnerId,
      model: opts.model,
      prompt,
      cwd: opts.cwd || undefined,
      messages: messages.slice(),
      previousSessionId: previousSessionId || undefined,
    } as any)

    const done = await waitForJob(jobs, job.id)
    if (done.status === 'failed' || done.status === 'cancelled') {
      throw new Error(done.error || `실행이 ${done.status} 상태로 끝났습니다`)
    }
    previousSessionId = done.sessionId || previousSessionId
    const text = String(done.output || '')
    messages.push({ role: 'user', content: prompt }, { role: 'assistant', content: text })
    return text
  }
}

function waitForJob(jobs: ReturnType<typeof useAgentJobsStore>, jobId: string): Promise<any> {
  return new Promise((resolve, reject) => {
    // Same rule as the session path: a job that is still queued or running is not stuck, and a
    // long one should not be abandoned while the process is still working on it.
    let lastActivity = Date.now()
    let lastStatus = ''
    const timer = setInterval(() => {
      const j = jobs.jobs.get(jobId)
      if (j && j.status !== lastStatus) {
        lastStatus = j.status
        lastActivity = Date.now()
      }
      if (Date.now() - lastActivity <= IDLE_LIMIT_MS) return
      clearInterval(timer)
      clearInterval(poll)
      reject(new Error(IDLE_MESSAGE))
    }, 1000)
    // The store already receives `agent://job/update`; this reads what those events left behind
    // rather than opening a second subscription.
    const poll = setInterval(() => {
      const j = jobs.jobs.get(jobId)
      if (!j || j.status === 'queued' || j.status === 'running') return
      clearInterval(timer)
      clearInterval(poll)
      resolve(j)
    }, 300)
  })
}

/** Same tolerance as the server-side parser: bare JSON, fenced, or with a sentence in front. */
export interface ParsedToolCall {
  tool: string
  input: Record<string, any>
  /** Anything the model wrote around the call. Prose, not protocol — kept, never displayed raw. */
  prose: string
}

/**
 * Finds the first balanced `{...}` that parses as JSON and names a tool.
 *
 * Scanning for a balanced object rather than matching `\{[\s\S]*\}`: that regex is greedy from the
 * first brace to the last, so a reply with a sentence, a call, and another sentence containing a
 * brace parsed as neither. It also could not say *where* the object was, which is what lets the
 * surrounding prose be separated from it.
 */
function findToolJson(text: string): { call: ParsedToolCall; start: number; end: number } | null {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let j = i; j < text.length; j++) {
      const ch = text[j]!
      if (escaped) { escaped = false; continue }
      if (ch === '\\') { escaped = true; continue }
      if (ch === '"') { inString = !inString; continue }
      if (inString) continue
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth > 0) continue
        const slice = text.slice(i, j + 1)
        try {
          const parsed = JSON.parse(slice)
          if (parsed && typeof parsed.tool === 'string') {
            return {
              call: {
                tool: parsed.tool,
                input: parsed.input && typeof parsed.input === 'object' ? parsed.input : {},
                prose: '',
              },
              start: i,
              end: j + 1,
            }
          }
        } catch {
          // Not a tool call — keep scanning from the next brace.
        }
        break
      }
    }
  }
  return null
}

export function parseToolCall(text: string): ParsedToolCall | null {
  const trimmed = String(text || '').trim()
  if (!trimmed) return null

  // A fenced block is the model following the "JSON only" instruction and then decorating it.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced?.[1] ? fenced[1] : trimmed
  const found = findToolJson(body)
  if (!found) return null

  const prose = fenced?.[1]
    ? trimmed.replace(fenced[0], '').trim()
    : `${body.slice(0, found.start)} ${body.slice(found.end)}`.trim()
  return { ...found.call, prose }
}

/**
 * Removes a tool call the model left inside prose it meant as an answer.
 *
 * Models narrate what they did and paste the call back in while doing so. Displayed verbatim that
 * is protocol leaking into the conversation — the user sees `{"tool": "navigate_to", …}` in the
 * middle of a sentence and cannot tell whether something went wrong.
 */
export function stripToolJson(text: string): string {
  let out = String(text || '')
  for (let guard = 0; guard < 8; guard++) {
    const found = findToolJson(out)
    if (!found) break
    out = `${out.slice(0, found.start)}${out.slice(found.end)}`
  }
  return out.replace(/```(?:json)?\s*```/g, '').replace(/\n{3,}/g, '\n\n').trim()
}
