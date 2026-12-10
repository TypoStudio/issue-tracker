// @vitest-environment happy-dom
//
// 이슈 작업 against a relay target (RLY-3-11 — defects D-3 and D-6).
//
// Two failures the RLY-3-10 verification found, both of which the user met as a wrong sentence:
//
//  - **D-6.** `startIssueWork` read `mapping.sourcePath` and treated an absent one as "no project is
//    set up". A relay target never sends a path — design §5 keeps absolute paths off the protocol —
//    so *every* issue-work request on a relay failed, and the message shown was
//    `agent.target.unsupported` ("this target cannot hold a session"), which is neither true nor
//    actionable. What the caller needs from a mapping is a handle it can pass on (`workspaceId`) and
//    whether work can start there at all (`hasRoot`).
//  - **D-3.** `agentSessionStore.listCliSessions` caught everything and answered `[]`, so a refusal
//    arrived at the screen as "이어서 시작할 대화 없음" — "there is nothing to continue" standing in
//    for "we could not ask".
//
// It sits with the other `relay-*` tests because that is the glob vitest.config.ts runs; the subject
// is a store and a util rather than a component.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeAgentTransport } from '@/agent/transport/fakeTransport'
import type { ProjectMapping } from '@/agent/transport'
import { AgentFeatureUnsupportedError } from '@/agent/transport/LocalRelayTransport'
import { i18n } from '@/i18n'

const fake = new FakeAgentTransport()

/** What `listProjectMappings` answers, set per test. */
const mappings: { rows: ProjectMapping[] } = { rows: [] }
/** Which features the selected target claims. */
const supported = { session: true }
/** What the session store was asked to start, and what the job store was asked to dispatch. */
const started: Record<string, unknown>[] = []
const dispatched: Record<string, unknown>[] = []
const prompts: string[] = []
/** Runners the target has, and which of them can hold a live session. */
const runners = { streaming: true }

vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/stores/agentTargetStore', () => ({
  agentCan: (feature: string) => (feature === 'session' ? supported.session : true),
}))
vi.mock('@/utils/localAgent', async (importOriginal) => {
  // The two mapping helpers are the subject, so they are the **real** ones; only the calls that
  // would reach a target are replaced.
  const actual = await importOriginal<typeof import('@/utils/localAgent')>()
  return {
    ...actual,
    listRunners: vi.fn(async () => [
      { kind: 'cli', id: 'rnr_claude', type: 'claude', name: 'Claude', models: ['sonnet'] },
    ]),
    listProjectMappings: vi.fn(async () => mappings.rows),
    getSessionSettings: vi.fn(async () => ({ idleTimeoutMin: 0, connectMcp: false })),
    readTemplate: vi.fn(async () => '{{issue.code}} in {{project.prefix}} at {{project.sourcePath}}'),
  }
})
vi.mock('@/stores/agentJobsStore', () => ({
  useAgentJobsStore: () => ({
    dispatch: vi.fn(async (args: Record<string, unknown>) => {
      dispatched.push(args)
      return { id: 'job_1' }
    }),
  }),
}))
vi.mock('@/stores/orgStore', () => ({
  useOrgStore: () => ({ activeOrgId: 'org_9f3c21', activeOrgName: 'TypoStudio' }),
}))
vi.mock('@/stores/agentSessionStore', async () => ({
  useAgentSessionStore: () => ({
    supportsStreaming: () => runners.streaming,
    protocolOf: () => (runners.streaming ? 'stream-json' : null),
    activeFor: () => null,
    start: vi.fn(async (args: Record<string, unknown>) => {
      started.push(args)
      return { id: 'conv_1' }
    }),
    send: vi.fn(async (_id: string, prompt: string) => {
      prompts.push(prompt)
    }),
  }),
  asksDuringRun: () => false,
}))

/** A relay mapping: a workspace handle and whether a folder has been chosen, never a path. */
const RELAY_MAPPING: ProjectMapping = {
  prefix: 'DEV',
  orgId: 'org_9f3c21',
  workspaceId: 'wks_OLe8tU4HoS9xjMAJuz16yA',
  hasRoot: true,
  defaultModel: 'sonnet',
}

const DIRECTIVE = {
  issueCode: 'DEV-1284',
  projectPrefix: 'DEV',
  issue: { code: 'DEV-1284', title: '로그인 만료 처리' },
}

beforeEach(() => {
  setActivePinia(createPinia())
  mappings.rows = [RELAY_MAPPING]
  supported.session = true
  runners.streaming = true
  started.length = 0
  dispatched.length = 0
  prompts.length = 0
})

