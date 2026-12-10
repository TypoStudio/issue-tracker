//! The `tracker.git.*` group (IST-122 L): the v1 app's `workspace.git-*` reads,
//! `workspace.run-task`, `workspace.create-branch` and `workspace.propose-file-change`, renamed
//! under the feature's label with their v1 fields and answers (plan §5.3).
//!
//! Every command rides the control envelope `-` and names a `wks_` workspace. The workspace is
//! resolved here, once per command, through the base's `sandbox::root_for` — the origin's own
//! registry, its link and too-broad-root rules, checked now — and only the resolved directory
//! reaches `tracker::git`. Another origin's id is `workspace_not_found`, a workspace with no folder
//! yet is `native_confirm_required`, as for the base's own workspace commands.
//!
//! The classes keep v1's behaviour: no command here asks this computer first. v1's guard for the
//! writes was the registered folder (a folder only the user picked at this computer) and each
//! write's own rule — the task allow-list, a branch name git reads as a name, a proposal that
//! writes nothing — and those rules are the same code. What is new is that the two that do
//! something (`run-task`, `create-branch`) are new work: a paused origin or an inactive lease
//! refuses them, as it refuses a new turn. `status` with `fetch: true` is a read that would touch
//! the network: while the origin takes no new work it answers the local picture without fetching.
//!
//! A revision off the wire (`ref`, `branch`, `commit`, `sha`) is refused with `revision_invalid`
//! before git runs when git could read it as an option; a proposal may not read git's own files or
//! ignored ones (`path_not_allowed`); a workspace runs one task at a time (`task_busy`). Refusals
//! from the base's sandbox are answered with fixed sentences — the sandbox's own name directories — and the
//! detail goes to the app's log.

use std::path::PathBuf;
use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{Group, Row};
use crate::capabilities::Support;
use crate::runtime::commands::{coded_rejection, retryable_rejection, BackendFuture};
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{check_fields, CommandClass, FeatureCommandSpec, FeatureRequest};
use crate::runtime::workspaces::WorkspaceError;
use crate::runtime::{sandbox, workspaces};
use crate::tracker::git::{filediff, gitroutes, gitwrite, tasks};

pub const STATUS: &str = "tracker.git.status";
pub const DIFF: &str = "tracker.git.diff";
pub const STAGES: &str = "tracker.git.stages";
pub const CHANGES: &str = "tracker.git.changes";
pub const FILE_DIFF: &str = "tracker.git.file-diff";
pub const COMMIT_FILES: &str = "tracker.git.commit-files";
pub const LOG: &str = "tracker.git.log";
pub const RUN_TASK: &str = "tracker.git.run-task";
pub const CREATE_BRANCH: &str = "tracker.git.create-branch";
pub const PROPOSE_FILE_CHANGE: &str = "tracker.git.propose-file-change";

/// The `command.rejected.code`s of this group, v1's strings (the web already reads them).
pub mod reject {
    /// `run-task` named something neither on the fixed list nor a script the project declares, or
    /// carried a shell metacharacter. Decided before any process exists.
    pub const TASK_NOT_ALLOWED: &str = "task_not_allowed";
    /// A branch name git would read as an option or a ref expression, or one with whitespace or
    /// shell characters.
    pub const BRANCH_NAME_INVALID: &str = "branch_name_invalid";
    /// A proposed path that is absolute, has a `..`, or resolves outside the workspace root.
    pub const PATH_OUTSIDE_WORKSPACE: &str = "path_outside_workspace";
    /// A proposed path inside the workspace that a proposal still may not read: under a `.git`
    /// directory, or ignored by git.
    pub const PATH_NOT_ALLOWED: &str = "path_not_allowed";
    /// A `ref`, `branch`, `commit` or `sha` git could read as an option (a leading `-`), with
    /// whitespace, or a `commit`/`sha` that is not 4–64 hex digits. Decided before git runs.
    pub const REVISION_INVALID: &str = "revision_invalid";
    /// `run-task` while another task of the same workspace runs. Retryable.
    pub const TASK_BUSY: &str = "task_busy";
}

