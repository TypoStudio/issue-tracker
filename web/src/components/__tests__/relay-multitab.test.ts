// @vitest-environment happy-dom
//
// Two tabs of one browser, on one relay app (RLY-5-2).
//
// Everything the relay authenticates with is shared between tabs: the browser key, the loopback
// session, the conversation. So every tab hears every event, and the ticket is about the three
// places where that is the wrong default:
//
//   1. **a decision** — the first answer is applied and the *other* tab has to be told, or it keeps
//      an approval box for a change that already landed and finds out by pressing the button
//      (design §8 "첫 응답만 적용하고 다른 탭에는 결정 상태를 전달한다");
//   2. **a navigation** — `quick.navigate` moves the tab that asked and no other (design §5);
//   3. **a permission prompt** — already true for issue conversations since RLY-2-10, asserted here
//      because "already true" is not a test.
//
// A "tab" here is a second **store instance**, built on its own Pinia against the same fake
// transport: that is what a second tab is from the store's point of view, since the two share a
// conversation and differ only in their tab id and their cursor. The palette is not mounted twice —
// its approval box is `lastTurn.proposals` plus `decidedElsewhere`, which is what is asserted, and
// mounting the whole palette twice would test the router and four unrelated stores as well.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeAgentTransport } from '@/agent/transport/fakeTransport'
import type { AgentSession, PermissionRequest } from '@/agent/transport'

const ORIGIN = 'http://localhost:3000'
const CONVERSATION = 'conv_quick'

/**
 * A `BroadcastChannel` that keeps what was posted.
 *
 * Installed before anything imports `agent/relay/tabs` so that the channel it caches is this one.
 * Instances of the same name deliver to each other but never to the sender — the real API's rule,
 * and the reason the announcing tab refreshes itself directly.
 */
class RecordingChannel {
  static instances: RecordingChannel[] = []
  static posted: { name: string; data: unknown }[] = []
  private listeners = new Set<(event: MessageEvent) => void>()

  constructor(public name: string) {
    RecordingChannel.instances.push(this)
  }

  postMessage(data: unknown): void {
    RecordingChannel.posted.push({ name: this.name, data })
    for (const other of RecordingChannel.instances) {
      if (other === this || other.name !== this.name) continue
      for (const listener of other.listeners) listener({ data } as MessageEvent)
    }
  }

  addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.delete(listener)
  }

  close(): void {}
}

;(globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = RecordingChannel

const fake = new FakeAgentTransport()

/** Which tab the next store instance believes it is. */
let currentTab = 'tab-a'

vi.mock('@/agent/relay/tabs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/relay/tabs')>()
  // Only the id is faked: two tabs in one JS realm share `sessionStorage`, so the real function
  // would hand both of them the same name and there would be nothing to tell them apart. The
  // channel functions are the real ones — that is what the last test is about.
  return { ...actual, browserTabId: () => currentTab }
})
vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/stores/agentTargetStore', () => ({
  useAgentTargetStore: () => ({
    selected: { id: 'relay-local', kind: 'relay-local' },
    transport: () => fake,
  }),
  agentCan: () => true,
  agentSupports: () => 'direct',
}))
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({ configured: true, tools: [] })),
  post: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))
