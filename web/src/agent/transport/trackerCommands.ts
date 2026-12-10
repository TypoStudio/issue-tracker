// The issue tracker's git and template commands over a relay transport (IST-122 L).
//
// They were `LocalRelayTransport` methods sending v1's `workspace.git-*` and `templates.*`; protocol
// v2 carries them as the tracker feature's own commands (`tracker.git.*`, `tracker.templates.*`,
// protocol/tracker/README.md). Fields and answers are v1's, only the names moved — so the bodies
// below are the old methods', renamed, and kept out of the transport so the later stages (J·D·R)
// add their groups here rather than to one ever-larger class.
//
// Every function first asks `host.requireCommand`: the app's table has the command's row **and** its
// `commands` list names the command (base README §3.6). Asked before anything else, the workspace
// lookup included, so an app without the command is sent nothing at all — a name it cannot decode is
// a 403 this transport reads as the connection failing.
//
//   readTemplate            tracker.templates.get         writeTemplate      tracker.templates.put
//   readDefaultTemplate     tracker.templates.get (fallbackToDefault)
//   scanIssueGitStatus      tracker.git.status            scanIssueStages    tracker.git.stages
//   scanIssueChanges        tracker.git.changes           readIssueFileDiff  tracker.git.file-diff
//   readCommitFiles         tracker.git.commit-files      readGitLog         tracker.git.log
//   runTask                 tracker.git.run-task          createBranch       tracker.git.create-branch
//   proposeFileChange       tracker.git.propose-file-change
//   takeDraft               tracker.draft.take (IST-122 D)

import {
  TRACKER_FEATURE_ROWS,
  type TrackerCommandFields,
  type TrackerCommandResults,
  type TrackerCommandType,
  type TrackerFeatureRow,
  type TrackerGitDiffSide,
} from '@/agent/relay/trackerProtocol'
import type {
  AgentFeature,
  BranchResult,
  ChangedFile,
  DiffTarget,
  FileProposal,
  GitLog,
  IssueChanges,
  IssueGitStatus,
  IssueStage,
  TaskResult,
  TemplateKind,
} from './AgentTransport'

/** What these commands need of the transport sending them. */
export interface TrackerCommandHost {
  /** Refuses, as `unsupported` for `feature`, a command the app's row or `commands` list lacks. */
  requireCommand(type: TrackerCommandType, feature: AgentFeature): Promise<void>
  /** Sends a control command (`"-"`) and answers its `command.completed.result`. */
  control(type: TrackerCommandType, fields: Record<string, unknown>): Promise<unknown>
  /** The workspace of an issue code's project; throws when none is registered. */
  workspaceFor(issueCode: string): Promise<string>
  /** A workspace id from a `wks_` id, a prefix or an issue code (`LocalRelayTransport`). */
  workspaceIdFor(reference?: string | null): Promise<string>
  /** The registered workspace of a prefix, from the cached registry; reads it once if never read. */
  workspaceForPrefix(prefix: string): Promise<string | undefined>
}

/** The capability row a command is gated on (`TRACKER_FEATURE_ROWS`). */
export function trackerRowOf(type: TrackerCommandType): TrackerFeatureRow | undefined {
  for (const [row, types] of Object.entries(TRACKER_FEATURE_ROWS)) {
    if ((types as readonly string[]).includes(type)) return row as TrackerFeatureRow
  }
  return undefined
}

/** Checks, then sends one command with its typed fields; the answer is read defensively. */
async function send<T extends TrackerCommandType>(
  host: TrackerCommandHost,
  type: T,
  fields: TrackerCommandFields[T],
): Promise<Partial<TrackerCommandResults[T]>> {
  const result = await host.control(type, fields as Record<string, unknown>)
  return (result && typeof result === 'object' ? result : {}) as Partial<TrackerCommandResults[T]>
}

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** An issue code's project prefix (`DEV-412` → `DEV`), or `''`. */
function prefixOf(issueCode: string): string {
  return (issueCode.split('-')[0] ?? '').trim().toUpperCase()
}

// ── Drafts ───────────────────────────────────────────────────────────────────

/** The answer to `tracker.draft.take`; `sourceOrigin` is a claim the app records and does not check. */
export interface TakenDraft {
  issueCode: string
  text: string
  sourceOrigin: string | null
  createdAtMs: number
}

/**
 * `tracker.draft.take` — the text a `sitk://draft` link left in the app for this window. Once only: a
 * second call is refused `draft_not_found`, which reaches the caller as a rejection, not an empty
 * answer. Gated as the widget's feature: the hand-off is how a page outside the app reaches it.
 */
