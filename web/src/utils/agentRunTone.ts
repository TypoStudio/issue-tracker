/**
 * Colour family of an agent run's state chip, shared by every list that shows one (IST-100):
 * 에이전트 관리, the 빠른 대화 history and the personal trigger queue. Takes any of the session, job
 * and trigger-job statuses, so the same word reads in the same colour wherever it appears.
 */
export type RunTone = 'answer' | 'running' | 'waiting' | 'failed' | 'ended' | 'plain'

export function runTone(status: string): RunTone {
  switch (status) {
    case 'waiting_permission':
      return 'answer'
    case 'starting':
    case 'running':
    case 'awaiting':
    case 'claimed':
      return 'running'
    case 'idle':
    case 'queued':
      return 'waiting'
    case 'failed':
      return 'failed'
    default:
      return 'ended'
  }
}
