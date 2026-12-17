export type IssueStatus = 'backlog' | 'planned' | 'in_progress' | 'review' | 'done' | 'blocked'
export type IssuePriority = 'urgent' | 'critical' | 'high' | 'medium' | 'low'
export type IssueType = 'bug' | 'feature' | 'task' | 'improvement' | 'research' | 'subtask' | 'question'

export interface Team {
  id: string
  name: string
  color?: string
  orgId?: string
}

export type UserRole = 'master' | 'leader' | 'user'

export type ActorType = 'human' | 'agent' | 'device'

export interface Assignee {
  id: string
  name: string
  email?: string
  role: string
  color: string
  teamId: string
  userRole: UserRole
  platformRole?: 'platform_admin' | 'platform_user'
  projectIds: string[]
  /** Every project in the active org, including ones created later. Supersedes projectIds. */
  allProjects?: boolean
  active: boolean
  /** Archived (withdrawn) member — excluded from active lists and assignee pickers, but kept in the
   *  directory so names still resolve and search still works. */
  withdrawn?: boolean
  /** real user (human) / agent / OAuth Device Authorization temp record (device) */
  actorType: ActorType
  /** Only when actorType='agent'. Which vendor/model the bot is, and who owns it. */
  agentMeta?: { vendor?: string | null; model?: string | null; ownerUserId?: string | null } | null
  photoKey?: string | null
  photoUrl?: string | null
  createdAt?: string | null
  lastSeenAt?: string | null
  lastSeenEventType?: string | null
  /** Work schedule (IST-65): weekly work days (0=Sun … 6=Sat) and per-date leave/extra days. */
  workWeekdays?: number[]
  workDayOverrides?: Record<string, 'off' | 'half' | 'quarter' | 'work'>
}

export interface Project {
  id: string
  name: string
  prefix: string
  color: string
  teamId: string
  webhookUrl: string
  /** Upload file size limit (MB). 0 or unset uses the global default (3MB) */
  maxFileSizeMb?: number
  /** Whether it's publicly readable by anonymous (signed-out) visitors. When true, anyone can view
   *  it at /public/<prefix> */
  isPublicReadable?: boolean
  /** Confidential project. When true, only the author, the team leader and admins can view its
   *  issues (enforced server-side) */
  confidential?: boolean
  /** Owning org IDs (many-to-many). Absent or empty means legacy global — visible to every org */
  orgIds?: string[]
  /** Audit: creator userId / display name, and creation time */
  createdBy?: string | null
  createdByName?: string | null
  createdAt?: string | null
  /** Project template. 'crm' switches to support-ticket mode (CRM columns, status set, intake form) */
  template?: 'default' | 'crm'
}

export interface ReleaseHistoryEntry {
  id: string
  type: 'created' | 'updated' | 'completed' | 'issue_linked' | 'issue_unlinked'
  timestamp: string
  user?: string
  diffs?: { field: 'code' | 'title' | 'scheduledDate' | 'status'; before: string; after: string }[]
  issueId?: string
  issueCode?: string
  issueTitle?: string
}

export interface Release {
  id: string
  code: string
  title: string
  projectId: string
  scheduledDate: string
  /** planned → in_progress → released. `in_progress` moves only the release; completing it is
   *  what marks the linked issues done. Records written before in_progress existed are still
   *  either planned or released, so no migration was needed. */
  status: 'planned' | 'in_progress' | 'released'
  /** Whether it's public to anonymous (signed-out) visitors. When true it shows in the release
   *  management of a public project for anonymous viewers too */
  isPublic?: boolean
  createdAt: string
  history?: ReleaseHistoryEntry[]
}

/** CRM ticket extension fields (issue.crm). Keys must match the backend whitelist. */
export interface IssueCrm {
  receivedAt?: string
  channel?: string
  serviceType?: string
  category?: { major?: string; mid?: string; request?: string }
  receptionType?: string
  cause?: string
  resolutionMethod?: string
  resolutionNote?: string
  handlerName?: string
  misjudgedFault?: boolean
  /** The contact's phone used to file this ticket (one of Contact.phones) */
  contactPhone?: string
}

/** Server-recorded SLA facts (issue.sla). Written from status transitions only — sending it is a
 *  no-op, the API strips it. Absent on tickets created before the feature existed. */
