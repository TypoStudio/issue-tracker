//! The quick-chat coordinator (RLY-3-6; IST-122 J) — the model↔tool loop, moved into the app. The
//! v1 app's `desktop/src-tauri/src/runtime/quickchat.rs`, run by the tracker beside the base.
//!
//! ## Where it sits in v2
//!
//! A quick chat is a base conversation whose `context.kind` is `quick`, which the tracker claims
//! (S1b, `FeatureProtocol::claims_context_kind`): the base creates its row, records its start
//! arguments, principal and context, writes the user's line and makes its attachments readable, and
//! then hands its `conversation.prompt` / `interrupt` / `stop` here instead of to a runner. The
//! events below are the base's (`turn.*`, `conversation.delta`, `runtime.error`) and the tracker's
//! own (`tracker.quick.proposal` / `navigate` / `tool-result` / `decided`, recorded with
//! `EventLog::record_feature`). Only the decisions are tracker commands
//! (`tracker.quick.approve`, `tracker.quick.start-issue-work`).
//!
//! v2's `conversation.prompt` has no `browserTabId`, so a `navigate_to` is addressed to the
//! command that asked (`targetCommandId`): only the tab that sent that prompt minted its id. A
//! decision still names its tab (`browserTabId` is a field of the tracker's own commands).
//!
//! The model's tool call is read out of its prose here (the base's own loop does not do that, S-13):
//! what it names goes to the tracker server's `/agent/intents`, where the run record, the dry-run
//! rule, the tool-call ceiling and the approval gate all are — never to anything on this computer.
//!
//! `web/src/utils/agentLocalLoop.ts` ran this loop in the browser tab: ask the model, read one
//! JSON tool call out of its reply, call the tracker's `/agent/intents`, feed the result back,
//! stop on an answer. Everything about it was correct except *where* it ran — a closed tab took
//! the loop with it, and the run it had opened on the server stayed open with nothing driving it.
//!
//! So the control flow below is the same one, line for line where it can be, and the three things
//! that change are all consequences of the move:
//!
//! 1. **The tab is not the loop.** [`QuickChat::prompt`] spawns the turn and answers immediately;
//!    what the browser then sees are protocol events (§4). Closing the tab cancels nothing —
//!    only `conversation.interrupt` does.
//! 2. **The app holds the credential.** Every tracker call carries `ctx.account_token`, the
//!    credential of the account this conversation runs as, rather than a token forwarded from a
//!    page. The endpoints and bodies are the browser's (`/agent/run/open`, `/agent/intents`,
//!    `/agent/run/:id/close`, `/agent/runs/:id/approve|reject`).
//!
//!    **The account is the conversation's** (IST-75). Several accounts can be connected to one
//!    server, so the credential is resolved from `conversations::account_of` — the account of the
//!    browser that started it — and never from "whichever signed in last". Nothing here derives an
//!    account from the token's claims, so a claimless `itk_` grant is not a special case.
//! 3. **One screen, not every screen.** A `navigate_to` belongs to the tab that asked
//!    (design §5), so `conversation.prompt` carries a `browserTabId` and the app puts it back on
//!    [`InnerEvent::QuickNavigate`] as `targetTabId`. Every other tab ignores it.
//!
//! ## What is *not* here
//!
//! The safety ceiling. `agentLocalLoop` says it plainly — a client-side step cap is a courtesy
//! stop, and the server's per-run tool count is the one that holds. That is still true with the
//! loop in the app: the app is now the thing that might loop, so [`QuickConfig::max_steps`] is
//! the same courtesy, and `RUN_TOOL_LIMIT` from the server is what actually ends a runaway.
//!
//! ## Approvals
//!
//! A write the model asks for is executed by the server as a preview and held. The proposals come
//! back when the run closes, each becomes a `quick.proposal` event, and `quick.approve` applies
//! them — **with this app's own login**, not with anything the browser holds, because the browser
//! never had it. The first decision wins; the second is `permission_already_decided`, the same
//! code and the same rule as a permission prompt (§3.3). A claim is not an outcome, though: an
//! apply the tracker refused is released again, because a change that did not happen must not hold
//! the decision that would have made it.
//!
//! `start_issue_work` is the one approved change that does not finish on the server: it launches
//! work on this computer. It has its own command so that two tabs watching the same approval
//! cannot launch it twice — the dedupe is on the `commandId`, so two tabs that somehow send the
//! same command run one job, and two tabs that send different ones are two deliberate requests.
//!
//! What RLY-5-2 adds is the other half of "첫 응답만 적용하고 다른 탭에는 결정 상태를 전달한다"
//! (design §8): a decision was only ever answered to the tab that sent it, so the second tab kept
//! an approval box open for a change already applied and found out by pressing it. Every settled
//! proposal now records a [`InnerEvent::QuickDecided`] on the conversation — once when the decision
//! is applied, once more with a `jobId` when an approved launch actually runs — and the refusal path
//! records nothing, because the decision happened once.

use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand_core::{OsRng, RngCore};

use crate::runtime::commands::coded_rejection;
use crate::runtime::context::RuntimeContext;
use crate::runtime::outbox::EventLog;
use crate::runtime::protocol::{reject, ConversationDelta, Decision, InnerEvent, RuntimeErrorEvent, TurnEnded, TurnStarted};
use crate::runtime::turns;

pub mod runner;

/// The `context.kind` of a quick conversation (`conversation.start{context:{kind:'quick'}}`).
pub const QUICK_KIND: &str = "quick";

/// The tracker's quick-chat events (`protocol/tracker/README.md`).
pub const EVENT_PROPOSAL: &str = "tracker.quick.proposal";
pub const EVENT_NAVIGATE: &str = "tracker.quick.navigate";
pub const EVENT_TOOL_RESULT: &str = "tracker.quick.tool-result";
pub const EVENT_DECIDED: &str = "tracker.quick.decided";

/// A future one of this module's traits returns. Same shape as `commands::BackendFuture` — one
/// boxed future does not justify pulling in `async-trait`.
pub type QuickFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// `runtime.error.code` for the courtesy stop. Named because the browser matches on it.
pub const CODE_STEP_CAP: &str = "quick_step_cap";
/// `runtime.error.code` — this app is not signed in to that server, so no tracker call can be made.
pub const CODE_NOT_SIGNED_IN: &str = "quick_not_signed_in";
/// `runtime.error.code` — the model could not be reached or refused.
pub const CODE_MODEL: &str = "quick_model_error";
/// `runtime.error.code` — the tracker refused the run itself (not one tool call).
pub const CODE_TRACKER: &str = "quick_tracker_error";
/// `command.rejected.code` — a `quick.*` command for a conversation that is not a quick chat.
pub const CODE_NOT_QUICK: &str = "quick_not_a_quick_conversation";
/// `command.rejected.code` — no such proposal under this `(deployment, conversation)`. One code
/// for "never existed" and "another conversation's", for the reason `workspace_not_found` is (D8).
pub const CODE_PROPOSAL_NOT_FOUND: &str = "quick_proposal_not_found";
/// `command.rejected.code` — `quick.start-issue-work` for a proposal nobody approved.
pub const CODE_NOT_APPROVED: &str = "quick_proposal_not_approved";

/// The ceilings one turn runs under.
#[derive(Debug, Clone, Copy)]
pub struct QuickConfig {
    /// Matches `agentLocalLoop`'s `MAX_STEPS`. A courtesy stop — see the module note.
    pub max_steps: usize,
    /// Stop once the model has produced this many characters of reply across the turn. `None`
    /// leaves it to the runner's own limits. Characters rather than tokens: the app does not
    /// tokenise, and a cap it cannot measure would be a number that never fires.
    pub max_reply_chars: Option<usize>,
    /// How long one model call may take before the turn is abandoned.
    pub model_timeout: Duration,
}

impl Default for QuickConfig {
    fn default() -> QuickConfig {
        QuickConfig {
            max_steps: 12,
            max_reply_chars: None,
            model_timeout: Duration::from_secs(300),
        }
    }
}

// ---------------------------------------------------------------------------
// The tracker server
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrackerApiError {
    /// Could not be asked. Says nothing about whether the call would have been allowed.
    Unreachable(String),
    /// Answered, and the answer was no. `code` is the server's `error.code` when it sent one.
    Refused { status: u16, code: Option<String>, message: String },
}

impl TrackerApiError {
    /// The one refusal the loop acts on rather than reports: the server's per-run tool ceiling.
    pub fn is_tool_limit(&self) -> bool {
        matches!(self, TrackerApiError::Refused { code: Some(code), .. } if code == "RUN_TOOL_LIMIT")
    }

    pub fn message(&self) -> String {
        match self {
            TrackerApiError::Unreachable(e) => e.clone(),
            TrackerApiError::Refused { message, .. } => message.clone(),
        }
    }
}

impl std::fmt::Display for TrackerApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message())
    }
}

