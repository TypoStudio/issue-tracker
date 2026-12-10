// @vitest-environment happy-dom
//
// `agentAskStore` against each execution target (RLY-3-6).
//
// The subject is where the model↔tool loop runs and what the store does about it:
//
//   relay-local  the loop runs **in the relay app**. The store sends one prompt, renders the
//                events that come back, and decides proposals with `quick.approve`. Nothing here
//                runs `agentLocalLoop`, and nothing here cancels when the tab goes away.
//   tauri        the loop still runs in this tab (`utils/agentLocalLoop.ts`), untouched.
//
// The multi-tab rule is the reason `browserTabId` exists at all: every approved browser hears
// every event of the conversation, so a `quick.navigate` that named no tab would drag a second
// tab to a screen nobody there asked for (design §5).
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeAgentTransport } from '@/agent/transport/fakeTransport'

const fake = new FakeAgentTransport()
/** What the picker settled on, per test. */
const target: { kind: 'relay-local' | 'tauri' | 'server' } = { kind: 'relay-local' }

const posted: { path: string; body: unknown }[] = []
const loop = vi.fn()
/** IST-17 — the issue a creation landed as, and the files sent to it. */
const created: { issue: Record<string, unknown> | null } = { issue: null }
const uploaded: { issueId: string; names: string[]; projectId?: string }[] = []
let staged = 0

vi.mock('@/stores/agentTargetStore', () => ({
  useAgentTargetStore: () => ({
    selected: { id: target.kind, kind: target.kind },
    transport: () => (target.kind === 'relay-local' ? fake : null),
  }),
  agentCan: () => true,
  agentSupports: () => 'direct',
}))
vi.mock('@/api/client', () => ({
  get: vi.fn(async (path: string) =>
    path.startsWith('/issues/') ? created.issue : { configured: true, tools: [] }),
  post: vi.fn(async (path: string, body: unknown) => {
    posted.push({ path, body })
    if (path === '/agent/run/open') {
      return { runId: 'run_1', systemPrompt: 'preamble', tools: [] }
    }
    if (path.endsWith('/close')) return { proposals: [] }
    return {}
  }),
  pendingRequests: { value: 0 },
}))
vi.mock('@/utils/agentLocalLoop', () => ({
  runLocalAgentLoop: (...args: unknown[]) => {
    loop(...args)
    return Promise.resolve({ answer: '탭에서 돌았습니다', steps: [], stoppedBy: 'answer' })
  },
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
  stageDroppedFile: vi.fn(async () => `att_${++staged}`),
  CLI_MODEL_FLAG: { claude: '--model' },
  CLI_MODEL_SUGGESTIONS: { claude: ['opus'] },
}))
vi.mock('@/stores/agentSessionStore', () => ({
  useAgentSessionStore: () => ({
    sessions: new Map(),
    sessionRunners: [],
    refreshStreamingRunners: vi.fn(async () => {}),
    timelineOf: () => [],
    start: vi.fn(async () => ({ id: 'sess_1', status: 'idle' })),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    restoreTimeline: vi.fn(async () => {}),
    protocolOf: () => null,
  }),
  isResumable: () => false,
  effortLevelsFor: (_protocol: string | null | undefined): string[] => [],
}))
vi.mock('@/stores/orgStore', () => ({ useOrgStore: () => ({ activeOrgId: 'org_a' }) }))
vi.mock('@/stores/issueStore', () => ({
  useIssueStore: () => ({
    projects: [],
    bumpIssueMutation: () => {},
    uploadAttachments: vi.fn(async (issueId: string, files: File[], projectId?: string) => {
      uploaded.push({ issueId, names: files.map((f) => f.name), projectId })
    }),
  }),
}))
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

/** The app reporting the end of the turn — what the transport emits for `turn.ended`. */
function endTurn(conversationId = fake.quickConversationId) {
  fake.emit('session/event', conversationId, {
    sessionId: conversationId,
    event: { type: 'result', is_error: false, subtype: 'completed' },
  } as never)
}

async function freshStore() {
  const { useAgentAskStore } = await import('@/stores/agentAskStore')
  const store = useAgentAskStore()
  await store.refreshRunners()
  return store
}

beforeEach(() => {
  setActivePinia(createPinia())
  sessionStorage.clear()
  localStorage.clear()
  posted.length = 0
  created.issue = null
  uploaded.length = 0
  loop.mockReset()
  fake.quickStarts.length = 0
  fake.quickPrompts.length = 0
  fake.quickDecisions.length = 0
  fake.quickLaunches.length = 0
  fake.interrupted.length = 0
  target.kind = 'relay-local'
})

