// @vitest-environment happy-dom
//
// The tool row shows what was run and what came back (RLY-5-66).
//
// The app used to send each call as the display string `이름 · 인자` and throw the arguments away in
// the building, and it never sent the result at all. So the expanded row said 표시할 상세 내용이
// 없습니다, and the grouping that collapses a run of calls into "명령 3개 실행" never triggered —
// it groups *finished* calls, and without a result none of them was ever finished.
//
// 서버는 결과 생략하고 로컬은 보여지게: the call travels on both roads, the result only over loopback.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { normalizeEvent } from '@/stores/agentSessionStore'

type Listener = (payload: unknown) => void

const listeners = new Map<string, Listener>()

vi.mock('@/agent/transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/transport')>()),
  getAgentTransport: () => ({
    listSessions: async () => [],
    listSessionRunners: async () => [],
    subscribe: async (channel: string, _id: unknown, fn: Listener) => {
      listeners.set(channel, fn)
      return () => listeners.delete(channel)
    },
  }),
}))
vi.mock('@/stores/agentTargetStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/agentTargetStore')>()),
  agentCan: () => true,
}))
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const SESSION = 'conv_1'

const call = {
  type: 'relay',
  channel: 'tool-call',
  toolUseId: 'toolu_1',
  toolName: 'Bash',
  input: { command: 'git status --short', description: '변경 확인' },
}
const result = {
  type: 'relay',
  channel: 'tool-result',
  toolUseId: 'toolu_1',
  ok: true,
  text: ' M web/src/stores/agentSessionStore.ts',
}

beforeEach(() => {
  setActivePinia(createPinia())
  listeners.clear()
})

describe('a tool call arriving over the relay', () => {
  it('carries the arguments the expanded row shows', () => {
    const [item] = normalizeEvent(call)

    expect(item!.kind).toBe('tool')
    expect(item!.toolName).toBe('Bash')
    expect(item!.toolUseId).toBe('toolu_1')
    // The hint is the one argument that tells two calls of the same tool apart…
    expect(item!.text).toBe('git status --short')
    // …and the detail is the whole thing, which is what was missing.
    expect(item!.input).toContain('command: git status --short')
    expect(item!.input).toContain('변경 확인')
  })

  it('becomes a result row that knows which call it answers', () => {
    const [item] = normalizeEvent(result)

    expect(item!.kind).toBe('toolResult')
    expect(item!.toolUseId).toBe('toolu_1')
    expect(item!.ok).toBe(true)
    expect(item!.text).toBe(' M web/src/stores/agentSessionStore.ts')
  })

  it('says a clipped argument or output is a beginning', () => {
    const [clipped] = normalizeEvent({ ...call, truncated: true })
    expect(clipped!.input!.endsWith('…')).toBe(true)

    const [whole] = normalizeEvent(call)
    expect(whole!.input!.endsWith('…')).toBe(false)

    const [cutResult] = normalizeEvent({ ...result, truncated: true })
    expect(cutResult!.text.endsWith('…')).toBe(true)
  })

  it('shows structured arguments and results as lines rather than JSON', () => {
    const [ask] = normalizeEvent({
      ...call,
      toolName: 'AskUserQuestion',
      input: {
        questions: [
          { question: '어떻게 할까요?', options: [{ label: '버리고 삭제', description: '되돌릴 수\n없습니다.' }] },
        ],
      },
    })
    expect(ask!.input).toBe(
      [
        'questions:',
        '  - question: 어떻게 할까요?',
        '    options:',
        '      - label: 버리고 삭제',
        '        description:',
        '          되돌릴 수',
        '          없습니다.',
      ].join('\n'),
    )

    // A result that is JSON text (most MCP tools answer that way) reads the same way.
    const [json] = normalizeEvent({ ...result, text: '{"ok":true,"items":["a","b"]}' })
    expect(json!.text).toBe(['ok: true', 'items:', '  - a', '  - b'].join('\n'))
  })

  it('marks a failed call as failed', () => {
    const [item] = normalizeEvent({ ...result, ok: false, text: 'No such file or directory' })

    expect(item!.ok).toBe(false)
  })
})

describe('the timeline the two produce', () => {
  it('folds the result into the call, which is what makes the row expandable and groupable', async () => {
    const sessions = await live()

    emit(call)
    emit(result)

    const timeline = sessions.timelineOf(SESSION)
    expect(timeline).toHaveLength(1)
    expect(timeline[0]!.kind).toBe('tool')
    expect(timeline[0]!.result).toBe(' M web/src/stores/agentSessionStore.ts')
    expect(timeline[0]!.resultOk).toBe(true)
  })

  it('leaves a call with no result unfinished, which is a browser on another computer', async () => {
    // `share::record_event` keeps tool output off the relayed road, so the row keeps its arguments
    // and never gains an output. `result === undefined` is also what the grouping reads as "still
    // running", so these stay on screen one by one rather than collapsing into a count.
    const sessions = await live()

    emit(call)

    const [row] = sessions.timelineOf(SESSION)
    expect(row!.input).toContain('git status --short')
    expect(row!.result).toBeUndefined()
  })

  it('keeps two calls of one turn as two rows', async () => {
    const sessions = await live()

    emit(call)
    emit({ ...call, toolUseId: 'toolu_2', input: { command: 'yarn test' } })
    emit({ ...result, toolUseId: 'toolu_2', text: 'ok' })

    const timeline = sessions.timelineOf(SESSION)
    expect(timeline).toHaveLength(2)
    // The second result found its own call, not the first one on the list.
    expect(timeline[0]!.result).toBeUndefined()
    expect(timeline[1]!.result).toBe('ok')
  })
})

async function live() {
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const sessions = useAgentSessionStore()
  await sessions.init()
  return sessions
}

/** One event down the live path the app publishes on, `isOurs` and all — hence `server`, which the
 *  store compares against this window's origin before it looks at anything else. */
function emit(event: Record<string, unknown>) {
  const listener = listeners.get('session/event')
  if (!listener) throw new Error('the store did not subscribe')
  listener({ sessionId: SESSION, event, server: window.location.origin })
}
