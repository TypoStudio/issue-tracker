// The record agreement key registration, moved out of the v1 client (IST-122 W1). Ported from the
// v1 `client.test.ts`; the "once per session" case went with the client, which no longer sends it.

import { describe, expect, it } from 'vitest'

import { RelayClient } from '../client'
import { DeviceDouble } from '../deviceDouble'
import type { InnerCommand } from '../protocol'
import { importVerifyKey, unb64 } from '../crypto/keys'
import { bs } from '../crypto/wire'
import { publishAgreementKey } from './agreement'
import { agreementClaimPayload } from './records'

describe('publishAgreementKey', () => {
  it('sends this browser record agreement key, signed by its identity key', async () => {
    const device = await DeviceDouble.create()
    const client = new RelayClient(device.pairing, device.clientDeps())

    expect(await publishAgreementKey(client, device.identity)).toBe(true)

    const sent = device.received.filter((r) => (r.inner.type as string) === 'tracker.browser.register-agreement')
    expect(sent).toHaveLength(1)
    const inner = sent[0]!.inner as InnerCommand & { agreePublicJwk: { x: string }; claim: string }
    // The control conversation: this is about the browser, not about one conversation (§2.3).
    expect(inner.conversationId).toBe('-')
    expect(inner.agreePublicJwk).toEqual(device.identity.publicRecordAgreeJwk)
    expect(inner.agreePublicJwk.x).not.toBe(device.identity.publicSignJwk.x)
    expect(unb64(inner.claim)).toHaveLength(64)
    // One approved browser must not be able to register a record-key recipient for another.
    expect(Object.keys(inner)).not.toContain('browserKeyId')

    const verifyKey = await importVerifyKey(device.identity.publicSignJwk)
    const payload = agreementClaimPayload(
      device.pairing.deploymentId,
      device.identity.browserKeyId,
      inner.agreePublicJwk as never,
    )
    expect(
      await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, bs(unb64(inner.claim)), bs(payload)),
    ).toBe(true)
  })

  it('answers false rather than failing when the app refuses it', async () => {
    const device = await DeviceDouble.create()
    const deps = device.clientDeps()
    const client = new RelayClient(device.pairing, {
      ...deps,
      fetch: async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.includes('/commands')) return new Response('{}', { status: 403 })
        return deps.fetch(input, init)
      },
    })

    await client.ensureSession()
    expect(await publishAgreementKey(client, device.identity)).toBe(false)
  })
})
