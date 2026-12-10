// The tracker's own protocol messages (`tracker.*`, protocol/tracker/README.md) as the page types them.
//
// The web vendors this file byte-for-byte as `web/src/agent/relay/trackerProtocol.ts` (plan §5.3,
// principle 3). It depends on nothing: the common fields of a command (§3.0 of the base README) are
// the base client's business, so a command here is only its own fields, keyed by its `type`, and a
// result is the `command.completed.result` body the app answers with.
//
// Four places move together: `protocol/tracker/fixtures/` ↔ `app/src-tauri/src/tracker/protocol/`
// (Rust) ↔ this file ↔ `protocol/tracker/check-fixtures.mjs`, which also reads the two name lists
// below and fails when they and its own table disagree.
//
// Every command here rides the control conversation `"-"` but the quick chat's decisions, which
// belong to their quick conversation, and `tracker.conversation.share` and
// `tracker.attachment.put-remote`, which belong to the conversation they name. A page sends one only
// when the app's capability answer has its row in `features` and its name in `commands` (base README
// §3.6) — an app without it refuses the frame with the uniform 403.

// ── Names ────────────────────────────────────────────────────────────────────

export const TRACKER_COMMAND_TYPES = [
  // git (IST-122 L)
  'tracker.git.status',
  'tracker.git.diff',
  'tracker.git.stages',
  'tracker.git.changes',
  'tracker.git.file-diff',
  'tracker.git.commit-files',
  'tracker.git.log',
  'tracker.git.run-task',
  'tracker.git.create-branch',
  'tracker.git.propose-file-change',
  // templates (IST-122 L)
  'tracker.templates.get',
  'tracker.templates.put',
  'tracker.templates.list',
  // drafts (IST-122 D)
  'tracker.draft.take',
  // jobs and personal triggers (IST-122 J)
  'tracker.job.dispatch',
  'tracker.job.cancel',
  'tracker.job.list',
  'tracker.job.get',
  'tracker.job.log',
  'tracker.trigger.list',
  'tracker.trigger.poll-now',
  // quick chat (IST-122 J) — bound to the quick conversation
  'tracker.quick.approve',
  'tracker.quick.start-issue-work',
  // browsers outside the app windows (IST-122 R)
  'tracker.browser.register-agreement',
  // sharing and remote attachments (IST-122 R)
  'tracker.conversation.share',
  'tracker.attachment.put-remote',
] as const

export type TrackerCommandType = (typeof TRACKER_COMMAND_TYPES)[number]

export const TRACKER_EVENT_TYPES = [
  // quick chat (IST-122 J)
  'tracker.quick.proposal',
  'tracker.quick.navigate',
  'tracker.quick.tool-result',
  'tracker.quick.decided',
  // remote attachments (IST-122 R)
  'tracker.attachment.shared',
] as const

export type TrackerEventType = (typeof TRACKER_EVENT_TYPES)[number]

/** The `context.kind` of a quick conversation (`conversation.start{context:{kind:'quick'}}`), which the app runs itself. */
export const TRACKER_QUICK_KIND = 'quick'

/**
 * The capability rows (`features` keys) and which commands each one stands for. `tracker.gitGraph`
 * is `tracker.git.log` alone, as v1 kept `gitGraph` apart from `git`.
 */
export const TRACKER_FEATURE_ROWS = {
  'tracker.git': [
    'tracker.git.status',
    'tracker.git.diff',
    'tracker.git.stages',
    'tracker.git.changes',
    'tracker.git.file-diff',
    'tracker.git.commit-files',
    'tracker.git.run-task',
    'tracker.git.create-branch',
    'tracker.git.propose-file-change',
  ],
  'tracker.gitGraph': ['tracker.git.log'],
  'tracker.templates': ['tracker.templates.get', 'tracker.templates.put', 'tracker.templates.list'],
  'tracker.drafts': ['tracker.draft.take'],
  // The site widget in an external window: Tauri commands (`widget_open_agent`, `widget_take_pending`),
  // so the row stands for no protocol command.
  'tracker.widget': [],
  'tracker.jobs': ['tracker.job.dispatch', 'tracker.job.cancel', 'tracker.job.list', 'tracker.job.get', 'tracker.job.log'],
  'tracker.triggers': ['tracker.trigger.list', 'tracker.trigger.poll-now'],
  'tracker.quickChat': ['tracker.quick.approve', 'tracker.quick.start-issue-work'],
  // A browser outside the app windows pairs with `<scheme>://pair` and confirms on
  // `POST /v1/feature/pairings/complete`; its record agreement key is this command.
  'tracker.pairing': ['tracker.browser.register-agreement'],
  // The road a paired browser takes through the server: the same commands, so the row stands for none.
  'tracker.relay': [],
  'tracker.share': ['tracker.conversation.share'],
  'tracker.remoteAttachments': ['tracker.attachment.put-remote'],
} as const satisfies Record<string, readonly TrackerCommandType[]>

