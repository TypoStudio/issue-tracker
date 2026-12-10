// @vitest-environment happy-dom
//
// What the palette shows while a relay runner works (RLY-5-76).
//
// RLY-5-66 moved tool calls onto events of their own, and this store went on reading the display
// string the old `tool` channel carried. Between the two tickets the palette drew **no tool rows at
// all** for a relay runner: a codex run showed 생각하는 중 and nothing else for minutes, which is
// what "codex 제대로 작동 안하는 듯" looked like from the outside.

import { describe, expect, it } from 'vitest'

import { applyRelayChannel } from '@/stores/agentAskStore'

function turn() {
  return {
    question: '커밋 안된 파일 보여줘',
    answer: '',
    runId: null,
    toolCalls: [],
    steps: [] as any[],
    proposals: [],
    navigation: null,
    refusalCategory: null,
    phase: null,
    at: Date.now(),
  } as any
}

describe('a tool call streamed to the palette', () => {
  it('opens a row while it runs and settles that row when it answers', async () => {
    const t = turn()

    expect(
      applyRelayChannel(t, {
        type: 'relay',
        channel: 'tool-call',
        toolUseId: 'toolu_1',
        toolName: 'Bash',
        input: { command: 'git status --short' },
      }),
    ).toBe(true)
    expect(t.steps).toHaveLength(1)
    expect(t.steps[0]).toMatchObject({ tool: 'Bash', status: 'running' })
    expect(t.steps[0].input).toEqual({ command: 'git status --short' })

    applyRelayChannel(t, {
      type: 'relay',
      channel: 'tool-result',
      toolUseId: 'toolu_1',
      ok: true,
      text: ' M a.ts',
    })
    // Settled in place: one row, not a second one saying the same call finished.
    expect(t.steps).toHaveLength(1)
    expect(t.steps[0]).toMatchObject({ status: 'done', error: null })
    expect(t.steps[0].result).toEqual({ output: ' M a.ts' })
  })

  it('settles the row the result belongs to, not the newest one', async () => {
    const t = turn()
    for (const id of ['toolu_1', 'toolu_2']) {
      applyRelayChannel(t, { type: 'relay', channel: 'tool-call', toolUseId: id, toolName: 'Bash', input: {} })
    }

    applyRelayChannel(t, {
      type: 'relay',
      channel: 'tool-result',
      toolUseId: 'toolu_1',
      ok: false,
      text: 'no such file',
    })

    expect(t.steps.map((s: any) => s.status)).toEqual(['failed', 'running'])
    expect(t.steps[0].error).toBe('no such file')
  })

  it('still understands an app that predates the split', async () => {
    // Version skew is real here: the browser is served by the deployment, the app is installed on
    // the user's machine and updates on its own schedule.
    const t = turn()

    expect(applyRelayChannel(t, { type: 'relay', channel: 'tool', text: 'Read · /Users/x/main.rs' })).toBe(true)

    expect(t.steps).toHaveLength(1)
    expect(t.steps[0]).toMatchObject({ tool: 'Read', status: 'done' })
  })

  it('leaves anything it does not handle to the caller', async () => {
    // The negative control: `onStream` reads `type: 'result'` after this returns false, and a
    // helper that swallowed it would end every turn's settling.
    const t = turn()

    expect(applyRelayChannel(t, { type: 'result', subtype: 'success' })).toBe(false)
    expect(applyRelayChannel(t, { type: 'relay', channel: 'assistant', text: '확인했습니다.' })).toBe(true)
    expect(t.answer).toBe('확인했습니다.')
  })
})
