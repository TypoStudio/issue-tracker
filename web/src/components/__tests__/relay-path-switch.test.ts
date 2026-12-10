// Switching road mid-conversation (RLY-5-1).
//
// Design §2: "두 경로는 같은 deviceId, conversationId, 명령 ID, 런타임 이벤트 순번을 사용한다. 전송
// 경로가 바뀌어도 프로세스와 대화는 그대로 유지한다." `path_switch.rs` asserts the app's half of that —
// one command id, one execution, one lane, whichever road it arrived on. This file asserts the
// browser's half, which is a different claim and breaks in different ways:
//
//   1. **the conversation survives** — switching builds a second transport and disposes the first, and
//      everything the first had learned used to be a field on it. The transcript came back empty, the
//      §3.3 revision reset to zero and the new poller restarted from `seq: -1` and replayed the lot;
//   2. **a lost receipt is asked about before it is resent**, and the resend keeps the same
//      `commandId` — which is what makes switching mid-command safe rather than a second execution;
//   3. **another computer is another target** — nothing is carried, because §2 forbids the switch that
//      would carry it;
//   4. **`이 컴퓨터 · 서버 경유` is offered once and chosen deliberately** — §6's last sentence.
//
// The first three run the real transports over the two doubles, which are deliberately the *same*
// machine: `DeviceDouble`'s defaults and the record fixtures agree on `deploymentId` and `deviceId`,
// so "two roads to one computer" is a fact about the harness rather than an assumption in it.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { RelayClient, RelayError } from '@/agent/relay/client'
import { DeviceDouble } from '@/agent/relay/deviceDouble'
import { RemoteRelayClient } from '@/agent/relay/tracker/remoteClient'
import {
  RemoteDouble,
  FIXTURE_CONVERSATION,
  FIXTURE_DEVICE_ID,
  FIXTURE_GENERATION,
} from '@/agent/relay/tracker/remoteDouble'
import { PAIRING_STORAGE_PREFIX, type PairedDevice } from '@/agent/relay/tracker/pairing'
import { CONTROL_CONVERSATION_ID } from '@/agent/relay/protocol'
import type { CommandBindingFrame, InnerCommand, InnerEvent } from '@/agent/relay/protocol'
import {
  bindingOf,
  buildInnerCommand,
  clearPathScopes,
  pathScope,
  sendWithAckRecovery,
  type RelayChannel,
} from '@/agent/relay/transportShared'
import { LocalRelayTransport } from '@/agent/transport/LocalRelayTransport'

const ORIGIN = 'https://issue.example-a.test'
const OTHER_DEVICE = 'dev_OtherMachine22charsX'
const CONVERSATION = FIXTURE_CONVERSATION
/**
 * The execution generation both roads number their events under (§4.3).
 *
 * Taken from the record fixture rather than picked: the relayed road reports the fixture's
 * generation on every page, and a cursor whose generation is behind the page's is read as a process
 * relaunch — which would make the switch look like a gap instead of a continuation.
 */
const GENERATION = FIXTURE_GENERATION

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

function stubBrowser(origin: string): void {
  const store = new Map<string, string>()
  ;(globalThis as Record<string, unknown>)['localStorage'] = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  ;(globalThis as Record<string, unknown>)['window'] = { location: { origin } }
}

function savePairing(paired: PairedDevice): void {
  localStorage.setItem(PAIRING_STORAGE_PREFIX + paired.deploymentId, JSON.stringify(paired))
}

/** Spins until `check` holds, or gives up — so a poll loop's backoff is not a magic `sleep`. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** One token of one turn, as the app records it. */
function delta(seq: number, text: string): Record<string, unknown> {
  return {
    type: 'conversation.delta',
    conversationId: CONVERSATION,
    generation: GENERATION,
    seq,
    emittedAtMs: 1789000000000 + seq,
    turnId: 'turn_path_switch______',
    channel: 'assistant',
    textDelta: text,
  }
}