export interface IssueSla {
  /** When the status first left the intake (todo) category. */
  firstRespondedAt?: string | null
  /** Set while the ticket sits in a status flagged pausesSla; null once it leaves. */
  holdSince?: string | null
  /** Minutes already banked from closed hold spans. */
  holdMinutes?: number
  /** How many times the ticket came back out of a done status. */
  reopenCount?: number
}

/** CRM company (Account). */
export interface Account {
  id: string
  orgId?: string
  name: string
  memo?: string
  serviceTypes?: string[]
  createdBy?: string | null
  createdAt?: string
  updatedAt?: string
  contacts?: Contact[]
  /** true when contacts[] carries masked personal data — the default for list responses. */
  contactsMasked?: boolean
}

/** CRM contact person (Contact). */
export interface Contact {
  id: string
  accountId: string
  orgId?: string
  name: string
  /** Primary phone (= phones[0]). Kept around for legacy data compatibility. */
  phone?: string
  /** Phone list (multiple numbers) */
  phones?: string[]
  email?: string
  memo?: string
  /** true when name/phone/phones/email are masked rather than the originals. */
  masked?: boolean
  createdAt?: string
  updatedAt?: string
}

/**
 * One hit of the contact reverse lookup (phone number / name / e-mail). It is a list response, so
 * `contact` is always masked — the real values come from a single-record fetch of the picked person.
 */
export interface ContactLookupHit {
  contact: Contact
  account: { id: string; name: string }
}

/** Taxonomy node (up to 3 levels deep). */
export interface TaxonomyNode {
  key: string
  label: { ko?: string; en?: string; ja?: string } | string
  color?: string
  isFault?: boolean
  isTransfer?: boolean
  /** SLA targets in minutes, on the reception_type taxonomy only. Unset means no target. */
  slaFirstResponseMin?: number
  slaResolveMin?: number
  children?: TaxonomyNode[]
}

/** Taxonomy. */
export interface Taxonomy {
  key: string
  label: { ko?: string; en?: string; ja?: string } | string
  levels?: number
  items: TaxonomyNode[]
  updatedAt?: string
}

/** CRM KPI aggregate response (stats/crm). */
export interface CrmStats {
  month: string
  projectId: string
  totals: { received: number; resolved: number; unresolved: number }
  fault: { count: number; rate: number; misjudgedCount: number; misjudgedRate: number }
  /** Average handling time of resolved tickets, in minutes, with hold time removed. */
  avgResolutionMinutes: number
  /** Intake → first response, in minutes. Only tickets that carry the record are counted. */
  avgFirstResponseMinutes: number
  /** Compliance against the reception type's targets. Counted only where a target and the facts exist. */
  sla: {
    firstResponse: { met: number; breached: number; rate: number }
    resolve: { met: number; breached: number; rate: number }
  }
  /** Tickets reopened at least once, and their share of everything received. */
  reopen: { count: number; rate: number }
  firstCallResolution: { count: number; rate: number }
  transferredCount: number
  byChannel: Record<string, number>
  byServiceType: Record<string, number>
  byMajorCategory: Record<string, number>
  byAccount: { accountId: string; name: string; count: number }[]
}

/** Per-assignee open workload (stats/workload). Top-level issues only. */
export interface WorkloadIssue {
  id: string
  code: string
  title: string
  projectId: string
  status: string
  priority: string
  startDate: string | null
  endDate: string | null
}

export interface UserWorkload {
  userId: string
  name: string | null
  open: number
  inProgress: number
  overdue: number
  dueSoon: number
  byPriority: Record<IssuePriority, number>
  /** Open issues overlapping the requested from/to window; null when no window was given. */
  overlapping: number | null
  /** The overlapping issues themselves, sorted by startDate (missing last); null when no window was given. */
  overlappingItems: WorkloadIssue[] | null
  /** Sorted by endDate ascending, issues without one last. */
  inProgressItems: WorkloadIssue[]
}

export interface WorkloadResult {
  team: { id: string; name: string } | null
  users: UserWorkload[]
}

