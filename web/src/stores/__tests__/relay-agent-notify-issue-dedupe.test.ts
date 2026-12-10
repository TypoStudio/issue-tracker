// @vitest-environment happy-dom
//
// One card per issue (IST-82): a newer notice for the same issue replaces the older card, whichever
// surface produced either. Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'

describe('agent toasts keyed by issue', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('a newer card for the same issue replaces the older one across sources', () => {
    const n = useAgentNotifyStore()
    n.notice({ source: 'job', title: 'IST-81 작업 시작', issueCode: 'IST-81' })
    n.agentFinished({ source: 'job', title: 'IST-81 작업 완료', visible: false, issueCode: 'IST-81' })
    n.agentFinished({ source: 'session', title: 'IST-81 에이전트 작업 완료', visible: false, issueCode: 'IST-81' })
    expect(n.toasts.map((t) => t.title)).toEqual(['IST-81 에이전트 작업 완료'])
  })

  it('leaves other issues and issue-less cards alone', () => {
    const n = useAgentNotifyStore()
    n.agentFinished({ source: 'palette', title: '답변 1', visible: false })
    n.agentFinished({ source: 'session', title: 'A-1 완료', visible: false, issueCode: 'A-1' })
    n.agentFinished({ source: 'palette', title: '답변 2', visible: false })
    n.agentFinished({ source: 'session', title: 'B-1 완료', visible: false, issueCode: 'B-1' })
    expect(n.toasts.map((t) => t.title)).toEqual(['답변 1', 'A-1 완료', '답변 2', 'B-1 완료'])
  })

  it('a pending question is not replaced, and goes when answered', () => {
    const n = useAgentNotifyStore()
    n.agentAsks({ source: 'session', title: '승인 필요', visible: false, key: 's1:r1', issueCode: 'A-1' })
    n.agentFinished({ source: 'session', title: 'A-1 완료', visible: false, issueCode: 'A-1' })
    expect(n.toasts.map((t) => t.title)).toEqual(['승인 필요', 'A-1 완료'])
    n.dismissByKey('s1:r1')
    expect(n.toasts.map((t) => t.title)).toEqual(['A-1 완료'])
  })

  it('a new question replaces an older non-question card of the same issue', () => {
    const n = useAgentNotifyStore()
    n.notice({ source: 'job', title: 'A-1 작업 시작', issueCode: 'A-1' })
    n.agentAsks({ source: 'job', title: 'A-1 승인 필요', visible: false, issueCode: 'A-1' })
    expect(n.toasts.map((t) => t.title)).toEqual(['A-1 승인 필요'])
  })
})