function snapshot(conversationId: string): Record<string, unknown> {
  return {
    type: 'conversation.snapshot',
    conversationId,
    generation: GENERATION,
    seq: 1,
    emittedAtMs: 1789000000000,
    revision: 4,
    state: 'running',
    mode: 'default',
    runnerId: 'rnr_claude',
    model: 'sonnet',
    workspaceId: 'wks_1',
    title: '경로 전환',
    issueCode: 'DEV-1284',
    turns: [],
    pendingPermissionIds: [],
  }
}

// ---------------------------------------------------------------------------
// The harness: one machine, two roads, and the store that switches between them
// ---------------------------------------------------------------------------

interface Wired {
  device: DeviceDouble
  relay: RemoteDouble
  store: Awaited<ReturnType<typeof openStore>>
}

async function openStore() {
  const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
  return useAgentTargetStore()
}

async function wire(): Promise<Wired> {
  stubBrowser(ORIGIN)
  // The defaults line up with the record fixtures on purpose — same deployment, same `deviceId` — so
  // the two doubles are one computer and the switch below is a *path* switch.
  const device = await DeviceDouble.create()
  expect(device.deploymentId).toBe(ORIGIN)
  expect(device.deviceId).toBe(FIXTURE_DEVICE_ID)
  savePairing(device.pairing)

  // The loopback's reads. One events page carrying two deltas, then nothing — so the cursor lands at
  // `seq: 1` and stays there while the test switches road.
  device.stub('GET /v1/conversations/', async (request) => {
    const id = decodeURIComponent(request.path.split('/')[3] ?? CONTROL_CONVERSATION_ID)
    if (!request.path.endsWith('/events')) {
      return { body: await device.sealSnapshot(id, snapshot(id), 1) }
    }
    const after = Number(request.query.get('after') ?? -1)
    if (id !== CONVERSATION || after >= 1) {
      // An empty page still carries a cursor, and one that has not moved is not a gap (§8).
      return { body: await device.sealEventPage(id, [], after, id === CONVERSATION ? GENERATION : 0) }
    }
    return {
      body: await device.sealEventPage(id, [delta(0, '첫 '), delta(1, '둘 ')], 1, GENERATION),
    }
  })
  device.conversations = [
    {
      conversationId: CONVERSATION,
      kind: 'issue',
      revision: 4,
      generation: GENERATION,
      issueCode: 'DEV-1284',
      runnerId: 'rnr_claude',
      model: 'sonnet',
      state: 'running',
      title: '경로 전환',
      updatedAt: 1789000000000,
    },
  ]

  const relay = await RemoteDouble.create()
  // The same two deltas are already on the relayed stream — the conversation is shared, so both
  // roads carry the same records at the same `seq`. That is what makes "arrives once" meaningful:
  // a poller that restarted from the beginning would hand them over a second time.
  await relay.emit(delta(0, '첫 ') as unknown as InnerEvent)
  await relay.emit(delta(1, '둘 ') as unknown as InnerEvent)

  const deps = relay.clientDeps()
  const getJson = deps.getJson
  const relayDeps = {
    ...deps,
    getJson: <T,>(path: string): Promise<T> => {
      // The double serves one stream and ignores the conversation in the path, so the control
      // conversation's poll would be handed `conv_1`'s records and refuse them. Answering it empty
      // keeps this file about the switch rather than about the double's routing.
      if (path.startsWith(`/agent/relay/conversations/${CONTROL_CONVERSATION_ID}/events`)) {
        return Promise.resolve({ events: [], cursor: -1, generation: 0 } as T)
      }
      return getJson<T>(path)
    },
  }

  const store = await openStore()
  store.clientFactory = (paired) => new RelayClient(paired, device.clientDeps())
  store.remoteClientFactory = (target) => new RemoteRelayClient(target, relayDeps)
  store.deviceFetcher = async () => [
    {
      deviceId: device.deviceId,
      deviceName: '업무용 Mac',
      devicePublicKey: relay.target.devicePublicJwk,
      protocolVersions: [2],
      loopbackPort: device.loopbackPort,
      lastSeenAt: null,
      revokedAt: null,
      browsers: [],
    },
    {
      deviceId: OTHER_DEVICE,
      deviceName: '집 데스크톱',
      devicePublicKey: relay.target.devicePublicJwk,
      protocolVersions: [2],
      loopbackPort: null,
      lastSeenAt: null,
      revokedAt: null,
      browsers: [],
    },
  ]
  await store.refresh()
  return { device, relay, store }
}

