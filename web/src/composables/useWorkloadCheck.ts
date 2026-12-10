// IST-65: daily workload cap check before an issue is saved with new assignees, dates, work time or
// priority. Asks the server for a plan; when the change would overfill someone's day, shows which
// issues get pushed and applies those moves only after the user confirms.
//
//   const { checkWorkload } = useWorkloadCheck()
//   const res = await checkWorkload(draft)          // false = cancelled, null = nothing to do
//   if (res === false) return
//   if (res?.dates) Object.assign(updates, res.dates) // the draft itself had to move
//   const saved = await save(updates)
//   await res?.apply({ issueId: saved.id, code: saved.code, title: saved.title })
//
// The other issues are pushed only after the draft is saved, so their history can name it as the
// cause. A failed lookup never blocks the save.
import { useI18n } from 'vue-i18n'
import { post } from '@/api/client'
import { useIssueStore } from '@/stores/issueStore'
import { useDialog } from '@/stores/dialogStore'
import { toYmd } from '@/utils/workCalendar'
import type { Issue } from '@/types/issue'

interface WorkloadMove {
  issueId: string | null
  isTarget: boolean
  projectId: string
  code: string | null
  title: string | null
  from: { startDate: string; endDate: string }
  to: { startDate: string; endDate: string }
}
interface WorkloadPlan {
  quotaMinutes: number
  users: { userId: string; name: string; overloadedDays: { date: string; capacity: number; load: number }[]; unresolved: string[] }[]
  moves: WorkloadMove[]
}

export type WorkloadDraft = Partial<Issue> & { projectId: string }
export interface WorkloadCause { issueId: string; code?: string | null; title?: string | null }
export interface WorkloadOutcome {
  // New dates for the draft itself, when it had to move; null when only other issues move.
  dates: { startDate: string; endDate: string } | null
  // Pushes the other issues; call after the draft is saved.
  apply: (cause: WorkloadCause) => Promise<void>
}

export function useWorkloadCheck() {
  const { t } = useI18n()
  const issueStore = useIssueStore()
  const dialog = useDialog()

  const checkWorkload = async (draft: WorkloadDraft, userIds?: string[]): Promise<WorkloadOutcome | null | false> => {
    const assignees = draft.assigneeIds?.length ? draft.assigneeIds : (draft.assigneeId ? [draft.assigneeId] : [])
    if (!assignees.length || !(draft.startDate || draft.endDate)) return null
    let plan: WorkloadPlan
    try {
      plan = await post<WorkloadPlan>('/manage/workload/plan', { issue: { ...draft, assigneeIds: assignees }, userIds, today: toYmd(new Date()) })
    } catch {
      return null
    }
    const overloaded = plan.users.filter((u) => u.overloadedDays.length)
    if (!plan.moves.length && !overloaded.length) return null

    const hours = (m: number) => `${Math.round((m / 60) * 10) / 10}h`
    const range = (r: { startDate: string; endDate: string }) => (r.startDate === r.endDate ? r.startDate : `${r.startDate} ~ ${r.endDate}`)
    const lines = [t('views.issueDetailModal.workloadCap.message', { quota: hours(plan.quotaMinutes) }), '']
    for (const m of plan.moves) {
      const label = m.isTarget ? t('views.issueDetailModal.workloadCap.thisIssue') : `${m.code || ''}  ${m.title || ''}`.trim()
      lines.push(`  ${label}`, `      ${range(m.from)}  →  ${range(m.to)}`)
    }
    for (const u of overloaded) {
      const days = u.overloadedDays.map((d) => `${d.date} (${hours(d.load)}/${hours(d.capacity)})`).join(', ')
      lines.push('', t('views.issueDetailModal.workloadCap.stillOver', { name: u.name, days }))
    }
    const ok = await dialog.confirm({
      title: t('views.issueDetailModal.workloadCap.title'),
      message: lines.join('\n'),
      confirmLabel: plan.moves.length ? t('views.issueDetailModal.workloadCap.confirm') : t('views.issueDetailModal.workloadCap.confirmOver'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return false

    const others = plan.moves.filter((m) => !m.isTarget && m.issueId)
    const self = plan.moves.find((m) => m.isTarget)
    return {
      dates: self ? { ...self.to } : null,
      apply: async (cause: WorkloadCause) => {
        if (!others.length) return
        try {
          await post('/manage/workload/apply', { moves: others.map((m) => ({ issueId: m.issueId, projectId: m.projectId, to: m.to })), cause })
          issueStore.bumpIssueMutation()
        } catch (err: any) {
          await dialog.alert({ message: err?.message || t('views.issueDetailModal.workloadCap.applyFailed') })
        }
      },
    }
  }

  return { checkWorkload }
}