describe('agentAskStore on a relay target', () => {
  it('sends the question through the transport with this tab id, and runs no loop here', async () => {
    const store = await freshStore()

    const asking = store.ask('토큰 만료 흐름 정리해줘')
    await settle()

    expect(fake.quickStarts).toHaveLength(1)
    expect(fake.quickStarts[0]!.runnerId).toBe('rnr_1')
    expect(fake.quickPrompts).toHaveLength(1)
    expect(fake.quickPrompts[0]!.text).toBe('토큰 만료 흐름 정리해줘')
    expect(fake.quickPrompts[0]!.browserTabId).toBe(store.browserTabId())
    expect(fake.quickPrompts[0]!.browserTabId).not.toBe('')
    // The loop is on the other side of the wire. Running it here as well would double every
    // tool call the agent makes.
    expect(loop).not.toHaveBeenCalled()
    expect(posted.map((p) => p.path)).not.toContain('/agent/run/open')

    endTurn()
    await asking
    expect(store.busy).toBe(false)
  })

  it('starts in the folder picked in the palette, and in the default when none is (IST-6)', async () => {
    const store = await freshStore()
    const first = store.ask('기본 폴더에서')
    await settle()
    // Nothing picked and no project registered: the app's default, as before.
    expect(fake.quickStarts[0]!.workspaceId).toBeUndefined()
    endTurn()
    await first

    // Picking a folder starts a new conversation there — the `fld_` handle, never a path.
    store.pickCwd({ path: 'fld_picked', label: 'repo' })
    await settle()
    const second = store.ask('고른 폴더에서')
    await settle()
    expect(fake.quickStarts).toHaveLength(2)
    expect(fake.quickStarts[1]!.workspaceId).toBe('fld_picked')
    endTurn()
    await second
  })

  it('renders the tool rows, the answer and the proposals the app reports', async () => {
    const store = await freshStore()
    const asking = store.ask('이슈 하나 만들어줘')
    await settle()
    const conversation = fake.quickConversationId

    fake.emit('quick/tool-result', conversation, {
      conversationId: conversation,
      toolCallId: 'tcl_1',
      ok: true,
      summary: 'search_issues · 3건',
    })
    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'relay', channel: 'assistant', text: '세 건 찾았습니다.', streamId: 'a' },
    } as never)
    fake.emit('quick/proposal', conversation, {
      conversationId: conversation,
      proposalId: 'prp_1',
      kind: 'create_issue',
      summary: 'create_issue · 재로그인',
      payload: { title: '재로그인' },
    })
    endTurn()
    await asking

    const turn = store.lastTurn!
    expect(turn.steps.map((s) => s.tool)).toEqual(['search_issues'])
    expect(turn.steps[0]!.status).toBe('done')
    expect(turn.answer).toBe('세 건 찾았습니다.')
    expect(turn.proposals).toHaveLength(1)
    expect(turn.proposals[0]!.proposalId).toBe('prp_1')
    // A turn with something waiting on the user is not done.
    expect(store.status).toBe('awaiting_approval')
  })

  it('applies a navigation only when it is this tab that asked', async () => {
    const store = await freshStore()
    const asking = store.ask('문서관리 열어줘')
    await settle()
    const conversation = fake.quickConversationId

    // The other tab of the same browser asked for this one. Same conversation, same browser key,
    // same events — the tab id is the only thing that tells them apart.
    fake.emit('quick/navigate', conversation, {
      conversationId: conversation,
      targetTabId: 'tab-somebody-else',
      route: 'docs',
      label: '문서관리',
      params: {},
      filters: null,
    })
    expect(store.pendingNavigation).toBeNull()

    fake.emit('quick/navigate', conversation, {
      conversationId: conversation,
      targetTabId: store.browserTabId(),
      route: 'docs',
      label: '문서관리',
      params: { code: 'FON-1' },
      filters: null,
    })
    expect(store.pendingNavigation?.route).toBe('docs')
    expect(store.pendingNavigation?.params).toEqual({ code: 'FON-1' })

    endTurn()
    await asking
  })

  it('approves with the proposal id, and launches issue work as its own command', async () => {
    const store = await freshStore()
    const asking = store.ask('이 이슈 작업 시작해줘')
    await settle()
    const conversation = fake.quickConversationId

    fake.emit('quick/proposal', conversation, {
      conversationId: conversation,
      proposalId: 'prp_work',
      kind: 'start_issue_work',
      summary: 'start_issue_work · FON-12',
      payload: { issueCode: 'FON-12' },
    })
    endTurn()
    await asking

    await store.approveCurrent()

    // The tab id rides along on the decision (RLY-5-2): `quick.decided` echoes it, which is how the
    // other tab tells this decision from its own answer landing.
    expect(fake.quickDecisions).toEqual([
      {
        conversationId: conversation,
        proposalId: 'prp_work',
        decision: 'allow',
        browserTabId: store.browserTabId(),
      },
    ])
    // The launch is a second command on purpose: the `commandId` is what makes two tabs watching
    // the same approval start one job rather than two.
    expect(fake.quickLaunches).toEqual([
      { conversationId: conversation, proposalId: 'prp_work', browserTabId: store.browserTabId() },
    ])
    // No run record was involved — nothing went to `/agent/runs/:id/approve`.
    expect(posted.some((p) => p.path.includes('/approve'))).toBe(false)
  })

  // RLY-5-126 — the user's screen: 승인하고 적용 worked, the box went away, and nothing said what
  // had been applied. The app reports a decision's outcome as a `quick.tool-result` whose
  // `toolCallId` is the proposal id and which names no turn — the turn ended when it stopped to ask
  // — so the store dropped it as an unattributable tail (RLY-5-24).
  describe('the outcome of a decision', () => {
    async function heldProposal(proposalId: string, kind = 'create_issue_with_setup') {
      const store = await freshStore()
      const asking = store.ask('이슈 만들어줘')
      await settle()
      fake.emit('quick/proposal', fake.quickConversationId, {
        conversationId: fake.quickConversationId,
        proposalId,
        kind,
        summary: kind,
        payload: {},
      })
      endTurn()
      await asking
      return store
    }

    it('is drawn on the turn that asked, after that turn has ended', async () => {
      const store = await heldProposal('prp_applied')
      const turn = store.lastTurn!
      const phase = turn.phase

      await store.approveCurrent()
      fake.emit('quick/tool-result', fake.quickConversationId, {
        conversationId: fake.quickConversationId,
        toolCallId: 'prp_applied',
        ok: true,
        summary: 'create_issue_with_setup 적용됨',
      })

      expect(turn.steps.at(-1)).toMatchObject({ tool: 'create_issue_with_setup 적용됨', status: 'done', error: null })
      // A finished turn must not start looking busy again.
      expect(turn.phase).toBe(phase)
    })

    it('says so when applying failed', async () => {
      const store = await heldProposal('prp_refused')
      const turn = store.lastTurn!

      fake.emit('quick/tool-result', fake.quickConversationId, {
        conversationId: fake.quickConversationId,
        toolCallId: 'prp_refused',
        ok: false,
        summary: 'create_issue_with_setup · 권한이 없습니다',
      })

      expect(turn.steps.at(-1)).toMatchObject({ status: 'failed', error: '권한이 없습니다' })
    })

    it('still drops a tool result nobody can place', async () => {
      // The rule RLY-5-24 made stays: a result that names neither a live turn nor a proposal this
      // tab has seen would draw an answer a second time.
      const store = await heldProposal('prp_known')
      const turn = store.lastTurn!
      const before = turn.steps.length

      fake.emit('quick/tool-result', fake.quickConversationId, {
        conversationId: fake.quickConversationId,
        toolCallId: 'toolu_unknown',
        ok: true,
        summary: 'list_projects',
      })

      expect(turn.steps.length).toBe(before)
    })
  })

  it('rejects with the same id and applies nothing', async () => {
    const store = await freshStore()
    const asking = store.ask('이슈 만들어줘')
    await settle()
    fake.emit('quick/proposal', fake.quickConversationId, {
      conversationId: fake.quickConversationId,
      proposalId: 'prp_1',
      kind: 'create_issue',
      summary: 'create_issue',
      payload: {},
    })
    endTurn()
    await asking

    await store.rejectCurrent()
    expect(fake.quickDecisions[0]!.decision).toBe('deny')
    expect(fake.quickLaunches).toHaveLength(0)
  })

  it('stops the turn with a command rather than with a local flag', async () => {
    const store = await freshStore()
    const asking = store.ask('오래 걸리는 질문')
    await settle()

    await store.cancel()
    expect(fake.interrupted).toEqual([fake.quickConversationId])

    endTurn()
    await asking
  })

  it('keeps the same conversation across questions, and a new chat starts another', async () => {
    const store = await freshStore()
    const first = store.ask('하나')
    await settle()
    endTurn()
    await first
    const second = store.ask('둘')
    await settle()
    endTurn()
    await second

    expect(fake.quickStarts).toHaveLength(1)
    expect(fake.quickPrompts).toHaveLength(2)
    expect(store.relayConversationId).toBe(fake.quickConversationId)

    await store.newConversation()
    expect(store.relayConversationId).toBeNull()
    // Ending the thread here must not stop the app's loop — that is what moving it there was for.
    expect(fake.interrupted).toHaveLength(0)
  })
})