export type TrackerFeatureRow = keyof typeof TRACKER_FEATURE_ROWS

/** The `command.rejected.code`s this protocol adds to the base's (v1's strings). */
export const TRACKER_REJECT = {
  /** `run-task` named neither a fixed command nor a script of the project, or had a shell character. */
  TASK_NOT_ALLOWED: 'task_not_allowed',
  /** `create-branch`'s `name` or `base` is not a name git reads as a branch. */
  BRANCH_NAME_INVALID: 'branch_name_invalid',
  /** `propose-file-change`'s `path` is absolute, has `..`, or resolves outside the workspace. */
  PATH_OUTSIDE_WORKSPACE: 'path_outside_workspace',
  /** `propose-file-change`'s `path` is inside the workspace but under `.git/` or ignored by git. */
  PATH_NOT_ALLOWED: 'path_not_allowed',
  /** `diff.ref`, `file-diff.branch`/`commit` or `commit-files.sha` could be read as a git option, or a commit is not 4–64 hex digits. */
  REVISION_INVALID: 'revision_invalid',
  /** `run-task` while another task of the same workspace runs. `retryable: true`. */
  TASK_BUSY: 'task_busy',
  /** `draft.take`: no such draft for this window — taken, older than ten minutes, another server's or window's. */
  DRAFT_NOT_FOUND: 'draft_not_found',
  /** No job of this id for the asking page — another server's or another account's reads the same. */
  JOB_NOT_FOUND: 'job_not_found',
  /** `job.dispatch` while the asking account already has 20 jobs queued or running on this server. `retryable: true`. */
  JOB_LIMIT: 'job_limit',
  /** A `tracker.quick.*` decision for a conversation that is not a quick chat. */
  QUICK_NOT_A_QUICK_CONVERSATION: 'quick_not_a_quick_conversation',
  /** No such proposal in this quick conversation. */
  QUICK_PROPOSAL_NOT_FOUND: 'quick_proposal_not_found',
  /** `start-issue-work` for a proposal nobody approved. */
  QUICK_PROPOSAL_NOT_APPROVED: 'quick_proposal_not_approved',
  /** `runtime.error.code` — the quick chat's courtesy stop (step or reply-length ceiling). */
  QUICK_STEP_CAP: 'quick_step_cap',
  /** `runtime.error.code` — this app holds no credential for the server. */
  QUICK_NOT_SIGNED_IN: 'quick_not_signed_in',
  /** `runtime.error.code` — the model could not be reached or refused. */
  QUICK_MODEL_ERROR: 'quick_model_error',
  /** `runtime.error.code` — the tracker refused the run itself. */
  QUICK_TRACKER_ERROR: 'quick_tracker_error',
} as const

// ── Command fields ───────────────────────────────────────────────────────────
// Only what the command adds to §3.0's common fields. The app refuses a field it does not name.

/** `side` picks which picture is wanted; an unknown value is refused rather than defaulted. */
export type TrackerGitDiffSide = 'committed' | 'worktree' | 'commit'

