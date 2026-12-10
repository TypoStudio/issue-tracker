// @vitest-environment happy-dom
//
// Which conversation a quick-chat prompt goes to once the runner picker has been used (RLY-5-102).
//
// A conversation on the app runs every turn on the runner it was started with, and
// `conversation.prompt` names none. So a runner picked later has to mean a new conversation —
// before this, switching from a runner that could not answer to one that could sent the next
// question to the same process and got the same failure ("러너 상관없이 작동을 안한다").

import { describe, expect, it } from 'vitest'

import { quickConversationFor } from '@/stores/agentAskStore'

describe('the conversation a prompt goes to', () => {
  it('is the one the tab holds when the runner has not changed', () => {
    expect(quickConversationFor('conv_1', 'rnr_claude', 'rnr_claude')).toBe('conv_1')
  })

  it('is a new one when another runner was picked', () => {
    expect(quickConversationFor('conv_1', 'rnr_agy', 'rnr_claude')).toBeNull()
  })

  it('is a new one when there is none yet', () => {
    expect(quickConversationFor(null, null, 'rnr_claude')).toBeNull()
  })

  it('keeps a conversation whose runner was never written down', () => {
    // The negative control for the rule: a thread restored from a tab older than this field is not
    // thrown away for lacking it.
    expect(quickConversationFor('conv_1', null, 'rnr_claude')).toBe('conv_1')
  })
})