// ---------------------------------------------------------------------------
// 1. The conversation survives the switch
// ---------------------------------------------------------------------------

describe('RLY-5-1 — switching road mid-conversation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    clearPathScopes()
  })

  it('keeps the transcript and the cursor, and the next event arrives exactly once', async () => {
    const { store, relay } = await wire()
    const { relayTargetId, viaServerTargetId } = await import('@/stores/agentTargetStore')

    await store.select(relayTargetId({ deploymentId: ORIGIN }))
    const direct = store.transport() as LocalRelayTransport
    const seen: string[] = []
    // The conversation has to be known before anything subscribes to it — a poll loop is started per
    // conversation the transport knows, which is how the real screens reach one too.
    await direct.listSessions()
    await direct.subscribe('session/event', CONVERSATION, (payload) => {
      seen.push(String((payload as { event: { text?: string } }).event.text ?? ''))
    })
    await until(() => seen.length === 2, 'the loopback to deliver its two deltas')

    const scope = pathScope(ORIGIN, FIXTURE_DEVICE_ID)
    expect(scope.cursors.get(CONVERSATION)).toEqual({ generation: GENERATION, seq: 1 })
    expect(scope.conversations.has(CONVERSATION)).toBe(true)

    // The loopback is blocked and the user takes design §2 row 3 — the same computer, by way of the
    // server. Acknowledged first, because §6 says the detour is never taken silently.
    store.loopbackBlocked = true
    store.acknowledgeViaServer()
    await store.select(viaServerTargetId(ORIGIN))
    expect(store.selected?.kind).toBe('relay-via-server')
    expect(store.selected?.deviceId).toBe(FIXTURE_DEVICE_ID)

    // Everything the conversation is, is still there — including the §3.3 revision, which a fresh
    // transport would have sent as 0 and had refused as a conflict.
    expect(scope.conversations.has(CONVERSATION)).toBe(true)
    expect(scope.cursors.get(CONVERSATION)).toEqual({ generation: GENERATION, seq: 1 })
    expect(seen).toEqual(['첫 ', '둘 '])

    // …and the next event arrives on the new road, once. A poller that had restarted from the
    // beginning would put the whole turn in the transcript a second time.
    await relay.emit(delta(2, '셋 ') as unknown as InnerEvent)
    await until(() => seen.length === 3, 'the relayed road to deliver the next delta')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(seen).toEqual(['첫 ', '둘 ', '셋 '])
    expect(pathScope(ORIGIN, FIXTURE_DEVICE_ID).cursors.get(CONVERSATION)).toEqual({
      generation: GENERATION,
      seq: 2,
    })

    await (store.transport() as LocalRelayTransport)?.dispose()
  })

  // -------------------------------------------------------------------------
  // 3. Another computer is another target
  // -------------------------------------------------------------------------

  it('carries nothing to another device, and never selects one by itself', async () => {
    const { store } = await wire()
    const { relayTargetId, remoteTargetId } = await import('@/stores/agentTargetStore')

    await store.select(relayTargetId({ deploymentId: ORIGIN }))
    const direct = store.transport() as LocalRelayTransport
    await direct.listSessions()
    expect(pathScope(ORIGIN, FIXTURE_DEVICE_ID).conversations.has(CONVERSATION)).toBe(true)

    await store.select(remoteTargetId(ORIGIN, OTHER_DEVICE))
    expect(store.selected?.deviceId).toBe(OTHER_DEVICE)

    // A different machine's `conv_…` ids are somebody else's, so its scope starts empty — and the
    // first machine's is untouched, because nothing was moved.
    expect(pathScope(ORIGIN, OTHER_DEVICE).conversations.size).toBe(0)
    expect(pathScope(ORIGIN, OTHER_DEVICE).cursors.size).toBe(0)
    expect(pathScope(ORIGIN, FIXTURE_DEVICE_ID).conversations.has(CONVERSATION)).toBe(true)

    // §2: a selection that no longer exists falls back to the local default rather than to whichever
    // machine happens to be left. Every device disappears except the paired one — which is what the
    // fetcher now says, rather than returning nothing at all: a browser holding a live pairing whose
    // owner has no such device on the server is not a state the product produces, and since RLY-5-48
    // it is read as the registration having been revoked (which is what 앱 로그아웃 does).
    store.deviceFetcher = async () => [
      {
        deviceId: device.deviceId,
        deviceName: '업무용 Mac',
        devicePublicKey: relay.target.devicePublicJwk,
        protocolVersions: [2],
        loopbackPort: device.loopbackPort,
        lastSeenAt: null,
        revokedAt: null,
        browsers: [],
      },
    ]
    await store.refresh()
    expect(store.selected?.kind).toBe('relay-local')
    expect(store.selected?.deviceId).toBe(FIXTURE_DEVICE_ID)

    await (store.transport() as LocalRelayTransport)?.dispose()
  })

  // -------------------------------------------------------------------------
  // 4. The detour is offered once, and taken deliberately
  // -------------------------------------------------------------------------

  it('offers 서버 경유 once per deployment and refuses to carry anything until it is accepted', async () => {
    const { store } = await wire()
    const { relayTargetId, viaServerTargetId, VIA_SERVER_ACK_KEY } = await import(
      '@/stores/agentTargetStore'
    )
    await store.select(relayTargetId({ deploymentId: ORIGIN }))

    // Not offered while the loopback works: a permanently available slower road to the same machine
    // is one people end up on without deciding to (design §6).
    expect(store.targets.map((t) => t.id)).not.toContain(viaServerTargetId(ORIGIN))

    store.loopbackBlocked = true
    expect(store.targets.map((t) => t.id)).toContain(viaServerTargetId(ORIGIN))
    expect(store.viaServerAcknowledged).toBe(false)

    // Selected but not accepted: there is no transport, so nothing goes through the server.
    await store.select(viaServerTargetId(ORIGIN))
    expect(store.transport()).toBeNull()

    store.acknowledgeViaServer()
    expect(store.viaServerAcknowledged).toBe(true)
    expect(store.transport()).not.toBeNull()

    // Once per deployment, not once per session — asking again on every reload is how people learn
    // to dismiss a notice without reading it.
    store.acknowledgeViaServer()
    expect(JSON.parse(localStorage.getItem(VIA_SERVER_ACK_KEY) ?? '[]')).toEqual([ORIGIN])

    setActivePinia(createPinia())
    const reloaded = await openStore()
    expect(reloaded.viaServerAcknowledged).toBe(true)

    await (store.transport() as LocalRelayTransport)?.dispose()
  })
})

