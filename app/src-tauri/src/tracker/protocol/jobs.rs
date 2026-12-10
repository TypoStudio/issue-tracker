//! The `tracker.job.*` and `tracker.trigger.*` group (IST-122 J): the v1 app's `job.dispatch/cancel/
//! list/get/log` and `trigger.list/poll-now`, renamed under the feature's label with their v1 fields
//! and answers (plan §5.3). All control commands.
//!
//! Scoped by **account** as well as by origin (IST-75): a job is recorded with the account of the
//! page that dispatched it and seen only by that account's pages (`store::Job::seen_by`), and the
//! trigger state is the asking account's own connection's.
//!
//! `tracker.job.dispatch` starts work (paused origin / inactive lease → refused by the core). A CLI
//! whose job form runs without asking (`dispatch::needs_yes`) runs only after a native yes on this
//! computer, per dispatch, asked through the core's S-01 safeguards (`dispatch::ask_to_run`); a CLI
//! with a fixed restricted form runs in that form unasked.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{Group, Row};
use crate::capabilities::Support;
use crate::runtime::commands::{coded_rejection, BackendFuture};
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{check_fields, CommandClass, FeatureCommandSpec, FeatureRequest};
use crate::tracker::jobs::{self, dispatch, store};

pub const DISPATCH: &str = "tracker.job.dispatch";
pub const CANCEL: &str = "tracker.job.cancel";
pub const LIST: &str = "tracker.job.list";
pub const GET: &str = "tracker.job.get";
pub const LOG: &str = "tracker.job.log";
pub const TRIGGER_LIST: &str = "tracker.trigger.list";
pub const TRIGGER_POLL_NOW: &str = "tracker.trigger.poll-now";

pub const JOBS_ROW: &str = "tracker.jobs";
pub const TRIGGERS_ROW: &str = "tracker.triggers";

/// `command.rejected.code` — no job of this id for the asking page (another server's or another
/// account's reads the same).
pub const JOB_NOT_FOUND: &str = "job_not_found";

/// `command.rejected.code` — the asking account already has `store::MAX_ACTIVE_PER_ACCOUNT` jobs
/// queued or running on this server. Retryable once one of them ends.
pub const JOB_LIMIT: &str = "job_limit";

const READ: CommandClass = CommandClass { conversation_bound: false, starts_work: false, changes_state: false, needs_elevation: false };
const WORK: CommandClass = CommandClass { starts_work: true, ..READ };

