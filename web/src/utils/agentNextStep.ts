// What to tell a session next, by its lane (IST-115-2, design `docs/design-agent-orchestration.md`
// §2단계). The app never merges, commits or pushes on its own (`gitwrite.rs`), so a next step is an
// instruction sent to the session that did the work — its CLI follows the repository's own rules.

import type { Lane } from './agentBoard'

export const NEXT_STEPS = ['mergeDevelop', 'release', 'cleanup'] as const
export type NextStep = (typeof NEXT_STEPS)[number]

const BY_LANE: Partial<Record<Lane, NextStep>> = {
  check: 'mergeDevelop',
  undeployed: 'release',
  deployed: 'cleanup',
}

/** Only issue work has a branch to merge or clean up; a quick chat in 확인 필요 has no next step. */
export function nextStepOf(lane: Lane, hasIssue: boolean): NextStep | '' {
  return (hasIssue && BY_LANE[lane]) || ''
}

/**
 * Release goes out to users and needs a person's explicit request (CLAUDE.md), so it is sent one
 * session at a time after a confirm and never as part of a batch.
 */
export function inBulk(step: NextStep): boolean {
  return step !== 'release'
}

/** `{code}` in a template is the session's issue code. */
export function fillTemplate(text: string, code: string): string {
  return text.split('{code}').join(code)
}

// Edited instruction text, per browser. The app's template store only knows the `execute` brief,
// and growing it would be a protocol change this step does not make. An empty entry means the
// built-in text.
const KEY = 'agent-next-step-templates'

export function readNextStepTemplates(): Partial<Record<NextStep, string>> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    if (!raw || typeof raw !== 'object') return {}
    const out: Partial<Record<NextStep, string>> = {}
    for (const s of NEXT_STEPS) if (typeof raw[s] === 'string' && raw[s].trim()) out[s] = raw[s]
    return out
  } catch {
    return {}
  }
}

export function writeNextStepTemplates(map: Partial<Record<NextStep, string>>): void {
  const out: Partial<Record<NextStep, string>> = {}
  for (const s of NEXT_STEPS) if (map[s]?.trim()) out[s] = map[s]
  localStorage.setItem(KEY, JSON.stringify(out))
}