describe('startIssueWork on a relay target', () => {
  it('starts a live session on the workspace handle, with no path anywhere', async () => {
    const { startIssueWork } = await import('@/utils/agentIssueWork')

    const id = await startIssueWork(DIRECTIVE)

    expect(id).toBe('conv_1')
    expect(started).toHaveLength(1)
    // The handle the relay addresses a checkout by. `cwd` is the argument's name because the desktop
    // shell puts a path there; on this target it is an id, and the transport resolves it.
    expect(started[0]?.['cwd']).toBe(RELAY_MAPPING.workspaceId)
    expect(started[0]?.['runnerId']).toBe('rnr_claude')
    expect(dispatched).toHaveLength(0)

    // The brief still renders — it simply has no directory in it, because the agent is on the
    // computer that holds the checkout and does not need to be told where that is.
    expect(prompts[0]).toContain('DEV-1284')
    expect(prompts[0]).not.toMatch(/\/Users|\/home|[A-Z]:\\/)
  })

  it('falls back to a one-shot job on the same handle when no runner can stream', async () => {
    runners.streaming = false
    const { startIssueWork } = await import('@/utils/agentIssueWork')

    const id = await startIssueWork(DIRECTIVE)

    expect(id).toBe('job_1')
    expect(dispatched[0]?.['cwd']).toBe(RELAY_MAPPING.workspaceId)
    expect(started).toHaveLength(0)
  })

  /**
   * The sentence D-6 got wrong.
   *
   * A workspace the target has never had a folder chosen for is not "this target cannot do sessions"
   * and not "no project is mapped" — it is one step left to take, on that computer. The message has
   * to say so, because it is the only thing that tells the user where to go.
   */
  it('asks for the target computer when the workspace has no folder yet', async () => {
    mappings.rows = [{ ...RELAY_MAPPING, hasRoot: false }]
    const { startIssueWork } = await import('@/utils/agentIssueWork')

    // The thrown message is the rendered sentence, because that is what a screen shows; the key is
    // what the code names it by, and both are asserted here so neither can drift alone.
    await expect(startIssueWork(DIRECTIVE)).rejects.toThrow(
      i18n.global.t('agent.target.needsTargetComputer'),
    )
    expect(started).toHaveLength(0)
    expect(dispatched).toHaveLength(0)
  })

  it('still says "no project mapping" when the project really has none', async () => {
    mappings.rows = []
    const { startIssueWork } = await import('@/utils/agentIssueWork')

    // The i18n key for the project-level failure, which is a different fix from the one above.
    await expect(startIssueWork(DIRECTIVE)).rejects.toThrow(/DEV|프로젝트|project/i)
    expect(started).toHaveLength(0)
  })

  it('prefers the mapping for the organization in context', async () => {
    mappings.rows = [
      { prefix: 'DEV', orgId: 'org_other', workspaceId: 'wks_other', hasRoot: true },
      RELAY_MAPPING,
    ]
    const { startIssueWork } = await import('@/utils/agentIssueWork')

    await startIssueWork(DIRECTIVE)

    expect(started[0]?.['cwd']).toBe(RELAY_MAPPING.workspaceId)
  })
})

describe('the desktop shell is unchanged', () => {
  it('still passes the absolute path it has always passed', async () => {
    mappings.rows = [{ prefix: 'DEV', orgId: 'org_9f3c21', sourcePath: '/Users/me/src/tracker' }]
    const { startIssueWork } = await import('@/utils/agentIssueWork')

    await startIssueWork(DIRECTIVE)

    expect(started[0]?.['cwd']).toBe('/Users/me/src/tracker')
    // And the template variable it has always filled in.
    expect(prompts[0]).toContain('/Users/me/src/tracker')
  })
})

/**
 * The **real** session store, past this file's own mock of it.
 *
 * `startIssueWork` is tested against a stand-in (what it asks the store to do is the subject), and
 * `listCliSessions` is tested against the real thing (what the store does with a refusal is the
 * subject). One file, two needs, so the second one reaches for the actual module.
 */
async function realSessionStore(): Promise<typeof import('@/stores/agentSessionStore')> {
  return vi.importActual<typeof import('@/stores/agentSessionStore')>(
    '@/stores/agentSessionStore',
  )
}

describe('agentSessionStore.listCliSessions', () => {
  /**
   * D-3: the refusal has to reach the caller.
   *
   * `[]` and a thrown refusal are the same shape to a `catch`, which is how "we could not ask" became
   * "there is nothing to continue" on screen. The store's job is to pass the typed error on; the
   * screen's job is to word it.
   */
  it('lets the target refusal through instead of answering an empty list', async () => {
    const store = (await realSessionStore()).useAgentSessionStore()
    fake.cliSessionsError = new AgentFeatureUnsupportedError('folderPick', 'native')

    await expect(store.listCliSessions('wks_1')).rejects.toMatchObject({
      code: 'AGENT_FEATURE_UNSUPPORTED',
      message: 'agent.target.needsTargetComputer',
    })
  })

  it('answers an empty list only when the target really has no history', async () => {
    const store = (await realSessionStore()).useAgentSessionStore()
    fake.cliSessionsError = null

    await expect(store.listCliSessions('wks_1')).resolves.toEqual([])
  })

  it('refuses before asking when the target holds no conversations at all', async () => {
    supported.session = false
    const store = (await realSessionStore()).useAgentSessionStore()

    await expect(store.listCliSessions('wks_1')).rejects.toThrow(
      i18n.global.t('agent.target.unsupported'),
    )
  })
})
