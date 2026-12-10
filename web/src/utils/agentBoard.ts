// Agent orchestration board (IST-115-1): which lane a session card belongs in.
//
// Pure on purpose — the lane rules are the contract of the board (design
// `docs/design-agent-orchestration.md`), so they live outside the view where a test can pin them.
// A card goes into the FIRST lane whose rule matches, top to bottom, so it is never in two.

import type { DevStage, IssueStage, SessionStatus } from '@/agent/transport/AgentTransport'
import type { DeployBy } from './deployRule'

export const LANES = ['answer', 'check', 'running', 'undeployed', 'deployed', 'idle'] as const
export type Lane = (typeof LANES)[number]

export interface LaneInput {
  status: SessionStatus
  /** An open permission request the session is blocked on. */
  needsAnswer: boolean
  /** Epoch ms of the last prompt or event. */
  lastActivityAt: number
  /** Epoch ms this user last looked at the conversation, 0 when never. */
  seenAt: number
  /** The conversation window is open right now — whatever it says has been seen. */
  open?: boolean
  /** Quick chat / plugin builds have no issue, so they have no branch to place. */
  hasIssue: boolean
  /** Branch stage from `tracker.git.stages`; absent until scanned or when unmapped. */
  stage?: IssueStage | null
  /** What decides deployed (IST-115-4, utils/deployRule): git branches, or the issue status. */
  deployBy?: DeployBy
  /** `getStatusCategory(status)` of the issue, '' until known. Read only when `deployBy` is status. */
  statusCategory?: string
}

/**
 * Work exists — a branch or commits carry the code — but the deploy branches do not (IST-115-4:
 * "not in the deploy branch is undeployed"). A code git knows nothing about has nothing to deploy.
 */
export function isUndeployed(stage: IssueStage | null | undefined): boolean {
  return !!stage && stage.stage !== 'released' && stage.stage !== 'none'
}

export function laneOf(s: LaneInput): Lane {
  const alive = s.status !== 'exited' && s.status !== 'failed'
  if (alive && s.needsAnswer) return 'answer'
  const turnOver = s.status === 'idle' || s.status === 'exited' || s.status === 'failed'
  if (turnOver && !s.open && s.lastActivityAt > s.seenAt) return 'check'
  if (s.status === 'running' || s.status === 'starting') return 'running'
  if (!s.hasIssue) return 'idle'
  if (s.deployBy === 'status') {
    // Until the status is known the session waits rather than guessing a lane.
    if (!s.statusCategory) return 'idle'
    return s.statusCategory === 'done' ? 'deployed' : 'undeployed'
  }
  if (s.stage?.stage === 'released') return 'deployed'
  if (isUndeployed(s.stage)) return 'undeployed'
  return 'idle'
}

/** Lanes the sidebar badge counts — the ones waiting on this user. */
export function needsUser(lane: Lane): boolean {
  return lane === 'answer' || lane === 'check'
}

export type StageMismatch = '' | 'releasedNotDone' | 'doneNotReleased'

/**
 * Where git and the issue status disagree. Git is the source of truth for the lane; the issue
 * status is only shown beside it, so a disagreement is surfaced rather than resolved.
 *
 * `statusCategory` is `getStatusCategory(status)` — todo | doing | done | other — so custom
 * statuses are judged by their category, not by their key.
 */
export function stageMismatch(stage: DevStage | '' | undefined, statusCategory: string): StageMismatch {
  if (!stage || !statusCategory || statusCategory === 'other') return ''
  if (stage === 'released' && statusCategory !== 'done') return 'releasedNotDone'
  // `none` means no branch and no commit were found — nothing to disagree with.
  if (statusCategory === 'done' && stage !== 'released' && stage !== 'none') return 'doneNotReleased'
  return ''
}
