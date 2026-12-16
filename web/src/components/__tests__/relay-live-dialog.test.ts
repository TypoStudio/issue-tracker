// @vitest-environment happy-dom
//
// The issue conversation, driven from a relay target (RLY-2-10).
//
// `LocalRelayTransport.test.ts` checks that the relay's inner events come out in the shape the
// store normalizes. This file checks the half nobody else does: that the dialog, mounted against
// a target whose capabilities are the relay app's, actually renders them — and that what the
// target cannot do says so instead of drawing a control that fails on click.
//
// The transport is a `FakeAgentTransport` rather than the real one on purpose: what is under test
// is the screen, and a real poll loop between the event and the assertion only adds a place for
// the test to become flaky.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

import ComboSelect from '@/components/ComboSelect.vue'
import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { AgentSession, PermissionRequest } from '@/agent/transport'

const fake = new FakeAgentTransport()

// The one seam: every store reaches the target through this function.
vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
// The dialog fetches the issue only when its code is clicked; the module is imported at load.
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

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    issueCode: 'DEV-1284',
    issueTitle: '로그인 만료 처리',
    runnerId: 'rnr_1',
    model: 'claude-opus-5',
    status: 'idle',
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    protocol: 'acp',
    server: ORIGIN,
    ...overrides,
  }
}

/** The composer's chip picker that offers `value` among its options. */
function composerPicker(wrapper: VueWrapper, value: string) {
  return wrapper
    .findAllComponents(ComboSelect)
    .find((c) => (c.props('options') as { value: string }[]).some((o) => o.value === value))
}

function permission(id: string): PermissionRequest {
  return {
    sessionId: SESSION_ID,
    requestId: id,
    params: {
      toolName: 'Bash',
      toolCall: { title: 'yarn test 를 실행할까요?' },
      options: [
        { optionId: 'allow', name: '허용' },
        { optionId: 'reject', name: '거절', kind: 'reject_once' },
      ],
    },
  }
}