// ---------------------------------------------------------------------------
// 2. A receipt that never came
// ---------------------------------------------------------------------------

/**
 * The target computer, as `sendWithAckRecovery` sees it.
 *
 * It keeps the two numbers the rule is about: every `commandId` it was *handed*, and every one it
 * actually **ran**. Exactly-once is the claim that the second list has no repeats no matter what the
 * first one does.
 */
class FlakyChannel implements RelayChannel {
  readonly deploymentId = ORIGIN
  readonly deviceId = FIXTURE_DEVICE_ID
  readonly needsReauth = false

  /** Every `commandId` that reached the app, in order. A resend appears twice. */
  readonly delivered: string[] = []
  /** Every `commandId` the app executed. */
  readonly executed: string[] = []
  /** `commandId` → the terminal event it was answered with. §3.4's record. */
  private readonly recorded = new Map<string, InnerEvent>()

  constructor(
    /** How the first delivery of each command fails, after the app has run it. */
    private readonly receipt: 'lost' | 'delivered',
    /** Whether the status query can answer at all. */
    private readonly statusWorks: boolean,
  ) {}

  private counter = 0

  newId(prefix: string): string {
    return `${prefix}${String(++this.counter).padStart(22, '0')}`
  }

  async sendCommand(inner: InnerCommand): Promise<InnerEvent> {
    this.delivered.push(inner.commandId)
    // §3.4 — a pair already recorded is answered from the record and nothing runs. This is the app's
    // rule, modelled here because it is the rule a resend depends on.
    let answer = this.recorded.get(inner.commandId)
    if (!answer) {
      this.executed.push(inner.commandId)
      answer = {
        type: 'command.completed',
        conversationId: inner.conversationId,
        generation: inner.generation,
        seq: 7,
        emittedAtMs: 1789000000000,
        commandId: inner.commandId,
        clientRequestId: inner.clientRequestId,
        outcome: 'ok',
        revision: 5,
        result: { ok: true },
      } as unknown as InnerEvent
      this.recorded.set(inner.commandId, answer)
      if (this.receipt === 'lost') {
        // The command ran; the answer never made it back. From here the browser cannot tell this
        // from "it never arrived", which is the whole reason the rule exists.
        throw new RelayError('DISCONNECTED', 'the answer never came back')
      }
    }
    return answer
  }