export interface TrackerCommandFields {
  'tracker.git.status': {
    workspaceId: string
    issueCode: string
    /** Refresh remote-tracking refs first — the one read here that touches a network. */
    fetch?: boolean
  }
  'tracker.git.diff': {
    workspaceId: string
    /** Repository-relative. Absolute paths are never sent. */
    path?: string
    staged?: boolean
    ref?: string
    /** A ceiling the caller may lower, never raise — the app caps a diff at 512 KiB. */
    maxBytes?: number
  }
  'tracker.git.stages': {
    workspaceId: string
    issueCodes: string[]
    /** IST-115-4: branch names, or prefixes ending in `/*`, whose history counts as released. */
    releaseBranches?: string[]
  }
  'tracker.git.changes': { workspaceId: string; issueCode: string }
  'tracker.git.file-diff': {
    workspaceId: string
    issueCode: string
    path: string
    side: TrackerGitDiffSide
    /** The repository handle `tracker.git.changes` answered with. */
    repo?: string
    branch?: string
    /** Required when `side` is `commit`. */
    commit?: string
  }
  'tracker.git.commit-files': { workspaceId: string; sha: string; repo?: string }
  'tracker.git.log': { workspaceId: string; repo?: string; limit?: number; skip?: number }
  'tracker.git.run-task': {
    workspaceId: string
    /** One of the project's own commands, named — compared to an allow-list, never given to a shell. */
    command: string
  }
  'tracker.git.create-branch': { workspaceId: string; name: string; base?: string }
  'tracker.git.propose-file-change': {
    workspaceId: string
    /** Workspace-relative. */
    path: string
    content: string
  }
  'tracker.templates.get': {
    /** `execute` or `tpl_execute`. */
    templateId: string
    /** The shipped text, whatever this origin saved. */
    fallbackToDefault?: boolean
  }
  'tracker.templates.put': {
    templateId: string
    /** v1's field; templates are per origin whatever it says. */
    scope: string
    body: string
    projectId?: string | null
  }
  'tracker.templates.list': Record<string, never>
  'tracker.draft.take': {
    /** `dft_` + 22 base64url characters, from the `/agent/draft?draft=` address the app opened. */
    draftId: string
  }
  'tracker.job.dispatch': {
    /** v1's field: the page's own id; the app answers with the id it minted. */
    jobId?: string
    /** `design` or `execute`. */
    jobKind: string
    workspaceId: string
    runnerId: string
    taskName?: string
    args?: string[]
    prompt?: string
    model?: string
    issueCode?: string
    /** A one-shot CLI's own thread id from the previous job, to continue it. */
    previousSessionId?: string
  }
  'tracker.job.cancel': { jobId: string; reason: string }
  'tracker.job.list': Record<string, never>
  'tracker.job.get': { jobId: string }
  'tracker.job.log': { jobId: string; stream: 'stdout' | 'stderr'; tailBytes?: number }
  'tracker.trigger.list': Record<string, never>
  'tracker.trigger.poll-now': Record<string, never>
  'tracker.quick.approve': {
    proposalId: string
    decision: 'allow' | 'deny'
    /** The tab that pressed the button, echoed on `tracker.quick.decided`. */
    browserTabId?: string
  }
  'tracker.quick.start-issue-work': { proposalId: string; browserTabId?: string }
  'tracker.browser.register-agreement': {
    /** The long-term ECDH key the browser's record keys are wrapped to. */
    agreePublicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string }
    /** base64url `r ‖ s` of the browser's identity key over the claim payload. */
    claim: string
  }
  'tracker.conversation.share': { enabled: boolean }
  'tracker.attachment.put-remote': {
    /** `att_` id the browser minted for the object it uploaded. */
    attachmentId: string
    /** Sealed chunks: the manifest and the data chunks. */
    chunkCount: number
    /** The ciphertext's size and base64url SHA-256, which the app re-checks after downloading. */
    sizeBytes: number
    sha256OfCiphertext: string
  }
}

// ── Results (`command.completed.result`) ─────────────────────────────────────
// v1's answers, unchanged. No answer carries an absolute path: a repository or worktree is named by
// its handle (its directory name, or its path inside the workspace).

export type TrackerPushState = 'notPushed' | 'inSync' | 'localAhead' | 'remoteAhead' | 'diverged'
export type TrackerStage = 'none' | 'working' | 'releaseReady' | 'released'
export type TrackerEmptyReason = 'noCommits' | 'merged' | 'noBaseline'

export interface TrackerWorktree {
  path: string
  branch: string | null
  dirty: boolean
}

export interface TrackerBranchStatus {
  branch: string
  local: boolean
  authorName: string | null
  remotes: { remote: string; authorName: string; authorEmail: string; committedAt: string; subject: string }[]
  pushState: TrackerPushState | null
  pushAhead: number
  pushBehind: number
  lastCommitAt: string | null
  lastCommitSubject: string | null
  ahead: number | null
  untouched: boolean
  worktree: TrackerWorktree | null
  mergedDevelop: boolean | null
  mergedMain: boolean | null
  mergedReleaseReady: string[]
  mergedRelease: string[]
}

export interface TrackerChangedFile {
  path: string
  status: string
  additions: number
  deletions: number
  uncommitted: boolean
}

export interface TrackerCommitInfo {
  sha: string
  short: string
  author: string
  date: string
  subject: string
  merged: boolean
  baselines: string[]
}

export interface TrackerLogWorktree {
  path: string
  branch: string | null
  head: string
  current: boolean
  dirty: boolean
}

