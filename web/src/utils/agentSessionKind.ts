// Which surface an agent conversation belongs to: 빠른 검색 (the command palette) or the work dialog.
//
// A conversation with no issue used to be read as 빠른 검색 wherever it was listed. That stopped being
// true when triggers began to run jobs with no issue (an operations check keeps a check record, not
// an issue): such a run was listed as a 빠른 검색 and opened in the palette, which had nothing to show
// for it. What tells the two apart is what the conversation was started about (`contextKind`).

import { TRACKER_QUICK_KIND } from '@/agent/relay/trackerProtocol'
import { PLUGIN_SESSION_CODE } from '@/plugins-host/agentBrief'

/** `agentAskStore`'s `PALETTE_SESSION_CODE`, repeated so this does not pull the store in (the test holds the two equal). */
export const PALETTE_CODE = 'AGENT'

export interface SessionKindInput {
  issueCode: string
  contextKind?: string
}

/**
 * The palette's own conversation, on either road: `AGENT` locally, and over the relay a conversation
 * started as `quick`. A plugin build conversation is drawn by the palette as well (IST-60).
 *
 * A conversation with no issue and no `quick` mark is not one: it is a trigger's job with no issue,
 * or a plain conversation, and the work dialog shows it.
 */
export function isPaletteSession(s: SessionKindInput): boolean {
  if (s.issueCode === PALETTE_CODE || s.issueCode === PLUGIN_SESSION_CODE) return true
  if (s.issueCode.trim()) return false
  return s.contextKind === TRACKER_QUICK_KIND
}

/** A conversation about no issue that is not the palette's: a trigger's job with no issue, mostly. */
export function isIssuelessWork(s: SessionKindInput): boolean {
  return !s.issueCode.trim() && !isPaletteSession(s)
}