  async sendAttachment(inner: InnerCommand): Promise<InnerEvent> {
    return this.sendCommand(inner)
  }

  async respondPermission(inner: InnerCommand & { permissionId: string }): Promise<InnerEvent> {
    return this.sendCommand(inner)
  }

  async commandStatus(_conversationId: string, commandId: string): Promise<InnerEvent | null> {
    if (!this.statusWorks) throw new RelayError('DISCONNECTED', 'the status query failed too')
    return this.recorded.get(commandId) ?? null
  }

  async capabilities(): Promise<never> {
    throw new Error('not used')
  }
  async listConversations(): Promise<never> {
    throw new Error('not used')
  }
  async readConversation(): Promise<never> {
    throw new Error('not used')
  }
  async getEvents(): Promise<never> {
    throw new Error('not used')
  }
}

function promptCommand(channel: RelayChannel): InnerCommand {
  return buildInnerCommand(
    (prefix) => channel.newId(prefix),
    CONVERSATION,
    'conversation.prompt',
    GENERATION,
    4,
    { text: '무엇부터 볼까?' },
    1789000000000,
  )
}

function send(channel: FlakyChannel, inner: InnerCommand): Promise<InnerEvent> {
  const binding: CommandBindingFrame = bindingOf(inner, channel.deviceId)
  return sendWithAckRecovery(channel, inner, () => channel.sendCommand(inner, binding))
}

describe('RLY-5-1 — a receipt that never came', () => {
  it('asks what happened before resending, and settles from the record without a second delivery', async () => {
    const channel = new FlakyChannel('lost', true)
    const inner = promptCommand(channel)

    const event = await send(channel, inner)

    expect(event.type).toBe('command.completed')
    expect(event.commandId).toBe(inner.commandId)
    // The status query answered, so there was nothing to resend: one delivery, one execution.
    expect(channel.delivered).toEqual([inner.commandId])
    expect(channel.executed).toEqual([inner.commandId])
  })

  it('resends under the same commandId when the status query cannot answer, and runs once', async () => {
    // The connection is bad enough that the status query fails too — so the browser resends, which
    // is the case §7.3 is written for: "동일 암호문 재전송은 기록된 전달 결과만 반환하고 다시 실행하지
    // 않는다", and with a new envelope and a new key at that.
    const channel = new FlakyChannel('lost', false)
    const inner = promptCommand(channel)

    const event = await send(channel, inner)

    expect(event.type).toBe('command.completed')
    // The app saw the same id twice…
    expect(channel.delivered).toEqual([inner.commandId, inner.commandId])
    expect(channel.delivered[0]).toBe(channel.delivered[1])
    // …and ran it once. A fresh `commandId` for the retry is what would have made this two.
    expect(channel.executed).toEqual([inner.commandId])
  })

  it('does not touch the ordinary path: one delivery, no status query', async () => {
    const channel = new FlakyChannel('delivered', true)
    const inner = promptCommand(channel)

    await send(channel, inner)

    expect(channel.delivered).toEqual([inner.commandId])
    expect(channel.executed).toEqual([inner.commandId])
  })

  it('leaves a refusal alone — the app answered, and a resend cannot improve the answer', async () => {
    const channel = new FlakyChannel('lost', true)
    const inner = promptCommand(channel)
    const refused = new RelayError('REFUSED', 'the app said no')

    await expect(
      sendWithAckRecovery(channel, inner, () => Promise.reject(refused)),
    ).rejects.toBe(refused)
    expect(channel.delivered).toEqual([])
  })
})
