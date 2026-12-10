// @vitest-environment happy-dom
//
// Answering a permission prompt on a **remote** target, and the prompts that cannot be answered
// from here at all (RLY-4-7).
//
// Three rules of design §8 meet in this file, and each one is a thing the screen must not do:
//
//   1. **"서버의 일반 전달 확인만으로 실행 성공이나 도구 승인을 표시하지 않는다."** The relay has no
//      `…/permissions/:id/respond` route — the answer is an ordinary command frame on the one
//      command queue — and the POST coming back 200 means the *server* stored an envelope. The box
//      therefore stays up until `permission.decided` arrives on the conversation's stream, which is
//      also what closes it in every other tab.
//   2. **"대상 컴퓨터의 네이티브 확인이 필요한 동작은 원격 승인으로 우회하지 않는다."** A prompt the
//      app marked `native` is drawn with no approve button at all. The app refuses such an answer
//      anyway (`native_confirm_required`), so a button here could only ever earn a refusal.
//   3. **"브라우저를 닫아도 승인은 대기하며 만료 시 거부된다."** Relay latency makes an already-expired
//      prompt ordinary rather than exotic, so it is drawn as 만료됨 and not as a live question.
//
// The first half runs the real `RemoteRelayTransport` against `RemoteDouble` — the server and the
// app, with the real record crypto — because "it went out as a command frame, on the commands
// route" is a statement about bytes. The second half mounts the dialog against `FakeAgentTransport`,
// because "the box is still there" is a statement about the screen and a real poll loop between the
// event and the assertion would only add a way to be flaky.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import { RelayError } from '@/agent/relay/client'
import { RelayCommandRejectedError } from '@/agent/relay/transportShared'
import type { AgentSession, PermissionRequest } from '@/agent/transport'
import type { InnerEvent } from '@/agent/relay/protocol'

const fake = new FakeAgentTransport()

vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const ORIGIN = 'http://localhost:3000'
const SESSION_ID = 'conv_relay_1'
const PERMISSION_ID = 'perm_Rb_W3ph7AOl5nbYwDWh1XA'

// ---------------------------------------------------------------------------
// The prompt, in the two shapes the screen sees it
// ---------------------------------------------------------------------------

function permission(overrides: Partial<PermissionRequest['params']> = {}): PermissionRequest {
  return {
    sessionId: SESSION_ID,
    requestId: PERMISSION_ID,
    params: {
      toolName: 'Bash',
      toolCall: { title: 'yarn test 를 실행할까요?' },
      options: [
        { optionId: 'allow', name: '허용' },
        { optionId: 'deny', name: '거절', kind: 'reject_once' },
      ],
      ...overrides,
    },
  }
}

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    issueCode: 'DEV-1284',
    issueTitle: '로그인 만료 처리',
    runnerId: 'rnr_1',
    model: 'claude-opus-5',
    status: 'running',
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    protocol: 'acp',
    server: ORIGIN,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 1. The wire: the answer is a command, because the relay has no other route
// ---------------------------------------------------------------------------

/** A `permission.requested` as the app records it, for the double's stream. */
function requestedEvent(native: boolean, conversationId: string, expiresAtMs: number): InnerEvent {
  return {
    type: 'permission.requested',
    conversationId,
    generation: 1,
    seq: 0,
    emittedAtMs: 1789000000000,
    permissionId: PERMISSION_ID,
    turnId: 'turn_qfZyml9VRL9QpLdoQ0P5cQ',
    requestHash: 'qQlfSXfHPS3hIXn0aVms9bHQAbbdDPYpY13VEINSQbE',
    toolName: 'Bash',
    summary: 'yarn build 를 실행합니다',
    options: [
      { optionId: 'allow', label: '허용' },
      { optionId: 'deny', label: '거부' },
    ],
    expiresAtMs,
    ...(native ? { native: true } : {}),
  } as unknown as InnerEvent
}

