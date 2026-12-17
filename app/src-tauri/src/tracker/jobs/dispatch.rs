//! Job dispatch (IST-122 J) — one run of a one-shot runner, the v1 app's
//! `desktop/src-tauri/src/runtime/dispatch.rs`.
//!
//! Flow, as v1:
//!   1. `JobStore.insert(Queued)`
//!   2. Spawn the background task
//!   3. Per-issue lock → work-tree lock → global semaphore permit
//!   4. Running; the log folder; the transport's progress (pid, detached)
//!   5. `transports::run` — cancellable; detached past the soft timeout
//!   6. Succeeded, Failed or Cancelled, with the output
//!
//! What changed from v1:
//!   - **No Tauri events.** The page reads a job with `tracker.job.get` / `tracker.job.list` (v1's
//!     relay page did the same: `job.progress` was declared and never sent).
//!   - **The launch form is the base's** (`oneshot::launch_form`, plan §3.3): a CLI whose job form
//!     runs unasked — the preset's own argv, as v1 ran every job — is spawned in that form only when
//!     the dispatch was allowed to (`DispatchInput::unrestricted_allowed`, from [`ask_to_run`]: the
//!     app's own screens unasked, a server's after a native yes held per runner and folder, under
//!     the base's S-01 safeguards); a CLI with a fixed restricted
//!     form runs in that form unasked. That covers the session CLIs (Claude Code, Codex, Gemini)
//!     too: a job runs them one-shot (`claude -p`), and they have no restricted form.
//!   - **At most [`store::MAX_ACTIVE_PER_ACCOUNT`] unfinished jobs per account of a server.**
//!   - **The logs are in the origin's scratch folder** (`OriginFile::Scratch`, swept at start-up), and
//!     go when the job is evicted from the store (S-18).

use std::sync::atomic::Ordering;
use std::sync::Arc;

use super::store::{self, ChatMessage, Job, JobStore};
use crate::runtime::commands::{coded_rejection, one_line, retryable_rejection};
use crate::runtime::context::OriginFile;
use crate::runtime::native::{NativeConfirm, NativeConfirmKind};
use crate::runtime::permissions::{Elevation, GrantKey, NativeAsk, UNRESTRICTED_RUNNER_GRANT};
use crate::runtime::runners::{OneshotPolicy, Runner};
use crate::runtime::transports::{self, LogPaths, RunProgress};
use crate::runtime::SharedRuntime;

/// The most of a job's prompt its native question shows.
const PROMPT_EXCERPT_CHARS: usize = 200;

pub struct DispatchInput {
    pub issue_code: String,
    pub mode: store::JobMode,
    pub runner_id: String,
    pub model: String,
    pub prompt: String,
    pub cwd: Option<String>,
    pub messages: Vec<ChatMessage>,
    pub previous_session_id: Option<String>,
    /// The deployment server this job belongs to (D8).
    pub deployment_id: String,
    /// The workspace `cwd` was resolved from, so `job.list` can name the checkout without the path.
    pub workspace_id: Option<String>,
    /// The account the dispatching page acted as (IST-75).
    pub principal: Option<String>,
    /// Whether a CLI whose one-shot form runs unasked may run in that form (plan §3.3).
    pub unrestricted_allowed: bool,
}

