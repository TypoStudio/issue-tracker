// @vitest-environment happy-dom
//
// The palette conversation as a work session.
//
// With a local runner that can hold a session, 빠른 검색 no longer runs the quick-chat loop: it
// starts the same kind of session the issue work dialog runs and draws that dialog in its frame.
// What the store owes the palette is small, and it is all here — a session started with the
// palette's placeholder code (so it is kept apart from issue work), the folder the palette picked,
// the first message delivered, and a 새 대화 that lets go of the session without stopping it.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sessions = {
  sessions: new Map(),
  list: [] as { id: string; runnerId: string }[],
  sessionRunners: [{ runnerId: 'rnr_1', protocol: 'stream-json' }],
  refreshStreamingRunners: vi.fn(async () => {}),
  timelineOf: () => [],
  start: vi.fn(async () => ({ id: 'sess_work', status: 'idle' })),
  send: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  interrupt: vi.fn(async () => {}),
  restoreTimeline: vi.fn(async () => {}),
  protocolOf: () => null,
}

vi.mock('@/stores/agentTargetStore', () => ({
  useAgentTargetStore: () => ({ selected: { id: 'tauri', kind: 'tauri' }, transport: () => null }),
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
  CLI_MODEL_FLAG: { claude: '--model' },
  CLI_MODEL_SUGGESTIONS: { claude: ['opus'] },
}))
vi.mock('@/stores/agentSessionStore', () => ({
  useAgentSessionStore: () => sessions,
  isResumable: () => false,
  effortLevelsFor: (_protocol: string | null | undefined): string[] => [],
}))
vi.mock('@/stores/orgStore', () => ({ useOrgStore: () => ({ activeOrgId: 'org_a' }) }))
vi.mock('@/stores/issueStore', () => ({ useIssueStore: () => ({ projects: [] }) }))
vi.mock('@/stores/agentNotifyStore', () => ({
  useAgentNotifyStore: () => ({ agentFinished: vi.fn() }),
}))
vi.mock('@/composables/useCommandPalette', () => ({
  usePaletteOpen: () => ({ value: true }),
  openPalette: vi.fn(),
}))
vi.mock('@/utils/agentIssueWork', () => ({ startIssueWork: vi.fn(async () => 'sess_2') }))
vi.mock('@/i18n', () => ({ i18n: { global: { t: (key: string) => key } } }))

async function freshStore() {
  const mod = await import('@/stores/agentAskStore')
  const store = mod.useAgentAskStore()
  await store.refreshRunners()
  return { store, PALETTE_SESSION_CODE: mod.PALETTE_SESSION_CODE }
}

beforeEach(() => {
  setActivePinia(createPinia())
  sessionStorage.clear()
  localStorage.clear()
  sessions.start.mockClear()
  sessions.send.mockClear()
  sessions.stop.mockClear()
})

describe('the palette conversation as a work session', () => {
  it('starts a session under the palette code and delivers the first message', async () => {
    const { store, PALETTE_SESSION_CODE } = await freshStore()

    await store.startWork('  이번 주 내 업무 정리해줘  ', {})

    expect(sessions.start).toHaveBeenCalledTimes(1)
    const args = sessions.start.mock.calls[0]![0] as Record<string, unknown>
    // The placeholder code is what keeps it out of issue work — the sidebar badge, the org filter
    // and the dialog's issue-only buttons all read it.
    expect(args.issueCode).toBe(PALETTE_SESSION_CODE)
    expect(args.runnerId).toBe('rnr_1')
    expect(args.title).toBe('이번 주 내 업무 정리해줘')
    // Nothing registered and nothing picked: the app's own default folder, not a guess here.
    expect(args.cwd).toBeUndefined()
    expect(sessions.send).toHaveBeenCalledWith('sess_work', '이번 주 내 업무 정리해줘', [], undefined)
    expect(store.workSessionId).toBe('sess_work')
    expect(store.conversing).toBe(true)
  })

  it('starts in the folder picked in the palette', async () => {
    const { store } = await freshStore()
    store.pickCwd({ path: 'ws_picked', label: 'picked' })

    await store.startWork('테스트 돌려줘', {})

    const args = sessions.start.mock.calls[0]![0] as Record<string, unknown>
    expect(args.cwd).toBe('ws_picked')
  })

  it('says why when the session cannot start, and holds no session', async () => {
    const { store } = await freshStore()
    sessions.start.mockRejectedValueOnce('러너를 시작할 수 없습니다')

    await store.startWork('안녕', {})

    expect(store.error).toBe('러너를 시작할 수 없습니다')
    expect(store.workSessionId).toBeNull()
    expect(sessions.send).not.toHaveBeenCalled()
  })

  it('새 대화 lets go of the session without stopping it', async () => {
    const { store } = await freshStore()
    await store.startWork('안녕', {})

    await store.newConversation()

    expect(store.workSessionId).toBeNull()
    // Still listed in 이전 대화 and the sidebar; stopping it would end a turn left on purpose.
    expect(sessions.stop).not.toHaveBeenCalledWith('sess_work')
  })

  it('reopens a session from the history list', async () => {
    const { store } = await freshStore()

    store.openWorkSession('sess_old')

    expect(store.workSessionId).toBe('sess_old')
    expect(store.conversing).toBe(true)
  })

  // IST-46. The dialog's runner picker reads the palette's pick, and a pick that differs from the
  // session's runner makes the next message start a new conversation. A reopened conversation has
  // to name its own runner, or it could never be continued.
  it('takes the reopened session\'s runner as the palette\'s pick', async () => {
    const { store } = await freshStore()
    sessions.list.push({ id: 'sess_codex', runnerId: 'rnr_codex' })
    try {
      store.openWorkSession('sess_codex')
      expect(store.selectedRunnerId).toBe('rnr_codex')
    } finally {
      sessions.list.length = 0
    }
  })
})