/// One tool the run offers, as `/agent/run/open` describes it.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// The server writes this one field in snake_case (`intentRunner.getToolDefinitions`), so the
    /// struct's camelCase renaming looked for `inputSchema`, found nothing and left it `null` —
    /// every tool reached the model as `입력 스키마: null` and it had to guess the arguments.
    /// The alias keeps a camelCase spelling working if the server ever changes its mind.
    #[serde(default, rename = "input_schema", alias = "inputSchema")]
    pub input_schema: serde_json::Value,
}

/// What `/agent/run/open` answers.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedRun {
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub tools: Vec<ToolSpec>,
}

/// One held write, as `/agent/run/:id/close` hands it back.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalRecord {
    pub tool: String,
    #[serde(default)]
    pub input: serde_json::Value,
    #[serde(default)]
    pub preview: serde_json::Value,
}

/// One change the server applied on approval.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedChange {
    pub tool: String,
    #[serde(default)]
    pub result: serde_json::Value,
}

/// What every tracker call carries: which server, and the login this app made to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackerAuth {
    pub deployment_id: String,
    /// The credential from `ctx.account_token`, for the conversation's account. Never an event
    /// field, never a log line.
    pub token: String,
    pub org_id: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OpenRunRequest {
    pub auth: TrackerAuth,
    pub question: String,
    pub context: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct IntentRequest {
    pub auth: TrackerAuth,
    pub intent: String,
    pub params: serde_json::Value,
    pub run_id: Option<String>,
    /// Derived from the command and the step number, so a retry of the same step is the same
    /// call rather than a second one (`api/src/middleware/idempotencyMiddleware.js`).
    pub idempotency_key: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct IntentOutcome {
    pub result: serde_json::Value,
    /// The server ran the write as a preview and is holding it. Its decision, not the caller's.
    pub awaiting_approval: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CloseRunRequest {
    pub auth: TrackerAuth,
    pub run_id: String,
    pub answer: String,
    pub steps: Vec<StepRecord>,
    /// `answer` | `max_steps` | `server_limit` | `interrupted`.
    pub stopped_by: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StepRecord {
    pub tool: String,
    pub input: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApplyRequest {
    pub auth: TrackerAuth,
    pub run_id: String,
    pub decision: Decision,
    pub reason: Option<String>,
    pub idempotency_key: String,
}

/// The tracker calls a quick chat makes. A trait so the loop can be tested without a server, and
/// so the one HTTP implementation stays the only place a token meets a URL.
pub trait TrackerApi: Send + Sync {
    fn open_run<'a>(&'a self, request: OpenRunRequest) -> QuickFuture<'a, Result<OpenedRun, TrackerApiError>>;
    fn call_intent<'a>(&'a self, request: IntentRequest) -> QuickFuture<'a, Result<IntentOutcome, TrackerApiError>>;
    fn close_run<'a>(&'a self, request: CloseRunRequest) -> QuickFuture<'a, Result<Vec<ProposalRecord>, TrackerApiError>>;
    /// `approve` or `reject`, decided by [`ApplyRequest::decision`].
    fn apply_run<'a>(&'a self, request: ApplyRequest) -> QuickFuture<'a, Result<Vec<AppliedChange>, TrackerApiError>>;
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

/// What the loop hands the model for one step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelTurn {
    pub deployment_id: String,
    pub conversation_id: String,
    pub runner_id: String,
    pub model: String,
    pub mode: String,
    /// Step 0 carries the system preamble and the tool catalogue; every later step carries a tool
    /// result. Same arrangement as `agentLocalLoop`: the CLI session holds the preamble, so it is
    /// paid once per conversation rather than once per turn.
    pub prompt: String,
    pub step: usize,
    /// The directory the runner works in (IST-6): the checkout of the workspace or the folder the
    /// conversation was started with, already resolved on this side. `None` is the app's default.
    pub cwd: Option<String>,
    /// The conversation's workspace, which a resident session derives its folder from (S-29).
    pub workspace_id: Option<String>,
    /// Whether this turn may spawn a one-shot CLI in its unrestricted form (plan §3.3).
    pub unrestricted_allowed: bool,
    /// IST-111 — the conversation's thinking effort, from its start record. `None` is the runner's
    /// own default. Read when the resident session is started; a pick made while it lives reaches it
    /// through `conversation.set-effort`.
    pub effort: Option<String>,
}

/// One prompt in, one assistant reply out.
///
/// The loop does not care which transport answered — a resident CLI session or an HTTP endpoint —
/// which is the same split `agentLocalLoop`'s `send` had, for the same reason.
pub trait ModelRunner: Send + Sync {
    fn send<'a>(&'a self, turn: ModelTurn) -> QuickFuture<'a, Result<String, String>>;
    /// Stops whatever the runner has in flight for this conversation. Best effort: the loop's own
    /// cancellation flag is what guarantees the turn ends.
    fn interrupt<'a>(&'a self, deployment_id: String, conversation_id: String) -> QuickFuture<'a, ()>;
}

// ---------------------------------------------------------------------------
// Launching approved issue work
// ---------------------------------------------------------------------------

/// What an approved `start_issue_work` asks this computer to do.
#[derive(Debug, Clone)]
pub struct IssueWorkSpec {
    pub deployment_id: String,
    pub issue_code: String,
    pub project_prefix: String,
    pub runner_id: String,
    pub model: String,
    /// The opening brief. Built from the directive the server applied — never from a path.
    pub brief: String,
    /// The conversation's organisation: the project's workspace is `<orgId>/<PREFIX>`.
    pub org_id: String,
    /// The conversation's account, which the job is recorded under (IST-75).
    pub principal: Option<String>,
    /// Whether the conversation's page holds what an unrestricted one-shot form needs (plan §3.3).
    pub unrestricted_allowed: bool,
    /// Where this computer's yes is asked for a runner whose job form runs unasked, when the page
    /// does not hold it already (`jobs::dispatch::ask_to_run`). `None` asks nothing, and such a
    /// runner is refused.
    pub ask: Option<crate::runtime::permissions::NativeAsk>,
}

/// What one `quick.start-issue-work` launched. One job for `start_issue_work`, one per issue for
/// `start_issues_work` (never empty — a batch that started nothing is an error).
struct Launched {
    job_ids: Vec<String>,
    /// `{ issueCode, error }` per issue that did not start, the server's refusals included.
    failed: Vec<serde_json::Value>,
}

/// Where `quick.start-issue-work` ends up. A trait for the same reason [`TrackerApi`] is one: a
/// test about "one job, not two" must not spawn a CLI to prove it.
pub trait JobDispatcher: Send + Sync {
    fn dispatch<'a>(&'a self, spec: IssueWorkSpec) -> QuickFuture<'a, Result<String, String>>;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/// One proposal this app is holding for a decision.
#[derive(Debug, Clone)]
struct HeldProposal {
    run_id: String,
    /// Position within the run, as `/close` listed it. The server applies a run's proposals in
    /// this order, so it is what pairs an applied result with its proposal.
    index: usize,
    tool: String,
    input: serde_json::Value,
    /// `None` until a decision lands. First one wins (§3.3).
    decision: Option<Decision>,
    /// What the server said it did, once approved. `start_issue_work` reads its directive from
    /// here rather than from the preview: the preview predicted an issue code, this one has it.
    applied: Option<serde_json::Value>,
}

#[derive(Default)]
struct ConversationState {
    /// Set by `conversation.interrupt`. The loop reads it between every step and on both sides of
    /// the model call, exactly as the browser store's `cancelRequested` did.
    cancel: Arc<AtomicBool>,
    running: bool,
    proposals: HashMap<String, HeldProposal>,
}

/// The coordinator. One per app; every conversation of every server runs through it (D8: the key
/// is the `(deployment, conversation)` pair).
pub struct QuickChat {
    ctx: Arc<dyn RuntimeContext>,
    log: EventLog,
    api: Arc<dyn TrackerApi>,
    model: Arc<dyn ModelRunner>,
    jobs: Arc<dyn JobDispatcher>,
    credential: Arc<dyn Credential>,
    config: QuickConfig,
    state: Mutex<HashMap<(String, String), ConversationState>>,
    /// `(deployment, commandId)` of every `quick.start-issue-work` already carried out, with the
    /// job it produced. This is what makes "동일한 명령 ID로 한 번만" true even when two tabs are
    /// watching the same approval.
    dispatched: Mutex<Dispatched>,
    /// Commands seen but not finished, so two tabs racing the same id cannot both dispatch.
    in_flight: Mutex<HashSet<(String, String)>>,
}

/// What `conversation.prompt` carries into a quick conversation.
#[derive(Debug, Clone)]
pub struct PromptInput {
    pub command_id: String,
    pub text: String,
    /// The tab a `navigate_to` of this turn moves (design §5), when the turn came from a decision
    /// that named its tab. A typed prompt names none: its `command_id` is the address instead
    /// (`targetCommandId`), which only the tab that sent it knows. Neither — and the event reaches
    /// nobody, which is the safe direction: moving every open tab because one asked is worse.
    pub browser_tab_id: Option<String>,
    /// The command whose sender a `navigate_to` of this turn moves (`targetCommandId`).
    pub target_command_id: Option<String>,
    /// The prompt's attachments, readable for as long as this turn runs (S-18).
    pub attachments: Option<Arc<crate::runtime::attachments::TurnCopies>>,
    /// Whether the sending page holds what an unrestricted one-shot CLI needs (plan §3.3).
    pub unrestricted_allowed: bool,
}