describe('a conversation opened rather than asked (RLY-5-103)', () => {
  it('follows its events, so work approved in it shows up here', async () => {
    // Opening subscribed to nothing, because subscribing lived inside `ask`. So a conversation
    // opened from the sidebar — or carried across a reload — went on working in the app while this
    // tab showed nothing: approving a tool prompt here looked like it had done nothing.
    const store = await freshStore()

    await store.openRelayConversation('conv_open', 'rnr_1')
    fake.emit('session/event', 'conv_open', {
      sessionId: 'conv_open',
      event: { type: 'relay', channel: 'assistant', text: '이어서 씁니다.', streamId: 'turn_9:assistant' },
    } as never)
    await settle()

    expect(store.turns.at(-1)?.answer).toContain('이어서 씁니다.')
    // And it is this browser's own work carrying on, not another tab's.
    // i18n is stubbed here, so the key is what the label resolves to.
    expect(store.turns.at(-1)?.question).toBe('agentAsk.resumedTurn')
  })
})

describe('agentAskStore on the desktop shell', () => {
  it('still runs the loop in this tab', async () => {
    target.kind = 'tauri'
    const store = await freshStore()

    await store.ask('토큰 만료 흐름 정리해줘')

    expect(loop).toHaveBeenCalledTimes(1)
    expect(posted.map((p) => p.path)).toContain('/agent/run/open')
    expect(fake.quickPrompts).toHaveLength(0)
    expect(fake.quickStarts).toHaveLength(0)
  })
})

