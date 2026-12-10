import { describe, expect, it } from 'vitest'
import { laneOf, stageMismatch, needsUser, type LaneInput } from '@/utils/agentBoard'
import type { IssueStage } from '@/agent/transport/AgentTransport'

const stage = (s: IssueStage['stage'], mergedDevelop = false): IssueStage => ({
  code: 'IST-1',
  stage: s,
  repos: [{ name: 'repo', stage: s, mergedDevelop, branches: [] }],
})

const base: LaneInput = {
  status: 'idle',
  needsAnswer: false,
  lastActivityAt: 100,
  seenAt: 200,
  hasIssue: true,
  stage: null,
}

describe('laneOf', () => {
  it('a permission request wins over everything', () => {
    expect(laneOf({ ...base, status: 'running', needsAnswer: true, seenAt: 0 })).toBe('answer')
  })
  it('a dead session cannot need an answer', () => {
    expect(laneOf({ ...base, status: 'exited', needsAnswer: true })).not.toBe('answer')
  })
  it('a finished turn not seen since is to check', () => {
    expect(laneOf({ ...base, seenAt: 50 })).toBe('check')
    expect(laneOf({ ...base, status: 'exited', seenAt: 0 })).toBe('check')
  })
  it('an open window counts as seen', () => {
    expect(laneOf({ ...base, seenAt: 0, open: true })).toBe('idle')
  })
  it('a running turn is not to check yet', () => {
    expect(laneOf({ ...base, status: 'running', seenAt: 0 })).toBe('running')
    expect(laneOf({ ...base, status: 'starting' })).toBe('running')
  })
  // IST-115-4: in the deploy branches is deployed; work anywhere else is undeployed.
  it('work not in the deploy branches is undeployed, in them is deployed', () => {
    expect(laneOf({ ...base, stage: stage('working', true) })).toBe('undeployed')
    expect(laneOf({ ...base, stage: stage('working') })).toBe('undeployed')
    expect(laneOf({ ...base, stage: stage('releaseReady') })).toBe('undeployed')
    expect(laneOf({ ...base, stage: stage('released', true) })).toBe('deployed')
  })
  it('no work git knows of waits', () => {
    expect(laneOf({ ...base, stage: stage('none') })).toBe('idle')
    expect(laneOf({ ...base, stage: null })).toBe('idle')
  })
  it('by issue status: done is deployed, anything else undeployed, unknown waits', () => {
    const byStatus = { ...base, deployBy: 'status' as const, stage: stage('released') }
    expect(laneOf({ ...byStatus, statusCategory: 'done' })).toBe('deployed')
    expect(laneOf({ ...byStatus, statusCategory: 'doing' })).toBe('undeployed')
    expect(laneOf({ ...byStatus, statusCategory: 'todo' })).toBe('undeployed')
    expect(laneOf({ ...byStatus, statusCategory: '' })).toBe('idle')
    // The lanes above it still win.
    expect(laneOf({ ...byStatus, statusCategory: 'done', seenAt: 0 })).toBe('check')
  })
  it('a session without an issue never reaches the git lanes', () => {
    expect(laneOf({ ...base, hasIssue: false, stage: stage('released') })).toBe('idle')
    expect(laneOf({ ...base, hasIssue: false, seenAt: 0 })).toBe('check')
  })
  it('places a mixed board, every card in exactly one lane', () => {
    const cards: LaneInput[] = [
      { ...base, status: 'running', needsAnswer: true },
      { ...base, seenAt: 0 },
      { ...base, status: 'running' },
      { ...base, stage: stage('working', true) },
      { ...base, stage: stage('released') },
      { ...base },
      { ...base, status: 'failed', seenAt: 0 },
      { ...base, status: 'exited', stage: stage('released') },
      { ...base, hasIssue: false },
      { ...base, status: 'starting', stage: stage('released') },
      { ...base, status: 'idle', needsAnswer: true, stage: stage('released') },
    ]
    expect(cards.map(laneOf)).toEqual([
      'answer', 'check', 'running', 'undeployed', 'deployed', 'idle',
      'check', 'deployed', 'idle', 'running', 'answer',
    ])
  })
})

describe('needsUser', () => {
  it('counts answer and check only', () => {
    expect(['answer', 'check', 'running', 'undeployed', 'deployed', 'idle'].filter((l) => needsUser(l as never)))
      .toEqual(['answer', 'check'])
  })
})

describe('stageMismatch', () => {
  it('released but the issue is not done', () => {
    expect(stageMismatch('released', 'doing')).toBe('releasedNotDone')
  })
  it('done but not released', () => {
    expect(stageMismatch('working', 'done')).toBe('doneNotReleased')
  })
  it('agreeing or unknown says nothing', () => {
    expect(stageMismatch('released', 'done')).toBe('')
    expect(stageMismatch('none', 'done')).toBe('')
    expect(stageMismatch('', 'done')).toBe('')
    expect(stageMismatch('working', 'other')).toBe('')
  })
})
