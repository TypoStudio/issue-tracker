// One sentence for anything the agent transport throws (RLY-2-10).
//
// Three kinds of failure reach the agent screens, and `String(e)` flattens all three into the
// same unreadable line:
//
//   - a feature this target cannot do        → the error's `message` is already an i18n key
//   - the app refusing one command           → `command.rejected { code }`, and the code is the
//                                              only part that says what to do next
//   - the connection itself being gone       → design §2's `연결 안 됨` / `다시 인증 필요`
//
// Everything else keeps falling through to its own text, which is what a runner's own error is.

import { i18n } from '@/i18n'
import { AgentFeatureUnsupportedError, RelayCommandRejectedError } from '@/agent/transport'
import { RelayError } from '@/agent/relay/client'
import { RelayMissingIdError } from '@/agent/relay/transportShared'

export function agentErrorMessage(error: unknown): string {
  const t = i18n.global.t

  if (error instanceof AgentFeatureUnsupportedError) return t(error.message) as string
  if (error instanceof RelayMissingIdError) return t(error.message) as string

  if (error instanceof RelayCommandRejectedError) {
    const key = `agent.relay.rejected.${error.rejectionCode}`
    if (error.rejectionCode && i18n.global.te(key)) return t(key) as string
    // `runtime_error` is the runner failing, not the app refusing (RLY-5-117): its detail is already
    // the sentence to show — "Antigravity (agy) 사용 한도에 도달했습니다. …" — and wrapping it in
    // "앱이 요청을 거부했습니다. (runtime_error)" blamed the wrong party in front of the one line
    // that mattered.
    if (error.rejectionCode === 'runtime_error' && error.detail.trim()) return error.detail
    return t('agent.relay.rejected.generic', {
      code: error.rejectionCode || 'unknown',
      message: error.detail,
    }) as string
  }

  if (error instanceof RelayError) {
    // RLY-5-7 (결함 B-1) — the one code whose `message` is an i18n key rather than a description,
    // for the same reason `AgentFeatureUnsupportedError` is: the browser is refused before any
    // connection state exists, so there is no status line to borrow a sentence from.
    if (error.code === 'UNSUPPORTED_ENVIRONMENT') return t(error.message) as string
    // Sentences, not the status chips (RLY-5-92). `다시 인증 필요` and `연결 안 됨` are two and
    // three words because they live in a chip; as the whole of an error box they say neither what
    // happened nor what to do — and **인증 is not this product's word**: the app has no login, and
    // connecting *is* the authorisation (RLY-4-10). What the user does next is press 이 컴퓨터
    // 연결, so that is what the sentence names.
    if (error.code === 'NEEDS_REAUTH') return t('agent.relay.error.CONNECTION_REVOKED') as string
    if (error.code === 'DISCONNECTED') return t('agent.relay.error.NOT_CONNECTED') as string
    // Every 403 lands here, `frame-inner-schema` (a command this app's version does not know) among
    // them: the vendored client drops the app's reason before throwing (`relay/client.ts`), so the
    // two cannot be told apart from this side (IST-122 W1).
    if (error.code === 'BLOCKED_ORIGIN') return t('agent.relay.error.RELAY_DISABLED') as string
  }

  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : String(error)
}
