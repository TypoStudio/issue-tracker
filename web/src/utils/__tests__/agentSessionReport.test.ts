// @vitest-environment happy-dom
// IST-50: the browser's half of the agent rows in an issue's history.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: { path: string; body: any }[] = []
let releaseStart: (() => void) | null = null

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({ projectId: 'p1', id: 'i1' })),
  post: vi.fn(async (path: string, body: any) => {
    // The start report is held open so a test can end the session before it lands.
    if (body.event === 'started' && releaseStart === null) {
      await new Promise<void>((r) => { releaseStart = r })
    }
    calls.push({ path, body })
  }),
}))
vi.mock('@/stores/issueStore', () => ({ useIssueStore: () => ({ issues: [] }) }))

const { reportSessionStarted, reportSessionEnded, reportSessionRestarted } = await import('@/utils/agentSessionReport')
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('agent session reports', () => {
  beforeEach(() => {
    calls.length = 0
    releaseStart = null
    localStorage.clear()
  })

  it('posts to the issue the code resolves to', async () => {
    releaseStart = () => {}
    await reportSessionStarted('FON-1', { sessionId: 's1', runner: 'Claude', model: 'opus', permissionMode: 'auto' })
    expect(calls).toEqual([{
      path: '/manage/issues/p1/i1/agent-events',
      body: { event: 'started', sessionId: 's1', runner: 'Claude', model: 'opus', permissionMode: 'auto' },
    }])
  })

  it('an end that comes before its start has landed is sent after it', async () => {
    const started = reportSessionStarted('FON-1', { sessionId: 's2' })
    await flush()
    reportSessionEnded('FON-1', 's2', 'stopped', 123)
    await flush()
    expect(calls).toEqual([])
    releaseStart!()
    await started
    await flush()
    await flush()
    expect(calls.map((c) => c.body.event)).toEqual(['started', 'ended'])
    expect(calls[1].body).toEqual({ event: 'ended', sessionId: 's2', reason: 'stopped', endedAt: 123 })
  })

  it('reports a late end once per browser, across reloads', async () => {
    releaseStart = () => {}
    reportSessionEnded('FON-1', 's3', 'exited', 1, true)
    await flush()
    await flush()
    reportSessionEnded('FON-1', 's3', 'exited', 1, true)
    await flush()
    await flush()
    expect(calls.filter((c) => c.body.sessionId === 's3')).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('agent-session-ends-reported') || '[]')).toContain('s3@1')
  })

  it('a session restarted and ended again reports its second end', async () => {
    releaseStart = () => {}
    reportSessionEnded('FON-1', 's4', 'exited', 1)
    await flush()
    await flush()
    reportSessionRestarted('FON-1', 's4')
    await flush()
    await flush()
    reportSessionEnded('FON-1', 's4', 'stopped', 2)
    await flush()
    await flush()
    expect(calls.filter((c) => c.body.sessionId === 's4').map((c) => c.body.event)).toEqual(['ended', 'restarted', 'ended'])
  })
})
