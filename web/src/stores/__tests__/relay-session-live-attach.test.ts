// @vitest-environment happy-dom
//
// IST-58 — a quick chat's question must reach the dialog without a reload.
//
// The session store's live handlers belong to one transport. Boot runs `init` before a relay target
// has answered for its capabilities, and a switch to another computer builds a fresh transport with
// nobody listening; either way a conversation started afterwards produced no live events, and the
// agent's question (a permission request) only appeared once a reload subscribed again.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (payload: unknown) => void

function fakeTransport() {
  const handlers = new Map<string, Set<Handler>>()
  return {
    handlers,
    emit(channel: string, payload: unknown) {
      for (const h of handlers.get(channel) ?? []) h(payload)
    },
    listSessions: vi.fn(async () => []),
    listSessionRunners: vi.fn(async () => []),
    readSessionTranscript: vi.fn(async () => ''),
    subscribe: vi.fn(async (channel: string, _id: string | null, handler: Handler) => {
      const set = handlers.get(channel) ?? new Set<Handler>()
      set.add(handler)
      handlers.set(channel, set)
      return () => set.delete(handler)
    }),
    startSession: vi.fn(async () => ({
      id: 'conv_1',
      issueCode: '__palette__',
      runnerId: 'rnr_1',
      status: 'idle',
      createdAt: 1,
      server: window.location.origin,
    })),
    sendPrompt: vi.fn(async () => {}),
  }
}

const sessionCapable = ref(false)
let current: ReturnType<typeof fakeTransport> | null = null

vi.mock('@/stores/agentTargetStore', () => ({
  agentCan: () => sessionCapable.value,
  useAgentTargetStore: () => ({ transport: () => current }),
}))
vi.mock('@/i18n', () => ({ i18n: { global: { t: (key: string) => key } } }))

const permission = () => ({
  sessionId: 'conv_1',
  requestId: 'perm_1',
  toolName: 'AskUserQuestion',
  input: {},
  server: window.location.origin,
})

async function settle() {
  for (let i = 0; i < 5; i++) await nextTick()
  await new Promise((r) => setTimeout(r, 0))
}

let live: { $dispose: () => void } | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  sessionCapable.value = false
  current = null
})

// A store left from the previous test would answer the next gate change with its own watcher.
afterEach(() => {
  live?.$dispose()
  live = null
})

describe('live events reach a quick chat started later', () => {
  it('subscribes once the target answers, even though boot ran before it could', async () => {
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    // Boot: the relay has not answered yet, so the gate is closed.
    live = store
    await store.init()
    expect(store.list).toHaveLength(0)

    current = fakeTransport()
    sessionCapable.value = true
    await settle()

    const s = await store.start({ issueCode: '__palette__', runnerId: 'rnr_1', model: '' })
    await store.send(s.id, '질문해 줘')
    current.emit('session/permission', permission())

    expect(store.permissionsOf('conv_1')).toHaveLength(1)
  })

  it('re-attaches to a transport built after a switch', async () => {
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    live = store
    const first = fakeTransport()
    current = first
    sessionCapable.value = true
    await store.init()
    await settle()

    // Another computer: a fresh transport whose scope nobody has subscribed to.
    const second = fakeTransport()
    current = second
    const s = await store.start({ issueCode: '__palette__', runnerId: 'rnr_1', model: '' })
    await store.send(s.id, '질문해 줘')
    second.emit('session/permission', permission())

    expect(store.permissionsOf('conv_1')).toHaveLength(1)
    // And the old transport's handlers were let go.
    expect(first.handlers.get('session/permission')?.size ?? 0).toBe(0)
    // The first answer also ends the wait.
    second.emit('session/update', { ...(await second.startSession.mock.results[0]!.value), status: 'running' })
    expect(store.awaitingReply.has('conv_1')).toBe(false)
  })
})
