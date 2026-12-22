//! What the quick chat runs on in the app (IST-122 J): the tracker server over HTTP
//! ([`HttpTrackerApi`]), the model through the base's runners ([`RuntimeModelRunner`]), approved
//! issue work through the tracker's jobs ([`RuntimeJobDispatcher`]), and the conversation's
//! credential ([`RuntimeCredential`]). The v1 app's `quickchat.rs`, second half.

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{
    key, AppliedChange, ApplyRequest, CloseRunRequest, Credential, IntentOutcome, IntentRequest,
    IssueWorkSpec, JobDispatcher, ModelRunner, ModelTurn, OpenRunRequest, OpenedRun, ProposalRecord, QuickFuture,
    TrackerApi, TrackerApiError, TrackerAuth,
};
use crate::runtime::commands::coded_rejection;
use crate::runtime::context::RuntimeContext;
use crate::runtime::protocol::{reject, Decision};
use crate::runtime::SharedRuntime;


/// [`TrackerApi`] over HTTP against the deployment server.
///
/// The same four endpoints the browser called, with the same bodies — `agentAskStore.askLocal`
/// opened the run, `agentLocalLoop` called the intents, the store closed the run and approved it.
/// What changed is the credential: `Authorization` is this app's own login for that server, so a
/// quick chat keeps working with no tab open.
pub struct HttpTrackerApi;

/// How long one tracker call may take. Longer than a heartbeat: an intent can be a search across a
/// large project, and giving up early would leave a run with a step the server did and this app
/// did not record.
const TRACKER_TIMEOUT: Duration = Duration::from_secs(60);

impl HttpTrackerApi {
    fn client() -> Result<reqwest::Client, TrackerApiError> {
        crate::tracker::net::builder()
            .timeout(TRACKER_TIMEOUT)
            .build()
            .map_err(|e| TrackerApiError::Unreachable(e.to_string()))
    }

    /// `http` only to loopback — the rule every other call in this app follows, reused rather than
    /// restated so there is one spelling of "where may this app talk".
    fn url(auth: &TrackerAuth, path: &str) -> Result<String, TrackerApiError> {
        let base = crate::tracker::net::base_url(&auth.deployment_id).map_err(TrackerApiError::Unreachable)?;
        Ok(format!("{base}/api{path}"))
    }