describe('one answer, one bubble (RLY-5-24)', () => {
  it('does not draw a second turn for events that arrive after this one ended', async () => {
    // The relay app keeps sending for a moment after `turn.ended`, and a reconnect replays the
    // tail from the cursor. `relayTurn` is already cleared by then, and "no current turn" used to
    // mean "another tab is talking" — so the same answer was drawn again in a second bubble.
    const store = await freshStore()
    const asking = store.ask('되냐??')
    await settle()
    const conversation = fake.quickConversationId

    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'relay', channel: 'assistant', text: '됩니다.', streamId: 'turn_1:assistant' },
    } as never)
    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'result', is_error: false, subtype: 'completed', turnId: 'turn_1' },
    } as never)
    await asking
    await settle()

    const before = store.turns.length
    // The tail of the same turn, after it ended.
    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'relay', channel: 'assistant', text: '됩니다.', streamId: 'turn_1:assistant' },
    } as never)
    await settle()

    expect(store.turns.length).toBe(before)
    expect(store.turns.filter((t) => t.answer.includes('됩니다.'))).toHaveLength(1)
  })

  it('still shows another tab’s turn, which is a different turn id', async () => {
    // The foreign-turn row is not being removed — only stopped from swallowing this tab's own tail.
    const store = await freshStore()
    const asking = store.ask('되냐??')
    await settle()
    const conversation = fake.quickConversationId

    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'result', is_error: false, subtype: 'completed', turnId: 'turn_1' },
    } as never)
    await asking
    await settle()
    const before = store.turns.length

    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'relay', channel: 'assistant', text: '다른 탭에서', streamId: 'turn_2:assistant' },
    } as never)
    await settle()

    expect(store.turns.length).toBe(before + 1)
  })
})

