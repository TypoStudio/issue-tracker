// Registering this browser's record agreement key with the app (RLY-4-4).
//
// v1's `RelayClient.publishAgreementKey`, moved out of the client when the client was vendored from
// packages/agent-client (IST-122 W1): record keys are the tracker feature's, so the command is
// `tracker.browser.register-agreement` (IST-122 R2), sent only when the app's table names it
// (`LocalRelayTransport.registerRecordAgreement`) and only by a browser `<scheme>://pair` approved.

import { CONTROL_CONVERSATION_ID, type InnerCommand } from '../protocol'
import type { RelayChannel } from '../transportShared'
import type { BrowserIdentity } from '../crypto/identityStore'
import { claimAgreementKey } from './records'
import type { BrowserRegisterAgreementCommand } from './protocol'

/**
 * Tells the app which long-term key to wrap this browser's **record keys** to (RLY-4-4).
 *
 * **Idempotent and best-effort.** Re-registering the same key is a no-op for the app, and a failure
 * is swallowed: without it this browser simply receives no key envelopes and 원격 기록 stays
 * unreadable, which is a degraded state the UI already renders.
 *
 * Returns whether the app accepted it.
 */
export async function publishAgreementKey(
  client: Pick<RelayChannel, 'deploymentId' | 'deviceId' | 'newId' | 'sendCommand'>,
  identity: BrowserIdentity,
): Promise<boolean> {
  try {
    const claim = await claimAgreementKey(
      identity.signKeys.privateKey,
      client.deploymentId,
      identity.browserKeyId,
      identity.publicRecordAgreeJwk,
    )
    const commandId = client.newId('cmd_')
    const inner: BrowserRegisterAgreementCommand = {
      type: 'tracker.browser.register-agreement',
      commandId,
      clientRequestId: client.newId('req_'),
      // The control conversation (§2.3): this is about the browser, not about one conversation.
      conversationId: CONTROL_CONVERSATION_ID,
      generation: 0,
      issuedAtMs: Date.now(),
      expectedRevision: null,
      agreePublicJwk: claim.agreementPublicKey,
      claim: claim.signature,
    }
    // `browserKeyId` is deliberately absent from the payload — the app takes the subject from the
    // key that signed this frame. The v2 client is typed to the base commands only.
    await client.sendCommand(inner as unknown as InnerCommand, {
      commandId,
      clientRequestId: inner.clientRequestId,
      targetDeviceId: client.deviceId,
      generation: 0,
    })
    return true
  } catch {
    return false
  }
}
