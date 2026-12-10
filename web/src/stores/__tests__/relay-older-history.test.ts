// @vitest-environment happy-dom
//
// Scrolling up a long conversation reads the turns before the snapshot window (IST-26).
//
// A reopened conversation showed only what the last 200 events made, and nothing older could be
// reached. The store now prepends one page at a time; these cover what the dialog relies on — the
// order, a turn cut by the page boundary, live output that arrived in the meantime, and the stop.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const readSessionTranscript = vi.fn()
const readOlderTranscript = vi.fn()

vi.mock('@/agent/transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/transport')>()),
  getAgentTransport: () => ({ readSessionTranscript, readOlderTranscript }),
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

/** One turn as the relay transport writes it. */
function line(turnId: string, channel: 'user' | 'assistant', text: string): string {
  return JSON.stringify({ type: 'relay', channel, text, streamId: `${turnId}:${channel}` })
}

beforeEach(() => {
  setActivePinia(createPinia())
  readSessionTranscript.mockReset()
  readOlderTranscript.mockReset()
})

async function restored() {
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const sessions = useAgentSessionStore()
  readSessionTranscript.mockResolvedValue(
    [line('turn_a', 'assistant', '뒷부분'), line('turn_q2', 'user', '두 번째 질문')].join('\n'),
  )
  await sessions.restoreTimeline(SESSION)
  return sessions
}

describe('older turns', () => {
  it('go in front, and a turn cut by the page boundary is one bubble', async () => {
    const sessions = await restored()
    expect(sessions.olderOf(SESSION)).toBe(true)
    readOlderTranscript.mockResolvedValue({
      text: [line('turn_q1', 'user', '첫 질문'), line('turn_a', 'assistant', '앞부분 ')].join('\n'),
      more: true,
    })

    expect(await sessions.loadOlder(SESSION)).toBe(true)

    expect(sessions.timelineOf(SESSION).map((i) => [i.kind, i.text])).toEqual([
      ['user', '첫 질문'],
      ['assistant', '앞부분 뒷부분'],
      ['user', '두 번째 질문'],
    ])
    expect(sessions.olderOf(SESSION)).toBe(true)
  })

  it('keeps live output that arrived while the page was in flight, after it and once', async () => {
    const sessions = await restored()
    readOlderTranscript.mockImplementation(async () => {
      const now = sessions.timelineOf(SESSION)
      sessions.timelines.set(SESSION, [...now, { kind: 'assistant', text: '실시간 답' }])
      return { text: line('turn_q1', 'user', '첫 질문'), more: false }
    })

    await sessions.loadOlder(SESSION)

    expect(sessions.timelineOf(SESSION).map((i) => i.text)).toEqual([
      '첫 질문',
      '뒷부분',
      '두 번째 질문',
      '실시간 답',
    ])
  })

  it('stops asking once the start is reached', async () => {
    const sessions = await restored()
    readOlderTranscript.mockResolvedValue({ text: line('turn_q1', 'user', '첫 질문'), more: false })

    await sessions.loadOlder(SESSION)
    expect(sessions.olderOf(SESSION)).toBe(false)
    expect(await sessions.loadOlder(SESSION)).toBe(false)
    expect(readOlderTranscript).toHaveBeenCalledTimes(1)
  })

  it('leaves the timeline alone and can be tried again after a failure', async () => {
    const sessions = await restored()
    readOlderTranscript.mockRejectedValueOnce(new Error('offline'))

    expect(await sessions.loadOlder(SESSION)).toBe(false)
    expect(sessions.timelineOf(SESSION)).toHaveLength(2)
    expect(sessions.olderOf(SESSION)).toBe(true)
  })
})

// IST-37 — a reopened conversation used to show a turn's text glued into one bubble with the tool
// calls gone. The transport now writes the snapshot's `parts`; this is what the store makes of them.
describe('a reopened turn with tool calls', () => {
  it('keeps the text pieces apart, with each call as a finished row between them', async () => {
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const sessions = useAgentSessionStore()
    readSessionTranscript.mockResolvedValue(
      [
        line('turn_a', 'assistant', 'template first:'),
        JSON.stringify({ type: 'relay', channel: 'tool-call', toolUseId: 'tu_1', toolName: 'Edit', input: { file_path: '/a.vue' }, truncated: false }),
        JSON.stringify({ type: 'relay', channel: 'tool-result', toolUseId: 'tu_1', ok: true, text: '' }),
        line('turn_a', 'assistant', 'Now the script:'),
      ].join('\n'),
    )

    await sessions.restoreTimeline(SESSION)

    expect(sessions.timelineOf(SESSION).map((i) => [i.kind, i.text, i.result, i.resultOk])).toEqual([
      ['assistant', 'template first:', undefined, undefined],
      ['tool', '/a.vue', '', true],
      ['assistant', 'Now the script:', undefined, undefined],
    ])
  })
})
