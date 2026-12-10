// @vitest-environment happy-dom
//
// A quick chat whose conversation the app no longer has (RLY-5-100).
//
// The palette keeps its `conv_…` across reloads because the loop runs on the app's side. When the
// app loses that row every send comes back `scope`, and the screen said only
// "이 연결에는 그 대상에 접근할 권한이 없습니다" — a permission sentence, for a browser that is
// connected and approved, with no way forward. The way forward is a new conversation.

import { describe, expect, it, vi } from 'vitest'

import { sendQuickPromptRecovering } from '@/stores/agentAskStore'
import { RelayCommandRejectedError } from '@/agent/relay/transportShared'

const scopeRefusal = () => new RelayCommandRejectedError('scope', '이 대화에 대한 권한이 없습니다.', false)

describe('a quick-chat prompt', () => {
  it('goes out once when the conversation is still there', async () => {
    const send = vi.fn(async () => {})
    const start = vi.fn(async () => 'conv_new')

    const used = await sendQuickPromptRecovering({
      conversationId: 'conv_old',
      send,
      start,
      resubscribe: async () => {},
    })

    expect(used).toBe('conv_old')
    expect(send).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
  })

  it('starts a new conversation and sends again when the app has lost the old one', async () => {
    const send = vi.fn(async (id: string) => {
      if (id === 'conv_old') throw scopeRefusal()
    })
    const start = vi.fn(async () => 'conv_new')
    const resubscribed: string[] = []

    const used = await sendQuickPromptRecovering({
      conversationId: 'conv_old',
      send,
      start,
      resubscribe: async (id) => {
        resubscribed.push(id)
      },
    })

    expect(used).toBe('conv_new')
    expect(send).toHaveBeenNthCalledWith(2, 'conv_new')
    // Listening to the new one before the prompt goes out, or the answer arrives with nobody there.
    expect(resubscribed).toEqual(['conv_new'])
  })

  it('raises anything else, and tries nothing', async () => {
    // The negative control. A refusal that names a different reason is about this prompt, not about
    // the conversation — re-asking on a fresh one would ask a question the app already said no to.
    const send = vi.fn(async () => {
      throw new RelayCommandRejectedError('preempted', '이전 질문이 아직 끝나지 않았습니다.', true)
    })
    const start = vi.fn(async () => 'conv_new')

    await expect(
      sendQuickPromptRecovering({ conversationId: 'conv_old', send, start, resubscribe: async () => {} }),
    ).rejects.toThrow('preempted')
    expect(start).not.toHaveBeenCalled()
  })

  it('does not swallow a second refusal', async () => {
    // One retry, not a loop: an app that refuses the fresh conversation too is refusing for a
    // reason this cannot fix.
    const send = vi.fn(async () => {
      throw scopeRefusal()
    })

    await expect(
      sendQuickPromptRecovering({
        conversationId: 'conv_old',
        send,
        start: async () => 'conv_new',
        resubscribe: async () => {},
      }),
    ).rejects.toBeInstanceOf(RelayCommandRejectedError)
    expect(send).toHaveBeenCalledTimes(2)
  })
})