/** The dialog, mounted against a relay target with the given capability table. */
async function mountDialog(
  caps = capabilitiesWith({}),
  current: AgentSession = session(),
): Promise<VueWrapper> {
  const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const { i18n } = await import('@/i18n')
  // The assertions read Korean, so the locale is pinned rather than left to `navigator.language`.
  i18n.global.locale.value = 'ko'
  const AgentLiveDialog = (await import('@/components/AgentLiveDialog.vue')).default

  const target = useAgentTargetStore()
  target.pairing = {
    deploymentId: ORIGIN,
    deviceId: 'dev_test',
    pairingId: 'pair_test',
    loopbackPort: 27411,
  } as never
  target.selectedId = relayTargetId({ deploymentId: ORIGIN })
  target.relayCapabilities = caps
  target.relayReachable = true

  fake.sessions = [current]
  const sessions = useAgentSessionStore()
  await sessions.init()

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()

  return mount(AgentLiveDialog, {
    props: { session: current },
    global: {
      plugins: [i18n, router],
      directives: { 'drag-handle': {} },
      stubs: { IssueDetailContent: true, LoadingInline: true, ProgressChips: true },
    },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  fake.caps = capabilitiesWith({})
  fake.sessions = []
  fake.sessionRunners = []
  fake.runners = []
  fake.pendingPermissions = []
  fake.prompts.length = 0
  fake.answered.length = 0
  fake.transcript = ''
  fake.failNext = null
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('AgentLiveDialog on a relay target', () => {
  it('streams conversation deltas into one growing message', async () => {
    const wrapper = await mountDialog()

    // Exactly what `LocalRelayTransport` publishes for two `conversation.delta` of one turn.
    for (const text of ['확인', '하겠습니다.']) {
      fake.emit('session/event', SESSION_ID, {
        sessionId: SESSION_ID,
        event: { type: 'relay', channel: 'assistant', text, streamId: 'turn_1:assistant' },
        server: ORIGIN,
      })
    }
    await wrapper.vm.$nextTick()

    const rendered = wrapper.findAll('.al-rendered')
    // One row, not one per token — the stream id is what merges them.
    expect(rendered).toHaveLength(1)
    expect(rendered[0]!.text()).toContain('확인하겠습니다.')
  })

  // IST-78 — a turn the CLI started on its own left the card at 실행 중 and the composer at 대기 중.
  it('shows a tool still waiting for its result as work, until the turn ends', async () => {
    const wrapper = await mountDialog()
    const workbar = () => wrapper.find('[data-test="live-workbar"]')
    const emit = (event: Record<string, unknown>) =>
      fake.emit('session/event', SESSION_ID, { sessionId: SESSION_ID, event, server: ORIGIN })

    emit({ type: 'relay', channel: 'tool-call', toolName: 'Bash', toolUseId: 't1', input: { command: 'ls' } })
    await wrapper.vm.$nextTick()
    expect(workbar().text()).toContain('Bash')
    expect(workbar().classes()).toContain('busy')

    // An interrupted turn closes with a result row; the result-less card must not keep it busy.
    emit({ type: 'result' })
    await wrapper.vm.$nextTick()
    expect(workbar().classes()).not.toContain('busy')
    expect(workbar().text()).toContain('대기')
  })

  // RLY-5-127 — "메시지를 보냈으면 응답 대기 상태여야 하지 않냐". The app reports `running` only once
  // the turn starts, which over the relay is seconds after the key press; until then the dialog
  // said 대기 and read as though nothing had been asked.
  describe('between sending and the turn starting', () => {
    const badge = (w: VueWrapper) => w.find('[data-test="live-status"]').text()
    const workbar = (w: VueWrapper) => w.find('[data-test="live-workbar"]')

    async function sent(): Promise<VueWrapper> {
      const wrapper = await mountDialog()
      await wrapper.find('.al-composer-input').setValue('로그인 만료를 고쳐줘')
      await wrapper.find('.al-composer-send').trigger('click')
      await wrapper.vm.$nextTick()
      return wrapper
    }

    it('says it is waiting for the reply from the moment the message is sent', async () => {
      const wrapper = await sent()

      expect(badge(wrapper)).toContain('응답 대기')
      expect(workbar(wrapper).text()).toContain('응답을 기다리는 중')
      expect(workbar(wrapper).classes()).toContain('busy')

      // The app's own word takes over once the turn starts.
      fake.emit('session/update', SESSION_ID, session({ status: 'running' }))
      await wrapper.vm.$nextTick()
      expect(badge(wrapper)).toContain('작업 중')
      expect(workbar(wrapper).text()).not.toContain('응답을 기다리는 중')
    })

    it('stops waiting when the agent says anything back, an error included', async () => {
      const wrapper = await sent()

      fake.emit('session/event', SESSION_ID, {
        sessionId: SESSION_ID,
        event: { type: 'relay', channel: 'assistant', text: '확인했습니다.', streamId: 'turn_1:assistant' },
        server: ORIGIN,
      })
      await wrapper.vm.$nextTick()
      expect(badge(wrapper)).toContain('대기')
      expect(badge(wrapper)).not.toContain('응답 대기')
    })

    it('does not take the prompt echoing back for an answer', async () => {
      const wrapper = await sent()

      fake.emit('session/event', SESSION_ID, {
        sessionId: SESSION_ID,
        event: { type: 'relay', channel: 'user', text: '로그인 만료를 고쳐줘', streamId: 'turn_1:user' },
        server: ORIGIN,
      })
      await wrapper.vm.$nextTick()
      expect(badge(wrapper)).toContain('응답 대기')
    })

    it('does not wait for a message that never went out', async () => {
      const wrapper = await mountDialog()
      fake.failNext = new Error('app went away')
      await wrapper.find('.al-composer-input').setValue('로그인 만료를 고쳐줘')
      await wrapper.find('.al-composer-send').trigger('click')
      for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))
      await wrapper.vm.$nextTick()

      expect(badge(wrapper)).not.toContain('응답 대기')
    })
  })

  // IST-7 — one button: during a turn with nothing typed it interrupts, with a message it sends.
  it('turns the send button into interrupt while a turn runs and nothing is typed', async () => {
    const wrapper = await mountDialog()
    fake.emit('session/update', SESSION_ID, session({ status: 'running' }))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.al-composer-send').classes()).toContain('is-stop')
    await wrapper.find('.al-composer-send').trigger('click')
    expect(fake.interrupted).toEqual([SESSION_ID])

    await wrapper.find('.al-composer-input').setValue('이것도 해줘')
    expect(wrapper.find('.al-composer-send').classes()).not.toContain('is-stop')
  })

  // IST-7 — a relay conversation names no protocol; the runner's is what decides the model picker.
  it('offers the model picker on a relay session whose runner speaks stream-json', async () => {
    fake.sessionRunners = [{ runnerId: 'rnr_1', protocol: 'stream-json' }]
    const wrapper = await mountDialog(capabilitiesWith({}), session({ protocol: undefined }))
    await wrapper.vm.$nextTick()

    const picker = composerPicker(wrapper, '__custom__')
    expect(picker).toBeDefined()
    picker!.vm.$emit('update:modelValue', '')
    await wrapper.vm.$nextTick()
    expect(fake.modelChanges).toEqual([{ sessionId: SESSION_ID, model: '' }])
  })

  async function pickRunnerAndAnswer(answer: boolean) {
    fake.runners = [
      { kind: 'cli', id: 'rnr_1', name: 'Claude Code', models: [] },
      { kind: 'cli', id: 'rnr_2', name: 'Codex', models: [] },
    ] as never
    fake.sessionRunners = [
      { runnerId: 'rnr_1', protocol: 'stream-json' },
      { runnerId: 'rnr_2', protocol: 'app-server' },
    ]
    const wrapper = await mountDialog()
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))

    const picker = composerPicker(wrapper, 'rnr_2')
    expect(picker).toBeDefined()
    picker!.vm.$emit('update:modelValue', 'rnr_2')
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))

    // IST-93 — the switch waits on the in-page dialog, not `window.confirm` (a Promise in the
    // app window, so always truthy).
    const { useDialogStore } = await import('@/stores/dialogStore')
    const dialogs = useDialogStore()
    expect(dialogs.stack).toHaveLength(1)
    const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
    const store = useAgentSessionStore()
    expect(store.openSessions.some((o) => o.session.runnerId === 'rnr_2')).toBe(false)

    dialogs.answer(answer)
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))
    return store
  }

  // IST-7 — another runner cannot take over this CLI's conversation, so the pick starts a new
  // session for the issue and the dialog follows it.
  it('starts a new session on the runner picked and switches to it', async () => {
    const store = await pickRunnerAndAnswer(true)
    expect(store.openSessions[0]?.session.runnerId).toBe('rnr_2')
    expect(store.openSessions[0]?.session.issueCode).toBe('DEV-1284')
  })

  it('leaves the session alone when the runner switch is cancelled', async () => {
    const store = await pickRunnerAndAnswer(false)
    expect(store.openSessions.some((o) => o.session.runnerId === 'rnr_2')).toBe(false)
  })

  it('re-enables the composer when the turn ends', async () => {
    const wrapper = await mountDialog()
    const sendButton = () => wrapper.find('.al-composer-send')

    await wrapper.find('.al-composer-input').setValue('다음은?')
    fake.emit('session/update', SESSION_ID, session({ status: 'running' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.al-workbar').classes()).toContain('busy')

    fake.emit('session/event', SESSION_ID, {
      sessionId: SESSION_ID,
      event: { type: 'result', is_error: false, subtype: 'completed' },
      server: ORIGIN,
    })
    fake.emit('session/update', SESSION_ID, session({ status: 'idle' }))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.al-workbar').classes()).not.toContain('busy')
    expect(sendButton().attributes('disabled')).toBeUndefined()
    await sendButton().trigger('click')
    expect(fake.prompts).toEqual([{ sessionId: SESSION_ID, text: '다음은?' }])
  })

  it('shows a permission request and answers it', async () => {
    const wrapper = await mountDialog()

    fake.emit('session/permission', SESSION_ID, { ...permission('perm_1'), server: ORIGIN })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.apb').exists()).toBe(true)
    expect(wrapper.find('.apb-tool').text()).toBe('yarn test 를 실행할까요?')

    await wrapper.findAll('.apb-btn')[0]!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(fake.answered).toHaveLength(1)
    expect(fake.answered[0]).toMatchObject({ sessionId: SESSION_ID, optionId: 'allow' })
    expect(wrapper.find('.apb').exists()).toBe(false)
  })

  it('closes a request another tab answered, without answering it again', async () => {
    const wrapper = await mountDialog()

    fake.emit('session/permission', SESSION_ID, { ...permission('perm_1'), server: ORIGIN })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.apb').exists()).toBe(true)

    // `permission.decided` for a request this tab is also showing. §3.3: first answer wins, and
    // every tab that saw the request has to be told it is over.
    fake.emit('session/permission-resolved', SESSION_ID, {
      sessionId: SESSION_ID,
      requestId: 'perm_1',
      server: ORIGIN,
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.apb').exists()).toBe(false)
    expect(fake.answered).toHaveLength(0)
  })

  it('reads a command.rejected code as the sentence that says what to do', async () => {
    const wrapper = await mountDialog()

    fake.emit('session/event', SESSION_ID, {
      sessionId: SESSION_ID,
      event: {
        type: 'relay',
        channel: 'rejected',
        code: 'lease_inactive',
        text: 'lease expired',
      },
      server: ORIGIN,
    })
    await wrapper.vm.$nextTick()

    const row = wrapper.find('.al-item.k-error')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('권한 임대가 만료')
    // Not the raw code, which says nothing to anyone who has not read the protocol.
    expect(row.text()).not.toContain('lease_inactive')
  })

  it('keeps the transcript and the draft when the connection drops, and stops sending', async () => {
    const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
    const wrapper = await mountDialog()

    fake.emit('session/event', SESSION_ID, {
      sessionId: SESSION_ID,
      event: { type: 'relay', channel: 'assistant', text: '작업을 시작합니다.', streamId: 's1' },
      server: ORIGIN,
    })
    await wrapper.find('.al-composer-input').setValue('여기까지 쓴 메시지')
    await wrapper.vm.$nextTick()

    // What the transport reports when the loopback stops answering.
    useAgentTargetStore().reportTrouble({ code: 'DISCONNECTED' })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.al-offline').exists()).toBe(true)
    expect(wrapper.find('.al-offline').text()).toContain('연결 안 됨')
    // §2: the record and the half-written message survive.
    expect(wrapper.find('.al-rendered').text()).toContain('작업을 시작합니다.')
    expect((wrapper.find('.al-composer-input').element as HTMLTextAreaElement).value).toBe(
      '여기까지 쓴 메시지',
    )
    expect(wrapper.find('.al-composer-send').attributes('disabled')).toBeDefined()
    await wrapper.find('.al-composer-send').trigger('click')
    expect(fake.prompts).toHaveLength(0)

    // The one recovery offered — §2 forbids switching to another machine on its own.
    expect(wrapper.find('.al-offline-retry').exists()).toBe(true)
  })

  // RLY-5-67. Two commands arrived 8ms apart for one key press; the app took the first and refused
  // the second as a revision conflict, so 전송 실패 sat over a question that was being answered.
  // The app's own log is what said it: `command.accepted` → `turn.started` → `command.rejected`.
  it('does not send on the Enter that accepts a 한글 composition', async () => {
    const wrapper = await mountDialog()
    await wrapper.find('.al-composer-input').setValue('커밋 안된 파일 보여줘')

    // The key that closes the composition. The browser marks it, and it is not the user sending.
    await wrapper.find('.al-composer-input').trigger('keydown.enter', { isComposing: true })
    expect(fake.prompts).toHaveLength(0)

    // The next press is the send, and it goes through — the guard must not swallow that one.
    await wrapper.find('.al-composer-input').trigger('keydown.enter')
    expect(fake.prompts).toHaveLength(1)
    expect(fake.prompts[0]!.text).toBe('커밋 안된 파일 보여줘')
  })

  it('sends once while the first send is still in flight', async () => {
    // The draft is deliberately kept until the app answers (a refusal has to leave something to
    // retry), so the empty box cannot be what stops the second press — the flag has to.
    const wrapper = await mountDialog()
    const inFlight = vi.spyOn(fake, 'sendPrompt').mockImplementation(() => new Promise(() => {}))
    await wrapper.find('.al-composer-input').setValue('두 번 보내지지 않는다')

    await wrapper.find('.al-composer-input').trigger('keydown.enter')
    await wrapper.find('.al-composer-input').trigger('keydown.enter')
    await wrapper.find('.al-composer-send').trigger('click')

    expect(inFlight).toHaveBeenCalledTimes(1)
  })

  it('says where a native-only action has to happen instead of failing on click', async () => {
    const wrapper = await mountDialog(capabilitiesWith({ git: 'native' }))

    const diffButton = wrapper
      .findAll('.header-btn')
      .find((b) => b.text().includes('변경 소스'))
    expect(diffButton).toBeDefined()
    expect(diffButton!.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.al-gate-note').text()).toBe('대상 컴퓨터의 앱에서 확인이 필요합니다.')
  })

  it('hides a control the target has no command for at all', async () => {
    // `git: 'unsupported'` is the relay's answer today — there is nowhere to send the reader.
    const wrapper = await mountDialog()
    const diffButton = wrapper
      .findAll('.header-btn')
      .find((b) => b.text().includes('변경 소스'))

    expect(diffButton).toBeUndefined()
    expect(wrapper.find('.al-gate-note').exists()).toBe(false)
  })
})

// Changing the permission mode must never stop a turn that is running. What the target can switch
// in place is switched in place; what needs the child relaunched waits for the turn to end.
describe('AgentLiveDialog permission changes during a turn', () => {
  /** Lets the dialog's awaits settle — the held relaunch polls for the child to be gone. */
  const settle = () => new Promise((r) => setTimeout(r, 0))
  /** The permission picker — on stream-json the model picker is a composer chip picker too. */
  const modePicker = (w: VueWrapper) => composerPicker(w, 'bypassPermissions')!
  const pickMode = async (w: VueWrapper, mode: string) => {
    modePicker(w).vm.$emit('update:modelValue', mode)
    await w.vm.$nextTick()
  }

  // The fake's call logs outlive a test; the file-level reset does not cover these three.
  beforeEach(() => {
    fake.stopped.length = 0
    fake.resumed.length = 0
    fake.modeChanges.length = 0
  })

  it('switches in place without stopping the running turn', async () => {
    const running = session({ protocol: 'stream-json', status: 'running' })
    const wrapper = await mountDialog(capabilitiesWith({}), running)

    await pickMode(wrapper, 'bypassPermissions')
    await settle()

    expect(fake.modeChanges).toEqual([{ sessionId: SESSION_ID, modeId: 'bypassPermissions' }])
    expect(fake.stopped).toEqual([])
    expect(fake.resumed).toEqual([])
  })

  it('holds a mode that needs a relaunch until the turn ends, then applies it', async () => {
    // The desktop shell still refuses `bypassPermissions` in place; the refusal used to send the
    // dialog straight to stop + resume, ending the turn in progress.
    const running = session({ protocol: 'stream-json', status: 'running' })
    const wrapper = await mountDialog(capabilitiesWith({}), running)

    fake.failNext = new Error('이 모드는 세션을 다시 시작해야 적용됩니다')
    await pickMode(wrapper, 'bypassPermissions')
    await settle()

    expect(fake.stopped, 'the running turn was stopped').toEqual([])
    expect(fake.resumed).toEqual([])
    expect(wrapper.text()).toContain('지금 진행 중인 작업이 끝나면')

    // The turn ends: now the relaunch is free to happen.
    fake.emit('session/update', SESSION_ID, session({ ...running, status: 'idle' }))
    await settle()
    expect(fake.stopped).toEqual([SESSION_ID])
    // The supervisor reports the child gone, and the dialog resumes it under the new mode.
    fake.emit('session/update', SESSION_ID, session({ ...running, status: 'exited' }))
    await new Promise((r) => setTimeout(r, 400))
    expect(fake.resumed).toEqual([SESSION_ID])
    expect(wrapper.text()).not.toContain('지금 진행 중인 작업이 끝나면')
  })

  it('follows a mode the agent switched to itself', async () => {
    // The relay pushes the new mode as a snapshot, which arrives as a session update.
    const running = session({ protocol: 'stream-json', status: 'running' })
    const wrapper = await mountDialog(capabilitiesWith({}), running)
    expect(modePicker(wrapper).props('modelValue')).toBe('')

    fake.emit('session/update', SESSION_ID, session({ ...running, permissionMode: 'plan' }))
    await settle()

    expect(modePicker(wrapper).props('modelValue')).toBe('plan')
    expect(fake.modeChanges, 'reflecting it is not setting it').toEqual([])
  })

  it('applies a mode on app-server without holding it or relaunching', async () => {
    // app-server used to be held and then relaunched, and the relaunch passed no mode at all
    // (`--permission-mode` is stream-json only) — the chip moved and codex kept asking. It now
    // takes the policy on its next `turn/start`, so the change is recorded at once.
    const running = session({ protocol: 'app-server', status: 'running' })
    const wrapper = await mountDialog(capabilitiesWith({}), running)

    await pickMode(wrapper, 'acceptEdits')
    await settle()

    expect(fake.modeChanges).toEqual([{ sessionId: SESSION_ID, modeId: 'acceptEdits' }])
    expect(wrapper.text()).not.toContain('지금 진행 중인 작업이 끝나면')
    expect(fake.stopped, 'the running turn was stopped').toEqual([])
    expect(fake.resumed).toEqual([])
  })

  // IST-35. The prompt box stayed open on an ended conversation it revives, but both pickers fell
  // back to plain text. With no child to tell, the pick is recorded for the restart the next
  // message makes — nothing is stopped or resumed for it.
  it('takes a model and a mode on an ended session a prompt revives', async () => {
    const ended = session({ protocol: 'stream-json', status: 'exited', revivesOnPrompt: true })
    // Not reset by either `beforeEach` — the model picker test above leaves its pick in it.
    fake.modelChanges.length = 0
    const wrapper = await mountDialog(capabilitiesWith({}), ended)

    composerPicker(wrapper, '__custom__')!.vm.$emit('update:modelValue', '')
    await pickMode(wrapper, 'acceptEdits')
    await settle()

    expect(fake.modelChanges).toEqual([{ sessionId: SESSION_ID, model: '' }])
    expect(fake.modeChanges).toEqual([{ sessionId: SESSION_ID, modeId: 'acceptEdits' }])
    expect(fake.stopped).toEqual([])
    expect(fake.resumed).toEqual([])
  })

  it('keeps both as text on an ended session nothing revives', async () => {
    const ended = session({ protocol: 'stream-json', status: 'exited' })
    const wrapper = await mountDialog(capabilitiesWith({}), ended)

    expect(composerPicker(wrapper, '__custom__')).toBeUndefined()
    expect(composerPicker(wrapper, 'bypassPermissions')).toBeUndefined()
  })

  it('drops the held mode when the picker goes back to the current one', async () => {
    const running = session({ protocol: 'stream-json', status: 'running' })
    const wrapper = await mountDialog(capabilitiesWith({}), running)
    fake.failNext = new Error('이 모드는 세션을 다시 시작해야 적용됩니다')
    await pickMode(wrapper, 'bypassPermissions')
    await settle()
    expect(wrapper.text()).toContain('지금 진행 중인 작업이 끝나면')

    await pickMode(wrapper, '')
    await settle()
    expect(wrapper.text()).not.toContain('지금 진행 중인 작업이 끝나면')

    fake.emit('session/update', SESSION_ID, session({ ...running, status: 'idle' }))
    await settle()
    expect(fake.stopped).toEqual([])
    expect(fake.resumed).toEqual([])
  })
})

// ── 빠른 검색 draws this dialog (palette mode) ──────────────────────────────────
//
// The palette conversation is the work dialog with the palette's toolbar. Before the first message
// there is no session: the dialog shows an empty transcript and a composer, and sending starts one.
describe('AgentLiveDialog as the 빠른 검색 conversation', () => {
  async function mountPalette(props: Record<string, unknown>, slots: Record<string, string> = {}) {
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const AgentLiveDialog = (await import('@/components/AgentLiveDialog.vue')).default
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady()
    return mount(AgentLiveDialog, {
      props: { palette: true, ...props },
      slots,
      global: {
        plugins: [i18n, router],
        directives: { 'drag-handle': {} },
        stubs: { IssueDetailContent: true, LoadingInline: true, ProgressChips: true },
      },
    })
  }
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('uses the host toolbar instead of the issue tools', async () => {
    const wrapper = await mountPalette({}, { header: '<span data-test="palette-bar">palette</span>' })
    expect(wrapper.find('[data-test="palette-bar"]').exists()).toBe(true)
    // The issue code button and 세션 종료 are about an issue; a palette conversation has none.
    expect(wrapper.find('.al-code').exists()).toBe(false)
  })

  it('starts the session with the first message and clears the box', async () => {
    const start = vi.fn(async () => true)
    const wrapper = await mountPalette({ start })

    await wrapper.find('textarea').setValue('이번 주 내 업무 정리해줘')
    await wrapper.find('.al-composer-send').trigger('click')
    await settle()

    expect(start).toHaveBeenCalledWith('이번 주 내 업무 정리해줘', [], [])
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('')
    // Nothing was sent to a session — there is none until the host hands one over.
    expect(fake.prompts).toEqual([])
  })

  it('keeps the message and says why when the session cannot start', async () => {
    const { useAgentAskStore } = await import('@/stores/agentAskStore')
    const start = vi.fn(async () => {
      useAgentAskStore().error = '러너를 시작할 수 없습니다'
      return false
    })
    const wrapper = await mountPalette({ start })

    await wrapper.find('textarea').setValue('안녕')
    await wrapper.find('.al-composer-send').trigger('click')
    await settle()

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('안녕')
    expect(wrapper.text()).toContain('러너를 시작할 수 없습니다')
  })

  it("shows the host's guide in an empty conversation, and a pick fills the box without sending", async () => {
    const start = vi.fn(async () => true)
    const wrapper = await mountPalette(
      { start },
      { empty: `<template #empty="{ fill }"><button data-test="guide-chip" @click="fill('내 미완료 이슈')">ex</button></template>` },
    )
    expect(wrapper.find('.al-empty').exists()).toBe(false)

    await wrapper.find('[data-test="guide-chip"]').trigger('click')

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('내 미완료 이슈')
    // An example is a starting point people edit; clicking one must not spend a turn.
    expect(start).not.toHaveBeenCalled()
  })

  it('treats a quick-loop conversation from history as read-only: sending starts a new one', async () => {
    // No issue code: the quick loop started it. A message sent to it was accepted by the app and
    // never became a turn, so the dialog sat on "작업 중" with nothing to stop.
    const legacy = session({ issueCode: '', status: 'running' })
    fake.sessions = [legacy]
    const start = vi.fn(async () => true)
    const wrapper = await mountPalette({ session: legacy, start })

    expect(wrapper.text()).toContain('예전 빠른 대화입니다')
    // Not running, whatever the record says — nothing sent from here can be running there.
    expect(wrapper.find('.al-composer-send.is-stop').exists()).toBe(false)

    await wrapper.find('textarea').setValue('HTML 미리보기 수정 이슈 써줘')
    await wrapper.find('.al-composer-send').trigger('click')
    await settle()

    expect(start).toHaveBeenCalledWith('HTML 미리보기 수정 이슈 써줘', [], [])
    expect(fake.prompts).toEqual([])
  })

  // IST-46. The palette conversation's runner is picked in the dialog too, and it is the palette's
  // own pick — the two screens cannot remember different runners.
  describe('runner picker', () => {
    const PALETTE = session({ issueCode: 'AGENT', protocol: 'stream-json' })

    async function mountOnRelay(runners: { id: string; name: string }[], start = vi.fn(async () => true)) {
      const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
      const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
      const { useAgentAskStore } = await import('@/stores/agentAskStore')
      fake.runners = runners.map((r) => ({ kind: 'cli', models: [], ...r })) as never
      fake.sessionRunners = runners.map((r) => ({ runnerId: r.id, protocol: 'stream-json' }))
      const target = useAgentTargetStore()
      target.pairing = { deploymentId: ORIGIN, deviceId: 'dev_test', pairingId: 'pair_test', loopbackPort: 27411 } as never
      target.selectedId = relayTargetId({ deploymentId: ORIGIN })
      target.relayCapabilities = capabilitiesWith({})
      target.relayReachable = true
      fake.sessions = [PALETTE]
      await useAgentSessionStore().init()
      const ask = useAgentAskStore()
      ask.selectedRunnerId = 'rnr_1'
      const wrapper = await mountPalette({ session: PALETTE, start })
      for (let i = 0; i < 3; i++) await settle()
      return { wrapper, ask, start }
    }

    it('records the pick for the next message, which starts a new conversation on it', async () => {
      const { wrapper, ask, start } = await mountOnRelay([
        { id: 'rnr_1', name: 'Claude Code' },
        { id: 'rnr_2', name: 'Codex' },
      ])
      const picker = composerPicker(wrapper, 'rnr_2')
      expect(picker?.props('modelValue')).toBe('rnr_1')

      picker!.vm.$emit('update:modelValue', 'rnr_2')
      await settle()

      expect(ask.selectedRunnerId).toBe('rnr_2')
      expect(composerPicker(wrapper, 'rnr_2')?.props('modelValue')).toBe('rnr_2')
      // Nothing is stopped or started by the pick itself.
      expect(fake.stopped).toEqual([])
      expect(wrapper.find('textarea').attributes('placeholder')).toContain('Codex')

      await wrapper.find('textarea').setValue('계속해줘')
      await wrapper.find('.al-composer-send').trigger('click')
      await settle()

      expect(start).toHaveBeenCalledWith('계속해줘', [], [])
      // Not sent into the conversation on the old runner.
      expect(fake.prompts).toEqual([])
    })

    it('keeps sending into the conversation when the pick goes back to its runner', async () => {
      const { wrapper, start } = await mountOnRelay([
        { id: 'rnr_1', name: 'Claude Code' },
        { id: 'rnr_2', name: 'Codex' },
      ])
      composerPicker(wrapper, 'rnr_2')!.vm.$emit('update:modelValue', 'rnr_2')
      await settle()
      composerPicker(wrapper, 'rnr_2')!.vm.$emit('update:modelValue', 'rnr_1')
      await settle()

      await wrapper.find('textarea').setValue('계속해줘')
      await wrapper.find('.al-composer-send').trigger('click')
      await settle()

      expect(start).not.toHaveBeenCalled()
      expect(fake.prompts.length).toBe(1)
    })

    it('names the runner instead of offering a choice when there is only one', async () => {
      const { wrapper } = await mountOnRelay([{ id: 'rnr_1', name: 'Claude Code' }])
      expect(composerPicker(wrapper, 'rnr_1')).toBeUndefined()
      expect(wrapper.find('.al-composer-bar').text()).toContain('Claude Code')
    })
  })

  it('shows the host history in place of the transcript', async () => {
    const wrapper = await mountPalette(
      { showHistory: true },
      { history: '<div data-test="palette-history">이전 대화</div>' },
    )
    expect(wrapper.find('[data-test="palette-history"]').exists()).toBe(true)
    expect(wrapper.find('.al-empty').exists()).toBe(false)
  })
})

// An operations check runs with no issue. Its conversation opens in this dialog (에이전트 관리,
// the sidebar), so the header has to name it by its own title and leave the issue's tools out.
describe('AgentLiveDialog for a trigger job with no issue', () => {
  const check = () => session({ issueCode: '', issueTitle: undefined, title: '[운영] 야간 점검' })

  it('names the conversation by its title instead of an empty issue button', async () => {
    const wrapper = await mountDialog(capabilitiesWith({}), check())
    const title = wrapper.find('[data-test="live-title-no-issue"]')
    expect(title.exists()).toBe(true)
    expect(title.text()).toBe('[운영] 야간 점검')
    expect(title.element.tagName).toBe('SPAN')
    expect(wrapper.find('button.al-code').exists()).toBe(false)
  })

  it('offers neither the issue nor its changed source', async () => {
    const wrapper = await mountDialog(capabilitiesWith({}), check())
    const { i18n } = await import('@/i18n')
    const labels = wrapper.findAll('.header-btn').map((b) => b.text())
    expect(labels).not.toContain(i18n.global.t('agent.dialog.openIssue'))
    expect(labels).not.toContain(i18n.global.t('agent.diff.open'))
  })
})
