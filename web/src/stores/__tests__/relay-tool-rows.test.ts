// @vitest-environment happy-dom
//
// What the runner is doing, as rows rather than a paragraph (RLY-5-64).
//
// The app forwards each tool call on its own `tool` channel as `이름 · 인자`. The browser dropped it
// into the same branch as the agent's prose, and because every call of a turn carried one
// `streamId`, the merge that turns token deltas into a single growing paragraph glued the whole
// turn's shell commands into one unreadable block — which is how it was reported.

import { describe, expect, it } from 'vitest'

import { normalizeEvent } from '@/stores/agentSessionStore'

function relay(channel: string, text: string, streamId?: string) {
  return normalizeEvent({ type: 'relay', channel, text, streamId })
}

describe('a tool call on the relay', () => {
  it('becomes a tool row, not the agent speaking', () => {
    const [item] = relay('tool', 'Bash · git status --short', 'turn_1:tool:4')

    expect(item!.kind).toBe('tool')
    expect(item!.toolName).toBe('Bash')
    // The argument that tells one call from the next, kept as the row's hint.
    expect(item!.text).toBe('git status --short')
  })

  it('keeps a call with no argument readable', () => {
    const [item] = relay('tool', 'Read')

    expect(item!.kind).toBe('tool')
    expect(item!.toolName).toBe('Read')
    expect(item!.text).toBe('')
  })

  it('gives each call its own stream id, so two do not merge into one row', () => {
    // The merge is by `streamId`; sharing one is what produced the block of shell.
    const first = relay('tool', 'Bash · cd /srv', 'turn_1:tool:4')[0]
    const second = relay('tool', 'Bash · ls -l', 'turn_1:tool:5')[0]

    expect(first!.streamId).not.toBe(second!.streamId)
  })

  it('still merges the agent’s own text, which arrives token by token', () => {
    const first = relay('assistant', '현재 폴더는 ', 'turn_1:assistant')[0]
    const second = relay('assistant', '/srv 입니다.', 'turn_1:assistant')[0]

    expect(first!.kind).toBe('assistant')
    expect(first!.streamId).toBe(second!.streamId)
  })
})