export async function takeDraft(host: TrackerCommandHost, draftId: string): Promise<TakenDraft> {
  await host.requireCommand('tracker.draft.take', 'widget')
  const row = await send(host, 'tracker.draft.take', { draftId })
  return {
    issueCode: text(row.issueCode),
    text: text(row.text),
    // Nullable rather than defaulted to the page's own origin: "we do not know where this came from"
    // and "it came from here" are different things to put in front of a user.
    sourceOrigin: typeof row.sourceOrigin === 'string' ? row.sourceOrigin : null,
    createdAtMs: typeof row.createdAtMs === 'number' ? row.createdAtMs : 0,
  }
}

// ── Templates ────────────────────────────────────────────────────────────────

export async function readTemplate(host: TrackerCommandHost, kind: TemplateKind): Promise<string> {
  await host.requireCommand('tracker.templates.get', 'templates')
  return text((await send(host, 'tracker.templates.get', { templateId: kind })).body)
}

export async function readDefaultTemplate(host: TrackerCommandHost, kind: TemplateKind): Promise<string> {
  await host.requireCommand('tracker.templates.get', 'templates')
  const result = await send(host, 'tracker.templates.get', { templateId: kind, fallbackToDefault: true })
  return text(result.body)
}

export async function writeTemplate(host: TrackerCommandHost, kind: TemplateKind, content: string): Promise<void> {
  await host.requireCommand('tracker.templates.put', 'templates')
  await send(host, 'tracker.templates.put', { templateId: kind, scope: 'user', body: content })
}

// ── Git reads ────────────────────────────────────────────────────────────────

export async function scanIssueGitStatus(
  host: TrackerCommandHost,
  issueCode: string,
  fetch: boolean,
): Promise<IssueGitStatus> {
  await host.requireCommand('tracker.git.status', 'git')
  const workspaceId = await host.workspaceFor(issueCode)
  const result = await send(host, 'tracker.git.status', { workspaceId, issueCode, fetch })
  // No `root`: the app does not send one and this does not invent one (design §5).
  return { repos: list(result.repos) }
}

/**
 * Codes arrive mixed from a list screen, and a workspace is one project's checkout — so they are
 * grouped by prefix and one command goes out per workspace. A prefix with no workspace is dropped
 * rather than failing the batch: the row simply has no stage, which is what it already renders when a
 * project is not mapped on the target computer.
 */
export async function scanIssueStages(
  host: TrackerCommandHost,
  issueCodes: string[],
  releaseBranches?: string[],
): Promise<IssueStage[]> {
  await host.requireCommand('tracker.git.stages', 'git')
  const byPrefix = new Map<string, string[]>()
  for (const code of issueCodes) {
    const prefix = prefixOf(code)
    if (!prefix) continue
    const bucket = byPrefix.get(prefix)
    if (bucket) bucket.push(code)
    else byPrefix.set(prefix, [code])
  }

  const out: IssueStage[] = []
  for (const [prefix, codes] of byPrefix) {
    const workspaceId = await host.workspaceForPrefix(prefix)
    if (!workspaceId) continue
    const result = await send(host, 'tracker.git.stages', {
      workspaceId,
      issueCodes: codes,
      // Only when set: an app older than the field refuses the whole command over it.
      ...(releaseBranches?.length ? { releaseBranches } : {}),
    })
    out.push(...list<IssueStage>(result.stages))
  }
  return out
}

export async function scanIssueChanges(host: TrackerCommandHost, issueCode: string): Promise<IssueChanges> {
  await host.requireCommand('tracker.git.changes', 'git')
  const workspaceId = await host.workspaceFor(issueCode)
  const result = await send(host, 'tracker.git.changes', { workspaceId, issueCode })
  return { repos: list(result.repos) }
}

export async function readIssueFileDiff(
  host: TrackerCommandHost,
  issueCode: string,
  target: DiffTarget,
): Promise<string> {
  await host.requireCommand('tracker.git.file-diff', 'git')
  const workspaceId = await host.workspaceFor(issueCode)
  // The three pictures the app knows, chosen the same way the store already chose between them: a
  // commit wins, then an uncommitted file's checkout, then the branch against its baseline.
  const side: TrackerGitDiffSide = target.commit ? 'commit' : target.worktree ? 'worktree' : 'committed'
  const result = await send(host, 'tracker.git.file-diff', {
    workspaceId,
    issueCode,
    path: target.file.path,
    side,
    repo: target.repoPath || undefined,
    branch: target.branch || undefined,
    commit: target.commit ?? undefined,
    // `base` is deliberately not sent: it is a fact about the checkout (develop, else main, else
    // master) and the app resolves it there, so a stale page cannot ask for a comparison against a
    // branch that computer does not have.
  })
  return text(result.diff)
}

