// @vitest-environment happy-dom
//
// What an error box says, as opposed to what a chip says (RLY-5-92).
//
// `다시 인증 필요` is two words because it lives in a status chip. Handed to the user as the whole
// of an error message it says neither what happened nor what to do — and 인증 is not this product's
// word at all: the app has no login, and connecting *is* the authorisation (RLY-4-10). What the
// user does next is press 이 컴퓨터 연결, so the sentence names it.

import { describe, expect, it } from 'vitest'

import { agentErrorMessage } from '@/utils/agentErrorMessage'
import { RelayError } from '@/agent/relay/client'
import { i18n } from '@/i18n'

i18n.global.locale.value = 'ko'

describe('an error from the relay', () => {
  it('tells a revoked browser how to come back', () => {
    const text = agentErrorMessage(new RelayError('NEEDS_REAUTH', 'revoked'))

    expect(text).toContain('이 컴퓨터 연결')
    // The chip's wording is not a sentence and must not be one here.
    expect(text).not.toBe('다시 인증 필요')
    // And the word for it is 연결, because that is the button and the concept this app has.
    expect(text).not.toContain('인증 필요')
  })

  it('tells an unreachable app what to check', () => {
    const text = agentErrorMessage(new RelayError('DISCONNECTED', 'no socket'))

    // Where to look (the menu bar), and what to press when it is there anyway (RLY-5-94).
    expect(text).toContain('메뉴바')
    expect(text).toContain('이 컴퓨터 연결')
    expect(text).not.toBe('연결 안 됨')
  })

  // RLY-5-117. The runner failing is not the app refusing: its own sentence, and nothing in front.
  it("shows a runner's failure in the runner's words", async () => {
    const { RelayCommandRejectedError } = await import('@/agent/transport')
    const detail = 'Antigravity (agy) 사용 한도에 도달했습니다. Individual quota reached. Resets in 145h58m34s.'
    expect(agentErrorMessage(new RelayCommandRejectedError('runtime_error', detail, false))).toBe(detail)
    // The negative control: an unknown code the app refused with still says it was refused.
    expect(agentErrorMessage(new RelayCommandRejectedError('something_new', 'x', false))).toContain('앱이 요청을 거부했습니다')
  })

  it('leaves everything else as it was', () => {
    // The negative control: the mapper is not a place to invent sentences for errors that already
    // carry their own.
    expect(agentErrorMessage(new Error('ENOENT: no such file'))).toBe('ENOENT: no such file')
  })
})