    async fn post(
        auth: &TrackerAuth,
        path: &str,
        body: serde_json::Value,
        idempotency_key: Option<&str>,
    ) -> Result<serde_json::Value, TrackerApiError> {
        let url = HttpTrackerApi::url(auth, path)?;
        let mut request = HttpTrackerApi::client()?
            .post(url)
            .bearer_auth(&auth.token)
            .json(&body);
        if !auth.org_id.is_empty() {
            request = request.header("X-Org-Id", &auth.org_id);
        }
        if let Some(key) = idempotency_key {
            // `api/src/middleware/idempotencyMiddleware.js` caches the answer for 24 hours, so a
            // retried step is the same call rather than a second one. The browser had no reason
            // for this; a loop that outlives the page and can be resumed does.
            request = request.header("Idempotency-Key", key);
        }
        let response = request
            .send()
            .await
            .map_err(|e| TrackerApiError::Unreachable(e.to_string()))?;
        let status = response.status().as_u16();
        let body: serde_json::Value = response
            .json()
            .await
            .map_err(|e| TrackerApiError::Unreachable(format!("응답을 해석할 수 없습니다: {e}")))?;
        if (200..300).contains(&status) {
            return Ok(body.get("data").cloned().unwrap_or(serde_json::Value::Null));
        }
        let error = body.get("error").cloned().unwrap_or(serde_json::Value::Null);
        Err(TrackerApiError::Refused {
            status,
            code: error.get("code").and_then(|v| v.as_str()).map(str::to_string),
            message: body
                .get("message")
                .or_else(|| error.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("요청이 거부되었습니다")
                .to_string(),
        })
    }
}

impl TrackerApi for HttpTrackerApi {
    fn open_run<'a>(&'a self, request: OpenRunRequest) -> QuickFuture<'a, Result<OpenedRun, TrackerApiError>> {
        Box::pin(async move {
            let data = HttpTrackerApi::post(
                &request.auth,
                "/agent/run/open",
                serde_json::json!({ "question": request.question, "context": request.context }),
                None,
            )
            .await?;
            serde_json::from_value(data)
                .map_err(|e| TrackerApiError::Unreachable(format!("응답을 해석할 수 없습니다: {e}")))
        })
    }

    fn call_intent<'a>(&'a self, request: IntentRequest) -> QuickFuture<'a, Result<IntentOutcome, TrackerApiError>> {
        Box::pin(async move {
            let mut body = serde_json::json!({ "intent": request.intent, "params": request.params });
            if let Some(run_id) = &request.run_id {
                body["runId"] = serde_json::Value::String(run_id.clone());
            }
            let data = HttpTrackerApi::post(
                &request.auth,
                "/agent/intents",
                body,
                Some(&request.idempotency_key),
            )
            .await?;
            Ok(IntentOutcome {
                result: data.get("result").cloned().unwrap_or(serde_json::Value::Null),
                awaiting_approval: data
                    .get("awaitingApproval")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
            })
        })
    }

    fn close_run<'a>(&'a self, request: CloseRunRequest) -> QuickFuture<'a, Result<Vec<ProposalRecord>, TrackerApiError>> {
        Box::pin(async move {
            let steps: Vec<serde_json::Value> = request
                .steps
                .iter()
                .map(|s| serde_json::json!({ "tool": s.tool, "input": s.input }))
                .collect();
            let data = HttpTrackerApi::post(
                &request.auth,
                &format!("/agent/run/{}/close", request.run_id),
                serde_json::json!({
                    "answer": request.answer,
                    "steps": steps,
                    "stoppedBy": request.stopped_by,
                }),
                None,
            )
            .await?;
            Ok(serde_json::from_value(
                data.get("proposals").cloned().unwrap_or(serde_json::Value::Null),
            )
            .unwrap_or_default())
        })
    }

    fn apply_run<'a>(&'a self, request: ApplyRequest) -> QuickFuture<'a, Result<Vec<AppliedChange>, TrackerApiError>> {
        Box::pin(async move {
            let path = match request.decision {
                Decision::Allow => format!("/agent/runs/{}/approve", request.run_id),
                Decision::Deny => format!("/agent/runs/{}/reject", request.run_id),
            };
            let body = match request.decision {
                Decision::Allow => serde_json::json!({}),
                Decision::Deny => serde_json::json!({ "reason": request.reason }),
            };
            let data =
                HttpTrackerApi::post(&request.auth, &path, body, Some(&request.idempotency_key)).await?;
            Ok(serde_json::from_value(
                data.get("applied").cloned().unwrap_or(serde_json::Value::Null),
            )
            .unwrap_or_default())
        })
    }
}

/// [`ModelRunner`] over the base's runners: a resident CLI session, a one-shot CLI process, or one
/// HTTP request — whichever the conversation's runner is, as v1 chose.
pub struct RuntimeModelRunner {
    ctx: SharedRuntime,
    backend: Arc<crate::runtime::commands::RuntimeBackend>,
    /// `(deployment, conversation) -> session id`, for the resident path.
    session_ids: Mutex<HashMap<(String, String), String>>,
    /// `(deployment, conversation) -> transcript`, for the HTTP path and a one-shot CLI with no thread
    /// of its own (RLY-5-102).
    history: Mutex<HashMap<(String, String), Vec<crate::runtime::transports::ChatMessage>>>,
    /// `(deployment, conversation) -> the CLI's own conversation id`, for a one-shot CLI that can
    /// continue a thread by id rather than by replaying it.
    oneshot_ids: Mutex<HashMap<(String, String), String>>,
}

/// How long a runner may go completely quiet before the turn is treated as stuck — inactivity, not
/// wall clock (the browser loop's `IDLE_LIMIT_MS`).
const IDLE_LIMIT: Duration = Duration::from_secs(180);

