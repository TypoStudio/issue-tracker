// One-line descriptions of pending agent proposals.
//
// The approval box used to list tool names, so eleven `create_issue_with_setup` rows all read the
// same and there was nothing to decide on — the user was asked to approve a batch they could not
// see. What matters before the click is the subject: which issue, which title, which value. Each
// row names it, and the tool name moves to a hover title where it belongs.
import { useIssueStore } from '@/stores/issueStore'
import type { AgentProposal } from '@/stores/agentAskStore'

export interface ProposalSummary {
  /** Issue the change lands on — the code it would get, for a creation. */
  code: string | null
  /** What the change does, in words. */
  text: string
  /** Qualifiers worth seeing before approving (action, project, priority, …). */
  meta: string[]
}

type Translate = (key: string, params?: Record<string, unknown>) => string

const PRIORITIES = new Set(['urgent', 'critical', 'high', 'medium', 'low'])
const STATUSES = new Set(['triage', 'backlog', 'planned', 'in_progress', 'review', 'done', 'blocked'])
const TYPES = new Set(['bug', 'feature', 'task', 'improvement', 'research', 'subtask'])
const USER_FIELDS = new Set(['assigneeId', 'reporterId', 'assigneeIds', 'watcherIds'])

function clip(s: string, max: number): string {
  const one = String(s).replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max)}…` : one
}

function userName(id: string, t: Translate): string {
  const store = useIssueStore()
  if (id === '@me') return store.currentAssignee?.name || t('agentAsk.propose.me')
  return store.getAssigneeById(id)?.name || id
}

function valueText(field: string, v: unknown, t: Translate): string {
  if (v === null || v === undefined || v === '') return t('agentAsk.propose.empty')
  if (Array.isArray(v)) {
    if (!v.length) return t('agentAsk.propose.empty')
    return v.map(x => (USER_FIELDS.has(field) ? userName(String(x), t) : String(x))).join(', ')
  }
  const s = String(v)
  if (field === 'priority' && PRIORITIES.has(s)) return t(`priority.${s}`)
  if (field === 'status' && STATUSES.has(s)) return t(`status.${s}`)
  if (field === 'type' && TYPES.has(s)) return t(`type.${s}`)
  if (USER_FIELDS.has(field)) return userName(s, t)
  if (field === 'releaseId') {
    const rel = useIssueStore().releases.find(r => r.id === s)
    return rel ? rel.title || rel.code : s
  }
  return clip(s, 60)
}

function fieldLabel(field: string, t: Translate): string {
  const key = `agentAsk.propose.field.${field}`
  const label = t(key)
  return label === key ? field : label
}

/** The company a CRM proposal hangs off, and whether it is still being created by this approval. */
function accountMeta(
  input: Record<string, any>,
  preview: Record<string, any>,
  t: Translate,
): string[] {
  const name = preview?.account?.name || input.accountName || input.accountId || ''
  if (!name) return []
  const key = preview?.account?.pending ? 'agentAsk.propose.pendingAccount' : 'agentAsk.propose.forAccount'
  return [t(key, { name })]
}

/** The chat files a creation will carry onto the issue (IST-17). */
function attachmentMeta(preview: Record<string, any>, t: Translate): string[] {
  const names: string[] = Array.isArray(preview?.attachmentNames)
    ? preview.attachmentNames
    : Array.isArray(preview?.attachments) ? preview.attachments : []
  return names.length ? [t('agentAsk.propose.attachments', { names: clip(names.join(', '), 80) })] : []
}

function priorityMeta(p: unknown, t: Translate): string[] {
  const s = String(p || '')
  return PRIORITIES.has(s) ? [t(`priority.${s}`)] : []
}

export function describeProposal(pr: AgentProposal, t: Translate): ProposalSummary {
  const input: Record<string, any> = pr?.input || {}
  const preview: Record<string, any> = pr?.preview || {}
  const action = t(`agentAsk.propose.tool.${pr?.tool}`)
  const actionLabel = action === `agentAsk.propose.tool.${pr?.tool}` ? pr?.tool || '' : action

  switch (pr?.tool) {
    case 'create_issue_with_setup': {
      const links = Array.isArray(input.links) ? input.links.length : 0
      return {
        code: preview.wouldCreateCode || null,
        // A relay proposal carries only the preview, which echoes the title.
        text: clip(input.title || preview.title || '', 80),
        meta: [
          actionLabel,
          ...(input.projectPrefix ? [String(input.projectPrefix)] : []),
          ...priorityMeta(input.priority, t),
          ...(input.parentCode ? [t('agentAsk.propose.subOf', { code: input.parentCode })] : []),
          ...(links ? [t('agentAsk.propose.linkCount', { n: links })] : []),
          ...attachmentMeta(preview, t),
        ],
      }
    }
    case 'update_issue_fields': {
      const patch: Record<string, unknown> = input.patch || {}
      const parts = Object.keys(patch).map(k => `${fieldLabel(k, t)} → ${valueText(k, patch[k], t)}`)
      return { code: input.issueCode || null, text: clip(parts.join(', '), 100), meta: [actionLabel] }
    }
    case 'add_comment':
      return {
        code: input.issueCode || null,
        text: clip(input.content || '', 80),
        meta: [actionLabel],
      }
    case 'link_issues':
      return {
        code: input.issueCode || null,
        text: t('agentAsk.propose.linkText', {
          relation: t(`activity.relation.${input.relation}`),
          target: input.targetCode || '',
        }),
        meta: [actionLabel],
      }
    case 'propose_breakdown': {
      const children: any[] = Array.isArray(input.children) ? input.children : []
      return {
        code: input.parentCode || null,
        text: clip(children.map(c => c?.title).filter(Boolean).join(', '), 100),
        meta: [actionLabel, t('agentAsk.propose.childCount', { n: children.length })],
      }
    }
    case 'start_issue_work':
      // The subject is the issue, and the two qualifiers worth seeing are the ones the user does
      // not usually set: a named model or permission mode means they asked for it by name.
      return {
        code: input.issueCode || null,
        text: clip(preview.title || input.instruction || '', 80),
        meta: [
          actionLabel,
          ...(preview.pending ? [t('agentAsk.propose.willCreate')] : []),
          ...(input.model ? [String(input.model)] : []),
          ...(input.permissionMode ? [t(`agent.permission.${input.permissionMode}`)] : []),
        ],
      }
    case 'start_issues_work': {
      // The count and the codes are what is being approved — one row stands for every session.
      const codes: string[] = Array.isArray(input.issueCodes) ? input.issueCodes.map(String) : []
      return {
        code: null,
        text: clip(codes.join(', '), 100),
        meta: [
          actionLabel,
          t('agentAsk.propose.issueCountN', { n: codes.length }),
          ...(input.model ? [String(input.model)] : []),
          ...(input.permissionMode ? [t(`agent.permission.${input.permissionMode}`)] : []),
        ],
      }
    }
    case 'attach_run_result':
      return {
        code: input.issueCode || null,
        text: clip(input.summary || input.command || String(input.kind || ''), 80),
        meta: [actionLabel],
      }
    case 'create_account':
      return { code: null, text: clip(input.name || '', 80), meta: [actionLabel] }
    case 'create_contact':
      // The company may still be a proposal above this row, so it is named rather than linked —
      // and `pending` is what tells the user the two rows belong to one sequence.
      return {
        code: null,
        text: clip(input.name || '', 80),
        meta: [
          actionLabel,
          ...accountMeta(input, preview, t),
        ],
      }
    case 'create_ticket':
      return {
        code: preview.wouldCreateCode || null,
        text: clip(input.title || '', 80),
        meta: [
          actionLabel,
          ...(input.projectPrefix ? [String(input.projectPrefix)] : []),
          ...accountMeta(input, preview, t),
          ...(input.contactName || input.contactId
            ? [t('agentAsk.propose.contactOf', { name: input.contactName || input.contactId })]
            : []),
          ...priorityMeta(input.priority, t),
          ...attachmentMeta(preview, t),
        ],
      }
    default:
      // An unknown write tool still has to say something: the tool name is all there is.
      return { code: input.issueCode || null, text: actionLabel, meta: [] }
  }
}

/** The one thing a tool row is about, for the live step list — a title or a code when there is one. */
export function stepSubject(input: Record<string, any> | null | undefined, max = 40): string {
  const v = input?.title || input?.issueCode || input?.parentCode || input?.code
    || input?.keyword || input?.projectPrefix
    // A runner's own tools (IST-7): `Bash` is every command, `Read` every file — the argument is
    // the only part of the row that differs. `subject` is what an app older than RLY-5-66 sent.
    || input?.command || input?.file_path || input?.path || input?.pattern || input?.query
    || input?.url || input?.description || input?.subject || ''
  return v ? clip(String(v), max) : ''
}
