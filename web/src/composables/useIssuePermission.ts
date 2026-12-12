// Who may edit or delete an issue (IST-72, IST-95). Mirrors api/src/services/issueVisibility.js
// canEdit/canDelete — the server enforces it; this only hides controls that would come back 403.
//
//   org manager (master / platform admin / org owner·admin) → edit + delete every issue
//   any member of the project's team                        → edit every issue in that project
//   leader of the project's team                            → also delete every issue in that project
//   assignee (main or secondary) or reporter               → edit + delete that issue
// In a confidential project the assignee/reporter must also be on the project's team — except that
// the reporter may still edit (not delete) their own report.
// Comments, sub-issues and watching yourself stay open to everyone who can see the issue.

import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useIssueStore } from '@/stores/issueStore'

type IssueLike = {
  projectId?: string
  reporterId?: string | null
  assigneeId?: string | null
  assigneeIds?: string[] | null
}

export function useIssuePermission() {
  const authStore = useAuthStore()
  const orgStore = useOrgStore()
  const issueStore = useIssueStore()

  function canModify(issue: IssueLike | null | undefined, action: 'edit' | 'delete'): boolean {
    if (!issue) return false
    if (authStore.isMaster || authStore.isPlatformAdmin || orgStore.isOrgAdmin) return true
    const uid = authStore.currentUser?.userId
    if (!uid) return false
    const project = issueStore.projects.find((p) => p.id === issue.projectId)
    // Before the project list loads there is nothing to judge by; let the server decide.
    if (!project) return true
    const myTeamId = orgStore.activeMembership?.teamId
      || issueStore.assignees.find((a) => a.id === uid)?.teamId
      || ''
    const onProjectTeam = !!project.teamId && myTeamId === project.teamId
    if (onProjectTeam && (action === 'edit' || authStore.isLeader)) return true
    const related = issue.reporterId === uid
      || issue.assigneeId === uid
      || (Array.isArray(issue.assigneeIds) && issue.assigneeIds.includes(uid))
    if (!related) return false
    if (!project.confidential) return true
    return onProjectTeam || (action === 'edit' && issue.reporterId === uid)
  }

  const canEditIssue = (issue: IssueLike | null | undefined) => canModify(issue, 'edit')
  const canDeleteIssue = (issue: IssueLike | null | undefined) => canModify(issue, 'delete')

  return { canEditIssue, canDeleteIssue }
}