/// The issue code a quick conversation's session would have been filed under in v1. Kept for the
/// session's title only: v2 files the session under the conversation itself.
pub const QUICK_SESSION_CODE: &str = "AGENT";

impl RuntimeModelRunner {
    pub fn new(ctx: SharedRuntime, backend: Arc<crate::runtime::commands::RuntimeBackend>) -> RuntimeModelRunner {
        RuntimeModelRunner {
            ctx,
            backend,
            session_ids: Mutex::new(HashMap::new()),
            history: Mutex::new(HashMap::new()),
            oneshot_ids: Mutex::new(HashMap::new()),
        }
    }

    fn sessions(&self) -> &crate::runtime::sessions::SessionStore {
        self.backend.sessions()
    }

    fn session_of(&self, deployment_id: &str, conversation_id: &str) -> Option<String> {
        if let Some(id) = self.session_ids.lock().expect("quickchat lock").get(&key(deployment_id, conversation_id)) {
            return Some(id.clone());
        }
        self.backend.session_for(deployment_id, conversation_id)
    }

    /// The conversation's resident session, started (or restarted on its own thread) when there is
    /// none alive. Joined to the conversation so its process — tool calls, permission prompts —
    /// reaches the page; its answer does not (the run path is one-shot, `bridge`).
    async fn ensure_session(&self, turn: &ModelTurn) -> Result<String, String> {
        let mut resume = None;
        if let Some(id) = self.session_of(&turn.deployment_id, &turn.conversation_id) {
            let live = self.sessions().get(&turn.deployment_id, &id).await;
            let dead = live.as_ref().is_none_or(|s| {
                matches!(s.status, crate::runtime::sessions::SessionStatus::Exited | crate::runtime::sessions::SessionStatus::Failed)
            });
            if !dead {
                return Ok(id);
            }
            // The dead child's own thread, so its replacement continues the conversation.
            resume = live.and_then(|s| s.native_session_id);
        }
        let session = crate::runtime::sessions::start(
            &self.ctx,
            self.sessions(),
            crate::runtime::sessions::StartInput {
                deployment_id: turn.deployment_id.clone(),
                runner_id: turn.runner_id.clone(),
                model: turn.model.clone(),
                workspace_id: turn.workspace_id.clone(),
                resume_session_id: resume,
                permission_mode: (!turn.mode.is_empty()).then(|| turn.mode.clone()),
                effort: turn.effort.clone(),
                isolated: true,
                // The tools of this loop arrive in the prompt and execute through the server's intent
                // endpoint, where the run record, the dry-run rule, the tool-call ceiling and the
                // approval gate all live. A second route past all four is not offered.
                connect_mcp: Some(false),
                allow_skip_permissions: false,
                conversation_id: Some(turn.conversation_id.clone()),
            },
        )
        .await?;
        self.session_ids
            .lock()
            .expect("quickchat lock")
            .insert(key(&turn.deployment_id, &turn.conversation_id), session.id.clone());
        self.backend.join(&turn.deployment_id, &turn.conversation_id, &session.id);
        Ok(session.id)
    }