export interface Issue {
  id: string
  code: string
  title: string
  description: string
  /** Resolution note — progress/completion detail kept apart from the body so its slot in the
   *  detail view stays fixed (comments scroll away, the body has no stable format for it). */
  resolutionNote?: string
  /** Resolution (해결상태) key — how the issue ended, a separate axis from status. Required when
   *  the status moves to a done category; cleared automatically when reopened. */
  resolution?: string | null
  startDate: string
  endDate: string
  assigneeId: string
  assigneeIds?: string[]
  watcherIds?: string[]
  reporterId: string
  type: IssueType
  priority: IssuePriority
  status: IssueStatus
  progress: number
  estimatePoints: number
  /** Work time in minutes (IST-64). 1d = 8h = 480. Absent on issues saved before the field existed. */
  workMinutes?: number | null
  /** IST-65 — set by the server when the daily quota pushed this issue; cleared when its dates are set by hand. */
  /** Per-plugin data (IST-60), keyed by plugin id. Written only through the plugin data route. */
  pluginData?: Record<string, Record<string, unknown> | null>
  scheduleDelay?: { days: number; totalDays: number; from: string; to: string; causeId?: string | null; causeCode?: string | null; causeTitle?: string | null; at?: string } | null
  tags: string[]
  projectId: string
  releaseId: string
  parentId: string
  activities: Activity[]
  comments: Comment[]
  attachments: Attachment[]
  editorImageKeys?: string[]
  createdAt: string
  updatedAt: string
  subIssueCount?: number
  commentCount?: number
  links?: IssueLink[]
  isBlocked?: boolean
  blockedByCount?: number
  blocksCount?: number
  /** CRM ticket extension */
  accountId?: string
  contactId?: string
  resolvedAt?: string | null
  crm?: IssueCrm
  /** CRM SLA facts, maintained by the server */
  sla?: IssueSla
  /** Set by an `.itk` import: where this issue came from, and the original reporter when unmatched */
  importedFrom?: IssueImportedFrom
}

export interface IssueImportedFrom {
  fingerprint: string
  sourceCode?: string
  sourceOrg?: string
  importedAt?: string
  reporter?: { name: string; email?: string } | null
}

export interface Attachment {
  id: string
  fileName: string
  fileSize: number
  contentType: string
  s3Key: string
  uploadedBy: string
  uploadedAt: string
}

export interface Comment {
  id: string
  userId: string
  userName: string
  content: string
  attachments?: Attachment[]
  createdAt: string
  updatedAt?: string
  /** Set by an `.itk` import: the author as named in the file */
  importedAuthor?: { name: string; email?: string } | null
  /** The name shown is a member's, but the text came from a file. */
  importedMarker?: boolean
}

export interface Activity {
  id: string
  type: 'created' | 'updated' | 'status_changed' | 'assigned' | 'release_linked' | 'issue_linked' | 'issue_unlinked' | 'commented' | 'parent_changed' | 'watcher_added' | 'watcher_removed' | 'sub_issue_added' | 'sub_issue_removed'
    | 'resolution_changed' | 'agent_session_started' | 'agent_session_restarted' | 'agent_session_ended'
    | 'agent_job_created' | 'agent_job_started' | 'agent_job_session' | 'agent_job_waiting' | 'agent_job_closed'
  description: string
  timestamp: string
  userId?: string
  user?: string
  params?: Record<string, any> | null
}

export type IssueLinkRelation = 'blocks' | 'blocked-by' | 'duplicates' | 'duplicated-by' | 'relates-to'

export interface IssueLinkExternalRef {
  url?: string | null
  note?: string | null
}

export interface IssueLink {
  id: string
  projectId: string
  issueId: string
  relation: IssueLinkRelation
  targetProjectId: string | null
  targetIssueId: string | null
  targetCode: string | null
  /** Target issue title/status denormalized by the server, so it renders even when the target isn't
   *  in the client cache */
  targetTitle?: string | null
  targetStatus?: IssueStatus | null
  /** Release the target issue ships in, denormalized alongside the title/status (IST-11) */
  targetReleaseId?: string | null
  /** Comment count of the target issue, denormalized alongside the title/status (IST-108) */
  targetCommentCount?: number
  externalRef: IssueLinkExternalRef | null
  resolvedAt: string | null
  createdAt: string
  createdBy: string | null
}

export interface Notification {
  id: string
  type: 'assigned' | 'commented' | 'mentioned' | 'doc_commented' | 'doc_mentioned' | string
  message: string
  issueId: string
  projectId: string
  issueCode: string
  /** doc notifications navigate by doc code (e.g. ORG-4) instead of issueCode; field name kept for stored records */
  docCode?: string
  senderId: string
  senderName: string
  read: boolean
  createdAt: string
}