impl QuickChat {
    pub fn new(
        ctx: Arc<dyn RuntimeContext>,
        api: Arc<dyn TrackerApi>,
        model: Arc<dyn ModelRunner>,
        jobs: Arc<dyn JobDispatcher>,
        credential: Arc<dyn Credential>,
    ) -> QuickChat {
        QuickChat::with_config(ctx, api, model, jobs, credential, QuickConfig::default())
    }

    pub fn with_config(
        ctx: Arc<dyn RuntimeContext>,
        api: Arc<dyn TrackerApi>,
        model: Arc<dyn ModelRunner>,
        jobs: Arc<dyn JobDispatcher>,
        credential: Arc<dyn Credential>,
        config: QuickConfig,
    ) -> QuickChat {
        QuickChat {
            log: EventLog::new(Arc::clone(&ctx)),
            ctx,
            api,
            model,
            jobs,
            credential,
            config,
            state: Mutex::new(HashMap::new()),
            dispatched: Mutex::new(Dispatched::default()),
            in_flight: Mutex::new(HashSet::new()),
        }
    }

    /// Where this coordinator's tracker credentials come from — the conversation's account, or the
    /// Standalone server's own — shared with the uploads of a conversation's files (IST-53).
    pub fn credential(&self) -> Arc<dyn Credential> {
        Arc::clone(&self.credential)
    }

    /// Whether a turn of this conversation is in flight. For `wait_for_idle` and for the tests.
    pub fn is_running(&self, deployment_id: &str, conversation_id: &str) -> bool {
        self.state
            .lock()
            .expect("quickchat lock")
            .get(&key(deployment_id, conversation_id))
            .is_some_and(|s| s.running)
    }