    /// One prompt into a resident session, and the assistant's reply read back: the turn has to be
    /// seen starting before its end means anything, and only output after the prompt counts.
    async fn ask_session(&self, turn: &ModelTurn, session_id: &str) -> Result<String, String> {
        use crate::runtime::sessions::{
            EVENT_SESSION_EVENT, EVENT_SESSION_PERMISSION, EVENT_SESSION_PERMISSION_DONE, EVENT_SESSION_UPDATE,
        };
        let mut rx = self.ctx.events().subscribe(crate::runtime::events::EventFilter::Conversation {
            deployment_id: turn.deployment_id.clone(),
            conversation_id: session_id.to_string(),
        });
        crate::runtime::sessions::send_prompt(self.ctx.as_ref(), self.sessions(), &turn.deployment_id, session_id, &turn.prompt)
            .await?;
        let mut text = String::new();
        let mut started = false;
        let mut streamed = false;
        // The CLI's own account of a turn that went wrong (RLY-5-103).
        let mut failure: Option<String> = None;
        // Prompts nobody answered yet: that silence is the user's, not a stuck runner's (IST-22).
        let mut asking = 0usize;
        loop {
            let event = match tokio::time::timeout(IDLE_LIMIT, rx.recv()).await {
                Ok(Some(event)) => event,
                Ok(None) => break,
                Err(_) if asking > 0 => continue,
                Err(_) => {
                    return Err("로컬 러너가 3분 넘게 아무 응답이 없습니다. 에이전트 관리에서 세션을 확인하세요.".to_string())
                }
            };
            match event.name.as_str() {
                EVENT_SESSION_UPDATE => match event.payload.get("status").and_then(|v| v.as_str()) {
                    Some("running") => started = true,
                    Some("idle") if started => break,
                    Some("exited" | "failed") => break,
                    _ => {}
                },
                EVENT_SESSION_PERMISSION => asking += 1,
                EVENT_SESSION_PERMISSION_DONE => asking = asking.saturating_sub(1),
                EVENT_SESSION_EVENT => {
                    if let Some(inner) = event.payload.get("event") {
                        if let Some(reason) = error_of(inner) {
                            failure = Some(reason);
                        }
                        read_reply(inner, &mut streamed, &mut text);
                    }
                }
                _ => {}
            }
        }
        if let Some(reason) = failure {
            return Err(reason);
        }
        if text.trim().is_empty() {
            return Err("러너가 답 없이 끝났습니다.".to_string());
        }
        Ok(text)
    }