/// Whether a job on `runner` needs this computer's yes before it spawns: a CLI whose job form is
/// its preset's own argv, which acts without asking (`runners::oneshot_policy` is `Unrestricted` for
/// every CLI without a fixed restricted form — the session CLIs included). An HTTP runner has no
/// tools here, and a restricted form is fixed by the app.
pub fn needs_yes(runner: &Runner) -> bool {
    matches!(runner, Runner::Cli(cli) if crate::runtime::runners::oneshot_policy(&cli.r#type) == OneshotPolicy::Unrestricted)
}

/// The refusals a dispatch gets before anything is asked or queued: the issue already has work in
/// flight on this server, or the account is at its cap of unfinished jobs.
pub async fn admits(store: &JobStore, deployment_id: &str, principal: Option<&str>, issue_code: &str) -> Result<(), String> {
    if store.has_active_for(issue_code, deployment_id).await {
        return Err(format!("이슈 {issue_code}에 이미 진행 중인 작업이 있습니다"));
    }
    if !store.has_room_for(deployment_id, principal).await {
        return Err(job_limit());
    }
    Ok(())
}

fn job_limit() -> String {
    retryable_rejection(
        crate::tracker::protocol::jobs::JOB_LIMIT,
        format!("진행 중인 작업이 {}개라 더 시작할 수 없습니다. 하나가 끝난 뒤 다시 시도하세요.", store::MAX_ACTIVE_PER_ACCOUNT),
    )
}

/// What one dispatch's native question names (S-01): who asks, on which runner, in which folder, as
/// which account, and the start of what it will be told.
pub struct Asked<'a> {
    pub deployment_id: &'a str,
    pub principal: Option<&'a str>,
    pub runner_id: &'a str,
    pub workspace_id: &'a str,
    pub prompt: &'a str,
}

/// Whether this dispatch may spawn the runner's unasked form: `false` without a question for a
/// runner that does not need one ([`needs_yes`]), `true` after this computer's yes, and the refusal
/// otherwise. The question goes through the core's elevation table (`native`), so a no quiets the
/// origin and only one question of the origin is up at a time — a page cannot loop windows. The
/// app's own screens are not asked, and a yes is the runner's grant on that origin and folder for
/// the rest of the run — the one an unrestricted one-shot conversation asks for (S-01, S-11).
pub async fn ask_to_run(ctx: &SharedRuntime, native: &NativeAsk, asked: Asked<'_>) -> Result<bool, String> {
    let Ok(runner) = crate::runtime::runners::find(ctx.as_ref(), asked.runner_id).await else {
        // `dispatch` answers "runner not found" itself.
        return Ok(false);
    };
    if !needs_yes(&runner) {
        return Ok(false);
    }
    // The folder as the conversations' question shows it (`elevation_question`).
    let folder = crate::runtime::permissions::folder_shown(ctx.as_ref(), asked.deployment_id, asked.workspace_id).await;
    let grant = GrantKey::new(asked.deployment_id, asked.principal, asked.runner_id, &folder, UNRESTRICTED_RUNNER_GRANT);
    let shown = crate::runtime::permissions::runner_shown(ctx.as_ref(), asked.runner_id).await;
    let account = asked.principal.filter(|p| !p.is_empty()).unwrap_or(crate::runtime::origins::LOCAL_ACCOUNT);
    let excerpt = one_line(asked.prompt, PROMPT_EXCERPT_CHARS);
    let question = NativeConfirm {
        kind: NativeConfirmKind::Elevation { bypass: true },
        deployment_id: asked.deployment_id.to_string(),
        summary: "이 작업을 확인 없이 실행할까요?".to_string(),
        detail: format!(
            "요청한 곳\t{}\n에이전트\t{}\n작업 폴더\t{}\n계정\t{}\n요청 내용\t{}\n\
             허용하면 앱을 끝낼 때까지 이 출처의 작업을 이 작업 폴더에서 이 에이전트가 묻지 않고 파일을 바꾸고 명령을 실행하며 진행합니다.",
            one_line(asked.deployment_id, 120),
            one_line(&shown, 120),
            one_line(&folder, 240),
            one_line(account, 120),
            if excerpt.is_empty() { "(없음)".to_string() } else { excerpt },
        ),
    };
    native
        .ask(asked.deployment_id, asked.principal, Elevation::Bypass, Some(grant), question)
        .await
        .map(|()| true)
        .map_err(|(code, message)| coded_rejection(code, message))
}

pub async fn dispatch(ctx: &SharedRuntime, store: &JobStore, input: DispatchInput) -> Result<Job, String> {
    admits(store, &input.deployment_id, input.principal.as_deref(), &input.issue_code).await?;

    // The runner as it is now, in the form this dispatch may spawn (a snapshot: it may change).
    let runner = crate::runtime::runners::find(ctx.as_ref(), &input.runner_id)
        .await
        .map_err(|_| format!("runner not found: {}", input.runner_id))?;
    let runner = crate::runtime::oneshot::launch_form(&runner, input.unrestricted_allowed)
        .map_err(|failure| coded_rejection(&failure.code, failure.message))?;

    let mut job = Job::new(
        input.deployment_id.clone(),
        input.issue_code.clone(),
        input.mode,
        input.runner_id.clone(),
        input.model.clone(),
    );
    // The sent prompt is part of the conversation at once, so a chat view shows it while it runs.
    let mut initial_messages = input.messages.clone();
    initial_messages.push(ChatMessage { role: "user".into(), content: input.prompt.clone() });
    job.messages = initial_messages;
    job.workspace_id = input.workspace_id.clone();
    job.principal = input.principal.clone();
    if !store.insert_capped(job.clone()).await {
        return Err(job_limit());
    }

    let ctx = Arc::clone(ctx);
    let store = store.clone();
    let job_id = job.id.clone();
    tokio::spawn(async move { run_with_locks(ctx, store, job_id, runner, input).await });
    Ok(job)
}

async fn run_with_locks(ctx: SharedRuntime, store: JobStore, job_id: String, runner: Runner, input: DispatchInput) {
    // Per issue, per server — the same prefix on two backends is two different issues.
    let lock = store.issue_lock(&input.deployment_id, &input.issue_code).await;
    let _guard = lock.lock().await;
    // The work tree is not per server: two deployments' workspaces can point at one checkout.
    // Taken after the issue lock and always in that order, so two jobs cannot each hold one.
    let _worktree_guard = match input.cwd.as_deref() {
        Some(path) => Some(store.worktree_lock(std::path::Path::new(path)).await.lock_owned().await),
        None => None,
    };
    let _permit = match store.semaphore().acquire_owned().await {
        Ok(p) => p,
        Err(e) => return finalize_failure(&store, &job_id, format!("semaphore: {e}")).await,
    };
    let Some(cancel_flag) = store.cancel_flag(&job_id).await else {
        return finalize_failure(&store, &job_id, "cancel flag missing".to_string()).await;
    };
    if cancel_flag.load(Ordering::SeqCst) {
        return finalize_cancelled(&store, &job_id).await;
    }
    store.update(&job_id, store::mark_started).await;

    let log_dir = ctx.origin_file(&input.deployment_id, OriginFile::Scratch).join(format!("job-{job_id}"));
    if let Err(e) = std::fs::create_dir_all(&log_dir) {
        return finalize_failure(&store, &job_id, format!("job_dir: {e}")).await;
    }
    let stdout_path = log_dir.join("stdout.log");
    let stderr_path = log_dir.join("stderr.log");
    if matches!(runner, Runner::Cli(_)) {
        store
            .update(&job_id, |j| {
                j.stdout_log = Some(stdout_path.to_string_lossy().into_owned());
                j.stderr_log = Some(stderr_path.to_string_lossy().into_owned());
            })
            .await;
    }

    // The transport's progress: the child's pid and the detached state go on the record. Chunks are
    // already in the log file, which `job.log` reads.
    let (prog_tx, mut prog_rx) = tokio::sync::mpsc::unbounded_channel::<RunProgress>();
    let store_p = store.clone();
    let job_id_p = job_id.clone();
    let progress_task = tokio::spawn(async move {
        while let Some(event) = prog_rx.recv().await {
            match event {
                RunProgress::Started { pid } => {
                    store_p.update(&job_id_p, |j| j.pid = Some(pid)).await;
                }
                RunProgress::Detached => {
                    store_p.update(&job_id_p, store::mark_detached).await;
                }
                RunProgress::Chunk { .. } => {}
            }
        }
    });

    let messages: Vec<transports::ChatMessage> = input
        .messages
        .iter()
        .map(|m| transports::ChatMessage { role: m.role.clone(), content: m.content.clone() })
        .collect();
    let result = transports::run(
        &runner,
        &input.model,
        &input.prompt,
        input.cwd.as_deref(),
        cancel_flag.clone(),
        &messages,
        input.previous_session_id.as_deref(),
        LogPaths { stdout: stdout_path, stderr: stderr_path.clone() },
        prog_tx,
    )
    .await;
    let _ = progress_task.await;

    match result {
        // An empty answer is a failed job (RLY-5-114): the reason is on stderr.
        Ok(run) if run.text.trim().is_empty() => {
            let reason = if matches!(runner, Runner::Cli(_)) {
                transports::no_answer_reason(&stderr_path)
            } else {
                "러너가 답 없이 끝났습니다.".to_string()
            };
            finalize_failure(&store, &job_id, reason).await;
        }
        Ok(run) => {
            let output = run.text;
            let session_id = run.session_id.or(input.previous_session_id);
            store
                .update(&job_id, |j| {
                    store::mark_succeeded(j, output.clone());
                    j.messages.push(ChatMessage { role: "assistant".into(), content: output });
                    j.session_id = session_id;
                    j.detached = false;
                })
                .await;
        }
        Err(e) if e == "취소됨" || cancel_flag.load(Ordering::SeqCst) => finalize_cancelled(&store, &job_id).await,
        Err(e) => finalize_failure(&store, &job_id, e).await,
    }
}

async fn finalize_failure(store: &JobStore, job_id: &str, error: String) {
    store
        .update(job_id, |j| {
            store::mark_failed(j, error);
            j.detached = false;
        })
        .await;
}

async fn finalize_cancelled(store: &JobStore, job_id: &str) {
    store
        .update(job_id, |j| {
            store::mark_cancelled(j);
            j.detached = false;
        })
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    const A: &str = "https://a.dispatch.test";

    async fn finished(store: &JobStore, id: &str) -> Job {
        for _ in 0..400 {
            let job = store.get(A, Some("u_alice"), id).await.expect("job");
            if !matches!(job.status, store::JobStatus::Queued | store::JobStatus::Running) {
                return job;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("the job did not finish");
    }

    fn input(runner_id: &str, cwd: &std::path::Path) -> DispatchInput {
        DispatchInput {
            issue_code: "IST-4".into(),
            mode: store::JobMode::Execute,
            runner_id: runner_id.into(),
            model: String::new(),
            prompt: "위 작업을 실제 구현하라.".into(),
            cwd: Some(cwd.display().to_string()),
            messages: vec![],
            previous_session_id: None,
            deployment_id: A.into(),
            workspace_id: None,
            principal: Some("u_alice".into()),
            unrestricted_allowed: false,
        }
    }

    /// RLY-5-114, as v1 pinned it: a runner that exits 0 with nothing to say is a failed job, and its
    /// last line on stderr is the reason.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_job_that_answers_nothing_fails_with_the_runners_reason() {
        use std::os::unix::fs::PermissionsExt;
        let mem = InMemoryRuntimeContext::new();
        mem.register_deployment(A);
        let dir = mem.dir().to_path_buf();
        let script = dir.join("fake-cli.sh");
        std::fs::write(&script, "#!/bin/sh\necho 'a tool required the \"read_file\" permission' >&2\nexit 0\n").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let ctx: SharedRuntime = Arc::new(mem);
        let runner = crate::runtime::runners::Runner::Cli(crate::runtime::runners::CliRunner {
            id: "r_fake".into(),
            r#type: "custom".into(),
            name: "fake".into(),
            binary: script.display().to_string(),
            args_template: vec!["{{prompt}}".into()],
            stdin_mode: "arg".into(),
            models: vec![],
            cwd_required: false,
            env: Default::default(),
            native_session: None,
            default_mode: None,
            default_effort: None,
            account: None,
            account_dir: None,
        });
        crate::runtime::runners::save(ctx.as_ref(), &[runner]).await.expect("runners saved");

        let store = JobStore::new(2);
        // A custom CLI runs unasked in its one-shot form: refused unless the dispatch was allowed to.
        let refused = dispatch(&ctx, &store, input("r_fake", &dir)).await.unwrap_err();
        assert!(refused.contains("native_confirm_required"), "{refused}");
        assert!(store.list(A, Some("u_alice")).await.is_empty());
        let job = dispatch(&ctx, &store, DispatchInput { unrestricted_allowed: true, ..input("r_fake", &dir) })
            .await
            .expect("dispatched");
        let done = finished(&store, &job.id).await;
        assert_eq!(done.status, store::JobStatus::Failed, "{:?}", done.error);
        assert!(done.error.unwrap_or_default().contains("\"read_file\" permission"));
        assert!(!done.messages.iter().any(|m| m.role == "assistant"));
        // The page that dispatched it reads it; another account of the server does not.
        assert!(store.get(A, Some("u_bob"), &job.id).await.is_none());
    }

    #[tokio::test]
    async fn a_runner_that_is_not_here_is_refused_before_anything_is_queued() {
        let mem = InMemoryRuntimeContext::new();
        mem.register_deployment(A);
        let dir = mem.dir().to_path_buf();
        let ctx: SharedRuntime = Arc::new(mem);
        let store = JobStore::new(2);
        let err = dispatch(&ctx, &store, input("r_gone", &dir)).await.unwrap_err();
        assert!(err.contains("runner not found"), "{err}");
        assert!(store.list(A, Some("u_alice")).await.is_empty());
    }
}