/// A read: control, no new work.
const READ: CommandClass = CommandClass { conversation_bound: false, starts_work: false, changes_state: false, needs_elevation: false };
/// Starts something on this computer — a process, a ref: control, refused while paused.
const WORK: CommandClass = CommandClass { starts_work: true, ..READ };

/// The capability rows: the git reads and writes, and the commit graph on its own row (v1 kept
/// `gitGraph` apart so a page could tell an app without `git-log` from one with it).
pub const GIT_ROW: &str = "tracker.git";
pub const GIT_GRAPH_ROW: &str = "tracker.gitGraph";

pub const GROUP: Group = Group {
    commands: &[
        FeatureCommandSpec { type_name: STATUS, class: READ, check: check_fields::<Status> },
        FeatureCommandSpec { type_name: DIFF, class: READ, check: check_fields::<Diff> },
        FeatureCommandSpec { type_name: STAGES, class: READ, check: check_fields::<Stages> },
        FeatureCommandSpec { type_name: CHANGES, class: READ, check: check_fields::<Changes> },
        FeatureCommandSpec { type_name: FILE_DIFF, class: READ, check: check_fields::<FileDiff> },
        FeatureCommandSpec { type_name: COMMIT_FILES, class: READ, check: check_fields::<CommitFiles> },
        FeatureCommandSpec { type_name: LOG, class: READ, check: check_fields::<Log> },
        FeatureCommandSpec { type_name: RUN_TASK, class: WORK, check: check_fields::<RunTask> },
        FeatureCommandSpec { type_name: CREATE_BRANCH, class: WORK, check: check_fields::<CreateBranch> },
        // Writes nothing (design §3, a proposal is not an application): a read.
        FeatureCommandSpec { type_name: PROPOSE_FILE_CHANGE, class: READ, check: check_fields::<ProposeFileChange> },
    ],
    events: &[],
    rows: &[
        Row {
            name: GIT_ROW,
            support: Support::Direct,
            commands: &[STATUS, DIFF, STAGES, CHANGES, FILE_DIFF, COMMIT_FILES, RUN_TASK, CREATE_BRANCH, PROPOSE_FILE_CHANGE],
        },
        Row { name: GIT_GRAPH_ROW, support: Support::Direct, commands: &[LOG] },
    ],
    run,
};