    /// Blocks until the conversation has no turn in flight, or the deadline passes.
    ///
    /// The loop runs as its own task — that is the whole point of the ticket — so a caller that
    /// needs the turn's events (a test, a shutdown) has to be able to wait for it.
    pub async fn wait_for_idle(&self, deployment_id: &str, conversation_id: &str, timeout: Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        while std::time::Instant::now() < deadline {
            if !self.is_running(deployment_id, conversation_id) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        !self.is_running(deployment_id, conversation_id)
    }

    /// Starts a turn and answers at once (§4.2: accepted is not completed).
    ///
    /// Deliberately not awaited: a turn is minutes of model calls and tool round trips, and the
    /// command that started it is answered over one loopback request. Holding that request open
    /// would make the browser's timeout the loop's lifetime, which is the arrangement this ticket
    /// exists to end.
    pub fn prompt(
        self: &Arc<Self>,
        deployment_id: &str,
        conversation_id: &str,
        input: PromptInput,
    ) -> Result<serde_json::Value, String> {
        let turn_id = self.start_turn(deployment_id, conversation_id, input, false)?;
        Ok(serde_json::json!({ "accepted": true, "turnId": turn_id }))
    }

    /// Claims the conversation and spawns one turn of the loop. `synthetic` marks a turn this app
    /// started itself (the report after an approval) rather than one the user typed: its text goes
    /// to the model as-is instead of as a `[user]` line.
    fn start_turn(
        self: &Arc<Self>,
        deployment_id: &str,
        conversation_id: &str,
        input: PromptInput,
        synthetic: bool,
    ) -> Result<String, String> {
        let turn_id = new_id("turn_");
        let cancel = {
            let mut state = self.state.lock().expect("quickchat lock");
            let entry = state.entry(key(deployment_id, conversation_id)).or_default();
            if entry.running {
                return Err(coded_rejection(
                    reject::PREEMPTED,
                    "이 대화의 이전 질문이 아직 끝나지 않았습니다.",
                ));
            }
            entry.running = true;
            // A fresh flag per turn: an interrupt of the previous turn must not cancel this one.
            entry.cancel = Arc::new(AtomicBool::new(false));
            Arc::clone(&entry.cancel)
        };

        let me = Arc::clone(self);
        let deployment = deployment_id.to_string();
        let conversation = conversation_id.to_string();
        let started = turn_id.clone();
        tokio::spawn(async move {
            me.clone()
                .run_turn(&deployment, &conversation, input, &started, cancel, synthetic)
                .await;
            if let Some(entry) = me
                .state
                .lock()
                .expect("quickchat lock")
                .get_mut(&key(&deployment, &conversation))
            {
                entry.running = false;
            }
        });

        Ok(turn_id)
    }

    /// Awaits one model call under [`QuickConfig::model_timeout`], not counting the time a
    /// permission prompt of this conversation waits on the user (IST-22).
    ///
    /// A CLI that asked a question is blocked until it is answered, and a prompt no longer expires.
    /// Timing out here would end the turn while the question is still on screen — the late answer
    /// would then resume a CLI whose reply nobody reads, and the next message would queue behind it.
    /// So when the limit passes with a prompt open, the clock starts again. `None` is the timeout.
    async fn within_model_timeout<T>(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        reply: impl Future<Output = T>,
    ) -> Option<T> {
        let permissions = crate::runtime::permissions::PermissionTable::new(Arc::clone(&self.ctx));
        let mut reply = std::pin::pin!(reply);
        loop {
            match tokio::time::timeout(self.config.model_timeout, &mut reply).await {
                Ok(value) => return Some(value),
                Err(_) => {
                    let waiting = permissions
                        .pending(deployment_id, conversation_id)
                        .is_ok_and(|open| !open.is_empty());
                    if !waiting {
                        return None;
                    }
                }
            }
        }
    }

    /// Ends the turn in flight. The runner is interrupted and the loop stops at its next check —
    /// the same two halves the browser store had, now on this side of the wire.
    pub async fn interrupt(&self, deployment_id: &str, conversation_id: &str) -> Result<serde_json::Value, String> {
        let cancel = self
            .state
            .lock()
            .expect("quickchat lock")
            .get(&key(deployment_id, conversation_id))
            .map(|s| Arc::clone(&s.cancel));
        let Some(cancel) = cancel else {
            return Ok(serde_json::json!({ "interrupted": false }));
        };
        cancel.store(true, Ordering::SeqCst);
        self.model
            .interrupt(deployment_id.to_string(), conversation_id.to_string())
            .await;
        Ok(serde_json::json!({ "interrupted": true }))
    }

    /// Applies a held proposal with **this app's** login, or refuses it.
    ///
    /// The claim is taken before the server is called, so two tabs answering at once cannot both
    /// reach `/approve`: the second reads a decision already recorded and is refused with the same
    /// code a second permission answer gets (§3.3).
    ///
    /// The claim is on **this proposal**, not on its run. The server still applies the whole run —
    /// that is what `/agent/runs/:id/approve` does — so on success every proposal it reports as
    /// applied is settled too, paired by position (the server applies them in `/close` order). A
    /// sibling the server did not report stays answerable.
    ///
    /// An approval that applied something is followed by one more turn of the loop whose prompt is
    /// the applied results, so the model can report what was done rather than stopping at the
    /// preview it last saw ("아직 적용되지 않았다"). That turn is an ordinary turn — `turn.started`,
    /// deltas, `turn.ended`, its own server run, tools allowed. The protocol has no way to mark a
    /// turn as app-started rather than user-typed, and no user-message event exists to suppress: a
    /// browser draws the question row from its own `ask()`, so this turn arrives in every tab as a
    /// turn no tab asked (the foreign-turn row), never as text the user wrote.
    ///
    /// `tab_id` is the tab that pressed the button, echoed on `quick.decided` (RLY-5-2) so the
    /// other tabs can tell somebody else's decision from their own answer landing. `None` from a
    /// caller that did not say — the event still goes out, because the tabs that have to hear it
    /// are exactly the ones that did not send this command.
    ///
    /// **Only a successful apply settles the proposal.** The claim is taken first because that is
    /// what makes two tabs one decision, but a claim is not an outcome: when the tracker refuses or
    /// the login is gone, the run was *not* applied, and leaving the claim standing would leave
    /// every tab holding a box whose only possible answer is `permission_already_decided` — a
    /// change that never happened, unretryable, with the refusal visible only to whoever pressed
    /// the button. So the claim is released and the failure is recorded as a
    /// `quick.tool-result { ok: false }` for every tab to read, and the next press is a real
    /// attempt again.
    pub async fn approve(
        self: &Arc<Self>,
        deployment_id: &str,
        conversation_id: &str,
        proposal_id: &str,
        decision: Decision,
        tab_id: Option<&str>,
    ) -> Result<serde_json::Value, String> {
        let (run_id, tool) = {
            let mut state = self.state.lock().expect("quickchat lock");
            let entry = state
                .get_mut(&key(deployment_id, conversation_id))
                .ok_or_else(not_found)?;
            let held = entry.proposals.get_mut(proposal_id).ok_or_else(not_found)?;
            if held.decision.is_some() {
                return Err(coded_rejection(
                    reject::PERMISSION_ALREADY_DECIDED,
                    "이 제안은 이미 다른 화면에서 처리되었습니다.",
                ));
            }
            held.decision = Some(decision);
            (held.run_id.clone(), held.tool.clone())
        };

        // Both failures below are "the run was not applied", so both undo the claim. The login is
        // read after the claim rather than before it for the same reason the apply is: a second tab
        // must be refused from the moment the first one is acting, and a refusal that changes
        // nothing has to leave nothing changed.
        let applied = match self
            .apply(deployment_id, conversation_id, proposal_id, &run_id, decision)
            .await
        {
            Ok(applied) => applied,
            Err(message) => {
                self.release(deployment_id, conversation_id, &run_id, Some(proposal_id));
                self.tool_error(deployment_id, conversation_id, proposal_id, &tool, &message);
                return Err(coded_rejection(CODE_TRACKER, message));
            }
        };

        // Settle what the server reports it did. `applied_ids[i]` is the proposal `applied[i]`
        // belongs to — by position, and only when the tool agrees, so two held writes of the same
        // tool each get their own result instead of both getting the last one.
        let applied_ids: Vec<Option<String>> = {
            let mut state = self.state.lock().expect("quickchat lock");
            match state.get_mut(&key(deployment_id, conversation_id)) {
                None => vec![None; applied.len()],
                Some(entry) => {
                    let mut run: Vec<(&String, &mut HeldProposal)> = entry
                        .proposals
                        .iter_mut()
                        .filter(|(_, p)| p.run_id == run_id)
                        .collect();
                    run.sort_by_key(|(_, p)| p.index);
                    if decision == Decision::Deny {
                        // `/reject` ends the whole run; nothing of it can be applied any more.
                        for (_, held) in run.iter_mut() {
                            held.decision = Some(Decision::Deny);
                        }
                    }
                    applied
                        .iter()
                        .enumerate()
                        .map(|(i, change)| match run.get_mut(i) {
                            Some((id, held)) if held.tool == change.tool => {
                                held.decision = Some(decision);
                                held.applied = Some(change.result.clone());
                                Some((*id).clone())
                            }
                            _ => None,
                        })
                        .collect()
                }
            }
        };

        // RLY-5-2. The decision itself, once, on the conversation every tab is subscribed to.
        //
        // Recorded here rather than next to the claim so that it says what *happened*: a claim the
        // server then refuses would otherwise have told the other tabs a change had been applied
        // that was not. The refused second answer returns above and records nothing — one decision,
        // one event.
        self.feature_event(
            deployment_id,
            conversation_id,
            EVENT_DECIDED,
            decided_fields(proposal_id, decision, tab_id, None),
        );

        // Both tabs learn what happened from the stream rather than from their own request — the
        // one that did not press the button has to see the outcome too.
        for (change, id) in applied.iter().zip(&applied_ids) {
            self.feature_event(
                deployment_id,
                conversation_id,
                EVENT_TOOL_RESULT,
                tool_result_fields(id.as_deref().unwrap_or(proposal_id), true, applied_summary(&change.tool)),
            );
        }

        if decision == Decision::Allow && !applied.is_empty() {
            let followup = PromptInput {
                command_id: new_id("cmd_"),
                text: applied_prompt(&applied),
                // The tab that approved is the one a `navigate_to` in the report may move.
                browser_tab_id: tab_id.map(str::to_string),
                target_command_id: None,
                attachments: None,
                unrestricted_allowed: false,
            };
            if let Err(e) = self.start_turn(deployment_id, conversation_id, followup, true) {
                // Another turn already holds the conversation; the change is applied either way.
                eprintln!("[relay] quick chat completion report not started: {e}");
            }
        }

        Ok(serde_json::json!({
            "decision": decision,
            "applied": applied.iter().map(|c| c.tool.clone()).collect::<Vec<_>>(),
        }))
    }

    /// The apply itself: the login, then `/agent/runs/:id/approve`. Its error is the tracker's own
    /// message, not a coded rejection — the caller needs the bare text for the event summary.
    async fn apply(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        proposal_id: &str,
        run_id: &str,
        decision: Decision,
    ) -> Result<Vec<AppliedChange>, String> {
        let auth = self.auth(deployment_id, conversation_id)?;
        self.api
            .apply_run(ApplyRequest {
                auth,
                run_id: run_id.to_string(),
                decision,
                reason: None,
                // The decision is taken once; a resend of the same command must not apply twice.
                idempotency_key: format!("quick-apply-{proposal_id}"),
            })
            .await
            .map_err(|e| e.message())
    }

    /// Puts proposals of a run back to undecided, after an apply or a launch that did not happen —
    /// just `only` when given, else every proposal of the run.
    fn release(&self, deployment_id: &str, conversation_id: &str, run_id: &str, only: Option<&str>) {
        let mut state = self.state.lock().expect("quickchat lock");
        let Some(entry) = state.get_mut(&key(deployment_id, conversation_id)) else {
            return;
        };
        for (id, held) in entry.proposals.iter_mut() {
            if held.run_id == run_id && only.is_none_or(|only| only == id) {
                held.decision = None;
            }
        }
    }

    /// Launches the work an approved `start_issue_work` describes — once per `commandId`.
    ///
    /// A launch that really happened is recorded as a second `quick.decided`, this one carrying the
    /// `jobId` (RLY-5-2): the other tab has to stop offering a button that would do nothing but
    /// read back "duplicate". A duplicate records nothing, so the count of events equals the count
    /// of jobs.
    pub async fn start_issue_work(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        proposal_id: &str,
        command_id: &str,
        tab_id: Option<&str>,
        unrestricted_allowed: bool,
        ask: Option<crate::runtime::permissions::NativeAsk>,
    ) -> Result<serde_json::Value, String> {
        let dedupe_key = key(deployment_id, command_id);
        if let Some(job_id) = self.dispatched.lock().expect("quickchat lock").get(&dedupe_key) {
            return Ok(serde_json::json!({ "jobId": job_id, "duplicate": true }));
        }
        if !self
            .in_flight
            .lock()
            .expect("quickchat lock")
            .insert(dedupe_key.clone())
        {
            // Another tab's copy of the same command is mid-dispatch. Answering "duplicate" is the
            // §3.4 answer for a command already being executed.
            return Ok(serde_json::json!({ "jobId": serde_json::Value::Null, "duplicate": true }));
        }

        let outcome = self
            .dispatch_issue_work(deployment_id, conversation_id, proposal_id, unrestricted_allowed, ask)
            .await;
        self.in_flight.lock().expect("quickchat lock").remove(&dedupe_key);
        let launched = outcome?;
        // A batch records its first job: the event only has to tell the other tabs the launch
        // happened, and the command result below carries every job.
        let job_id = launched.job_ids[0].clone();
        self.dispatched
            .lock()
            .expect("quickchat lock")
            .insert(dedupe_key, job_id.clone());
        // The launch is the approval being carried out, so it says `allow` rather than inventing a
        // third decision word for it.
        self.feature_event(
            deployment_id,
            conversation_id,
            EVENT_DECIDED,
            decided_fields(proposal_id, Decision::Allow, tab_id, Some(&job_id)),
        );
        Ok(serde_json::json!({
            "jobId": job_id,
            "jobIds": launched.job_ids,
            "failed": launched.failed,
            "duplicate": false,
        }))
    }

    async fn dispatch_issue_work(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        proposal_id: &str,
        unrestricted_allowed: bool,
        ask: Option<crate::runtime::permissions::NativeAsk>,
    ) -> Result<Launched, String> {
        let (directive, tool, run_id) = {
            let state = self.state.lock().expect("quickchat lock");
            let entry = state.get(&key(deployment_id, conversation_id)).ok_or_else(not_found)?;
            let held = entry.proposals.get(proposal_id).ok_or_else(not_found)?;
            if held.decision != Some(Decision::Allow) {
                return Err(coded_rejection(
                    CODE_NOT_APPROVED,
                    "승인되지 않은 제안은 실행할 수 없습니다.",
                ));
            }
            (
                held.applied.clone().unwrap_or_else(|| held.input.clone()),
                held.tool.clone(),
                held.run_id.clone(),
            )
        };
        let launched = self
            .launch(deployment_id, conversation_id, &tool, &directive, unrestricted_allowed, ask)
            .await;
        if launched.is_err() {
            // Same rule as a refused apply: a launch that did not happen must not hold the decision.
            // The browser retries by approving again (the first proposal of the run) and then
            // launching, so the whole run is released; the repeated `/approve` carries the same
            // idempotency key and is answered from the server's record rather than applied twice.
            self.release(deployment_id, conversation_id, &run_id, None);
        }
        launched
    }

    /// The launch half of [`Self::dispatch_issue_work`], once the approval has been checked.
    async fn launch(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        tool: &str,
        directive: &serde_json::Value,
        unrestricted_allowed: bool,
        ask: Option<crate::runtime::permissions::NativeAsk>,
    ) -> Result<Launched, String> {
        match tool {
            "start_issue_work" => {
                let job_id = self.dispatch_one(deployment_id, conversation_id, directive, unrestricted_allowed, ask).await?;
                Ok(Launched { job_ids: vec![job_id], failed: Vec::new() })
            }
            // IST-19. One job per issue the server resolved; an issue that fails here does not stop
            // the rest, and the ones the server already refused travel back with ours.
            "start_issues_work" => {
                let mut failed = directive
                    .get("failed")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let started = directive
                    .get("started")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut job_ids = Vec::new();
                for one in &started {
                    match self.dispatch_one(deployment_id, conversation_id, one, unrestricted_allowed, ask.clone()).await {
                        Ok(job_id) => job_ids.push(job_id),
                        Err(error) => failed.push(serde_json::json!({
                            "issueCode": string_at(one, "issueCode"),
                            "error": error,
                        })),
                    }
                }
                if job_ids.is_empty() {
                    return Err(coded_rejection(
                        CODE_PROPOSAL_NOT_FOUND,
                        "시작할 수 있는 이슈가 없습니다.",
                    ));
                }
                Ok(Launched { job_ids, failed })
            }
            _ => Err(coded_rejection(
                CODE_PROPOSAL_NOT_FOUND,
                "이 제안은 작업 시작 제안이 아닙니다.",
            )),
        }
    }

    /// One issue's directive as one job.
    async fn dispatch_one(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        directive: &serde_json::Value,
        unrestricted_allowed: bool,
        ask: Option<crate::runtime::permissions::NativeAsk>,
    ) -> Result<String, String> {
        let start = self.start_meta(deployment_id, conversation_id);
        let issue_code = string_at(directive, "issueCode");
        if issue_code.is_empty() {
            return Err(coded_rejection(CODE_PROPOSAL_NOT_FOUND, "이슈 코드가 없습니다."));
        }
        let prefix = {
            let named = string_at(directive, "projectPrefix");
            if named.is_empty() {
                issue_code.split('-').next().unwrap_or_default().to_string()
            } else {
                named
            }
        };
        let model = {
            let named = string_at(directive, "model");
            if named.is_empty() { start.model.clone() } else { named }
        };

        self.jobs
            .dispatch(IssueWorkSpec {
                deployment_id: deployment_id.to_string(),
                issue_code: issue_code.clone(),
                project_prefix: prefix,
                runner_id: start.runner_id.clone(),
                model,
                brief: issue_brief(directive, &issue_code),
                org_id: org_of(&start),
                principal: start.principal.clone(),
                unrestricted_allowed,
                ask,
            })
            .await
    }

    // ---- the loop ----

    async fn run_turn(
        self: Arc<Self>,
        deployment_id: &str,
        conversation_id: &str,
        input: PromptInput,
        turn_id: &str,
        cancel: Arc<AtomicBool>,
        synthetic: bool,
    ) {
        let revision = self.revision(deployment_id, conversation_id);
        self.record(
            deployment_id,
            conversation_id,
            InnerEvent::TurnStarted(TurnStarted {
                conversation_id: conversation_id.to_string(),
                generation: 0,
                seq: 0,
                emitted_at_ms: 0,
                turn_id: turn_id.to_string(),
                command_id: input.command_id.clone(),
                role: "assistant".into(),
                revision,
            }),
        );

        let outcome = self
            .drive(deployment_id, conversation_id, &input, turn_id, &cancel, synthetic)
            .await;

        self.record(
            deployment_id,
            conversation_id,
            InnerEvent::TurnEnded(TurnEnded {
                conversation_id: conversation_id.to_string(),
                generation: 0,
                seq: 0,
                emitted_at_ms: 0,
                turn_id: turn_id.to_string(),
                command_id: input.command_id,
                outcome: outcome.into(),
                revision: self.revision(deployment_id, conversation_id),
                usage: None,
            }),
        );
    }

    /// The loop itself. Returns §4.2's `turn.ended.outcome`.
    async fn drive(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        input: &PromptInput,
        turn_id: &str,
        cancel: &AtomicBool,
        synthetic: bool,
    ) -> &'static str {
        let Some(auth) = self.auth(deployment_id, conversation_id).ok() else {
            self.fail(
                deployment_id,
                conversation_id,
                &input.command_id,
                CODE_NOT_SIGNED_IN,
                "이 서버에 로그인되어 있지 않아 빠른대화를 실행할 수 없습니다.",
            );
            return "failed";
        };
        let start = self.start_meta(deployment_id, conversation_id);
        let cwd = match self.working_dir(deployment_id, &start.workspace_id).await {
            Ok(cwd) => cwd,
            Err((code, message)) => {
                self.fail(deployment_id, conversation_id, &input.command_id, code, &message);
                return "failed";
            }
        };
        // The project the conversation works in, by prefix — the server reads `projectId` as an id
        // or a prefix, and a `wks_` id means nothing to it. A project's workspace is keyed
        // `<orgId>/<PREFIX>`; the quick chat's own folder (`quick/<orgId>`) names no project.
        let project = crate::runtime::workspaces::resolve(self.ctx.as_ref(), deployment_id, &start.workspace_id)
            .ok()
            .and_then(|w| project_prefix_of(&w.key));

        let opened = match self
            .api
            .open_run(OpenRunRequest {
                auth: auth.clone(),
                question: input.text.clone(),
                context: serde_json::json!({ "projectId": project }),
            })
            .await
        {
            Ok(opened) => opened,
            Err(e) => {
                self.fail(deployment_id, conversation_id, &input.command_id, CODE_TRACKER, &e.message());
                return "failed";
            }
        };

        let mut prompt = if synthetic {
            opening_prompt(&opened, &input.text)
        } else {
            opening_prompt(&opened, &format!("[user] {}", input.text))
        };
        let mut steps: Vec<StepRecord> = Vec::new();
        let mut notes: Vec<String> = Vec::new();
        let mut produced = 0usize;

        for step in 0..self.config.max_steps {
            if cancel.load(Ordering::SeqCst) {
                self.close(&auth, &opened, String::new(), &steps, "interrupted").await;
                return "interrupted";
            }

            let reply = match self
                .within_model_timeout(
                    deployment_id,
                    conversation_id,
                    self.model.send(ModelTurn {
                    deployment_id: deployment_id.to_string(),
                    conversation_id: conversation_id.to_string(),
                    runner_id: start.runner_id.clone(),
                    model: start.model.clone(),
                    mode: start.mode.clone(),
                    prompt: prompt.clone(),
                    step,
                    cwd: cwd.clone(),
                    workspace_id: Some(start.workspace_id.clone()).filter(|w| !w.is_empty()),
                    unrestricted_allowed: input.unrestricted_allowed,
                    effort: start.effort.clone(),
                    }),
                )
                .await
            {
                Some(Ok(reply)) => reply,
                Some(Err(e)) => {
                    self.fail(deployment_id, conversation_id, &input.command_id, CODE_MODEL, &e);
                    self.close(&auth, &opened, String::new(), &steps, "failed").await;
                    return "failed";
                }
                None => {
                    self.fail(
                        deployment_id,
                        conversation_id,
                        &input.command_id,
                        CODE_MODEL,
                        "모델이 제한 시간 안에 응답하지 않았습니다.",
                    );
                    self.close(&auth, &opened, String::new(), &steps, "failed").await;
                    return "failed";
                }
            };
            // Checked on both sides of the wait: a cancel that lands mid-reply is honoured before
            // the reply is parsed into another tool call.
            if cancel.load(Ordering::SeqCst) {
                self.close(&auth, &opened, String::new(), &steps, "interrupted").await;
                return "interrupted";
            }
            produced += reply.chars().count();

            let call = parse_tool_call(&reply);
            let Some(call) = call else {
                // Notes are what the model said on the way here; prepended rather than dropped.
                let mut answer = notes.clone();
                let text = strip_tool_json(&reply);
                if !text.is_empty() {
                    answer.push(text);
                }
                let answer = answer.join("\n\n");
                self.delta(deployment_id, conversation_id, turn_id, &answer);
                let proposals = self.close(&auth, &opened, answer, &steps, "answer").await;
                self.publish_proposals(deployment_id, conversation_id, &opened, proposals);
                return "completed";
            };

            if !call.prose.is_empty() {
                let prose = strip_tool_json(&call.prose);
                if !prose.is_empty() {
                    self.delta(deployment_id, conversation_id, turn_id, &prose);
                    notes.push(prose);
                }
            }

            steps.push(StepRecord {
                tool: call.tool.clone(),
                input: call.input.clone(),
            });
            let tool_call_id = new_id("tcl_");
            let outcome = self
                .api
                .call_intent(IntentRequest {
                    auth: auth.clone(),
                    intent: call.tool.clone(),
                    params: call.input.clone(),
                    run_id: opened.run_id.clone(),
                    idempotency_key: format!("quick-{}-{step}", input.command_id),
                })
                .await;

            match outcome {
                Ok(outcome) => {
                    self.tool_result(deployment_id, conversation_id, &tool_call_id, true, &call.tool, &outcome);
                    if call.tool == "navigate_to" {
                        self.navigate(deployment_id, conversation_id, input, &outcome.result);
                    }
                    prompt = if outcome.awaiting_approval {
                        // Said in as many words, as the browser loop said it: a preview changed
                        // nothing, so the model reports what it proposed rather than what it did.
                        format!(
                            "[tool_result · 미리보기] 아직 적용되지 않았다. 사용자가 승인해야 반영된다. {}",
                            outcome.result
                        )
                    } else {
                        format!("[tool_result] {}", outcome.result)
                    };
                }
                Err(e) if e.is_tool_limit() => {
                    self.tool_error(deployment_id, conversation_id, &tool_call_id, &call.tool, &e.message());
                    self.close(&auth, &opened, String::new(), &steps, "server_limit").await;
                    return "failed";
                }
                Err(e) => {
                    // Handed back to the model rather than aborting: it usually recovers by trying
                    // a different tool, and aborting throws away the work already done.
                    self.tool_error(deployment_id, conversation_id, &tool_call_id, &call.tool, &e.message());
                    prompt = format!("[tool_result error] {}", e.message());
                }
            }

            if self.config.max_reply_chars.is_some_and(|cap| produced >= cap) {
                self.fail(
                    deployment_id,
                    conversation_id,
                    &input.command_id,
                    CODE_STEP_CAP,
                    "이 대화가 한 턴에서 만들 수 있는 분량을 넘었습니다.",
                );
                self.close(&auth, &opened, String::new(), &steps, "max_steps").await;
                return "failed";
            }
        }

        self.fail(
            deployment_id,
            conversation_id,
            &input.command_id,
            CODE_STEP_CAP,
            "도구 호출 한도에 도달해 중단했습니다.",
        );
        self.close(&auth, &opened, String::new(), &steps, "max_steps").await;
        "failed"
    }