vi.mock('@/utils/agentLocalLoop', () => ({
  runLocalAgentLoop: vi.fn(),
  sessionSender: () => async () => '',
  oneShotSender: () => async () => '',
}))
vi.mock('@/utils/localAgent', () => ({
  listRunners: vi.fn(async () => [
    { id: 'rnr_1', name: 'Claude Code', kind: 'cli', type: 'claude', models: ['opus'] },
  ]),
  listProjectMappings: vi.fn(async () => []),
  getSessionSettings: vi.fn(async () => ({ defaultRunnerId: 'rnr_1' })),
  readAttachmentPreview: vi.fn(async () => null),
  pickFiles: vi.fn(async () => []),
  stageDroppedFile: vi.fn(async () => null),
  CLI_MODEL_FLAG: { claude: '--model' },
  CLI_MODEL_SUGGESTIONS: { claude: ['opus'] },
}))
vi.mock('@/stores/orgStore', () => ({ useOrgStore: () => ({ activeOrgId: 'org_a' }) }))
vi.mock('@/stores/issueStore', () => ({ useIssueStore: () => ({ projects: [], bumpIssueMutation: () => {} }) }))
vi.mock('@/stores/agentNotifyStore', () => ({
  useAgentNotifyStore: () => ({ agentFinished: vi.fn() }),
}))
vi.mock('@/composables/useCommandPalette', () => ({
  usePaletteOpen: () => ({ value: true }),
  openPalette: vi.fn(),
}))
vi.mock('@/utils/agentIssueWork', () => ({ startIssueWork: vi.fn(async () => 'sess_2') }))
vi.mock('@/i18n', () => ({ i18n: { global: { t: (key: string) => key } } }))

/** Lets the queued microtasks run, so an event handler's effects are visible. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

type AskStore = Awaited<ReturnType<typeof askStore>>

/** One tab: its own Pinia, its own tab id, one shared transport. */
async function askStore(tabId: string) {
  currentTab = tabId
  const pinia = createPinia()
  setActivePinia(pinia)
  const { useAgentAskStore } = await import('@/stores/agentAskStore')
  const store = useAgentAskStore()
  await store.refreshRunners()
  return { store, pinia, tabId }
}

/** The app reporting the end of a turn — what the transport publishes for `turn.ended`. */
/**
 * `turnId` is not decoration: `LocalRelayTransport` puts it on every delta (inside `streamId`) and
 * on the result, and the store needs it to tell another tab's turn from the tail of its own
 * (RLY-5-24). A double that left it out was letting a rule through that the real events would not.
 */
let turnSeq = 0
function endTurn(turnId = `turn_${turnSeq}`) {
  fake.emit('session/event', CONVERSATION, {
    sessionId: CONVERSATION,
    event: { type: 'result', is_error: false, subtype: 'completed', turnId },
  } as never)
}

/** A held write, as `LocalRelayTransport` publishes `quick.proposal`. */
function proposal(proposalId: string, kind = 'create_issue') {
  fake.emit('quick/proposal', CONVERSATION, {
    conversationId: CONVERSATION,
    proposalId,
    kind,
    summary: `${kind} · 재로그인`,
    payload: { title: '재로그인' },
  })
}

/** The decision itself, as the app records `quick.decided` for every subscriber. */
function decided(proposalId: string, decidedByTabId: string, jobId: string | null = null) {
  fake.emit('quick/decided', CONVERSATION, {
    conversationId: CONVERSATION,
    proposalId,
    decision: 'allow',
    decidedByTabId,
    jobId,
  })
}

/** Both tabs asking the same quick chat, each with a turn in flight. */
async function twoTabsAsking(): Promise<{
  a: AskStore
  b: AskStore
  asking: Promise<unknown>[]
}> {
  const a = await askStore('tab-a')
  const b = await askStore('tab-b')
  const askingA = a.store.ask('이슈 하나 만들어줘')
  const askingB = b.store.ask('같은 대화를 보고 있다')
  await settle()
  return { a, b, asking: [askingA, askingB] }
}

beforeEach(() => {
  RecordingChannel.posted.length = 0
  fake.quickStarts.length = 0
  fake.quickPrompts.length = 0
  fake.quickDecisions.length = 0
  fake.quickLaunches.length = 0
  fake.answered.length = 0
  fake.sessions = []
  fake.pendingPermissions = []
  fake.quickConversationId = CONVERSATION
  currentTab = 'tab-a'
})

