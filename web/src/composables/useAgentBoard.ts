// Lane of each agent session (IST-115-1), shared by 에이전트 관리's board and the sidebar badge so
// the two can never count differently.

import { computed } from 'vue'
import { useAgentSessionStore, type AgentSession } from '@/stores/agentSessionStore'
import { PALETTE_SESSION_CODE } from '@/stores/agentAskStore'
import { PLUGIN_SESSION_CODE } from '@/plugins-host/agentBrief'
import { useIssueOrgScope } from '@/composables/useIssueOrgScope'
import { useIssueProgress } from '@/composables/useIssueProgress'
import { seenAtOf } from '@/utils/agentSeen'
import { laneOf, needsUser, type Lane } from '@/utils/agentBoard'
import { deployRuleFor } from '@/utils/deployRule'
import { getStatusCategory } from '@/utils/issue'

export function useAgentBoard() {
  const sessionStore = useAgentSessionStore()
  const { orgless, rowInActiveOrg } = useIssueOrgScope()
  const progress = useIssueProgress()

  /** Quick chat and plugin builds carry no issue, so git has nothing to say about them. */
  function hasIssue(code: string): boolean {
    return !!code && code !== PALETTE_SESSION_CODE && code !== PLUGIN_SESSION_CODE && !orgless(code)
  }

  /** '' until the status has been fetched — `getStatusCategory('')` would guess one. */
  function statusCategoryOf(code: string): string {
    const status = progress.statusOf(code)
    return status ? getStatusCategory(status) : ''
  }

  function laneFor(s: AgentSession): Lane {
    const alive = s.status !== 'exited' && s.status !== 'failed'
    const issue = hasIssue(s.issueCode)
    return laneOf({
      status: s.status,
      needsAnswer: alive && sessionStore.permissionsOf(s.id).length > 0,
      lastActivityAt: s.lastActivityAt || s.createdAt,
      seenAt: seenAtOf(s.id),
      open: sessionStore.isOpen(s.id),
      hasIssue: issue,
      stage: issue ? progress.stageEntry(s.issueCode) : null,
      deployBy: issue ? deployRuleFor(s.issueCode).by : 'git',
      statusCategory: issue ? statusCategoryOf(s.issueCode) : '',
    })
  }

  /** 응답 필요 + 확인 필요 in the active org — same rows the sidebar activity list shows. */
  const attentionCount = computed(
    () =>
      sessionStore.list
        .filter((s) => s.issueCode === PALETTE_SESSION_CODE || rowInActiveOrg(s))
        .filter((s) => needsUser(laneFor(s))).length,
  )

  return { hasIssue, laneFor, attentionCount }
}