    async fn close(
        &self,
        auth: &TrackerAuth,
        opened: &OpenedRun,
        answer: String,
        steps: &[StepRecord],
        stopped_by: &str,
    ) -> Vec<ProposalRecord> {
        let Some(run_id) = opened.run_id.clone() else {
            return Vec::new();
        };
        match self
            .api
            .close_run(CloseRunRequest {
                auth: auth.clone(),
                run_id,
                answer,
                steps: steps.to_vec(),
                stopped_by: stopped_by.to_string(),
            })
            .await
        {
            Ok(proposals) => proposals,
            Err(e) => {
                // The turn is over either way; what is lost is the server's list of held writes.
                eprintln!("[relay] quick chat run not closed: {}", e.message());
                Vec::new()
            }
        }
    }

    fn publish_proposals(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        opened: &OpenedRun,
        proposals: Vec<ProposalRecord>,
    ) {
        let Some(run_id) = opened.run_id.clone() else {
            return;
        };
        for (index, proposal) in proposals.into_iter().enumerate() {
            let proposal_id = new_id("prp_");
            {
                let mut state = self.state.lock().expect("quickchat lock");
                let entry = state.entry(key(deployment_id, conversation_id)).or_default();
                entry.proposals.insert(
                    proposal_id.clone(),
                    HeldProposal {
                        run_id: run_id.clone(),
                        index,
                        tool: proposal.tool.clone(),
                        input: proposal.input.clone(),
                        decision: None,
                        applied: None,
                    },
                );
            }
            let mut fields = serde_json::Map::new();
            fields.insert("proposalId".into(), proposal_id.into());
            fields.insert("kind".into(), proposal.tool.clone().into());
            fields.insert("summary".into(), summarise_proposal(&proposal).into());
            fields.insert("payload".into(), proposal.preview.clone());
            self.feature_event(deployment_id, conversation_id, EVENT_PROPOSAL, fields);
        }
    }