/** A snapshot carrying the waiting prompt — how a tab that opened later gets it (D-8). */
function snapshotEvent(native: boolean, conversationId: string, expiresAtMs: number): InnerEvent {
  const requested = requestedEvent(native, conversationId, expiresAtMs) as unknown as Record<
    string,
    unknown
  >
  return {
    type: 'conversation.snapshot',
    conversationId,
    generation: 1,
    seq: 0,
    emittedAtMs: 1789000000000,
    revision: 1,
    state: 'running',
    kind: 'issue',
    orgId: 'org_a',
    workspaceId: 'wks_1',
    runnerId: 'rnr_1',
    model: 'claude-opus-5',
    mode: 'default',
    turns: [],
    pendingPermissionIds: [PERMISSION_ID],
    pendingPermissions: [
      {
        permissionId: PERMISSION_ID,
        turnId: requested['turnId'],
        requestHash: requested['requestHash'],
        toolName: requested['toolName'],
        summary: requested['summary'],
        options: requested['options'],
        expiresAtMs,
        ...(native ? { native: true } : {}),
      },
    ],
    truncatedBeforeSeq: null,
  } as unknown as InnerEvent
}

/** `RemoteRelayTransport` over `RemoteDouble`, with the prompt already waiting. */
async function remoteWithPrompt(native: boolean, options: { commandTimeoutMs?: number; answer?: unknown } = {}) {
  const { RemoteDouble, FIXTURE_CONVERSATION } = await import('@/agent/relay/tracker/remoteDouble')
  const { RemoteRelayClient } = await import('@/agent/relay/tracker/remoteClient')
  const { RemoteRelayTransport } = await import('@/agent/transport/RemoteRelayTransport')

  const double = await RemoteDouble.create(
    options as Parameters<typeof RemoteDouble.create>[0],
  )
  // Far enough ahead that the prompt is live; the expiry case is the dialog's, below.
  await double.emit(
    snapshotEvent(native, FIXTURE_CONVERSATION, Date.now() + 600_000),
    undefined,
    'snapshot',
  )

  const transport = new RemoteRelayTransport(
    new RemoteRelayClient(double.target, double.clientDeps()),
  )
  // The pending table is filled from the snapshot, which is what makes the prompt answerable from a
  // tab that never received the event.
  const pending = await transport.listPendingPermissions(FIXTURE_CONVERSATION)
  return { double, transport, pending, conversationId: FIXTURE_CONVERSATION }
}

function installStorage(): void {
  const map = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as unknown as Storage)
}