export interface TrackerCommandResults {
  'tracker.git.status': {
    repos: { name: string; branches: TrackerBranchStatus[]; extraWorktrees: TrackerWorktree[] }[]
  }
  'tracker.git.diff': { diff: string; truncated: boolean }
  'tracker.git.stages': {
    stages: {
      code: string
      stage: TrackerStage
      repos: { name: string; stage: TrackerStage; mergedDevelop: boolean; branches: string[] }[]
    }[]
  }
  'tracker.git.changes': {
    repos: {
      name: string
      /** The handle to send back as `repo`. */
      path: string
      branches: {
        branch: string
        base: string | null
        /** The repository handle when a checkout of the branch exists, else null. */
        worktree: string | null
        files: TrackerChangedFile[]
        commits: TrackerCommitInfo[]
        emptyReason: TrackerEmptyReason | null
      }[]
    }[]
  }
  'tracker.git.file-diff': { diff: string; truncated: boolean }
  'tracker.git.commit-files': { files: TrackerChangedFile[] }
  'tracker.git.log': {
    name: string
    /** The root and each submodule with its worktrees — first page (`skip` 0) only, else empty. */
    repos: { name: string; worktrees: TrackerLogWorktree[] }[]
    commits: {
      sha: string
      parents: string[]
      author: string
      date: string
      subject: string
      refs: { name: string; kind: 'branch' | 'remote' | 'tag' }[]
    }[]
    worktrees: TrackerLogWorktree[]
    hasMore: boolean
  }
  'tracker.git.run-task': {
    exitCode: number | null
    stdout: string
    stderr: string
    truncated: boolean
    durationMs: number
    timedOut: boolean
  }
  'tracker.git.create-branch': { branch: string; base: string; alreadyExisted: boolean }
  'tracker.git.propose-file-change': {
    path: string
    diff: string
    /** Always false: a proposal writes nothing. */
    applied: false
    addedLines: number
    removedLines: number
    isNew: boolean
  }
  'tracker.templates.get': { templateId: string; body: string }
  'tracker.templates.put': { templateId: string; saved: true }
  'tracker.templates.list': { templates: { templateId: string; kind: string; hasCustom: boolean }[] }
  'tracker.draft.take': {
    issueCode: string
    text: string
    /** The origin the page claimed. A claim: shown as one, decides nothing. */
    sourceOrigin: string | null
    createdAtMs: number
  }
  'tracker.job.dispatch': { jobId: string }
  'tracker.job.cancel': { cancelled: true }
  'tracker.job.list': { jobs: TrackerJob[] }
  'tracker.job.get': TrackerJob
  'tracker.job.log': { text: string; truncated: boolean }
  'tracker.trigger.list': {
    running: { jobId: string; triggerId: string; sessionId: string | null; deadlineMs: number }[]
    skipped: { jobId: string; triggerId: string; reason: 'no_subject' | 'no_mapping'; prefix: string | null }[]
    /** False when this computer has no trigger loop for the asking account (not connected here). */
    workerActive: boolean
  }
  'tracker.trigger.poll-now': { accepted: boolean }
  'tracker.quick.approve': { decision: 'allow' | 'deny'; applied: string[] }
  'tracker.quick.start-issue-work': {
    jobId: string | null
    jobIds?: string[]
    failed?: { issueCode: string; error: string }[]
    duplicate: boolean
  }
  'tracker.browser.register-agreement': { registered: true }
  'tracker.conversation.share': {
    enabled: boolean
    /** Records the backfill queued; zero on disable and on an enable that was already on. */
    queued: number
    serverDeleteRequested: boolean
    backupRetentionDays?: number
  }
  /** The stored attachment, as `attachment.put` answers it. */
  'tracker.attachment.put-remote': Record<string, unknown>
}

/** One job as the page may see it: no path, no pid — `workspaceId` names the checkout. */
export interface TrackerJob {
  id: string
  issueCode: string
  mode: 'design' | 'execute'
  runnerId: string
  model: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  createdAt: number
  /** The origin the job belongs to. */
  server: string
  detached: boolean
  workspaceId?: string
  startedAt?: number
  finishedAt?: number
  output?: string
  error?: string
  sessionId?: string
  messages?: { role: string; content: string }[]
}

// ── Events (`/v1/conversations/:id/events?feature=tracker`) ──────────────────

export interface TrackerEventFields {
  'tracker.quick.proposal': {
    proposalId: string
    /** The tool the server is holding, e.g. `create_issue`. */
    kind: string
    summary: string
    /** The server's preview of the change — tracker data, never a path. */
    payload: Record<string, unknown>
  }
  'tracker.quick.navigate': {
    /** The tab a decision named, or `''`. */
    targetTabId: string
    /** The command whose sender moves — the prompt that asked. Only the tab that sent it knows the id. */
    targetCommandId?: string
    route: string
    label?: string
    params?: Record<string, unknown>
    filters?: Record<string, unknown> | null
  }
  'tracker.quick.tool-result': { toolCallId: string; ok: boolean; summary: string }
  'tracker.quick.decided': {
    proposalId: string
    decision: 'allow' | 'deny'
    decidedByTabId?: string
    /** Present on the second `decided` of an approved launch: the job it started. */
    jobId?: string
  }
  'tracker.attachment.shared': {
    attachmentId: string
    /** Including chunk 0, the sealed manifest. */
    chunkCount: number
    /** Ciphertext bytes of the object the browser downloads. */
    sizeBytes: number
    /** base64url SHA-256 over the object; the browser checks the download against it before opening. */
    sha256OfCiphertext: string
    /** base64url of the object's salt (its first 16 bytes), which picks the object's key. */
    salt: string
  }
}