    /// One process per turn, for a CLI with no resident session (RLY-5-102), in the one-shot form
    /// this turn may spawn (`oneshot::launch_form`). Continuity from the CLI's own thread id when its
    /// form keeps one, else from the transcript this app keeps.
    async fn ask_once(&self, turn: &ModelTurn, runner: &crate::runtime::runners::Runner) -> Result<String, String> {
        let runner = crate::runtime::oneshot::launch_form(runner, turn.unrestricted_allowed)
            .map_err(|failure| coded_rejection(&failure.code, failure.message))?;
        let k = key(&turn.deployment_id, &turn.conversation_id);
        let previous = self.oneshot_ids.lock().expect("quickchat lock").get(&k).cloned();
        let native = matches!(&runner, crate::runtime::runners::Runner::Cli(cli) if cli.native_session.is_some());
        let messages = if native {
            Vec::new()
        } else {
            self.history.lock().expect("quickchat lock").get(&k).cloned().unwrap_or_default()
        };
        // The child's output goes to files in a folder of this turn's own, gone when it ends (S-18).
        let scratch = crate::runtime::context::OriginFile::Scratch;
        let log_dir = self.ctx.origin_file(&turn.deployment_id, scratch).join(format!("quick-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&log_dir).map_err(|e| format!("로그 폴더를 만들 수 없습니다: {e}"))?;
        let _cleanup = RemoveOnDrop(log_dir.clone());
        let (progress, _rx) = tokio::sync::mpsc::unbounded_channel();
        // No folder for this origin: the turn's own empty one, never this process's.
        let cwd = turn.cwd.clone().unwrap_or_else(|| log_dir.display().to_string());
        let result = crate::runtime::transports::run(
            &runner,
            &turn.model,
            &turn.prompt,
            Some(&cwd),
            Arc::new(AtomicBool::new(false)),
            &messages,
            previous.as_deref(),
            crate::runtime::transports::LogPaths { stdout: log_dir.join("stdout.log"), stderr: log_dir.join("stderr.log") },
            progress,
        )
        .await?;
        if let Some(id) = result.session_id.as_deref().filter(|id| !id.is_empty()) {
            self.oneshot_ids.lock().expect("quickchat lock").insert(k.clone(), id.to_string());
        }
        // An empty answer is a failed turn, and the CLI's own last words are the reason.
        if result.text.trim().is_empty() {
            return Err(crate::runtime::transports::no_answer_reason(&log_dir.join("stderr.log")));
        }
        if !native {
            let mut history = self.history.lock().expect("quickchat lock");
            let thread = history.entry(k).or_default();
            thread.push(crate::runtime::transports::ChatMessage { role: "user".into(), content: turn.prompt.clone() });
            thread.push(crate::runtime::transports::ChatMessage { role: "assistant".into(), content: result.text.clone() });
        }
        Ok(result.text)
    }

    async fn ask_http(&self, turn: &ModelTurn, runner: &crate::runtime::runners::Runner) -> Result<String, String> {
        let k = key(&turn.deployment_id, &turn.conversation_id);
        let messages = self.history.lock().expect("quickchat lock").get(&k).cloned().unwrap_or_default();
        let (progress, _rx) = tokio::sync::mpsc::unbounded_channel();
        let result = crate::runtime::transports::run(
            runner,
            &turn.model,
            &turn.prompt,
            None,
            Arc::new(AtomicBool::new(false)),
            &messages,
            None,
            // An HTTP transport writes neither file.
            crate::runtime::transports::LogPaths { stdout: std::path::PathBuf::new(), stderr: std::path::PathBuf::new() },
            progress,
        )
        .await?;
        let mut history = self.history.lock().expect("quickchat lock");
        let thread = history.entry(k).or_default();
        thread.push(crate::runtime::transports::ChatMessage { role: "user".into(), content: turn.prompt.clone() });
        thread.push(crate::runtime::transports::ChatMessage { role: "assistant".into(), content: result.text.clone() });
        Ok(result.text)
    }
}

/// Removes a turn's own folder when the turn is over.
struct RemoveOnDrop(std::path::PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A resident session's own report that the turn failed, in the CLI's words (RLY-5-103): codex's
/// `error` line or failed `turn/completed`, claude's `result` with `is_error`. Anything else is not
/// a failure this reader can name.
fn error_of(inner: &serde_json::Value) -> Option<String> {
    let kind = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let text = |v: Option<&serde_json::Value>| {
        v.and_then(|m| m.as_str()).map(|m| m.trim().to_string()).filter(|m| !m.is_empty())
    };
    match kind {
        "codex" => {
            let method = inner.get("method").and_then(|v| v.as_str()).unwrap_or("");
            let params = inner.get("params")?;
            match method {
                "error" => text(params.get("error").and_then(|e| e.get("message"))),
                "turn/completed" => {
                    let turn = params.get("turn")?;
                    if turn.get("status").and_then(|v| v.as_str()) != Some("failed") {
                        return None;
                    }
                    text(turn.get("error").and_then(|e| e.get("message")))
                        .or_else(|| Some("러너가 이 턴을 실패로 끝냈습니다.".to_string()))
                }
                _ => None,
            }
        }
        "result" if inner.get("is_error").and_then(|v| v.as_bool()) == Some(true) => {
            text(inner.get("result")).or_else(|| Some("러너가 이 턴을 실패로 끝냈습니다.".to_string()))
        }
        _ => None,
    }
}

/// Folds one raw session event into the reply being read back: a CLI that streams sends its answer
/// as deltas and then again whole, and the deltas win (RLY-5-41), as the bridge's own rule.
fn read_reply(inner: &serde_json::Value, streamed: &mut bool, text: &mut String) {
    if crate::runtime::bridge::repeats_streamed(inner, streamed) {
        return;
    }
    if let Some((channel, chunk)) = crate::runtime::bridge::text_of(inner) {
        if channel == "assistant" {
            text.push_str(&chunk);
        }
    }
}

impl ModelRunner for RuntimeModelRunner {
    fn send<'a>(&'a self, turn: ModelTurn) -> QuickFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let runner = crate::runtime::runners::find(self.ctx.as_ref(), &turn.runner_id)
                .await
                .map_err(|e| e.message())?;
            match runner {
                crate::runtime::runners::Runner::Http(_) => self.ask_http(&turn, &runner).await,
                // A CLI with no resident-session protocol runs one process per turn (RLY-5-102).
                crate::runtime::runners::Runner::Cli(_) if crate::runtime::sessions::session_protocol(&runner).is_none() => {
                    self.ask_once(&turn, &runner).await
                }
                crate::runtime::runners::Runner::Cli(_) => {
                    let session_id = self.ensure_session(&turn).await?;
                    self.ask_session(&turn, &session_id).await
                }
            }
        })
    }

    fn interrupt<'a>(&'a self, deployment_id: String, conversation_id: String) -> QuickFuture<'a, ()> {
        Box::pin(async move {
            let Some(session_id) = self.session_of(&deployment_id, &conversation_id) else {
                return;
            };
            // Best effort: the loop's own flag is what ends the turn either way.
            let _ = crate::runtime::sessions::interrupt(self.sessions(), &deployment_id, &session_id).await;
        })
    }
}