describe('RemoteRelayTransport.respondPermission', () => {
  beforeEach(() => {
    installStorage()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the answer as a permission.respond command on the relay command route', async () => {
    const { double, transport, pending, conversationId } = await remoteWithPrompt(false)
    expect(pending).toHaveLength(1)
    expect(pending[0]!.params?.expiresAtMs).toBeGreaterThan(Date.now())

    await transport.respondPermission({
      sessionId: conversationId,
      requestId: PERMISSION_ID,
      optionId: 'allow',
      answers: null,
    })

    // The app opened it: a real command frame, sealed under the record-derived command key.
    const opened = double.opened.map((c) => c.inner)
    const respond = opened.find((inner) => inner.type === 'permission.respond') as unknown as
      | Record<string, unknown>
      | undefined
    expect(respond, `commands the app opened: ${opened.map((i) => i.type).join(', ')}`).toBeTruthy()
    expect(respond!['permissionId']).toBe(PERMISSION_ID)
    expect(respond!['optionId']).toBe('allow')
    expect(respond!['decision']).toBe('allow')
    // §3.3 — a permission race is settled by first-answer-wins, never by the revision.
    expect(respond!['expectedRevision']).toBeNull()

    // …and it went to the one command route. There is no `…/permissions/:id/respond` over the relay,
    // and a transport that invented one would post to a path the server does not serve.
    const posts = double.seen.filter((r) => r.method === 'POST').map((r) => r.path)
    expect(posts).toContain(`/agent/relay/conversations/${conversationId}/commands`)
    expect(posts.some((path) => path.includes('/permissions/'))).toBe(false)
  })

  it('refuses a native-only prompt without sending anything', async () => {
    const { double, transport, pending, conversationId } = await remoteWithPrompt(true)
    expect(pending[0]!.params?.native).toBe(true)

    await expect(
      transport.respondPermission({
        sessionId: conversationId,
        requestId: PERMISSION_ID,
        optionId: 'allow',
        answers: null,
      }),
    ).rejects.toMatchObject({ rejectionCode: 'native_confirm_required' })

    expect(double.opened.some((c) => c.inner.type === 'permission.respond')).toBe(false)
  })

  it('reports an unanswered answer as DISCONNECTED and keeps the prompt answerable', async () => {
    const { transport, conversationId } = await remoteWithPrompt(false, {
      answer: () => null,
      commandTimeoutMs: 50,
    })

    await expect(
      transport.respondPermission({
        sessionId: conversationId,
        requestId: PERMISSION_ID,
        optionId: 'allow',
        answers: null,
      }),
    ).rejects.toMatchObject({ code: 'DISCONNECTED' })

    // The envelope is queued on the server and the target may still decide it — so the record
    // survives and a second attempt is a real attempt rather than "no pending permission".
    await expect(
      transport.respondPermission({
        sessionId: conversationId,
        requestId: PERMISSION_ID,
        optionId: 'allow',
        answers: null,
      }),
    ).rejects.toMatchObject({ code: 'DISCONNECTED' })
  })
})

// ---------------------------------------------------------------------------
// 2. The screen
// ---------------------------------------------------------------------------

/** The relay target, as the active Pinia's target store. One per "tab". */
async function useRelayTarget(): Promise<void> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const target = useAgentTargetStore()
  target.pairing = {
    deploymentId: ORIGIN,
    deviceId: 'dev_test',
    pairingId: 'pair_test',
    loopbackPort: 27411,
  } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = capabilitiesWith({})
  target.relayReachable = true
}