pub const GROUP: Group = Group {
    commands: &[
        FeatureCommandSpec { type_name: DISPATCH, class: WORK, check: check_fields::<Dispatch> },
        FeatureCommandSpec { type_name: CANCEL, class: READ, check: check_fields::<Cancel> },
        FeatureCommandSpec { type_name: LIST, class: READ, check: check_fields::<NoFields> },
        FeatureCommandSpec { type_name: GET, class: READ, check: check_fields::<JobRef> },
        FeatureCommandSpec { type_name: LOG, class: READ, check: check_fields::<Log> },
        FeatureCommandSpec { type_name: TRIGGER_LIST, class: READ, check: check_fields::<NoFields> },
        FeatureCommandSpec { type_name: TRIGGER_POLL_NOW, class: READ, check: check_fields::<NoFields> },
    ],
    events: &[],
    rows: &[
        Row { name: JOBS_ROW, support: Support::Direct, commands: &[DISPATCH, CANCEL, LIST, GET, LOG] },
        Row { name: TRIGGERS_ROW, support: Support::Direct, commands: &[TRIGGER_LIST, TRIGGER_POLL_NOW] },
    ],
    run,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Dispatch {
    /// v1's field: the page's own id for the job. The app mints the id it answers with.
    #[allow(dead_code)]
    job_id: Option<String>,
    /// `design` or `execute` (anything else is `execute`, as v1).
    job_kind: String,
    workspace_id: String,
    runner_id: String,
    task_name: Option<String>,
    /// v1's field, never read by v1 either.
    #[allow(dead_code)]
    args: Option<Vec<String>>,
    prompt: Option<String>,
    model: Option<String>,
    issue_code: Option<String>,
    previous_session_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cancel {
    job_id: String,
    /// Said by the page; the job ends `cancelled` whatever it is.
    #[allow(dead_code)]
    reason: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobRef {
    job_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Log {
    job_id: String,
    /// `stdout` or `stderr`.
    stream: String,
    tail_bytes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoFields {}

fn fields<T: DeserializeOwned>(fields: &Map<String, Value>) -> Result<T, String> {
    serde_json::from_value(Value::Object(fields.clone())).map_err(|e| e.to_string())
}

fn job_not_found(job_id: &str) -> String {
    coded_rejection(JOB_NOT_FOUND, format!("작업을 찾을 수 없습니다: {job_id}"))
}

/// The most `tracker.job.log` answers with, whatever `tailBytes` asks for: the answer is sealed into
/// one envelope and held in memory on both sides.
const MAX_JOB_LOG_BYTES: u64 = 256 * 1024;

fn run(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let origin = request.deployment_id.as_str();
        let principal = request.principal.as_deref();
        let command = &request.command;
        let work = jobs::of(&ctx);
        match command.type_name {
            DISPATCH => {
                let work = work.ok_or_else(|| "이 빌드에는 작업을 실행할 수단이 없습니다.".to_string())?;
                let f: Dispatch = fields(&command.fields)?;
                // The runner resumes this session by its id on the command line: only the session of
                // a job this page can see, in the shape a session id has.
                if let Some(previous) = f.previous_session_id.as_deref() {
                    if !session_id_shape(previous) || !work.jobs.session_visible(origin, principal, previous).await {
                        return Err(coded_rejection(JOB_NOT_FOUND, "이어 갈 작업의 세션을 찾을 수 없습니다."));
                    }
                }
                // The directory is `workspaceId` resolved here and nowhere else (RLY-3-4).
                let root = crate::runtime::sandbox::root_for(ctx.as_ref(), origin, &f.workspace_id)
                    .await
                    .map_err(super::git::refusal)?;
                let issue_code = f.issue_code.clone().or_else(|| f.task_name.clone()).unwrap_or_default();
                let prompt = f.prompt.unwrap_or_default();
                // What would be refused anyway is refused before this computer is asked.
                dispatch::admits(&work.jobs, origin, principal, &issue_code).await?;
                let unrestricted_allowed = dispatch::ask_to_run(
                    &ctx,
                    &request.native,
                    dispatch::Asked {
                        deployment_id: origin,
                        principal,
                        runner_id: &f.runner_id,
                        workspace_id: &f.workspace_id,
                        prompt: &prompt,
                    },
                )
                .await?;
                let job = dispatch::dispatch(
                    &ctx,
                    &work.jobs,
                    dispatch::DispatchInput {
                        issue_code,
                        mode: if f.job_kind == "design" { store::JobMode::Design } else { store::JobMode::Execute },
                        runner_id: f.runner_id,
                        model: f.model.unwrap_or_default(),
                        prompt,
                        cwd: Some(root.display().to_string()),
                        messages: Vec::new(),
                        previous_session_id: f.previous_session_id,
                        deployment_id: origin.to_string(),
                        workspace_id: Some(f.workspace_id),
                        principal: request.principal.clone(),
                        unrestricted_allowed,
                    },
                )
                .await?;
                Ok(json!({ "jobId": job.id }))
            }
            CANCEL => {
                let f: Cancel = fields(&command.fields)?;
                let work = work.ok_or_else(|| job_not_found(&f.job_id))?;
                // `job_not_found` for an id this page cannot see, apart from "nothing to signal".
                if work.jobs.get(origin, principal, &f.job_id).await.is_none() {
                    return Err(job_not_found(&f.job_id));
                }
                work.jobs.request_cancel(origin, principal, &f.job_id).await?;
                Ok(json!({ "cancelled": true }))
            }
            LIST => {
                let _: NoFields = fields(&command.fields)?;
                let listed = match work {
                    Some(work) => work.jobs.list(origin, principal).await,
                    None => Vec::new(),
                };
                Ok(json!({ "jobs": listed.iter().map(masked_job).collect::<Vec<_>>() }))
            }
            GET => {
                let f: JobRef = fields(&command.fields)?;
                let job = match work {
                    Some(work) => work.jobs.get(origin, principal, &f.job_id).await,
                    None => None,
                };
                job.map(|job| masked_job(&job)).ok_or_else(|| job_not_found(&f.job_id))
            }
            LOG => {
                let f: Log = fields(&command.fields)?;
                let job = match work {
                    Some(work) => work.jobs.get(origin, principal, &f.job_id).await,
                    None => None,
                };
                let job = job.ok_or_else(|| job_not_found(&f.job_id))?;
                // The path comes off the job record; there is no path argument.
                let path = if f.stream == "stderr" { job.stderr_log } else { job.stdout_log };
                let Some(path) = path else {
                    // A queued job has produced nothing yet, which is not a failure.
                    return Ok(json!({ "text": "", "truncated": false }));
                };
                read_job_log(std::path::Path::new(&path), f.tail_bytes).await
            }
            TRIGGER_LIST => {
                let _: NoFields = fields(&command.fields)?;
                trigger_list(work.as_deref(), origin, principal)
            }
            TRIGGER_POLL_NOW => {
                let _: NoFields = fields(&command.fields)?;
                // A hint, not an order: the next list is still the server's to answer.
                Ok(json!({ "accepted": trigger_poll(work.as_deref(), origin, principal) }))
            }
            other => Err(format!("{other} is not a tracker.job command")),
        }
    })
}

/// A runner session id as a dispatch may name it: 1–128 of `A-Z a-z 0-9 _ -`, not starting with
/// `-` — it goes on the CLI's command line (`--resume <id>`), where a leading `-` reads as an option.
fn session_id_shape(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && !id.starts_with('-')
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[cfg(feature = "servers")]
fn trigger_list(work: Option<&jobs::Work>, origin: &str, principal: Option<&str>) -> Result<Value, String> {
    // No worker is not a refusal: `workerActive` is what separates "nothing is held up" from "nobody
    // could be asked" (RLY-3-11).
    let state = match work.and_then(|w| w.trigger_worker()) {
        Some(worker) => worker.state_for(origin, principal),
        None => jobs::triggers::TriggerState::inactive(),
    };
    serde_json::to_value(state).map_err(|e| e.to_string())
}

#[cfg(not(feature = "servers"))]
fn trigger_list(_: Option<&jobs::Work>, _: &str, _: Option<&str>) -> Result<Value, String> {
    Ok(json!({ "running": [], "skipped": [], "workerActive": false }))
}

#[cfg(feature = "servers")]
fn trigger_poll(work: Option<&jobs::Work>, origin: &str, principal: Option<&str>) -> bool {
    work.and_then(|w| w.trigger_worker()).is_some_and(|w| w.poll_now_for(origin, principal))
}

#[cfg(not(feature = "servers"))]
fn trigger_poll(_: Option<&jobs::Work>, _: &str, _: Option<&str>) -> bool {
    false
}

/// One job as a page may see it (RLY-3-4, design §5): field by field, so the two log paths and the
/// pid on the record never reach the wire. `workspaceId` stands in for the directory.
pub fn masked_job(job: &store::Job) -> Value {
    let mut value = json!({
        "id": job.id,
        "issueCode": job.issue_code,
        "mode": job.mode,
        "runnerId": job.runner_id,
        "model": job.model,
        "status": job.status,
        "createdAt": job.created_at,
        "server": job.deployment_id,
        "detached": job.detached,
    });
    let object = value.as_object_mut().expect("a json object");
    if let Some(workspace_id) = &job.workspace_id {
        object.insert("workspaceId".into(), json!(workspace_id));
    }
    if let Some(started) = job.started_at {
        object.insert("startedAt".into(), json!(started));
    }
    if let Some(finished) = job.finished_at {
        object.insert("finishedAt".into(), json!(finished));
    }
    if let Some(output) = &job.output {
        object.insert("output".into(), json!(output));
    }
    if let Some(error) = &job.error {
        object.insert("error".into(), json!(error));
    }
    if let Some(session_id) = &job.session_id {
        object.insert("sessionId".into(), json!(session_id));
    }
    if !job.messages.is_empty() {
        object.insert("messages".into(), json!(job.messages));
    }
    value
}

/// `{ text, truncated }` — the tail of one log file. `truncated` means there is more above it.
async fn read_job_log(path: &std::path::Path, tail_bytes: Option<u64>) -> Result<Value, String> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let want = tail_bytes.unwrap_or(MAX_JOB_LOG_BYTES).min(MAX_JOB_LOG_BYTES);
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return Ok(json!({ "text": "", "truncated": false }));
    };
    let total = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    let start = total.saturating_sub(want);
    file.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| e.to_string())?;
    let mut tail = Vec::with_capacity((total - start) as usize);
    file.take(want).read_to_end(&mut tail).await.map_err(|e| e.to_string())?;
    Ok(json!({ "text": String::from_utf8_lossy(&tail), "truncated": start > 0 }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The record holds two absolute paths and a pid; the page's view has none of them.
    #[test]
    fn a_job_reaches_the_page_without_paths_or_pid() {
        let mut job = store::Job::new("https://a.test".into(), "A-1".into(), store::JobMode::Execute, "r".into(), "m".into());
        job.stdout_log = Some("/Users/canary/out.log".into());
        job.stderr_log = Some("/Users/canary/err.log".into());
        job.pid = Some(4242);
        job.workspace_id = Some("wks_a".into());
        let shown = masked_job(&job).to_string();
        assert!(!shown.contains("canary") && !shown.contains("4242"), "{shown}");
        assert!(shown.contains("wks_a"));
    }

    #[test]
    fn a_previous_session_id_is_a_plain_id_that_is_no_option() {
        for ok in ["c1f0a9e2-5b7d-4e1a-9c3f-2d8e6b4a1f07", "sess_1", "A", &"a".repeat(128)] {
            assert!(session_id_shape(ok), "{ok}");
        }
        for bad in ["", "-p", "--dangerously-skip-permissions", "a b", "a/b", "a;b", "é", &"a".repeat(129)] {
            assert!(!session_id_shape(bad), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_log_answers_its_tail_and_says_when_there_is_more() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stdout.log");
        std::fs::write(&path, "0123456789").unwrap();
        let all = read_job_log(&path, None).await.unwrap();
        assert_eq!(all, json!({ "text": "0123456789", "truncated": false }));
        let tail = read_job_log(&path, Some(4)).await.unwrap();
        assert_eq!(tail, json!({ "text": "6789", "truncated": true }));
        let missing = read_job_log(&dir.path().join("none"), None).await.unwrap();
        assert_eq!(missing, json!({ "text": "", "truncated": false }));
    }
}