/// [`JobDispatcher`] over the tracker's jobs — the same `dispatch` path `tracker.job.dispatch` takes.
///
/// The checkout comes from the project prefix through the workspace registry (`<orgId>/<PREFIX>`)
/// and `sandbox::root_for`, never from the directive: an approved proposal is a tracker record, and
/// a path inside one would be a way to name a directory from the server side (design §5).
pub struct RuntimeJobDispatcher {
    ctx: SharedRuntime,
    jobs: crate::tracker::jobs::store::JobStore,
}

impl RuntimeJobDispatcher {
    pub fn new(ctx: SharedRuntime, jobs: crate::tracker::jobs::store::JobStore) -> RuntimeJobDispatcher {
        RuntimeJobDispatcher { ctx, jobs }
    }
}

impl JobDispatcher for RuntimeJobDispatcher {
    fn dispatch<'a>(&'a self, spec: IssueWorkSpec) -> QuickFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let workspaces = crate::runtime::workspaces::load_all(self.ctx.as_ref(), &spec.deployment_id)
                .map_err(|e| e.message())?;
            let workspace = workspaces
                .iter()
                .find(|w| {
                    w.has_root()
                        && w.key.split_once('/').is_some_and(|(org, prefix)| {
                            (spec.org_id.is_empty() || org == spec.org_id) && prefix.eq_ignore_ascii_case(&spec.project_prefix)
                        })
                })
                .ok_or_else(|| {
                    coded_rejection(reject::WORKSPACE_NOT_FOUND, "이 프로젝트의 폴더가 이 컴퓨터에 등록되어 있지 않습니다.")
                })?;
            let root = crate::runtime::sandbox::root_for(self.ctx.as_ref(), &spec.deployment_id, &workspace.workspace_id)
                .await
                .map_err(crate::tracker::protocol::git::refusal)?;
            // A runner whose job form runs unasked needs this computer's yes, unless the page holds
            // it already; what would be refused anyway is refused before asking.
            crate::tracker::jobs::dispatch::admits(&self.jobs, &spec.deployment_id, spec.principal.as_deref(), &spec.issue_code).await?;
            let unrestricted_allowed = spec.unrestricted_allowed
                || match &spec.ask {
                    Some(ask) => {
                        crate::tracker::jobs::dispatch::ask_to_run(
                            &self.ctx,
                            ask,
                            crate::tracker::jobs::dispatch::Asked {
                                deployment_id: &spec.deployment_id,
                                principal: spec.principal.as_deref(),
                                runner_id: &spec.runner_id,
                                workspace_id: &workspace.workspace_id,
                                prompt: &spec.brief,
                            },
                        )
                        .await?
                    }
                    None => false,
                };
            let dispatched = crate::tracker::jobs::dispatch::dispatch(
                &self.ctx,
                &self.jobs,
                crate::tracker::jobs::dispatch::DispatchInput {
                    issue_code: spec.issue_code.clone(),
                    mode: crate::tracker::jobs::store::JobMode::Execute,
                    runner_id: spec.runner_id.clone(),
                    model: spec.model.clone(),
                    prompt: spec.brief.clone(),
                    cwd: Some(root.display().to_string()),
                    messages: Vec::new(),
                    previous_session_id: None,
                    deployment_id: spec.deployment_id.clone(),
                    workspace_id: Some(workspace.workspace_id.clone()),
                    principal: spec.principal.clone(),
                    unrestricted_allowed,
                },
            )
            .await?;
            Ok(dispatched.id)
        })
    }
}