async function mountDialog(current: AgentSession = session()): Promise<VueWrapper> {
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const AgentLiveDialog = (await import('@/components/AgentLiveDialog.vue')).default

  await useRelayTarget()

  fake.sessions = [current]
  const sessions = useAgentSessionStore()
  await sessions.init()

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()

  const wrapper = mount(AgentLiveDialog, {
    props: { session: current },
    global: {
      plugins: [i18n, router],
      directives: { 'drag-handle': {} },
      stubs: { IssueDetailContent: true, LoadingInline: true, ProgressChips: true },
    },
  })
  // `onMounted` re-reads the waiting prompts from the target (an ACP agent may be blocked on one
  // this webview never saw). It is async, and it *replaces* the list — so a prompt emitted before
  // it lands would be wiped by the empty answer. Letting it finish first is what makes every test
  // below about the behaviour rather than about the order the harness happened to run in.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  fake.caps = capabilitiesWith({})
  fake.sessions = []
  fake.pendingPermissions = []
  fake.answered.length = 0
  fake.failNext = null
  // The relay decides on its own event stream; the desktop shell does not. This file is about the
  // relay, so every test below runs with it on.
  fake.decidesPermissionsOnStream = true
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the permission box on a remote target', () => {
  it('keeps the box up after answering, until permission.decided arrives', async () => {
    const wrapper = await mountDialog()
    fake.emit('session/permission', SESSION_ID, { ...permission(), server: ORIGIN } as never)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.apb').exists()).toBe(true)

    await wrapper.findAll('.apb-btn')[0]!.trigger('click')
    await wrapper.vm.$nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    // The answer went out…
    expect(fake.answered).toHaveLength(1)
    // …and the box is still there, saying it is waiting. Closing it here would be showing an
    // approval on a delivery receipt, which is exactly what design §8 separates.
    expect(wrapper.find('.apb').exists()).toBe(true)
    expect(wrapper.text()).toContain('대상 컴퓨터의 결정을 기다리는 중')

    // The decision itself. Only now is the prompt over.
    fake.emit('session/permission-resolved', SESSION_ID, {
      sessionId: SESSION_ID,
      requestId: PERMISSION_ID,
      server: ORIGIN,
    } as never)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.apb').exists()).toBe(false)
  })

  it('closes the box in the tab that did not answer, on the same decision', async () => {
    // A second tab is a second store instance on its own Pinia, over the same target — which is what
    // it is from the store's point of view (RLY-5-2's model).
    const wrapper = await mountDialog()
    // The second tab: its own Pinia, its own stores, the same target and the same transport.
    setActivePinia(createPinia())
    await useRelayTarget()
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const otherTab = useAgentSessionStore()
    await otherTab.init()

    fake.emit('session/permission', SESSION_ID, { ...permission(), server: ORIGIN } as never)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.apb').exists()).toBe(true)
    expect(otherTab.permissionsOf(SESSION_ID)).toHaveLength(1)

    fake.emit('session/permission-resolved', SESSION_ID, {
      sessionId: SESSION_ID,
      requestId: PERMISSION_ID,
      server: ORIGIN,
    } as never)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.apb').exists()).toBe(false)
    expect(otherTab.permissionsOf(SESSION_ID)).toHaveLength(0)
    // Neither tab answered it — the app or another browser did.
    expect(fake.answered).toHaveLength(0)
  })

  it('draws a native-only prompt with no approve button', async () => {
    const wrapper = await mountDialog()
    fake.emit('session/permission', SESSION_ID, {
      ...permission({ native: true }),
      server: ORIGIN,
    } as never)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.apb').exists()).toBe(true)
    expect(wrapper.text()).toContain('대상 컴퓨터에서 확인 필요 · 원격으로 승인할 수 없습니다')
    // Not a disabled button — none at all. Design §8's last line is not "make it harder".
    expect(wrapper.findAll('.apb-btn')).toHaveLength(0)
    expect(fake.answered).toHaveLength(0)
  })

  it('draws a prompt that expired in transit as 만료됨, with nothing to press', async () => {
    const wrapper = await mountDialog()
    fake.emit('session/permission', SESSION_ID, {
      ...permission({ expiresAtMs: Date.now() - 1_000 }),
      server: ORIGIN,
    } as never)
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('만료됨')
    expect(wrapper.findAll('.apb-btn')).toHaveLength(0)
  })

  it('says what to do when the app answers permission_expired', async () => {
    const wrapper = await mountDialog()
    fake.emit('session/permission', SESSION_ID, { ...permission(), server: ORIGIN } as never)
    await wrapper.vm.$nextTick()

    fake.failNext = new RelayCommandRejectedError(
      'permission_expired',
      'the prompt expired',
      false,
    )
    await wrapper.findAll('.apb-btn')[0]!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('권한 요청이 만료됐습니다')
  })

  it('reports an undelivered answer as waiting, and leaves the box answerable', async () => {
    const wrapper = await mountDialog()
    fake.emit('session/permission', SESSION_ID, { ...permission(), server: ORIGIN } as never)
    await wrapper.vm.$nextTick()

    // The target has not fetched the envelope — asleep, or remote access switched off. Not a
    // failure of the answer, and not a reason to take the question away.
    fake.failNext = new RelayError('DISCONNECTED', 'the target did not answer')
    await wrapper.findAll('.apb-btn')[0]!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.apb').exists()).toBe(true)
    expect(wrapper.text()).toContain('대상 컴퓨터에 아직 닿지 않았습니다')
    // Still answerable: the buttons are there and live.
    expect(wrapper.findAll('.apb-btn').length).toBeGreaterThan(0)
    await wrapper.findAll('.apb-btn')[0]!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    // One answer actually delivered: the first attempt never reached the target, which is the whole
    // reason the box was left up.
    expect(fake.answered).toHaveLength(1)
  })
})
