// @vitest-environment happy-dom
//
// A refused prompt takes its bubble back with it (RLY-5-65).
//
// The bubble is drawn before the round trip so the conversation reacts to the key press. When the
// send was refused it stayed — a message claiming the question had been asked, sitting beside an
// error saying it had not. Two of those in a row read as the question being echoed, and left the
// transcript disagreeing with the agent about what it had been asked.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sendPrompt = vi.fn()

vi.mock('@/agent/transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/transport')>()),
  getAgentTransport: () => ({ sendPrompt }),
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

beforeEach(() => {
  setActivePinia(createPinia())
  sendPrompt.mockReset()
})

async function store() {
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  return useAgentSessionStore()
}

describe('sending a prompt', () => {
  it('keeps the bubble when the prompt lands', async () => {
    sendPrompt.mockResolvedValue(undefined)
    const sessions = await store()

    await sessions.send(SESSION, '커밋 안된 파일 보여줘')

    const timeline = sessions.timelineOf(SESSION)
    expect(timeline).toHaveLength(1)
    expect(timeline[0]!.text).toBe('커밋 안된 파일 보여줘')
  })

  it('takes the bubble back when the prompt is refused', async () => {
    sessions_refuse()
    const sessions = await store()

    await expect(sessions.send(SESSION, '커밋 안된 파일 보여줘')).rejects.toThrow()

    // Nothing was asked, so nothing is shown as asked — but the reason stays, because a
    // conversation that goes empty and silent is how an unsent brief hid (RLY-5-121).
    const timeline = sessions.timelineOf(SESSION)
    expect(timeline.some((item) => item.kind === 'user')).toBe(false)
    expect(timeline.map((item) => item.kind)).toEqual(['error'])
  })

  it('leaves an answer that arrived in between alone', async () => {
    // A refusal of *this* prompt says nothing about what else the conversation received while it
    // was in flight, so only the one row this call added may be taken back.
    const sessions = await store()
    sendPrompt.mockImplementation(async () => {
      const now = sessions.timelineOf(SESSION)
      sessions.timelines.set(SESSION, [...now, { kind: 'assistant', text: '앞선 답이 도착' }])
      throw new Error('refused')
    })

    await expect(sessions.send(SESSION, '두 번째 질문')).rejects.toThrow()

    const timeline = sessions.timelineOf(SESSION)
    // The question, the answer that arrived in between, and the refusal (RLY-5-121).
    expect(timeline).toHaveLength(3)
    expect(timeline.some((item) => item.text === '두 번째 질문')).toBe(true)
    expect(timeline.at(-1)?.kind).toBe('error')
  })
})

function sessions_refuse() {
  sendPrompt.mockRejectedValue(new Error('revision_conflict'))
}