/// [`Credential`] in the app: a server account's agent token (T3, `RuntimeContext::account_token`),
/// or a fresh token of the Standalone server this app runs (T2), which has no accounts.
pub struct RuntimeCredential {
    pub standalone_token: Option<Arc<dyn Fn(&str) -> Option<String> + Send + Sync>>,
}

impl Credential for RuntimeCredential {
    fn token(&self, ctx: &dyn RuntimeContext, origin: &str, principal: Option<&str>) -> Option<String> {
        if let Some(token) = self.standalone_token.as_ref().and_then(|token| token(origin)) {
            return Some(token);
        }
        let account = principal.filter(|p| !p.is_empty() && *p != crate::runtime::origins::LOCAL_ACCOUNT)?;
        ctx.account_token(origin, account)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_codex_error_line_names_the_failure_and_a_failed_turn_repeats_it() {
        let error_line = serde_json::json!({
            "type": "codex", "method": "error",
            "params": { "error": { "message": "Your workspace is out of credits. Add credits to continue.", "codexErrorInfo": "usageLimitExceeded" }, "willRetry": false }
        });
        assert_eq!(
            error_of(&error_line).as_deref(),
            Some("Your workspace is out of credits. Add credits to continue.")
        );

        let failed_turn = serde_json::json!({
            "type": "codex", "method": "turn/completed",
            "params": { "turn": { "id": "t1", "status": "failed", "error": { "message": "Your workspace is out of credits. Add credits to continue." } } }
        });
        assert!(error_of(&failed_turn).is_some());

        // A turn that completed is not a failure, whatever else it carries.
        let done = serde_json::json!({
            "type": "codex", "method": "turn/completed",
            "params": { "turn": { "id": "t1", "status": "completed", "items": [] } }
        });
        assert_eq!(error_of(&done), None);
    }

    /// Claude's `result` line says `is_error`; an ordinary result and an assistant message do not.
    #[test]
    fn a_claude_error_result_is_a_failure_and_ordinary_lines_are_not() {
        let failed = serde_json::json!({ "type": "result", "is_error": true, "result": "Credit balance is too low" });
        assert_eq!(error_of(&failed).as_deref(), Some("Credit balance is too low"));
        let fine = serde_json::json!({ "type": "result", "is_error": false, "result": "done" });
        assert_eq!(error_of(&fine), None);
        // The negative control: the reply reader's own input is never an error.
        let reply = serde_json::json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": "찾았습니다." }] } });
        assert_eq!(error_of(&reply), None);
    }

    /// RLY-5-41. The reply reader sees the raw CLI lines, not the bridge's output, so the
    /// streamed-then-whole shape of Claude Code has to be folded here too.
    #[test]
    fn a_streamed_reply_is_read_once_when_the_whole_message_follows() {
        let mut streamed = false;
        let mut text = String::new();
        for line in [
            serde_json::json!({ "type": "stream_event", "event": { "delta": { "text": "여기" } } }),
            serde_json::json!({ "type": "stream_event", "event": { "delta": { "text": "입니다." } } }),
            serde_json::json!({
                "type": "assistant",
                "message": { "content": [{ "type": "text", "text": "여기입니다." }] }
            }),
        ] {
            read_reply(&line, &mut streamed, &mut text);
        }
        assert_eq!(text, "여기입니다.");
    }

    /// A CLI that does not stream sends the whole message only, and that is the reply.
    #[test]
    fn an_unstreamed_reply_is_still_read() {
        let mut streamed = false;
        let mut text = String::new();
        read_reply(
            &serde_json::json!({
                "type": "assistant",
                "message": { "content": [{ "type": "text", "text": "찾았습니다." }] }
            }),
            &mut streamed,
            &mut text,
        );
        assert_eq!(text, "찾았습니다.");
    }

}
