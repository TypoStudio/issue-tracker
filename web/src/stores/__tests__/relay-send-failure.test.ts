// @vitest-environment happy-dom
//
// A prompt that never lands says so (RLY-5-121).
//
// The shape this is about: 이슈 작업 starts a session and then sends the opening brief as its first
// turn. The send failed, the launch popover had already closed, and nothing else was listening — so
// the dialog sat at 대기 중 over an empty transcript while a CLI waited on stdin for a brief that
// was never written. "Nothing was asked" and "the answer is still coming" looked identical.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sendPrompt = vi.fn()
/** What `agentCan('session')` answers, per test. */
const canRunSessions = { value: true }

vi.mock('@/agent/transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/transport')>()),
  getAgentTransport: () => ({
    sendPrompt,
    listSessions: async () => [],
    listSessionRunners: async () => [],
    subscribe: async () => () => {},
  }),
}))
vi.mock('@/stores/agentTargetStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/agentTargetStore')>()),
  agentCan: () => canRunSessions.value,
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
  canRunSessions.value = true
})

describe('an opening brief that does not land', () => {
  it('leaves the reason in the conversation rather than an empty one', async () => {
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    sendPrompt.mockRejectedValueOnce(new Error('unknown-session'))

    await expect(store.send(SESSION, '이 이슈를 구현하라')).rejects.toThrow()

    const items = store.timelineOf(SESSION)
    // The question is taken back — it was never asked …
    expect(items.some((i) => i.kind === 'user')).toBe(false)
    // … and what is left says why, rather than nothing at all.
    expect(items.at(-1)?.kind).toBe('error')
    expect(items.at(-1)?.text).toContain('unknown-session')
  })

  it('refuses out loud when the target cannot run sessions', async () => {
    // It used to return silently, which is what let a session start with no brief behind it.
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    canRunSessions.value = false

    await expect(store.send(SESSION, '이 이슈를 구현하라')).rejects.toThrow()
    expect(sendPrompt).not.toHaveBeenCalled()
  })

  it('shows the files on the message they were sent with (IST-7)', async () => {
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    sendPrompt.mockResolvedValueOnce(undefined)

    await store.send(SESSION, '이 화면 봐줘', ['att_1'], [{ name: 'shot.png', preview: 'data:image/png;base64,aGk=' }])

    expect(sendPrompt).toHaveBeenCalledWith(SESSION, '이 화면 봐줘', ['att_1'])
    const user = store.timelineOf(SESSION).find((i) => i.kind === 'user')
    expect(user?.attachments).toEqual([{ name: 'shot.png', preview: 'data:image/png;base64,aGk=' }])
  })

  it('keeps the question when it does land', async () => {
    // The negative control: a send that works leaves the user's bubble and no error.
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    sendPrompt.mockResolvedValueOnce(undefined)

    await store.send(SESSION, '이 이슈를 구현하라')

    const items = store.timelineOf(SESSION)
    expect(items.at(-1)?.kind).toBe('user')
    expect(items.some((i) => i.kind === 'error')).toBe(false)
  })
})