// ---- fields (v1's, camelCase, nothing else) ----

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Status {
    workspace_id: String,
    issue_code: String,
    /// Refresh remote-tracking refs first — the one read here that touches a network.
    fetch: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Diff {
    workspace_id: String,
    /// Repository-relative; checked against the root before git runs.
    path: Option<String>,
    staged: Option<bool>,
    #[serde(rename = "ref")]
    git_ref: Option<String>,
    /// A ceiling the caller may lower, never raise (`gitroutes::MAX_DIFF_BYTES`).
    max_bytes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stages {
    workspace_id: String,
    issue_codes: Vec<String>,
    /// IST-115-4: branches whose history counts as released (a name, or a prefix ending in `/*`).
    release_branches: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Changes {
    workspace_id: String,
    issue_code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileDiff {
    workspace_id: String,
    issue_code: String,
    path: String,
    /// `committed` · `worktree` · `commit`.
    side: String,
    /// The handles `tracker.git.changes` answered with.
    repo: Option<String>,
    branch: Option<String>,
    /// Required when `side` is `commit`.
    commit: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CommitFiles {
    workspace_id: String,
    sha: String,
    repo: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Log {
    workspace_id: String,
    repo: Option<String>,
    limit: Option<u32>,
    skip: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunTask {
    workspace_id: String,
    /// One of the project's own commands, named — never handed to a shell (`tasks`).
    command: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateBranch {
    workspace_id: String,
    name: String,
    base: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProposeFileChange {
    workspace_id: String,
    /// Workspace-relative.
    path: String,
    content: String,
}

/// A command's fields as its type. Decode already ran the same check, so this does not fail for a
/// command that reached `run`.
fn fields<T: DeserializeOwned>(fields: &Map<String, Value>) -> Result<T, String> {
    serde_json::from_value(Value::Object(fields.clone())).map_err(|e| e.to_string())
}

/// A workspace refusal as the page gets it: the code as the base names it, and a fixed sentence.
/// `Rejected` carries the sandbox's own sentence, which names the root and the allowed folders, and
/// `Storage` an internal error — both go to the app's log instead.
pub(crate) fn refusal(e: WorkspaceError) -> String {
    let (code, message) = refusal_parts(e);
    coded_rejection(code, message)
}

/// [`refusal`]'s code and fixed sentence, for a caller that reports them elsewhere — a page's
/// `runtime.error`, a server's job report — and must not carry this computer's paths either.
pub(crate) fn refusal_parts(e: WorkspaceError) -> (&'static str, String) {
    let message = match &e {
        WorkspaceError::NotFound | WorkspaceError::NeedsTargetComputer => e.message(),
        WorkspaceError::Rejected(_) => {
            eprintln!("[tracker] workspace refused: {}", e.message());
            "이 워크스페이스의 폴더를 지금 쓸 수 없습니다. 대상 컴퓨터에서 폴더를 다시 선택하세요.".to_string()
        }
        WorkspaceError::Storage(_) => {
            eprintln!("[tracker] workspace storage: {}", e.message());
            "이 컴퓨터의 저장소를 지금 읽을 수 없습니다.".to_string()
        }
    };
    (e.code(), message)
}

/// The workspace's folder, checked against the origin's allowed set now.
async fn root(ctx: &dyn RuntimeContext, origin: &str, workspace_id: &str) -> Result<PathBuf, String> {
    sandbox::root_for(ctx, origin, workspace_id).await.map_err(refusal)
}

/// A revision off the wire, refused with its code before git runs.
fn revision(value: &str) -> Result<(), String> {
    gitroutes::ensure_revision(value).map_err(|message| coded_rejection(reject::REVISION_INVALID, message))
}

/// A commit off the wire: 4–64 hex digits, refused with its code before git runs.
fn commit(value: &str) -> Result<(), String> {
    gitroutes::ensure_commit(value).map_err(|message| coded_rejection(reject::REVISION_INVALID, message))
}

/// The project prefix a workspace is for: the last part of its key (`<orgId>/<PREFIX>`, the key
/// the web registers a project's folder under). v1 stored the prefix on the workspace; here the key
/// is all there is, and a key of another shape simply matches no issue code.
fn project_prefix(key: &str) -> &str {
    key.rsplit('/').next().unwrap_or(key)
}

fn run(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let ctx = ctx.as_ref();
        let origin = request.deployment_id.as_str();
        let command = &request.command;
        match command.type_name {
            STATUS => {
                let f: Status = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                // A fetch is network traffic on the origin's behalf: not while it takes no new work.
                let fetch = f.fetch.unwrap_or(false) && request.new_work_allowed;
                gitroutes::status(&root, &f.issue_code, fetch).await
            }
            DIFF => {
                let f: Diff = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                if let Some(reference) = f.git_ref.as_deref() {
                    revision(reference)?;
                }
                gitroutes::workspace_diff(&root, f.git_ref.as_deref(), f.path.as_deref(), f.staged.unwrap_or(false), f.max_bytes)
                    .await
            }
            STAGES => {
                let f: Stages = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                // A batch from a list screen mixes projects, and a code this workspace is not for is
                // left out rather than answered against the wrong checkout.
                let workspace = workspaces::resolve(ctx, origin, &f.workspace_id).map_err(refusal)?;
                gitroutes::stages(
                    &root,
                    project_prefix(&workspace.key),
                    f.issue_codes,
                    f.release_branches.as_deref().unwrap_or_default(),
                )
                .await
            }
            CHANGES => {
                let f: Changes = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                gitroutes::changes(&root, &f.issue_code).await
            }
            FILE_DIFF => {
                let f: FileDiff = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                let side = gitroutes::DiffSide::parse(&f.side)?;
                if let Some(branch) = f.branch.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
                    revision(branch)?;
                }
                if let Some(sha) = f.commit.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
                    commit(sha)?;
                }
                gitroutes::file_diff(
                    &root,
                    &f.issue_code,
                    f.repo.as_deref(),
                    f.branch.as_deref(),
                    &f.path,
                    side,
                    f.commit.as_deref(),
                )
                .await
            }
            COMMIT_FILES => {
                let f: CommitFiles = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                commit(f.sha.trim())?;
                gitroutes::commit_files(&root, f.repo.as_deref(), &f.sha).await
            }
            LOG => {
                let f: Log = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                gitroutes::log(&root, f.repo.as_deref(), f.limit, f.skip).await
            }
            RUN_TASK => {
                let f: RunTask = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                // Ahead of `run_task` on purpose: the refusal carries a code, decided before a child
                // could exist.
                tasks::ensure_allowed(&f.command, &root)
                    .await
                    .map_err(|message| coded_rejection(reject::TASK_NOT_ALLOWED, message))?;
                // Held until the answer is built; dropped with the command if it is dropped.
                let _slot = tasks::claim(origin, &f.workspace_id).ok_or_else(|| {
                    retryable_rejection(reject::TASK_BUSY, "이 워크스페이스에서 다른 작업이 실행 중입니다. 끝난 뒤 다시 시도하세요.")
                })?;
                let result = tasks::run_task(ctx, origin, &f.command, &root.display().to_string()).await?;
                // `TaskResult` carries `cwd`, a path: the answer is built field by field.
                Ok(json!({
                    "exitCode": result.exit_code,
                    "stdout": result.stdout,
                    "stderr": result.stderr,
                    "truncated": result.truncated,
                    "durationMs": result.duration_ms,
                    "timedOut": result.timed_out,
                }))
            }
            CREATE_BRANCH => {
                let f: CreateBranch = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                for name in [Some(&f.name), f.base.as_ref()].into_iter().flatten() {
                    gitwrite::ensure_valid_branch_name(name)
                        .map_err(|message| coded_rejection(reject::BRANCH_NAME_INVALID, message))?;
                }
                let created =
                    gitwrite::create_branch(ctx, origin, &root.display().to_string(), &f.name, f.base.as_deref()).await?;
                // No `cwd`: `BranchResult` has one and the page must not.
                Ok(json!({
                    "branch": created.branch,
                    "base": created.base,
                    "alreadyExisted": created.already_existed,
                }))
            }
            PROPOSE_FILE_CHANGE => {
                let f: ProposeFileChange = fields(&command.fields)?;
                let root = root(ctx, origin, &f.workspace_id).await?;
                filediff::ensure_within(&root, &f.path)
                    .map_err(|message| coded_rejection(reject::PATH_OUTSIDE_WORKSPACE, message))?;
                filediff::ensure_proposable(&root, &f.path)
                    .await
                    .map_err(|message| coded_rejection(reject::PATH_NOT_ALLOWED, message))?;
                let proposal =
                    filediff::propose_file_change(ctx, origin, &root.display().to_string(), &f.path, &f.content).await?;
                // `applied: false` is stated rather than implied, and `resolvedPath` (the target's
                // absolute path) is left out.
                Ok(json!({
                    "path": proposal.path,
                    "diff": proposal.diff,
                    "applied": false,
                    "addedLines": proposal.added_lines,
                    "removedLines": proposal.removed_lines,
                    "isNew": proposal.is_new,
                }))
            }
            other => Err(format!("{other} is not a tracker.git command")),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_project_prefix_is_the_last_part_of_the_workspace_key() {
        assert_eq!(project_prefix("org_1/DEV"), "DEV");
        assert_eq!(project_prefix("DEV"), "DEV");
        assert_eq!(project_prefix("quick/org_1"), "org_1");
    }
}