    fn tool_result(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        tool_call_id: &str,
        ok: bool,
        tool: &str,
        outcome: &IntentOutcome,
    ) {
        let summary = if outcome.awaiting_approval {
            format!("{tool} · 승인 대기")
        } else {
            format!("{tool} · {}", describe_result(&outcome.result))
        };
        self.feature_event(deployment_id, conversation_id, EVENT_TOOL_RESULT, tool_result_fields(tool_call_id, ok, summary));
    }

    fn tool_error(
        &self,
        deployment_id: &str,
        conversation_id: &str,
        tool_call_id: &str,
        tool: &str,
        message: &str,
    ) {
        self.feature_event(
            deployment_id,
            conversation_id,
            EVENT_TOOL_RESULT,
            tool_result_fields(tool_call_id, false, format!("{tool} · {}", first_line(message))),
        );
    }

    fn navigate(&self, deployment_id: &str, conversation_id: &str, input: &PromptInput, result: &serde_json::Value) {
        let route = string_at(result, "route");
        if route.is_empty() {
            return;
        }
        let mut fields = serde_json::Map::new();
        // The tab that asked, and only that one. An event with no target is delivered to nobody
        // rather than to everybody (design §5).
        fields.insert("targetTabId".into(), input.browser_tab_id.clone().unwrap_or_default().into());
        if let Some(command_id) = &input.target_command_id {
            fields.insert("targetCommandId".into(), command_id.clone().into());
        }
        fields.insert("route".into(), route.into());
        if let Some(label) = non_empty(string_at(result, "label")) {
            fields.insert("label".into(), label.into());
        }
        if let Some(params) = result.get("params").filter(|v| !v.is_null()) {
            fields.insert("params".into(), params.clone());
        }
        if let Some(filters) = result.get("filters").filter(|v| !v.is_null()) {
            fields.insert("filters".into(), filters.clone());
        }
        self.feature_event(deployment_id, conversation_id, EVENT_NAVIGATE, fields);
    }

    fn delta(&self, deployment_id: &str, conversation_id: &str, turn_id: &str, text: &str) {
        if text.is_empty() {
            return;
        }
        self.record(
            deployment_id,
            conversation_id,
            InnerEvent::ConversationDelta(ConversationDelta {
                conversation_id: conversation_id.to_string(),
                generation: 0,
                seq: 0,
                emitted_at_ms: 0,
                turn_id: turn_id.to_string(),
                channel: "assistant".into(),
                text_delta: text.to_string(),
                from_app: false,
                parent_tool_use_id: None,
            }),
        );
    }

    fn fail(&self, deployment_id: &str, conversation_id: &str, command_id: &str, code: &str, message: &str) {
        self.record(
            deployment_id,
            conversation_id,
            InnerEvent::RuntimeErrorEvent(RuntimeErrorEvent {
                conversation_id: conversation_id.to_string(),
                generation: 0,
                seq: 0,
                emitted_at_ms: 0,
                code: code.to_string(),
                message: message.to_string(),
                fatal: false,
                command_id: Some(command_id.to_string()),
            }),
        );
    }

    fn record(&self, deployment_id: &str, conversation_id: &str, event: InnerEvent) {
        if let Err(e) = self.log.record(deployment_id, conversation_id, event) {
            eprintln!("[relay] quick chat event not recorded: {e}");
        }
    }

    /// One of the tracker's own events, on the conversation every tab of it reads.
    fn feature_event(&self, deployment_id: &str, conversation_id: &str, type_name: &str, fields: serde_json::Map<String, serde_json::Value>) {
        if let Err(e) = self.log.record_feature(&crate::tracker::protocol::PROTOCOL, deployment_id, conversation_id, type_name, fields) {
            eprintln!("[relay] quick chat event not recorded: {e}");
        }
    }

    fn revision(&self, deployment_id: &str, conversation_id: &str) -> u32 {
        turns::read(self.ctx.as_ref(), deployment_id, conversation_id)
            .ok()
            .flatten()
            .map(|row| row.revision)
            .unwrap_or(0)
    }

    /// The directory a quick chat runs in (IST-6): its workspace's checkout — the quick chat's own
    /// folder (`quick/<orgId>`, `workspace.register-root`) or a project's — checked now as the base
    /// checks every spawn's (S-29); a workspace that no longer resolves fails the turn. With none, the
    /// app's default folder where the origin may use it, else no folder at all (`None`): an HTTP
    /// runner needs none, a one-shot CLI runs in an empty folder of its turn's own, and a resident
    /// session is refused by the base's own rule for the origin.
    async fn working_dir(&self, deployment_id: &str, workspace_id: &str) -> Result<Option<String>, (&'static str, String)> {
        let workspace = Some(workspace_id).filter(|id| !id.trim().is_empty());
        if workspace.is_none() && !crate::runtime::sandbox::default_folder_allowed(self.ctx.as_ref(), deployment_id) {
            return Ok(None);
        }
        crate::runtime::sandbox::cwd_for(self.ctx.as_ref(), deployment_id, workspace)
            .await
            .map(|p| Some(p.display().to_string()))
            .map_err(crate::tracker::protocol::git::refusal_parts)
    }