export async function readCommitFiles(
  host: TrackerCommandHost,
  issueCode: string,
  repoPath: string,
  sha: string,
): Promise<ChangedFile[]> {
  await host.requireCommand('tracker.git.commit-files', 'git')
  // `repoPath` is the handle `tracker.git.changes` answered with — a name inside a workspace, which
  // does not say which workspace. The issue code does, and it is the same one the tree was scanned
  // under, so the two together address exactly the repository the reader is looking at.
  const workspaceId = await host.workspaceFor(issueCode)
  const result = await send(host, 'tracker.git.commit-files', {
    workspaceId,
    sha,
    repo: repoPath || undefined,
  })
  return list(result.files)
}

export async function readGitLog(
  host: TrackerCommandHost,
  projectPrefix: string,
  skip = 0,
  repo?: string,
): Promise<GitLog> {
  await host.requireCommand('tracker.git.log', 'gitGraph')
  // `workspaceFor` reads only the prefix off an issue code, so any number names the project.
  const workspaceId = await host.workspaceFor(`${projectPrefix}-0`)
  const result = await send(host, 'tracker.git.log', { workspaceId, skip, ...(repo ? { repo } : {}) })
  return {
    name: text(result.name),
    repos: list(result.repos),
    commits: list(result.commits),
    worktrees: list(result.worktrees),
    hasMore: result.hasMore === true,
  }
}

// ── Git writes ───────────────────────────────────────────────────────────────

/**
 * `tracker.git.run-task` — one of the project's own commands, named rather than written.
 *
 * `cwd` is a workspace id (or a project prefix) on this transport, not a path: the browser is never
 * given one and may not supply one. The allow-list lives on the target — the fixed read/build-only
 * list plus that workspace's `package.json` scripts — and a command outside it comes back as
 * `task_not_allowed` before anything spawns. Nothing here tries to pre-empt that check: a second copy
 * of an allow-list is a second copy to get wrong.
 */
export async function runTask(host: TrackerCommandHost, command: string, cwd: string): Promise<TaskResult> {
  await host.requireCommand('tracker.git.run-task', 'git')
  const workspaceId = await host.workspaceIdFor(cwd)
  const result = await send(host, 'tracker.git.run-task', { workspaceId, command })
  return {
    command,
    // The answer has no directory in it and this is the only handle there is. Putting the workspace
    // id here keeps `TaskResult.cwd` meaningful without inventing a path.
    cwd: workspaceId,
    exitCode: result.exitCode ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    truncated: !!result.truncated,
    durationMs: result.durationMs ?? 0,
    timedOut: !!result.timedOut,
  }
}

/**
 * `tracker.git.propose-file-change` — what the change would look like, without making it.
 *
 * `applied` is `false` by contract and there is no apply command (설계서 §3, 제안과 적용의 구분);
 * applying stays on the target computer's own screen. `resolvedPath` comes back empty because it is
 * the absolute path of the file, which design §5 keeps off the wire — `path` is the workspace-relative
 * one and is what a reviewer reads.
 */
export async function proposeFileChange(
  host: TrackerCommandHost,
  cwd: string,
  path: string,
  content: string,
): Promise<FileProposal> {
  await host.requireCommand('tracker.git.propose-file-change', 'git')
  const workspaceId = await host.workspaceIdFor(cwd)
  const result = await send(host, 'tracker.git.propose-file-change', { workspaceId, path, content })
  const isNew = !!result.isNew
  return {
    path: result.path ?? path,
    resolvedPath: '',
    exists: !isNew,
    diff: result.diff ?? '',
    addedLines: result.addedLines ?? 0,
    removedLines: result.removedLines ?? 0,
    isNew,
  }
}

/**
 * `tracker.git.create-branch` — creates a ref and nothing else: no checkout, no commit, no push. An
 * existing branch is `alreadyExisted: true` rather than a failure, so a retry after a lost reply does
 * not turn a success into an error.
 */
export async function createBranch(
  host: TrackerCommandHost,
  cwd: string,
  name: string,
  base: string | null,
): Promise<BranchResult> {
  await host.requireCommand('tracker.git.create-branch', 'git')
  const workspaceId = await host.workspaceIdFor(cwd)
  const result = await send(host, 'tracker.git.create-branch', {
    workspaceId,
    name,
    base: base ?? undefined,
  })
  return {
    branch: result.branch ?? name,
    base: result.base ?? base ?? 'HEAD',
    cwd: workspaceId,
    alreadyExisted: !!result.alreadyExisted,
  }
}