describe('an event nobody can attribute (RLY-5-24)', () => {
  it('is dropped rather than turned into a "다른 탭" row', async () => {
    // The row claims another tab started a conversation. That is a claim, and it needs a turn id
    // this tab has not drawn. Events without one — a tool result, the tail of a finished turn —
    // used to be enough to invent it, which is how the same answer appeared twice.
    const store = await freshStore()
    const asking = store.ask('현재 폴더는?')
    await settle()
    const conversation = fake.quickConversationId

    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'relay', channel: 'assistant', text: '여기입니다.', streamId: 'turn_1:assistant' },
    } as never)
    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'result', is_error: false, subtype: 'completed', turnId: 'turn_1' },
    } as never)
    await asking
    await settle()
    const before = store.turns.length

    // No `streamId`, no `turnId` — nothing says which turn this belongs to.
    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'relay', channel: 'assistant', text: '여기입니다.' },
    } as never)
    fake.emit('quick/tool-result', conversation, {
      conversationId: conversation,
      toolCallId: 'tcl_late',
      ok: true,
      summary: 'search_issues · 1건',
    })
    await settle()

    expect(store.turns.length).toBe(before)
    expect(store.turns.filter((t) => t.answer.includes('여기입니다.'))).toHaveLength(1)
  })
})

describe('what the runner is doing (RLY-5-25)', () => {
  it('shows tool calls as steps instead of only 생각하는 중', async () => {
    // A CLI run is mostly tool calls. The app forwards them on a `tool` channel; dropping every
    // channel but `assistant` is what left the panel saying nothing for minutes.
    const store = await freshStore()
    const asking = store.ask('현재 폴더는?')
    await settle()
    const conversation = fake.quickConversationId

    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: {
        type: 'relay',
        channel: 'tool',
        text: 'Read · /Users/x/src/main.rs',
        streamId: 'turn_1:tool',
      },
    } as never)
    await settle()

    const turn = store.turns[store.turns.length - 1]!
    expect(turn.steps).toHaveLength(1)
    expect(turn.steps[0]!.tool).toBe('Read')
    expect((turn.steps[0]!.input as { subject?: string }).subject).toBe('/Users/x/src/main.rs')

    fake.emit('session/event', conversation, {
      sessionId: conversation,
      event: { type: 'result', is_error: false, subtype: 'completed', turnId: 'turn_1' },
    } as never)
    await asking
  })
})

// IST-17 — a file sent in the chat goes onto the issue the agent creates. The bytes stay in this
// browser, so the approval is followed by an upload to the issue found under the predicted code.
describe('chat files on a created issue (IST-17)', () => {
  const file = (name: string) =>
    ({ name, size: 1, type: 'text/plain', arrayBuffer: async () => new ArrayBuffer(1) }) as unknown as File

  async function proposalWithFiles(payload: Record<string, unknown>) {
    const store = await freshStore()
    store.addFiles([file('log.txt')])
    const asking = store.ask('이 로그로 이슈 만들어줘')
    await settle()
    const id = fake.quickPrompts.at(-1)!.attachmentIds?.[0] ?? 'att_missing'
    fake.emit('quick/proposal', fake.quickConversationId, {
      conversationId: fake.quickConversationId,
      proposalId: 'prp_files',
      kind: 'create_issue_with_setup',
      summary: 'create_issue_with_setup',
      payload: { wouldCreateCode: 'DEV-7', title: '로그인 오류', attachments: [id], ...payload },
    })
    endTurn()
    await asking
    return store
  }

  it('names the files in the preview and uploads them to the created issue on approval', async () => {
    const store = await proposalWithFiles({})
    expect(store.lastTurn!.proposals[0]!.preview.attachmentNames).toEqual(['log.txt'])

    created.issue = { id: 'i_7', projectId: 'p_dev', code: 'DEV-7', title: '로그인 오류' }
    await store.approveCurrent()

    expect(uploaded).toEqual([{ issueId: 'i_7', names: ['log.txt'], projectId: 'p_dev' }])
    expect(store.error).toBeNull()
  })

  it('does not upload to an issue that took the predicted code but is not this one', async () => {
    const store = await proposalWithFiles({})
    created.issue = { id: 'i_other', projectId: 'p_dev', code: 'DEV-7', title: '다른 사람의 이슈' }
    await store.approveCurrent()

    expect(uploaded).toEqual([])
    expect(store.error).toBe('agentAsk.attach.failed')
  })

  it('reports a file this tab did not send instead of uploading part of the list silently', async () => {
    const store = await proposalWithFiles({ attachments: ['att_elsewhere'] })
    expect(store.lastTurn!.proposals[0]!.preview.attachmentNames).toEqual(['att_elsewhere'])
    created.issue = { id: 'i_7', projectId: 'p_dev', code: 'DEV-7', title: '로그인 오류' }
    await store.approveCurrent()

    expect(uploaded).toEqual([])
    expect(store.error).toBe('agentAsk.attach.failed')
  })
})