    fn start_meta(&self, deployment_id: &str, conversation_id: &str) -> crate::runtime::conversations::StartMeta {
        crate::runtime::conversations::load_start(self.ctx.as_ref(), deployment_id, conversation_id).unwrap_or_default()
    }

    /// The credential every tracker call of this conversation carries: its account's (IST-75), or
    /// the Standalone server's own when the conversation is on it (T2 has no accounts).
    fn auth(&self, deployment_id: &str, conversation_id: &str) -> Result<TrackerAuth, String> {
        let start = self.start_meta(deployment_id, conversation_id);
        let token = self
            .credential
            .token(self.ctx.as_ref(), deployment_id, start.principal.as_deref())
            .ok_or_else(|| coded_rejection(CODE_NOT_SIGNED_IN, "이 서버에 로그인되어 있지 않습니다."))?;
        Ok(TrackerAuth { deployment_id: deployment_id.to_string(), token, org_id: org_of(&start) })
    }
}

fn key(a: &str, b: &str) -> (String, String) {
    (a.to_string(), b.to_string())
}

/// The most launched `commandId`s [`QuickChat`] remembers. A launch is a person's approval, so this
/// is far past what one run of the app sees; it bounds a page that sends fresh ids in a loop.
const MAX_DISPATCHED: usize = 1000;

/// The `(deployment, commandId)`s already launched, with their first job — at most
/// [`MAX_DISPATCHED`], the oldest forgotten first.
#[derive(Default)]
struct Dispatched {
    jobs: HashMap<(String, String), String>,
    order: VecDeque<(String, String)>,
}

impl Dispatched {
    fn get(&self, key: &(String, String)) -> Option<&String> {
        self.jobs.get(key)
    }

    fn insert(&mut self, key: (String, String), job_id: String) {
        if self.jobs.insert(key.clone(), job_id).is_none() {
            self.order.push_back(key);
        }
        while self.order.len() > MAX_DISPATCHED {
            if let Some(oldest) = self.order.pop_front() {
                self.jobs.remove(&oldest);
            }
        }
    }
}

fn not_found() -> String {
    coded_rejection(CODE_PROPOSAL_NOT_FOUND, "이 대화의 제안을 찾을 수 없습니다.")
}

/// 128 bits of randomness behind a typed prefix, as every other id in the contract (§1).
fn new_id(prefix: &str) -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    format!("{prefix}{}", URL_SAFE_NO_PAD.encode(bytes))
}

fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

fn string_at(value: &serde_json::Value, field: &str) -> String {
    value
        .get(field)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}

fn first_line(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default().trim();
    if line.chars().count() <= 120 {
        return line.to_string();
    }
    line.chars().take(120).collect()
}

/// A one-line description of what a tool answered.
///
/// Deliberately a shape rather than the content: an event is read by every tab of every browser
/// approved for this server, and the answer's body belongs in the conversation, not in a summary.
fn describe_result(result: &serde_json::Value) -> String {
    match result {
        serde_json::Value::Null => "결과 없음".into(),
        serde_json::Value::Array(items) => format!("{}건", items.len()),
        serde_json::Value::Object(map) => {
            for field in ["items", "issues", "results", "docs"] {
                if let Some(items) = map.get(field).and_then(|v| v.as_array()) {
                    return format!("{}건", items.len());
                }
            }
            "완료".into()
        }
        serde_json::Value::Bool(v) => if *v { "완료".into() } else { "실패".into() },
        other => first_line(&other.to_string()),
    }
}

fn summarise_proposal(proposal: &ProposalRecord) -> String {
    let title = ["title", "summary", "issueCode", "code"]
        .into_iter()
        .map(|field| string_at(&proposal.preview, field))
        .find(|value| !value.is_empty())
        .unwrap_or_else(|| string_at(&proposal.input, "title"));
    if title.is_empty() {
        proposal.tool.clone()
    } else {
        format!("{} · {}", proposal.tool, first_line(&title))
    }
}

/// `quick.tool-result.summary` for an applied change. `tool · detail`, the shape the browser splits
/// on `" · "` like every other summary.
fn applied_summary(tool: &str) -> String {
    format!("{tool} · 적용됨")
}

/// The prompt of the turn that follows an approval: what the server says it applied, so the model
/// reports the outcome rather than the preview it last saw.
fn applied_prompt(applied: &[AppliedChange]) -> String {
    let results: Vec<serde_json::Value> = applied
        .iter()
        .map(|c| serde_json::json!({ "tool": c.tool, "result": c.result }))
        .collect();
    format!(
        "[tool_result · 적용됨] 사용자가 승인해 변경이 반영되었다. 무엇을 했는지 사용자에게 보고한다. {}",
        serde_json::Value::Array(results)
    )
}

/// The opening brief for approved issue work, from the directive the server applied.
///
/// Text the tracker already holds — code, title, description, the instruction the user typed. No
/// path: the checkout is resolved from the project prefix on this side (design §5).
fn issue_brief(directive: &serde_json::Value, issue_code: &str) -> String {
    let issue = directive.get("issue").cloned().unwrap_or(serde_json::Value::Null);
    let title = string_at(&issue, "title");
    let description = string_at(&issue, "description");
    let instruction = string_at(directive, "instruction");

    let mut out = format!("# {issue_code}");
    if !title.is_empty() {
        out.push_str(&format!(" {title}"));
    }
    if !description.is_empty() {
        out.push_str(&format!("\n\n{description}"));
    }
    if !instruction.is_empty() {
        out.push_str(&format!("\n\n## 추가 지시\n{instruction}"));
    }
    out
}

/// The first prompt of a turn: preamble, tool catalogue, then `last_line` — the `[user]` question,
/// or the applied result of a follow-up turn. `agentLocalLoop`'s shape, because the server's own
/// parser and the CLI prompts were both written against it.
fn opening_prompt(opened: &OpenedRun, last_line: &str) -> String {
    let tools = opened
        .tools
        .iter()
        .map(|t| {
            format!(
                "### {}\n{}\n입력 스키마: {}",
                t.name, t.description, t.input_schema
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");

    [
        opened.system_prompt.as_str(),
        "",
        "## 사용 가능한 도구",
        "도구를 호출하려면 **JSON 객체 하나만** 출력한다. 설명·코드펜스·앞뒤 문장 금지.",
        "  {\"tool\": \"<도구이름>\", \"input\": { ... }}",
        "도구가 필요 없으면 JSON 대신 사용자에게 보일 답변을 그대로 쓴다.",
        "",
        tools.as_str(),
        "",
        last_line,
    ]
    .join("\n")
}

// ---------------------------------------------------------------------------
// Parsing a tool call out of a reply
// ---------------------------------------------------------------------------

/// A tool call and whatever the model wrote around it.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedToolCall {
    pub tool: String,
    pub input: serde_json::Value,
    /// Prose, not protocol. Kept because "릴리스에 묶여 있지 않네요" belongs to the answer even
    /// when it arrived attached to a tool call.
    pub prose: String,
}

/// Finds the first balanced `{…}` that parses as JSON and names a tool.
///
/// Scanning for a balanced object rather than matching `\{[\s\S]*\}`: that pattern is greedy from
/// the first brace to the last, so a reply with a sentence, a call and another sentence containing
/// a brace parsed as neither — and it could not say *where* the object was, which is what lets the
/// surrounding prose be separated from it.
fn find_tool_json(text: &str) -> Option<(ParsedToolCall, usize, usize)> {
    let bytes = text.as_bytes();
    for start in 0..bytes.len() {
        if bytes[start] != b'{' {
            continue;
        }
        let mut depth = 0i32;
        let mut in_string = false;
        let mut escaped = false;
        for end in start..bytes.len() {
            let ch = bytes[end];
            if escaped {
                escaped = false;
                continue;
            }
            match ch {
                b'\\' => escaped = true,
                b'"' => in_string = !in_string,
                _ if in_string => {}
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth > 0 {
                        continue;
                    }
                    if !text.is_char_boundary(start) || !text.is_char_boundary(end + 1) {
                        break;
                    }
                    let slice = &text[start..=end];
                    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(slice) {
                        if let Some(tool) = parsed.get("tool").and_then(|v| v.as_str()) {
                            let input = parsed
                                .get("input")
                                .filter(|v| v.is_object())
                                .cloned()
                                .unwrap_or_else(|| serde_json::json!({}));
                            return Some((
                                ParsedToolCall {
                                    tool: tool.to_string(),
                                    input,
                                    prose: String::new(),
                                },
                                start,
                                end + 1,
                            ));
                        }
                    }
                    break;
                }
                _ => {}
            }
        }
    }
    None
}

/// Same tolerance as the server's parser: bare JSON, fenced, or with a sentence in front.
pub fn parse_tool_call(text: &str) -> Option<ParsedToolCall> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    // A fenced block is the model following the "JSON only" instruction and then decorating it.
    let fenced = fenced_block(trimmed);
    let body = fenced.as_deref().unwrap_or(trimmed);
    let (call, start, end) = find_tool_json(body)?;
    let prose = if fenced.is_some() {
        strip_fence(trimmed)
    } else {
        format!("{} {}", &body[..start], &body[end..]).trim().to_string()
    };
    Some(ParsedToolCall { prose, ..call })
}