describe('two tabs on one quick chat', () => {
  it("clears the other tab's approval box when one tab decides, and says where it went", async () => {
    const { a, b, asking } = await twoTabsAsking()

    // Both tabs hear the same held write — one conversation, one app, two subscribers.
    proposal('prp_1')
    endTurn()
    await Promise.all(asking)
    expect(a.store.lastTurn?.proposals).toHaveLength(1)
    expect(b.store.lastTurn?.proposals).toHaveLength(1)
    expect(b.store.status).toBe('awaiting_approval')

    // Tab A presses 승인. The command carries its tab id.
    await a.store.approveCurrent()
    expect(fake.quickDecisions).toEqual([
      {
        conversationId: CONVERSATION,
        proposalId: 'prp_1',
        decision: 'allow',
        browserTabId: 'tab-a',
      },
    ])

    // …and the app announces the decision to every tab.
    decided('prp_1', 'tab-a')

    // Tab B's box is gone, with the reason — not left up to fail on click with
    // `permission_already_decided`.
    expect(b.store.lastTurn?.proposals).toHaveLength(0)
    expect(b.store.decidedElsewhere).toBe(true)
    expect(b.store.status).toBe('done')

    // Tab A is told the same thing and does not report its own decision as somebody else's.
    expect(a.store.decidedElsewhere).toBe(false)
    // Neither tab decided twice.
    expect(fake.quickDecisions).toHaveLength(1)
  })

  it('ignores the launch announcement it has already cleared for', async () => {
    const { a, b, asking } = await twoTabsAsking()
    proposal('prp_work', 'start_issue_work')
    endTurn()
    await Promise.all(asking)

    await a.store.approveCurrent()
    // An approved `start_issue_work` launches as its own command and records a second
    // `quick.decided`, this one carrying the job. Tab B holds no such proposal by then, so the
    // second event changes nothing rather than re-announcing a decision.
    decided('prp_work', 'tab-a')
    decided('prp_work', 'tab-a', 'job_1')

    expect(b.store.lastTurn?.proposals).toHaveLength(0)
    expect(b.store.decidedElsewhere).toBe(true)
    expect(fake.quickLaunches).toEqual([
      { conversationId: CONVERSATION, proposalId: 'prp_work', browserTabId: 'tab-a' },
    ])
  })

  it('moves only the tab that asked for the navigation', async () => {
    const { a, b, asking } = await twoTabsAsking()

    fake.emit('quick/navigate', CONVERSATION, {
      conversationId: CONVERSATION,
      targetTabId: 'tab-a',
      route: 'docs',
      label: '문서관리',
      params: { code: 'FON-1' },
      filters: null,
    })

    expect(a.store.pendingNavigation?.route).toBe('docs')
    expect(b.store.pendingNavigation).toBeNull()

    endTurn()
    await Promise.all(asking)
  })

  it('renders a turn another tab started, labelled, and does not adopt it', async () => {
    // Tab B has asked once, so it is subscribed; then tab A asks again and tab B hears a turn it
    // did not start. RLY-5-2 option (a): draw it, label it, own nothing about it.
    const { a, b, asking } = await twoTabsAsking()
    endTurn()
    await Promise.all(asking)
    const beforeB = b.store.turns.length

    const second = a.store.ask('다시 물어본다')
    await settle()
    turnSeq += 1
    fake.emit('session/event', CONVERSATION, {
      sessionId: CONVERSATION,
      event: {
        type: 'relay',
        channel: 'assistant',
        text: '답입니다.',
        streamId: `turn_${turnSeq}:assistant`,
      },
    } as never)

    const watched = b.store.turns[b.store.turns.length - 1]!
    expect(b.store.turns).toHaveLength(beforeB + 1)
    expect(watched.foreign).toBe(true)
    expect(watched.question).toBe('agentAsk.foreignTurn')
    expect(watched.answer).toBe('답입니다.')
    // Nothing in tab B is waiting on it: no settle promise, so the turn ending is not tab B's
    // turn ending, and tab B never went busy for somebody else's question.
    expect(b.store.busy).toBe(false)

    endTurn()
    await second
    // The watching tab closed the row without resolving anything of its own.
    expect(b.store.busy).toBe(false)
    expect(b.store.turns[b.store.turns.length - 1]!.foreign).toBe(true)
  })
})

