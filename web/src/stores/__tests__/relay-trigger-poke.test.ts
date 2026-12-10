// @vitest-environment happy-dom
//
// An issue change pokes the relay app on this computer to look at the trigger queue (IST-28).
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listeners: Array<(path: string) => void> = []
const triggers = { value: [{ id: 'trg_1' }] as unknown[] }
const pollTriggersNow = vi.fn(async () => {})
const target = { kind: 'relay-local' as string }

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => triggers.value),
  onApiWrite: (l: (path: string) => void) => { listeners.push(l); return () => {} },
  pendingRequests: { value: 0 },
}))
vi.mock('@/agent/transport', () => ({ getAgentTransport: () => ({ pollTriggersNow }) }))
vi.mock('@/stores/agentTargetStore', () => ({ useAgentTargetStore: () => ({ selected: target }) }))

import { registerTriggerPoke } from '@/composables/useTriggerPoke'

function write(path: string) {
  for (const l of listeners) l(path)
}

describe('trigger poke', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    pollTriggersNow.mockClear()
    target.kind = 'relay-local'
    triggers.value = [{ id: 'trg_1' }]
    registerTriggerPoke()
    write('/manage/triggers/me') // forget the cached answer between tests
  })
  afterEach(() => vi.useRealTimers())

  it('pokes once, a moment after a burst of issue writes', async () => {
    write('/manage/issues/p1/i1')
    write('/manage/issues/p1/i1/comments')
    write('/manage/issues/p1/i2')
    await vi.advanceTimersByTimeAsync(1000)
    expect(pollTriggersNow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1500)
    expect(pollTriggersNow).toHaveBeenCalledTimes(1)
  })

  it('ignores writes that cannot fire a trigger', async () => {
    write('/manage/config/status')
    write('/manage/notifications/n1/read')
    await vi.advanceTimersByTimeAsync(3000)
    expect(pollTriggersNow).not.toHaveBeenCalled()
  })

  it('stays quiet for a relay that is not on this computer', async () => {
    target.kind = 'relay-via-server'
    write('/manage/releases/p1/r1')
    await vi.advanceTimersByTimeAsync(3000)
    expect(pollTriggersNow).not.toHaveBeenCalled()
  })

  it('stays quiet for a user with no personal triggers', async () => {
    triggers.value = []
    write('/manage/issues/p1/i1')
    await vi.advanceTimersByTimeAsync(3000)
    expect(pollTriggersNow).not.toHaveBeenCalled()
  })
})