/// Removes a tool call the model left inside prose it meant as an answer.
///
/// Models narrate what they did and paste the call back in while doing so. Displayed verbatim that
/// is protocol leaking into the conversation.
pub fn strip_tool_json(text: &str) -> String {
    let mut out = text.to_string();
    for _ in 0..8 {
        let Some((_, start, end)) = find_tool_json(&out) else {
            break;
        };
        out = format!("{}{}", &out[..start], &out[end..]);
    }
    out.replace("```json", "").replace("```", "").trim().to_string()
}

/// The body of the first ```…``` block, if there is one.
fn fenced_block(text: &str) -> Option<String> {
    let open = text.find("```")?;
    let after = &text[open + 3..];
    let body_start = after.find('\n').map(|i| i + 1).unwrap_or(0);
    let rest = &after[body_start..];
    let close = rest.find("```")?;
    Some(rest[..close].to_string())
}

fn strip_fence(text: &str) -> String {
    let Some(open) = text.find("```") else {
        return text.trim().to_string();
    };
    let after = &text[open + 3..];
    let Some(close) = after.find("```") else {
        return text[..open].trim().to_string();
    };
    format!("{}{}", &text[..open], &after[close + 3..])
        .trim()
        .to_string()
}

// ---------------------------------------------------------------------------
// Fields of the tracker's quick events
// ---------------------------------------------------------------------------

fn decided_fields(proposal_id: &str, decision: Decision, tab_id: Option<&str>, job_id: Option<&str>) -> serde_json::Map<String, serde_json::Value> {
    let mut fields = serde_json::Map::new();
    fields.insert("proposalId".into(), proposal_id.into());
    fields.insert("decision".into(), serde_json::to_value(decision).unwrap_or_default());
    if let Some(tab) = tab_id.filter(|t| !t.is_empty()) {
        fields.insert("decidedByTabId".into(), tab.into());
    }
    if let Some(job_id) = job_id {
        fields.insert("jobId".into(), job_id.into());
    }
    fields
}

fn tool_result_fields(tool_call_id: &str, ok: bool, summary: String) -> serde_json::Map<String, serde_json::Value> {
    let mut fields = serde_json::Map::new();
    fields.insert("toolCallId".into(), tool_call_id.into());
    fields.insert("ok".into(), ok.into());
    fields.insert("summary".into(), summary.into());
    fields
}

/// The conversation's organisation, from the context the page started it with
/// (`context.meta.orgId`, else `context.id`, which a quick chat sets to the org).
fn org_of(start: &crate::runtime::conversations::StartMeta) -> String {
    let Some(context) = start.context.as_ref() else {
        return String::new();
    };
    context
        .meta
        .as_ref()
        .and_then(|m| m.get("orgId"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| if context.kind == QUICK_KIND { context.id.clone() } else { String::new() })
}

/// The project prefix a workspace key names (`<orgId>/<PREFIX>`); none for the quick chat's own
/// folder (`quick/<orgId>`).
fn project_prefix_of(key: &str) -> Option<String> {
    let (org, prefix) = key.split_once('/')?;
    (org != QUICK_KIND && !prefix.is_empty()).then(|| prefix.to_string())
}

/// Where a quick conversation's tracker credential comes from. A trait so the tests can stand in
/// for the app's token store.
pub trait Credential: Send + Sync {
    /// The token for `origin` as `principal`, or `None` when this app holds none.
    fn token(&self, ctx: &dyn RuntimeContext, origin: &str, principal: Option<&str>) -> Option<String>;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The launched commands are remembered up to a bound, the oldest forgotten first; a repeat of a
    /// remembered one does not grow it.
    #[test]
    fn the_launched_commands_are_bounded() {
        let mut dispatched = Dispatched::default();
        for n in 0..MAX_DISPATCHED + 5 {
            dispatched.insert(key("https://a.test", &format!("cmd_{n}")), format!("job_{n}"));
        }
        assert_eq!(dispatched.jobs.len(), MAX_DISPATCHED);
        assert_eq!(dispatched.order.len(), MAX_DISPATCHED);
        assert!(dispatched.get(&key("https://a.test", "cmd_0")).is_none(), "the oldest went");
        let last = key("https://a.test", &format!("cmd_{}", MAX_DISPATCHED + 4));
        assert_eq!(dispatched.get(&last).map(String::as_str), Some(format!("job_{}", MAX_DISPATCHED + 4).as_str()));
        dispatched.insert(last, "job_again".into());
        assert_eq!(dispatched.order.len(), MAX_DISPATCHED);
    }

    #[test]
    fn a_bare_json_object_is_a_tool_call_and_its_prose_is_empty() {
        let call = parse_tool_call(r#"{"tool":"search_issues","input":{"keyword":"토큰"}}"#).expect("a call");
        assert_eq!(call.tool, "search_issues");
        assert_eq!(call.input["keyword"], "토큰");
        assert_eq!(call.prose, "");
    }

    #[test]
    fn a_sentence_either_side_of_the_call_is_kept_as_prose() {
        let call = parse_tool_call("먼저 찾아볼게요.\n{\"tool\":\"search_issues\",\"input\":{}}\n곧 알려드릴게요.")
            .expect("a call");
        assert_eq!(call.tool, "search_issues");
        assert!(call.prose.contains("먼저 찾아볼게요"));
        assert!(call.prose.contains("곧 알려드릴게요"));
    }

    #[test]
    fn a_fenced_call_is_read_and_a_plain_answer_is_not_a_call() {
        let call = parse_tool_call("설명입니다\n```json\n{\"tool\":\"get_issue\",\"input\":{\"code\":\"FON-1\"}}\n```")
            .expect("a call");
        assert_eq!(call.tool, "get_issue");
        assert_eq!(call.prose, "설명입니다");

        assert!(parse_tool_call("릴리스에 묶여 있지 않습니다. {아무것도 아님}").is_none());
        assert!(parse_tool_call("   ").is_none());
    }

    #[test]
    fn a_call_left_inside_an_answer_is_removed_before_it_is_shown() {
        let shown = strip_tool_json("문서관리 화면을 열었습니다. {\"tool\":\"navigate_to\",\"input\":{}} 확인해 주세요.");
        assert!(!shown.contains("navigate_to"), "protocol must not leak into the conversation: {shown}");
        assert!(shown.starts_with("문서관리 화면을 열었습니다."));
    }

    #[test]
    fn a_result_is_summarised_by_shape_rather_than_by_content() {
        assert_eq!(describe_result(&serde_json::json!([1, 2, 3])), "3건");
        assert_eq!(describe_result(&serde_json::json!({ "items": [1] })), "1건");
        assert_eq!(describe_result(&serde_json::json!({ "ok": true })), "완료");
        assert_eq!(describe_result(&serde_json::Value::Null), "결과 없음");
    }

    /// The browser splits every summary on `" · "` into tool and detail; "create_issue 적용됨" read
    /// as a tool named that, with no detail.
    #[test]
    fn an_applied_summary_splits_into_tool_and_detail() {
        let summary = applied_summary("create_issue");
        let (tool, detail) = summary.split_once(" · ").expect("tool · detail");
        assert_eq!(tool, "create_issue");
        assert_eq!(detail, "적용됨");
    }

    /// The follow-up prompt carries the server's result, not only the tool name.
    #[test]
    fn the_applied_prompt_carries_each_tool_and_its_result() {
        let prompt = applied_prompt(&[
            AppliedChange { tool: "create_issue".into(), result: serde_json::json!({ "code": "FON-12" }) },
            AppliedChange { tool: "create_issue".into(), result: serde_json::json!({ "code": "FON-13" }) },
        ]);
        assert!(prompt.starts_with("[tool_result · 적용됨]"), "{prompt}");
        assert!(prompt.contains("FON-12") && prompt.contains("FON-13"), "{prompt}");
        assert!(!prompt.contains("[user]"), "an app-started turn is not the user speaking: {prompt}");
    }

    #[test]
    fn the_brief_carries_the_issue_and_the_instruction_and_nothing_else() {
        let brief = issue_brief(
            &serde_json::json!({
                "issueCode": "FON-12",
                "issue": { "title": "로그인 실패", "description": "토큰 만료" },
                "instruction": "테스트부터",
            }),
            "FON-12",
        );
        assert!(brief.contains("FON-12"));
        assert!(brief.contains("로그인 실패"));
        assert!(brief.contains("테스트부터"));
        assert!(!brief.contains('/'), "no path belongs in a brief: {brief}");
    }
}