describe('a permission prompt answered in one tab', () => {
  /** Two `agentSessionStore` instances — two tabs — on the same fake transport. */
  async function twoSessionStores() {
    const made: { store: Awaited<ReturnType<typeof one>>['store']; pinia: Pinia }[] = []
    async function one() {
      const pinia = createPinia()
      setActivePinia(pinia)
      const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
      const store = useAgentSessionStore()
      await store.init()
      return { store, pinia }
    }
    made.push(await one(), await one())
    return made
  }

  function session(): AgentSession {
    return {
      id: 'conv_relay_1',
      issueCode: 'DEV-1',
      issueTitle: '로그인 만료',
      runnerId: 'rnr_1',
      model: 'opus',
      status: 'running',
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      protocol: 'acp',
      server: ORIGIN,
    } as AgentSession
  }

  function request(): PermissionRequest & { server: string } {
    return {
      sessionId: 'conv_relay_1',
      requestId: 'perm_1',
      params: {
        toolName: 'Bash',
        toolCall: { title: 'yarn test 를 실행할까요?' },
        options: [{ optionId: 'allow', name: '허용' }],
      },
      server: ORIGIN,
    } as PermissionRequest & { server: string }
  }

  it('closes in the other tab without that tab answering', async () => {
    fake.sessions = [session()]
    const [tabA, tabB] = await twoSessionStores()

    // The prompt reaches every tab of this browser, because the app addresses the conversation.
    fake.emit('session/permission', 'conv_relay_1', request())
    expect(tabA!.store.permissionsOf('conv_relay_1')).toHaveLength(1)
    expect(tabB!.store.permissionsOf('conv_relay_1')).toHaveLength(1)

    // Tab A answers. `permission.decided` follows on the conversation, which
    // `LocalRelayTransport` publishes as `session/permission-resolved` for every subscriber
    // (RLY-2-10) — the shape emitted here.
    await tabA!.store.respondPermission(request(), 'allow')
    fake.emit('session/permission-resolved', 'conv_relay_1', {
      sessionId: 'conv_relay_1',
      requestId: 'perm_1',
      server: ORIGIN,
    })

    expect(tabA!.store.permissionsOf('conv_relay_1')).toHaveLength(0)
    expect(tabB!.store.permissionsOf('conv_relay_1')).toHaveLength(0)
    // Tab B closed its prompt without answering: one decision reached the app, not two.
    expect(fake.answered).toHaveLength(1)
  })
})

describe('the sibling-tab channel', () => {
  it('posts nothing but a type, and ignores whatever else arrives on it', async () => {
    const { announceRelayChange, onRelayChange, RELAY_CHANNEL } = await import(
      '@/agent/relay/tabs'
    )
    const heard: string[] = []
    const off = onRelayChange((type) => heard.push(type))

    announceRelayChange('target-changed')
    announceRelayChange('paired')
    announceRelayChange('logged-out')

    // The channel is unauthenticated — any script on this origin can post to it — so it carries
    // the fact that something changed and never the thing itself. One key, every time.
    expect(RecordingChannel.posted.map((p) => p.name)).toEqual([
      RELAY_CHANNEL,
      RELAY_CHANNEL,
      RELAY_CHANNEL,
    ])
    expect(RecordingChannel.posted.map((p) => p.data)).toEqual([
      { type: 'target-changed' },
      { type: 'paired' },
      { type: 'logged-out' },
    ])
    for (const { data } of RecordingChannel.posted) {
      expect(Object.keys(data as object)).toEqual(['type'])
    }
    // The poster does not hear itself; a refresh of its own is not driven by the channel.
    expect(heard).toEqual([])

    // A sibling tab, and then something that is not one of the three facts.
    const sibling = new RecordingChannel(RELAY_CHANNEL)
    sibling.postMessage({ type: 'paired' })
    sibling.postMessage({ type: 'run-this', conversationId: CONVERSATION })
    sibling.postMessage('paired')
    expect(heard).toEqual(['paired'])

    off()
    sibling.postMessage({ type: 'target-changed' })
    expect(heard).toEqual(['paired'])
  })
})
