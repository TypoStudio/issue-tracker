//! The personal-trigger worker (RLY-3-7) — the loop that used to live in the webview.
//!
//! A personal trigger fires on the server and parks a job in its owner's queue
//! (`docs/design-personal-triggers.md` §3). Somebody's computer has to come and take it, because
//! the server cannot reach into a laptop. In the desktop app that somebody was
//! `web/src/stores/triggerJobStore.ts`: a 60-second timer inside the Tauri webview that listed,
//! claimed, started a session, renewed the lease and reported back. Two things make that the wrong
//! place now.
//!
//!  - **A webview is not always there.** The relay app is a tray process; the settings window is
//!    closed most of the time, and a browser on another machine is not a place to run the owner's
//!    execution loop from at all.
//!
//! ## No pre-approval (IST-23)
//!
//! RLY-3-7 made every `(triggerId, definitionVersion)` wait for a native approval on this machine
//! before its jobs were claimed. Nothing told the user so, and jobs piled up as "queued" forever.
//! The trigger is a rule its owner wrote under their own account, and this device is one they
//! paired themselves — asking the same person twice bought nothing. So a takeable job is claimed
//! as soon as it is seen. What still bounds it: the trigger's `permissionMode` is the ceiling the
//! CLI runs under (a claim whose mode reaches past the listing's ceiling is refused), a stale job is
//! never started, only a project with a folder mapping here runs, at most [`max_concurrent`] jobs
//! run on this computer at once, and a server whose lease is not Active, or that the user paused
//! (연결 일시 중지, per server or all), is not polled and nothing of it is claimed.
//!
//! Whether a mode past `acceptEdits` should again need a native yes per `(triggerId,
//! definitionVersion)` is an open owner decision; [`NATIVE_YES_ABOVE_ACCEPT_EDITS`] is where it
//! plugs in.
//!
//! ## How many at once (IST-29)
//!
//! The server used to hold one lock per owner, so one job ran at a time however many were queued.
//! The lease is now per job, and the limit is this computer's: `triggers.maxConcurrent` in
//! `settings.json` (default [`DEFAULT_MAX_CONCURRENT`]), set from the settings window. It counts
//! **trigger jobs only**, across every server, from claim until the first turn ends — the idle
//! session a person carries on in afterwards is a conversation, not a slot. Several machines of one
//! owner each run up to their own limit; the server does not cap the sum, because what the limit
//! protects is this machine and its checkouts.
//!
//! What still runs one at a time is **one issue**: a job whose issue is busy is not claimed at all
//! — it stays `queued` on the server and is taken on a later poll, oldest first. A freed slot wakes
//! every server's loop, so the next job does not wait out the minute.
//!
//! The mapped folder is **not** locked. A trigger job's agent makes its own git worktree to work
//! in, after it starts, so the folder the session starts from is only where it branches off — and
//! locking it ran every job of a project one at a time however high the limit was. Keeping two
//! jobs out of one checkout is the prompt's job now.
//!
//! ## The state machine, per server
//!
//! ```text
//!   lease not Active ──► (do not poll at all)
//!           │
//!           ▼
//!   GET /triggers/me/jobs?device=…        device-signed, never a bearer token
//!           │
//!           ├─ queued job, mapped here ──► POST …/claim  (approvedDefinitionVersion = listed version)
//!           │        │
//!           │        ├─ 409 TRIGGER_APPROVAL_STALE ──► retried on the next poll (the definition
//!           │        │                                  changed between the list and the claim)
//!           │        └─ ok ──► launch (jobguard registers) ──► PATCH running
//!           │                    └─ renew: PATCH {} ──► jobguard::renew
//!           │                    └─ first turn ends ──► PATCH done ──► jobguard::release
//!           │
//!           └─ no subject / no mapping ──► recorded as skipped (`trigger.list`). Nothing is claimed.
//! ```
//!
//! One loop per registered server (D8), started and stopped with that server's lease loop. They
//! share the **places** ([`max_concurrent`] is per computer). The per-issue lock stays per server,
//! as it is in `dispatch::run_with_locks`, and is only *tried* here, so a trigger job and a
//! dispatched job cannot deadlock against each other.
//!
//! ## Who registers with `jobguard`
//!
//! The supervision is keyed on the *session* id, and that id is minted inside `sessions::start` —
//! so `start` is what registers, before it spawns the child, exactly as it did when the desktop
//! passed `jobLease` down through `start_session`. This module owns the rest of that lifetime:
//! `renew` on every successful report, `release` when the server has accepted `done`, and `abort`
//! when the server answers a report with a refusal. A report that merely failed to arrive extends
//! nothing — the deadline stands, and `jobguard`'s own ticker is what ends the session.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::guard::{self as jobguard, JobLease, SessionKiller};
use super::store::JobStore;
use crate::auth::LeaseGate;
use crate::runtime::context::RuntimeContext;
use crate::runtime::workspaces::Workspace;
use crate::transport::PausedDeployments;

/// The switch for a native yes per `(triggerId, definitionVersion)` before a claimed job whose
/// permission mode reaches past `acceptEdits` runs (owner decision pending). Off keeps v1/IST-23:
/// the owner's own rule is not asked about twice. On, such a job is refused in
/// [`TriggerWorker::run_claimed`] until the question is built there — the yes would be asked once
/// per definition and remembered, so an edited rule is asked again.
pub const NATIVE_YES_ABOVE_ACCEPT_EDITS: bool = false;

/// The `error` a job stopped from outside its own loop is reported failed with (its pass was ended:
/// the account disconnected, the server's loop was replaced or stopped).
pub const REASON_CONNECTION_ENDED: &str = "connection_ended";

/// How many trigger jobs this computer runs at once when the settings window was never touched.
pub const DEFAULT_MAX_CONCURRENT: usize = 10;
/// The largest value the settings window accepts. Every job is a CLI agent with its own process
/// tree; past this a laptop is swapping rather than working.
pub const MAX_CONCURRENT_LIMIT: usize = 20;

/// Where the limit lives inside `AppFile::Settings` — a sibling of `session` and `device`.
pub const SETTINGS_KEY: &str = "triggers";
pub const MAX_CONCURRENT_KEY: &str = "maxConcurrent";

/// The limit as saved, or the default when it is missing or out of range. Read on every poll, so a
/// change in the settings window applies without a restart.
pub fn max_concurrent(ctx: &dyn RuntimeContext) -> usize {
    let path = ctx.app_file(crate::runtime::context::AppFile::Settings);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| v.get(SETTINGS_KEY)?.get(MAX_CONCURRENT_KEY)?.as_u64())
        .map(|n| n as usize)
        .filter(|n| (1..=MAX_CONCURRENT_LIMIT).contains(n))
        .unwrap_or(DEFAULT_MAX_CONCURRENT)
}

/// The queue listing. Signed per request; the query string is not part of the signature, which is
/// why `device` may ride along in it.
pub const JOBS_PATH: &str = "/api/manage/triggers/me/jobs";

pub fn claim_path(job_id: &str) -> String {
    format!("{JOBS_PATH}/{job_id}/claim")
}

pub fn report_path(job_id: &str) -> String {
    format!("{JOBS_PATH}/{job_id}")
}

/// The claim's JSON body, built once and used twice: the device signature covers `sha256` of these
/// bytes and [`HttpTriggerApi`] sends these same bytes
/// (RLY-4-1 결함 5). One function rather than a `json!` literal at each end, because two literals
/// cannot promise to serialise identically.
///
/// `approvedDefinitionVersion` is the version the listing showed. The server still compares it with
/// the current definition, so a rule edited between the list and the claim is not run under the old
/// listing — the next poll sees the new version and claims then.
pub fn claim_body(device_id: &str, definition_version: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({
        "claimedBy": device_id,
        "approvedDefinitionVersion": definition_version,
    }))
    .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// What the server says
// ---------------------------------------------------------------------------

/// One row of `GET /triggers/me/jobs`, trimmed to what this worker decides on.
///
/// `prompt` is deliberately absent: the list is a status view and the server only ever hands the
/// prompt to the machine that claimed the job.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedJob {
    pub id: String,
    pub trigger_id: String,
    #[serde(default)]
    pub trigger_name: String,
    /// The server's content hash of the current trigger definition. Quoted back on the claim.
    #[serde(default)]
    pub definition_version: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub project_ids: Vec<String>,
    #[serde(default)]
    pub runner_hint: Option<String>,
    #[serde(default)]
    pub permission_ceiling: Option<String>,
    #[serde(default)]
    pub subject_code: Option<String>,
    pub status: String,
    #[serde(default)]
    pub stale: bool,
    #[serde(default)]
    pub expired: bool,
    /// The trigger's "기존 세션에 이어서" option (IST-48). A server that predates it sends nothing,
    /// and nothing means a new session, as it always did.
    #[serde(default)]
    pub continue_session: bool,
}

impl QueuedJob {
    /// Claimable at all: queued, not stale, not expired.
    ///
    /// A stale job is left alone on purpose — opening a laptop must not set an agent loose on
    /// something that was assigned three days ago. The server refuses it too; a person starts that
    /// one deliberately, from the list.
    fn is_takeable(&self) -> bool {
        self.status == "queued" && !self.stale && !self.expired
    }

    /// The project prefix this job's checkout is mapped under.
    ///
    /// Taken from the subject code (`FON-1` → `FON`) because that is the only project name the
    /// queue carries that a local mapping is keyed on: `projectId` is a server-side id this app has
    /// never seen, and mappings are `(deployment, org, prefix)`.
    fn prefix(&self) -> Option<&str> {
        let code = self.subject_code.as_deref()?;
        code.split_once('-').map(|(prefix, _)| prefix)
    }
}

/// `POST …/claim` — the prompt, the job's own credential, and the two clocks the local deadline is
/// computed from (§3.3).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimedJob {
    pub job: ClaimedJobBody,
    pub job_token: String,
    pub server_now: String,
    pub lease_until: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimedJobBody {
    pub id: String,
    pub trigger_id: String,
    #[serde(default)]
    pub trigger_name: String,
    #[serde(default)]
    pub subject_code: Option<String>,
    /// "FON-12 로그인 만료 처리" — what the session list shows for this job (IST-107). A server that
    /// predates it sends nothing and the prompt's first line is used, as before.
    #[serde(default)]
    pub session_title: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub runner_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
    #[serde(default)]
    pub continue_session: bool,
}

/// What a `PATCH` answered. `lease_until` is absent on a report that closed the job.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportAck {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub lease_until: Option<String>,
    #[serde(default)]
    pub server_now: String,
}

/// The device-signed half of a request: everything the HTTP layer needs and no key material.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceRequest {
    pub deployment_id: String,
    pub device_id: String,
    pub org_id: String,
    /// The finished `Authorization: Relay-Device …` header value.
    pub authorization: String,
    /// The request body the signature was made over, sent verbatim. Empty for a `GET` — that is
    /// `sha256("")` in the payload, not an omitted field (결함 5).
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaimRequest {
    pub device: DeviceRequest,
    pub job_id: String,
    /// The version the listing showed. The server refuses with `TRIGGER_APPROVAL_STALE` when it is
    /// no longer the current one — the definition changed between the list and the claim.
    pub definition_version: String,
}

/// A progress report. Authenticated with the **job token**, not with the device signature: the
/// token says "this is job X", which is what lets the server tell an agent's write apart from its
/// owner's (§2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportRequest {
    pub deployment_id: String,
    pub org_id: String,
    pub job_id: String,
    pub job_token: String,
    pub claimed_by: String,
    /// `None` renews the lease without changing anything else.
    pub status: Option<String>,
    pub session_id: Option<String>,
    pub error: Option<String>,
    /// The browser's id for the job's conversation, so the issue history can open it (IST-50).
    pub conversation_id: Option<String>,
    /// Whether the job went into the issue's previous conversation rather than a new one (IST-50).
    pub resumed: Option<bool>,
}

/// What [`SessionLauncher::start`] started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launched {
    pub session_id: String,
    /// `None` when the conversation could not be filed — the job still runs.
    pub conversation_id: Option<String>,
    /// The job continued the issue's last conversation (`--resume`) instead of opening one.
    pub resumed: bool,
}

/// Why a call did not produce an answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TriggerApiError {
    /// 409 `TRIGGER_APPROVAL_STALE` — the definition changed since the listing. Retried next poll.
    DefinitionChanged,
    /// The server said no, and meant it: the job is gone, closed, claimed elsewhere, or this
    /// credential is finished. Reported as the HTTP status so the caller can stop rather than
    /// retry.
    Refused(u16),
    /// No answer, or one this app could not read. Says nothing; the next poll tries again.
    Unreachable(String),
}

impl std::fmt::Display for TriggerApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TriggerApiError::DefinitionChanged => {
                write!(f, "트리거 정의가 바뀌었습니다 — 다음 폴링에서 다시 시도합니다")
            }
            TriggerApiError::Refused(status) => write!(f, "서버가 거부했습니다 (HTTP {status})"),
            TriggerApiError::Unreachable(why) => write!(f, "서버에 연결할 수 없습니다: {why}"),
        }
    }
}

type ApiFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, TriggerApiError>> + Send + 'a>>;

/// The three server calls. A trait so the worker can be driven by a fake with no network — and so
/// the one HTTP shape is [`HttpTriggerApi`].
pub trait TriggerApi: Send + Sync {
    fn list_jobs<'a>(&'a self, request: DeviceRequest) -> ApiFuture<'a, Vec<QueuedJob>>;
    fn claim<'a>(&'a self, request: ClaimRequest) -> ApiFuture<'a, ClaimedJob>;
    fn report<'a>(&'a self, request: ReportRequest) -> ApiFuture<'a, ReportAck>;
}

// ---------------------------------------------------------------------------
// Running the claimed job
// ---------------------------------------------------------------------------

/// Everything a claimed job needs to become a running session.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub deployment_id: String,
    /// The account whose trigger connection claimed the job (IST-75). The conversation the job is
    /// filed under runs as this account, and a continuing job only goes into that account's own
    /// conversations.
    pub account_user_id: String,
    /// The server-side org and project the job belongs to, and the mapped prefix — what the
    /// conversation the session is filed under carries, so the browser lists it with the others.
    pub org_id: String,
    pub project_id: Option<String>,
    pub project_prefix: String,
    pub issue_code: String,
    pub title: String,
    pub runner_id: String,
    pub model: String,
    /// The `wks_` workspace of the mapped project, which the session is started in (the base
    /// derives the folder from it at every spawn, S-29).
    pub workspace_id: String,
    /// The trigger's permission ceiling. Passed to the CLI as `--permission-mode`; a job
    /// whose mode this app could not enforce is not started (see [`TriggerWorker::run_claimed`]).
    pub permission_mode: Option<String>,
    /// The project's default thinking effort (IST-111). A new session resolves it against the
    /// runner (`sessions::initial_effort`) and stores the result back here.
    pub effort: Option<String>,
    pub prompt: String,
    /// The credential the session's MCP config runs under (§2). Never on the command line.
    pub job_token: String,
    /// Registered with `jobguard` before the child is spawned — see the module comment.
    pub lease: JobLease,
    /// Send the prompt into the issue's last session instead of a new one, when that
    /// session can take it ([`continuable`]). IST-48.
    pub continue_session: bool,
}

/// What the session is doing, as the worker's state machine reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionState {
    Starting,
    Running,
    /// The turn stopped at a permission prompt. Not the end of the turn — a person has to answer —
    /// and saying so is the point: an unattended run that stalls silently is the worst outcome.
    WaitingPermission,
    Idle,
    Failed(String),
    /// The session is no longer in the store. Someone removed it.
    Gone,
}

/// Starting the session a claimed job runs in, and answering what it is doing.
///
/// A trait for the same reason [`SessionKiller`] is one: it keeps this loop off the session store's
/// concrete type, and it is what lets the state machine be tested without spawning a CLI.
pub trait SessionLauncher: Send + Sync {
    /// Starts the session and sends the job's prompt. Registers the lease with `jobguard` *before*
    /// the child is spawned. Answers the new session's id, its conversation and whether it resumed.
    fn start<'a>(
        &'a self,
        spec: LaunchSpec,
    ) -> Pin<Box<dyn Future<Output = Result<Launched, String>> + Send + 'a>>;

    fn poll<'a>(
        &'a self,
        deployment_id: &'a str,
        session_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = SessionState> + Send + 'a>>;

    /// The killer `jobguard` aborts through. The same store the sessions were started in.
    fn killer(&self) -> Arc<dyn SessionKiller>;

    /// The job `launched` ran is over: its first turn ended, it failed, or it was stopped. A job that
    /// continued a person's conversation gives it back as it was (IST-48): the mode the job ran
    /// under does not stay on that conversation.
    fn job_over<'a>(
        &'a self,
        _deployment_id: &'a str,
        _launched: &'a Launched,
    ) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async {})
    }

    /// Whether the session a continuing job would go into is in the middle of a turn (IST-48).
    /// Such a job is left queued rather than claimed, like one whose issue lock is taken, and is
    /// sent once that turn is over.
    fn continuation_busy<'a>(
        &'a self,
        _deployment_id: &'a str,
        _issue_code: &'a str,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
        Box::pin(async { false })
    }
}

// ---------------------------------------------------------------------------
// What `trigger.list` reports
// ---------------------------------------------------------------------------

/// Why a takeable job was left queued by this computer (IST-23). Not a refusal: another of the
/// owner's machines may have the checkout, so the job stays queued — but the row says why.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SkipReason {
    /// The server sent no subject code (masked or none), so there is no prefix to map.
    NoSubject,
    /// No project folder mapping for the subject's prefix on this computer.
    NoMapping,
}

/// A queued job this computer saw and did not take, with the reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedJob {
    pub job_id: String,
    pub trigger_id: String,
    pub reason: SkipReason,
    /// The unmapped prefix, when there was one.
    pub prefix: Option<String>,
}

/// A job this computer is running right now, as `trigger.list` reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningJob {
    pub job_id: String,
    pub trigger_id: String,
    pub session_id: Option<String>,
    pub deadline_ms: i64,
}

/// The whole answer to `trigger.list`. Masked by construction: ids, a reason and a prefix — no
/// prompt, no issue title, no path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerState {
    pub running: Vec<RunningJob>,
    /// Takeable jobs this computer left queued on its last poll, and why (IST-23).
    pub skipped: Vec<SkippedJob>,
    /// Whether a worker is installed at all (RLY-3-11, D-9).
    ///
    /// `lib.rs` builds the worker only once there is a permission lease, so until this app is logged
    /// in to that server there is nobody to ask. The command used to answer `not_routed_yet` in that
    /// state and the browser swallowed the refusal into empty lists — which made "nothing is held
    /// up" and "we could not ask" the same screen. The flag is the difference, and it is on the
    /// answer rather than in a rejection so the empty lists stay readable.
    pub worker_active: bool,
}

impl TriggerState {
    /// The answer for a build with no worker: nothing running, nothing skipped, and **said out
    /// loud** that this is not the same as an empty queue.
    pub fn inactive() -> TriggerState {
        TriggerState {
            running: Vec::new(),
            skipped: Vec::new(),
            worker_active: false,
        }
    }
}

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

/// One connected account on one server, as the worker needs it. The same row the lease loop is
/// built from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TriggerDeployment {
    pub deployment_id: String,
    pub device_id: String,
    pub org_id: String,
    /// The account this device was registered for (IST-75). Each account connected to a server is
    /// its own device there with its own job queue, so it has its own loop.
    pub account_user_id: String,
    /// The queue is read with the server's own bearer token instead of the device signature: the
    /// Standalone server this app runs (T2), whose one account is this computer's user and which
    /// has no device registration ([`TriggerWorker::set_bearer_tokens`]). `device_id` is then only
    /// the `claimedBy` this app quotes.
    pub bearer: bool,
}

/// What the worker's entries are keyed by: `(deployment_id, account_user_id)` (IST-75).
type ConnectionKey = (String, String);

fn key_of(deployment: &TriggerDeployment) -> ConnectionKey {
    (deployment.deployment_id.clone(), deployment.account_user_id.clone())
}

/// The intervals. Fields rather than constants so a test can drive the loop in milliseconds
/// instead of waiting on real minutes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkerConfig {
    /// How often the queue is listed. The desktop's timer, unchanged.
    pub poll_every: Duration,
    /// How often a running job's lease is renewed. The server's lease is five minutes and it
    /// refuses a renewal that arrives late, so a minute leaves room for one failure.
    pub renew_every: Duration,
    /// How often a running session is looked at.
    pub watch_every: Duration,
    /// The shortest wait between two polls of one server, however often [`TriggerWorker::poll_now`]
    /// is asked. A page that pokes in a loop costs the server one list per gap, not one per poke.
    pub min_poll_gap: Duration,
}

impl Default for WorkerConfig {
    fn default() -> Self {
        WorkerConfig {
            poll_every: Duration::from_secs(60),
            renew_every: Duration::from_secs(60),
            watch_every: Duration::from_secs(2),
            min_poll_gap: Duration::from_secs(3),
        }
    }
}

struct Entry {
    deployment: TriggerDeployment,
    skipped: Vec<SkippedJob>,
    /// The jobs this server is running here, each with what a report for it would look like, minus
    /// the status (RLY-5-4).
    ///
    /// Kept here and **not** on [`RunningJob`], which is serialised into `trigger.list`: it carries
    /// the job token, and a browser must never be handed the credential the agent writes with (§2).
    /// It exists so that a stop that comes from outside the job's own loop — 전체 작업 중단, a
    /// logout, a revoked device — can still tell the server the job ended instead of leaving it to
    /// look running until its lease lapses.
    running: Vec<(RunningJob, ReportRequest)>,
    task: Option<tokio::task::JoinHandle<()>>,
    /// Passes the loop started and did not wait for — each one lives as long as the jobs it took,
    /// so the loop can keep listing while they run. Aborted with the loop.
    passes: Vec<tokio::task::JoinHandle<()>>,
    /// Cuts the loop's wait short — [`TriggerWorker::poll_now`]. A `Notify` keeps one permit, so a
    /// burst of pokes during a poll becomes one more poll, not several.
    wake: Arc<tokio::sync::Notify>,
}

/// One polling loop per connected account per server (D8, IST-75).
pub struct TriggerWorker {
    ctx: Arc<dyn RuntimeContext>,
    api: Arc<dyn TriggerApi>,
    launcher: Arc<dyn SessionLauncher>,
    /// Only for its issue lock. A trigger job is not a `jobs::Job`, but it works on the same
    /// issues, so it queues behind the same mutex.
    jobs: JobStore,
    gate: Arc<dyn LeaseGate>,
    config: WorkerConfig,
    entries: Mutex<HashMap<ConnectionKey, Entry>>,
    /// Jobs running on this computer, every server together — what [`max_concurrent`] bounds.
    active: AtomicUsize,
    /// Where a [`TriggerDeployment::bearer`] connection's token comes from, per origin.
    bearer_tokens: Mutex<Option<super::StandaloneToken>>,
    /// The tray's 연결 일시 중지 (per server, and all), the table the core refuses new work with.
    /// None until `lib.rs` hands it in, which pauses nothing.
    pauses: Mutex<Option<Arc<PausedDeployments>>>,
    /// Workspaces that take one job at a time, whatever issue it is on (a source install's folder:
    /// two agents editing one checkout would trip over each other), and what runs before a job's
    /// session starts in one of them (a backup of the data the job may change).
    exclusive: Mutex<HashMap<String, Option<BeforeLaunch>>>,
}

/// Run before a job starts in an [exclusive](TriggerWorker::set_exclusive) workspace, with its
/// server: `Err` fails the job with that sentence.
pub type BeforeLaunch = Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;

/// One of the [`max_concurrent`] places, held from just before the claim until the job is over.
struct Slot<'a> {
    worker: &'a TriggerWorker,
    /// Set once the job really ran. Only then is a freed place news: a claim the server refused
    /// gives its place back quietly, or every refusal would set off another poll at once.
    ran: bool,
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.worker.active.fetch_sub(1, Ordering::SeqCst);
        if self.ran {
            // Any server's queue may be what fills it.
            for entry in self.worker.entries.lock().expect("trigger lock").values() {
                entry.wake.notify_one();
            }
        }
    }
}

/// What a claimed job leaves here, undone however [`TriggerWorker::run_claimed`] stops. A pass
/// aborted by [`TriggerWorker::stop_for`], [`TriggerWorker::stop_account`] or a re-registration
/// drops it mid-job: the job's loop will never report or renew again, so the job is reported failed,
/// its session ended and a conversation it continued given back, as an outside stop does
/// ([`TriggerWorker::abort_running_account`]). Either way the conversation stops writing with the
/// job's token and the job leaves the running list.
struct ClaimGuard<'a> {
    worker: &'a TriggerWorker,
    key: ConnectionKey,
    /// The claim's report, status unset.
    report: ReportRequest,
    launched: Option<Launched>,
    /// Set once the job's own loop has ended it.
    finished: bool,
}

impl Drop for ClaimGuard<'_> {
    fn drop(&mut self) {
        let deployment_id = self.key.0.clone();
        let job_id = self.report.job_id.clone();
        self.worker.remove_running(&self.key, &job_id);
        super::credentials::clear_job(&deployment_id, &job_id);
        if self.finished {
            return;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let (api, ctx, launcher) = (Arc::clone(&self.worker.api), Arc::clone(&self.worker.ctx), Arc::clone(&self.worker.launcher));
        let mut report = self.report.clone();
        report.status = Some("failed".to_string());
        report.error = Some(REASON_CONNECTION_ENDED.to_string());
        let launched = self.launched.take();
        runtime.spawn(async move {
            if let Err(e) = api.report(report).await {
                eprintln!("[relay] 트리거 작업 중단 보고가 실패했습니다 ({job_id}): {e}");
            }
            let killer = launcher.killer();
            let _ = jobguard::abort(ctx.as_ref(), killer.as_ref(), &deployment_id, &job_id, REASON_CONNECTION_ENDED).await;
            if let Some(launched) = launched {
                launcher.job_over(&deployment_id, &launched).await;
            }
        });
    }
}

impl TriggerWorker {
    pub fn new(
        ctx: Arc<dyn RuntimeContext>,
        api: Arc<dyn TriggerApi>,
        launcher: Arc<dyn SessionLauncher>,
        jobs: JobStore,
        gate: Arc<dyn LeaseGate>,
    ) -> Arc<TriggerWorker> {
        TriggerWorker::with_config(ctx, api, launcher, jobs, gate, WorkerConfig::default())
    }

    pub fn with_config(
        ctx: Arc<dyn RuntimeContext>,
        api: Arc<dyn TriggerApi>,
        launcher: Arc<dyn SessionLauncher>,
        jobs: JobStore,
        gate: Arc<dyn LeaseGate>,
        config: WorkerConfig,
    ) -> Arc<TriggerWorker> {
        Arc::new(TriggerWorker {
            ctx,
            api,
            launcher,
            jobs,
            gate,
            config,
            entries: Mutex::new(HashMap::new()),
            active: AtomicUsize::new(0),
            bearer_tokens: Mutex::new(None),
            pauses: Mutex::new(None),
            exclusive: Mutex::new(HashMap::new()),
        })
    }

    /// Makes `workspace_id` take one job at a time, with `before` run ahead of each.
    pub fn set_exclusive(&self, workspace_id: &str, before: Option<BeforeLaunch>) {
        if let Ok(mut held) = self.exclusive.lock() {
            held.insert(workspace_id.to_string(), before);
        }
    }

    pub fn clear_exclusive(&self, workspace_id: &str) {
        if let Ok(mut held) = self.exclusive.lock() {
            held.remove(workspace_id);
        }
    }

    fn exclusive_of(&self, workspace_id: &str) -> Option<Option<BeforeLaunch>> {
        self.exclusive.lock().ok()?.get(workspace_id).cloned()
    }

    /// The pause table a paused server's queue is left alone by: not listed, and nothing claimed.
    pub fn set_pauses(&self, pauses: Arc<PausedDeployments>) {
        if let Ok(mut held) = self.pauses.lock() {
            *held = Some(pauses);
        }
    }

    /// Whether the user paused this server (or all of them). A table that cannot be read is paused
    /// (fail closed).
    fn paused(&self, deployment_id: &str) -> bool {
        match self.pauses.lock() {
            Ok(held) => held.as_ref().is_some_and(|p| p.is_paused(deployment_id)),
            Err(_) => true,
        }
    }

    /// The token source a [`TriggerDeployment::bearer`] connection signs its listing and claims with.
    pub fn set_bearer_tokens(&self, tokens: super::StandaloneToken) {
        if let Ok(mut held) = self.bearer_tokens.lock() {
            *held = Some(tokens);
        }
    }

    /// Records a connection without starting its loop — the seam the tests step through by hand.
    /// Registering one that is already there replaces it; the server's other accounts are left
    /// alone.
    pub fn register(&self, deployment: TriggerDeployment) {
        let key = key_of(&deployment);
        self.stop_account(&key.0, &key.1);
        self.entries.lock().expect("trigger lock").insert(
            key,
            Entry {
                deployment,
                skipped: Vec::new(),
                running: Vec::new(),
                task: None,
                passes: Vec::new(),
                wake: Arc::new(tokio::sync::Notify::new()),
            },
        );
    }

    /// Registers a connection and starts polling for it.
    pub fn start_for(self: &Arc<Self>, deployment: TriggerDeployment) {
        let key = key_of(&deployment);
        self.register(deployment);

        let worker = Arc::clone(self);
        let loop_key = key.clone();
        let handle = tokio::spawn(async move { worker.run_loop(loop_key).await });
        if let Some(entry) = self.entries.lock().expect("trigger lock").get_mut(&key) {
            entry.task = Some(handle);
        }
    }

    /// Stops polling one server — every account connected to it — and forgets what it was waiting
    /// on.
    ///
    /// A job still running loses the pass that watched it, and with it every report and renewal it
    /// would have had: it is reported failed and its session ended ([`ClaimGuard`]) rather than left
    /// claimed with the job's token in its conversation until the lease lapses.
    pub fn stop_for(&self, deployment_id: &str) {
        let removed: Vec<Entry> = {
            let mut entries = self.entries.lock().expect("trigger lock");
            let keys: Vec<ConnectionKey> = entries
                .keys()
                .filter(|(d, _)| d == deployment_id)
                .cloned()
                .collect();
            keys.iter().filter_map(|k| entries.remove(k)).collect()
        };
        for entry in removed {
            entry.task.into_iter().chain(entry.passes).for_each(|t| t.abort());
        }
    }

    /// Stops polling for one account of one server (IST-75). The server's other accounts keep
    /// their loops. Same as [`stop_for`](TriggerWorker::stop_for) about running jobs.
    pub fn stop_account(&self, deployment_id: &str, account_user_id: &str) {
        let removed = self
            .entries
            .lock()
            .expect("trigger lock")
            .remove(&(deployment_id.to_string(), account_user_id.to_string()));
        if let Some(entry) = removed {
            entry.task.into_iter().chain(entry.passes).for_each(|t| t.abort());
        }
    }

    /// Whether any account of this server has a loop registered.
    pub fn is_registered(&self, deployment_id: &str) -> bool {
        self.entries
            .lock()
            .expect("trigger lock")
            .keys()
            .any(|(d, _)| d == deployment_id)
    }

    /// Whether this account of this server has a loop registered (IST-75).
    pub fn is_account_registered(&self, deployment_id: &str, account_user_id: &str) -> bool {
        self.entries
            .lock()
            .expect("trigger lock")
            .contains_key(&(deployment_id.to_string(), account_user_id.to_string()))
    }

    /// The keys of one server's connections.
    fn keys_of(&self, deployment_id: &str) -> Vec<ConnectionKey> {
        let mut keys: Vec<ConnectionKey> = self
            .entries
            .lock()
            .expect("trigger lock")
            .keys()
            .filter(|(d, _)| d == deployment_id)
            .cloned()
            .collect();
        keys.sort();
        keys
    }

    /// Asks for this server's queue to be listed now rather than at the end of the wait (IST-28).
    ///
    /// A browser on this computer sends it right after its user changed an issue, which is the
    /// moment a personal trigger may just have queued a job — so the job starts in seconds instead
    /// of up to a minute later. Only a hint: what may be claimed is still the server's decision on
    /// the next list. Every account's loop of that server is woken. `false` when this server has no
    /// loop here.
    pub fn poll_now(&self, deployment_id: &str) -> bool {
        let entries = self.entries.lock().expect("trigger lock");
        let mut any = false;
        for ((d, _), entry) in entries.iter() {
            if d == deployment_id {
                entry.wake.notify_one();
                any = true;
            }
        }
        any
    }

    async fn run_loop(self: Arc<Self>, key: ConnectionKey) {
        let Some(wake) = self
            .entries
            .lock()
            .expect("trigger lock")
            .get(&key)
            .map(|e| Arc::clone(&e.wake))
        else {
            return;
        };
        loop {
            // A poke that arrived since the wait ended is answered by this poll; left stored, it
            // would buy a second one straight after. `timeout` polls the future once before its
            // deadline, which is what takes the permit.
            let _ = tokio::time::timeout(Duration::ZERO, wake.notified()).await;
            // Not awaited: a pass lasts as long as the jobs it started, and the next one has to be
            // able to fill a place that frees up meanwhile.
            let worker = Arc::clone(&self);
            let pass_key = key.clone();
            let pass = tokio::spawn(async move { worker.poll_account(&pass_key.0, &pass_key.1).await });
            match self.entries.lock().expect("trigger lock").get_mut(&key) {
                Some(entry) => {
                    entry.passes.retain(|p| !p.is_finished());
                    entry.passes.push(pass);
                }
                None => pass.abort(),
            }
            // The gap first, whatever woke us; then the rest of the interval, unless poked.
            let gap = self.config.min_poll_gap.min(self.config.poll_every);
            tokio::time::sleep(gap).await;
            tokio::select! {
                _ = tokio::time::sleep(self.config.poll_every - gap) => {}
                _ = wake.notified() => {}
            }
            if !self.is_account_registered(&key.0, &key.1) {
                return; // deregistered while we slept
            }
        }
    }

    /// One pass over one server's queues — every connected account's — starting every job there is
    /// a place and a free checkout for, and returning when those jobs are over. Public so a test
    /// can step the loop instead of waiting on real minutes.
    pub async fn poll_once(&self, deployment_id: &str) {
        let passes: Vec<_> = self
            .keys_of(deployment_id)
            .into_iter()
            .map(|(d, account)| async move { self.poll_account(&d, &account).await })
            .collect();
        futures::future::join_all(passes).await;
    }

    /// One pass over one account's queue on one server (IST-75).
    pub async fn poll_account(&self, deployment_id: &str, account_user_id: &str) {
        // Design §8: 서버에 연결할 수 없으면 새 작업·자동 재개를 거부한다. A lease that is not
        // Active is exactly that state, and a trigger job is new work — so this server is not even
        // asked. Another server's loop is untouched; the leases are per server (D8).
        if !self.gate.is_active(deployment_id, Some(account_user_id)) {
            return;
        }
        // 연결 일시 중지 refuses new work; a trigger job is new work, so a paused server is not asked.
        if self.paused(deployment_id) {
            return;
        }
        let key = (deployment_id.to_string(), account_user_id.to_string());
        let Some(deployment) = self.deployment(&key) else {
            return;
        };
        let limit = max_concurrent(self.ctx.as_ref());
        if self.active.load(Ordering::SeqCst) >= limit {
            return;
        }

        let Some(request) = self.device_request(&deployment, "GET", JOBS_PATH, Vec::new()) else {
            return;
        };
        let jobs = match self.api.list_jobs(request).await {
            Ok(jobs) => jobs,
            Err(e) => {
                eprintln!("[relay] 트리거 작업 목록을 읽지 못했습니다 ({deployment_id}): {e}");
                return;
            }
        };

        let mappings = crate::runtime::workspaces::load_all(self.ctx.as_ref(), deployment_id).unwrap_or_default();
        let mut skipped = Vec::new();
        let mut targets: Vec<(QueuedJob, Workspace)> = Vec::new();
        // Oldest last in the server's listing, so the queue is walked backwards to take the oldest
        // first — a queue is a queue.
        for job in jobs.iter().rev() {
            if !job.is_takeable() {
                continue;
            }
            // The id goes into the claim's and the reports' paths.
            if !crate::tracker::chat_attachments::plain_id(&job.id) {
                eprintln!("[relay] 트리거 작업 id 가 경로에 쓸 수 없는 모양이라 건너뜁니다 ({deployment_id})");
                continue;
            }
            // A checkout this computer does not have is not a refusal — another of the owner's
            // machines may well have it, so the job stays queued and is simply not ours to take.
            // But the row has to say so rather than sit at "queued" with no explanation.
            let Some(prefix) = job.prefix() else {
                skipped.push(SkippedJob {
                    job_id: job.id.clone(),
                    trigger_id: job.trigger_id.clone(),
                    reason: SkipReason::NoSubject,
                    prefix: None,
                });
                continue;
            };
            // This device's org: the job came from its queue, and the same prefix in another org is
            // another project with another checkout.
            let Some(mapping) = mapping_of(&mappings, &deployment.org_id, prefix) else {
                skipped.push(SkippedJob {
                    job_id: job.id.clone(),
                    trigger_id: job.trigger_id.clone(),
                    reason: SkipReason::NoMapping,
                    prefix: Some(prefix.to_string()),
                });
                continue;
            };
            targets.push((job.clone(), mapping.clone()));
        }
        self.set_skipped(&key, skipped);

        let mut starts = Vec::new();
        for (job, mapping) in targets {
            if self.active.load(Ordering::SeqCst) >= limit {
                break; // the rest stay queued on the server until a place frees up
            }
            // The issue lock `dispatch::run_with_locks` takes — per server, because the same prefix
            // on two servers is two different issues. **Tried, not waited for**, and before the
            // claim: a job whose issue is busy is left queued on the server rather than claimed and
            // parked here with its lease running. No work-tree lock — see the module comment.
            // An exclusive workspace is locked as a whole: one job in it, on any issue.
            let lock_key = match self.exclusive_of(&mapping.workspace_id) {
                Some(_) => format!("workspace:{}", mapping.workspace_id),
                None => job.subject_code.clone().unwrap_or_else(|| job.id.clone()),
            };
            let issue_lock = self
                .jobs
                .issue_lock(deployment_id, &lock_key)
                .await;
            let Ok(issue_guard) = issue_lock.try_lock_owned() else {
                continue;
            };
            if job.continue_session {
                if let Some(code) = job.subject_code.as_deref() {
                    if self.launcher.continuation_busy(deployment_id, code).await {
                        continue;
                    }
                }
            }
            let Some(slot) = self.reserve(limit) else {
                break; // another server's pass took the last place meanwhile
            };
            starts.push(self.take(&deployment, job, mapping, slot, issue_guard));
        }
        futures::future::join_all(starts).await;
    }

    /// Takes one of the `limit` places, or `None` when they are all in use.
    fn reserve(&self, limit: usize) -> Option<Slot<'_>> {
        self.active
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| (n < limit).then_some(n + 1))
            .ok()
            .map(|_| Slot { worker: self, ran: false })
    }

    /// Claims one job and runs it to the end of its first turn. The place and the issue lock are
    /// held until then.
    async fn take(
        &self,
        deployment: &TriggerDeployment,
        job: QueuedJob,
        mapping: Workspace,
        mut slot: Slot<'_>,
        _issue_guard: tokio::sync::OwnedMutexGuard<()>,
    ) {
        // Paused since the listing: nothing is claimed.
        if self.paused(&deployment.deployment_id) {
            return;
        }
        let Some(device) = self.device_request(
            deployment,
            "POST",
            &claim_path(&job.id),
            claim_body(&deployment.device_id, &job.definition_version),
        ) else {
            return;
        };
        // Captured before the request, not after: the round trip is time already spent out of the
        // lease, and the local abort deadline has to account for it (§3.3).
        let request_started_ms = self.ctx.now_ms() as i64;
        let claimed = match self
            .api
            .claim(ClaimRequest {
                device,
                job_id: job.id.clone(),
                definition_version: job.definition_version.clone(),
            })
            .await
        {
            Ok(claimed) => claimed,
            Err(TriggerApiError::DefinitionChanged) => {
                // The definition moved between the listing and the claim. The next poll lists the
                // current version and claims under that.
                eprintln!(
                    "[relay] 트리거 정의가 바뀌어 다음 폴링에서 다시 가져옵니다 ({})",
                    job.id
                );
                return;
            }
            Err(e) => {
                eprintln!("[relay] 트리거 작업을 가져오지 못했습니다 ({}): {e}", job.id);
                return;
            }
        };

        slot.ran = true;
        self.run_claimed(deployment, &job, &mapping, claimed, request_started_ms)
            .await;
    }

    /// Runs a claimed job to the end of its first turn. The claim's local state goes however this
    /// stops — ended, or dropped with a pass that was aborted ([`ClaimGuard`]).
    async fn run_claimed(
        &self,
        deployment: &TriggerDeployment,
        job: &QueuedJob,
        mapping: &Workspace,
        claimed: ClaimedJob,
        request_started_ms: i64,
    ) {
        // The answer is for the job that was asked for; its id goes into the reports' paths.
        if claimed.job.id != job.id {
            eprintln!("[relay] 서버가 다른 트리거 작업을 넘겨 실행하지 않습니다 ({})", job.id);
            return;
        }
        let mut guard = ClaimGuard {
            worker: self,
            key: key_of(deployment),
            report: ReportRequest {
                deployment_id: deployment.deployment_id.clone(),
                org_id: deployment.org_id.clone(),
                job_id: claimed.job.id.clone(),
                job_token: claimed.job_token.clone(),
                claimed_by: deployment.device_id.clone(),
                status: None,
                session_id: None,
                error: None,
                conversation_id: None,
                resumed: None,
            },
            launched: None,
            finished: false,
        };
        self.run_claimed_in(deployment, job, mapping, claimed, request_started_ms, &mut guard).await;
        guard.finished = true;
    }

    async fn run_claimed_in(
        &self,
        deployment: &TriggerDeployment,
        job: &QueuedJob,
        mapping: &Workspace,
        claimed: ClaimedJob,
        request_started_ms: i64,
        guard: &mut ClaimGuard<'_>,
    ) {
        let deployment_id = deployment.deployment_id.as_str();
        let lease = JobLease {
            job_id: claimed.job.id.clone(),
            claimed_by: deployment.device_id.clone(),
            request_started_ms,
            server_now: claimed.server_now.clone(),
            lease_until: claimed.lease_until.clone(),
        };
        let report = |status: Option<&str>, session_id: Option<String>, error: Option<String>| {
            ReportRequest {
                deployment_id: deployment_id.to_string(),
                org_id: deployment.org_id.clone(),
                job_id: claimed.job.id.clone(),
                job_token: claimed.job_token.clone(),
                claimed_by: deployment.device_id.clone(),
                status: status.map(|s| s.to_string()),
                session_id,
                error,
                conversation_id: None,
                resumed: None,
            }
        };

        // The claim's mode is the CLI's; the listing's ceiling is what the owner's rule allows. A mode
        // past it — or one this app does not know — is not run.
        if !within_ceiling(claimed.job.permission_mode.as_deref(), job.permission_ceiling.as_deref()) {
            let error = "트리거 작업의 권한 모드가 목록에 보인 상한을 넘어 실행하지 않았습니다".to_string();
            let _ = self.api.report(report(Some("failed"), None, Some(error.clone()))).await;
            eprintln!("[relay] {error} ({})", claimed.job.id);
            return;
        }
        if NATIVE_YES_ABOVE_ACCEPT_EDITS && above_accept_edits(claimed.job.permission_mode.as_deref()) {
            // Where the native yes per (triggerId, definitionVersion) goes. Until it is built, such a
            // job is refused rather than run unasked.
            let error = "이 컴퓨터에서 이 트리거의 권한 모드를 허용해야 실행합니다".to_string();
            let _ = self.api.report(report(Some("failed"), None, Some(error.clone()))).await;
            eprintln!("[relay] {error} ({})", claimed.job.id);
            return;
        }

        let installed: Vec<String> = crate::runtime::runners::load(self.ctx.as_ref())
            .await
            .unwrap_or_default()
            .iter()
            .map(|r| r.id().to_string())
            .collect();
        let (runner_id, model) = pick_runner(
            &installed,
            claimed.job.runner_id.as_deref(),
            claimed.job.model.as_deref(),
            mapping,
        );

        // The one variable the server deliberately left standing: a project's path is a mapping
        // on this machine, and two of the owner's computers can disagree about it. The folder as
        // the base checks it now (S-29), not as stored.
        let root = match crate::runtime::sandbox::root_for(self.ctx.as_ref(), deployment_id, &mapping.workspace_id).await {
            Ok(root) => root.display().to_string(),
            Err(e) => {
                // A fixed sentence to the server: the sandbox's own names this computer's folders.
                let (_, error) = crate::tracker::protocol::git::refusal_parts(e);
                let _ = self.api.report(report(Some("failed"), None, Some(error.clone()))).await;
                eprintln!("[relay] 트리거 작업의 폴더를 쓸 수 없습니다: {error}");
                return;
            }
        };
        if let Some(Some(before)) = self.exclusive_of(&mapping.workspace_id) {
            if let Err(error) = before(deployment_id.to_string()).await {
                let _ = self.api.report(report(Some("failed"), None, Some(error.clone()))).await;
                eprintln!("[relay] 트리거 작업 전 준비가 실패했습니다 ({}): {error}", claimed.job.id);
                return;
            }
        }
        let prompt = claimed.job.prompt.replace("{{project.sourcePath}}", &root);
        let spec = LaunchSpec {
            deployment_id: deployment_id.to_string(),
            account_user_id: deployment.account_user_id.clone(),
            org_id: deployment.org_id.clone(),
            project_id: (!job.project_id.is_empty()).then(|| job.project_id.clone()),
            project_prefix: prefix_of(&mapping.key).to_string(),
            issue_code: claimed.job.subject_code.clone().unwrap_or_default(),
            // Labelled by the issue the server named (IST-107); else the prompt's first line. The
            // trigger name is the same for every job it makes, so it told sessions apart from nothing.
            title: claimed
                .job
                .session_title
                .clone()
                .filter(|t| !t.trim().is_empty())
                .or_else(|| derive_title(&prompt))
                .unwrap_or_else(|| claimed.job.trigger_name.clone()),
            runner_id,
            model,
            workspace_id: mapping.workspace_id.clone(),
            permission_mode: claimed.job.permission_mode.clone(),
            effort: mapping.default_effort.clone(),
            prompt,
            job_token: claimed.job_token.clone(),
            lease: lease.clone(),
            continue_session: claimed.job.continue_session,
        };

        let launched = match self.launcher.start(spec).await {
            Ok(launched) => launched,
            Err(e) => {
                // A deadline that had already passed, or a checkout that is gone. Either way the
                // job is reported failed rather than left looking claimed until its lease runs out.
                let _ = self
                    .api
                    .report(report(Some("failed"), None, Some(e.clone())))
                    .await;
                eprintln!("[relay] 트리거 세션을 시작하지 못했습니다: {e}");
                return;
            }
        };

        guard.launched = Some(launched.clone());
        let session_id = launched.session_id.clone();
        let key = key_of(deployment);
        self.add_running(
            &key,
            RunningJob {
                job_id: claimed.job.id.clone(),
                trigger_id: job.trigger_id.clone(),
                session_id: Some(session_id.clone()),
                deadline_ms: 0,
            },
            // The template an outside stop reports with (RLY-5-4): the same claim, status filled in
            // by whoever ends the job.
            report(None, Some(session_id.clone()), None),
        );
        let started = ReportRequest {
            conversation_id: launched.conversation_id.clone(),
            resumed: Some(launched.resumed),
            ..report(Some("running"), Some(session_id.clone()), None)
        };
        if self
            .api
            .report(started)
            .await
            .is_err()
        {
            // Not fatal by itself — the lease renewals below carry the same claim, and the
            // supervisor already holds a deadline for this session.
            eprintln!("[relay] 트리거 작업 시작 보고가 실패했습니다 ({})", claimed.job.id);
        }

        self.watch(deployment, &claimed, &session_id, &report).await;
        self.remove_running(&key, &claimed.job.id);
        // The job is over: its conversation writes as its account again.
        super::credentials::clear_job(deployment_id, &claimed.job.id);
        self.launcher.job_over(deployment_id, &launched).await;
    }

    /// Follows one session until its first turn ends.
    ///
    /// §3: **the job's end is not the session's end.** The session stays idle afterwards so the
    /// person can carry on in it; what closes the job — and frees its place here — is the first
    /// turn finishing.
    async fn watch<F>(
        &self,
        deployment: &TriggerDeployment,
        claimed: &ClaimedJob,
        session_id: &str,
        report: &F,
    ) where
        F: Fn(Option<&str>, Option<String>, Option<String>) -> ReportRequest,
    {
        let deployment_id = deployment.deployment_id.as_str();
        let mut seen_running = false;
        let mut reported_waiting = false;
        let mut since_renew = Duration::ZERO;

        loop {
            tokio::time::sleep(self.config.watch_every).await;
            since_renew += self.config.watch_every;

            match self.launcher.poll(deployment_id, session_id).await {
                SessionState::Starting => {}
                SessionState::Running => {
                    seen_running = true;
                    if reported_waiting {
                        reported_waiting = false;
                        let _ = self.api.report(report(Some("running"), None, None)).await;
                    }
                }
                SessionState::WaitingPermission => {
                    seen_running = true;
                    if !reported_waiting {
                        reported_waiting = true;
                        let _ = self
                            .api
                            .report(report(Some("waiting_permission"), None, None))
                            .await;
                    }
                }
                SessionState::Idle => {
                    // Idle *before* the first turn started is the CLI waiting for the prompt, not
                    // a turn that ended. Only the running → idle transition closes the job.
                    if !seen_running {
                        continue;
                    }
                    match self.api.report(report(Some("done"), None, None)).await {
                        Ok(_) => {
                            jobguard::release(deployment_id, &claimed.job.id).await;
                        }
                        Err(_) => {
                            // A `done` the server never heard leaves the job claimed, so the
                            // supervision is kept: the lease lapses and the server closes the job
                            // itself. Releasing here would end the session's deadline while the
                            // server still thinks an agent is working.
                            eprintln!(
                                "[relay] 트리거 작업 완료 보고가 실패했습니다 ({})",
                                claimed.job.id
                            );
                        }
                    }
                    return;
                }
                SessionState::Failed(error) => {
                    let _ = self.api.report(report(Some("failed"), None, Some(error))).await;
                    jobguard::release(deployment_id, &claimed.job.id).await;
                    return;
                }
                SessionState::Gone => {
                    let _ = self
                        .api
                        .report(report(
                            Some("failed"),
                            None,
                            Some("세션이 사라졌습니다".to_string()),
                        ))
                        .await;
                    jobguard::release(deployment_id, &claimed.job.id).await;
                    return;
                }
            }

            if since_renew >= self.config.renew_every {
                since_renew = Duration::ZERO;
                if !self.renew(deployment, claimed, report).await {
                    return;
                }
            }
        }
    }

    /// One lease renewal. Answers whether the job may carry on.
    async fn renew<F>(&self, deployment: &TriggerDeployment, claimed: &ClaimedJob, report: &F) -> bool
    where
        F: Fn(Option<&str>, Option<String>, Option<String>) -> ReportRequest,
    {
        let deployment_id = deployment.deployment_id.as_str();
        let request_started_ms = self.ctx.now_ms() as i64;
        match self.api.report(report(None, None, None)).await {
            Ok(ack) => {
                let Some(lease_until) = ack.lease_until else {
                    return true;
                };
                // Only ever on a success. A timeout, a dropped connection or a 5xx must leave the
                // deadline exactly where it is — which happens by itself, because this is not
                // reached.
                let renewed = JobLease {
                    job_id: claimed.job.id.clone(),
                    claimed_by: deployment.device_id.clone(),
                    request_started_ms,
                    server_now: ack.server_now,
                    lease_until,
                };
                let killer = self.launcher.killer();
                if let Err(e) =
                    jobguard::renew(self.ctx.as_ref(), killer.as_ref(), deployment_id, &renewed).await
                {
                    eprintln!("[relay] 트리거 작업 리스를 연장하지 못했습니다: {e}");
                    return false;
                }
                true
            }
            Err(TriggerApiError::Refused(status)) => {
                // The server saying no — cancelled, closed, not this runner, token dead — is final,
                // and the agent is still editing files until something stops it.
                let killer = self.launcher.killer();
                let _ = jobguard::abort(
                    self.ctx.as_ref(),
                    killer.as_ref(),
                    deployment_id,
                    &claimed.job.id,
                    &format!("server {status}"),
                )
                .await;
                false
            }
            // Silence. The supervisor's own deadline is what ends this if it goes on.
            Err(_) => true,
        }
    }

    /// What `tracker.trigger.list` answers to a page acting as `principal` (IST-75): its own
    /// account's connection only. `None` — a page that acts as no one — reads as no worker (fail
    /// closed).
    pub fn state_for(&self, deployment_id: &str, principal: Option<&str>) -> TriggerState {
        let Some(principal) = principal else {
            return TriggerState::inactive();
        };
        let entries = self.entries.lock().expect("trigger lock");
        let keys: Vec<ConnectionKey> = self
            .keys_of_locked(&entries, deployment_id)
            .into_iter()
            .filter(|(_, account)| account == principal)
            .collect();
        TriggerState {
            running: keys.iter().filter_map(|k| entries.get(k)).flat_map(|e| e.running.iter().map(|(job, _)| job.clone())).collect(),
            skipped: keys.iter().filter_map(|k| entries.get(k)).flat_map(|e| e.skipped.clone()).collect(),
            // Asked by an account this computer has no loop for: nobody could be asked.
            worker_active: !keys.is_empty(),
        }
    }

    /// `tracker.trigger.poll-now` from a page acting as `principal`: that account's loop only, and
    /// none for a page that acts as no one.
    pub fn poll_now_for(&self, deployment_id: &str, principal: Option<&str>) -> bool {
        let Some(principal) = principal else {
            return false;
        };
        let entries = self.entries.lock().expect("trigger lock");
        let mut any = false;
        for ((d, account), entry) in entries.iter() {
            if d == deployment_id && account == principal {
                entry.wake.notify_one();
                any = true;
            }
        }
        any
    }

    /// Trigger jobs running on this computer now, every server together (S8).
    pub fn running_count(&self) -> usize {
        self.entries.lock().map(|e| e.values().map(|entry| entry.running.len()).sum()).unwrap_or(0)
    }

    /// 전체 작업 중단: every trigger job of every server reported failed and its session ended.
    /// Answers how many.
    pub async fn abort_everything(&self, reason: &str) -> usize {
        let keys: Vec<ConnectionKey> = self.entries.lock().expect("trigger lock").keys().cloned().collect();
        let mut count = 0;
        for (deployment_id, account) in keys {
            let running = self.entries.lock().expect("trigger lock").get(&(deployment_id.clone(), account.clone())).map_or(0, |e| e.running.len());
            if self.abort_running_account(&deployment_id, &account, reason).await {
                count += running;
            }
        }
        count
    }

    /// What `trigger.list` answers for one server.
    pub fn state(&self, deployment_id: &str) -> TriggerState {
        TriggerState {
            running: self.running(deployment_id),
            skipped: self.skipped_of(deployment_id),
            worker_active: true,
        }
    }

    /// What every account of this server left queued, together.
    pub fn skipped_of(&self, deployment_id: &str) -> Vec<SkippedJob> {
        let entries = self.entries.lock().expect("trigger lock");
        self.keys_of_locked(&entries, deployment_id)
            .iter()
            .filter_map(|k| entries.get(k))
            .flat_map(|e| e.skipped.clone())
            .collect()
    }

    /// What every account of this server is running here, together.
    pub fn running(&self, deployment_id: &str) -> Vec<RunningJob> {
        let entries = self.entries.lock().expect("trigger lock");
        self.keys_of_locked(&entries, deployment_id)
            .iter()
            .filter_map(|k| entries.get(k))
            .flat_map(|e| e.running.iter().map(|(job, _)| job.clone()))
            .collect()
    }

    // ---- entry bookkeeping ----

    fn keys_of_locked(
        &self,
        entries: &HashMap<ConnectionKey, Entry>,
        deployment_id: &str,
    ) -> Vec<ConnectionKey> {
        let mut keys: Vec<ConnectionKey> = entries
            .keys()
            .filter(|(d, _)| d == deployment_id)
            .cloned()
            .collect();
        keys.sort();
        keys
    }

    fn deployment(&self, key: &ConnectionKey) -> Option<TriggerDeployment> {
        self.entries
            .lock()
            .expect("trigger lock")
            .get(key)
            .map(|e| e.deployment.clone())
    }

    /// Records a job this server is running, together with the report template that can close it
    /// from outside the loop (RLY-5-4). Both move as one: a running job with no way to report it is
    /// what leaves a server believing an agent is still working.
    fn add_running(&self, key: &ConnectionKey, running: RunningJob, report: ReportRequest) {
        if let Some(entry) = self.entries.lock().expect("trigger lock").get_mut(key) {
            entry.running.push((running, report));
        }
    }

    fn remove_running(&self, key: &ConnectionKey, job_id: &str) {
        if let Some(entry) = self.entries.lock().expect("trigger lock").get_mut(key) {
            entry.running.retain(|(job, _)| job.job_id != job_id);
        }
    }

    /// Ends every job this server is running, tells the server each was aborted, and kills the
    /// sessions through `jobguard` (RLY-5-4). Answers whether there was any.
    ///
    /// Called by [`crate::auth::lifecycle::Lifecycle`] — 전체 작업 중단, a logout, a device that was
    /// revoked. The report goes first: once `jobguard::abort` has killed the session the loop that
    /// would have reported `failed` is gone, and a job left `running` on the server blocks the next
    /// one until its lease lapses.
    pub async fn abort_running(&self, deployment_id: &str, reason: &str) -> bool {
        let mut any = false;
        for (d, account) in self.keys_of(deployment_id) {
            any |= self.abort_running_account(&d, &account, reason).await;
        }
        any
    }

    /// The same, for one account of one server only (IST-75) — what disconnecting that account
    /// does. The server's other accounts keep their jobs.
    pub async fn abort_running_account(
        &self,
        deployment_id: &str,
        account_user_id: &str,
        reason: &str,
    ) -> bool {
        let key = (deployment_id.to_string(), account_user_id.to_string());
        let reports: Vec<ReportRequest> = self
            .entries
            .lock()
            .expect("trigger lock")
            .get(&key)
            .map(|e| e.running.iter().map(|(_, report)| report.clone()).collect())
            .unwrap_or_default();
        if reports.is_empty() {
            return false;
        }
        let killer = self.launcher.killer();
        for mut report in reports {
            let job_id = report.job_id.clone();
            report.status = Some("failed".to_string());
            report.error = Some(reason.to_string());
            if let Err(e) = self.api.report(report).await {
                // Said and not retried: the session still has to die, and the server's own lease
                // is what closes the job if this never arrived.
                eprintln!("[relay] 트리거 작업 중단 보고가 실패했습니다 ({job_id}): {e}");
            }
            let _ = jobguard::abort(
                self.ctx.as_ref(),
                killer.as_ref(),
                deployment_id,
                &job_id,
                reason,
            )
            .await;
            self.remove_running(&key, &job_id);
            super::credentials::clear_job(deployment_id, &job_id);
        }
        true
    }

    /// Replaces the skipped list, logging each job the first time it is skipped for a reason.
    fn set_skipped(&self, key: &ConnectionKey, skipped: Vec<SkippedJob>) {
        let deployment_id = key.0.as_str();
        let mut entries = self.entries.lock().expect("trigger lock");
        let Some(entry) = entries.get_mut(key) else {
            return;
        };
        for item in &skipped {
            if !entry.skipped.contains(item) {
                eprintln!(
                    "[relay] 트리거 작업을 건너뜁니다 ({deployment_id}, {}): {:?} {}",
                    item.job_id,
                    item.reason,
                    item.prefix.as_deref().unwrap_or("")
                );
            }
        }
        entry.skipped = skipped;
    }

    /// The signed `Authorization` header for one request, or `None` when this app cannot build one.
    fn device_request(
        &self,
        deployment: &TriggerDeployment,
        method: &str,
        path: &str,
        body: Vec<u8>,
    ) -> Option<DeviceRequest> {
        if deployment.bearer {
            let tokens = self.bearer_tokens.lock().ok()?.clone()?;
            let token = tokens(&deployment.deployment_id)?;
            return Some(DeviceRequest {
                deployment_id: deployment.deployment_id.clone(),
                device_id: deployment.device_id.clone(),
                org_id: deployment.org_id.clone(),
                authorization: format!("Bearer {token}"),
                body,
            });
        }
        let identity = match crate::crypto::device_identity::DeviceIdentity::load_or_create(
            self.ctx.secrets(),
        ) {
            Ok(identity) => identity,
            Err(e) => {
                eprintln!("[relay] 기기 신원 키를 열 수 없습니다: {e}");
                return None;
            }
        };
        let ts_ms = self.ctx.now_ms() as i64;
        let authorization = crate::tracker::server::signing::device_auth_header(
            &identity,
            &deployment.deployment_id,
            &deployment.device_id,
            ts_ms,
            method,
            path,
            &body,
        )
        .ok()?;
        Some(DeviceRequest {
            deployment_id: deployment.deployment_id.clone(),
            device_id: deployment.device_id.clone(),
            org_id: deployment.org_id.clone(),
            authorization,
            body,
        })
    }
}

/// The runner and model a claimed job starts with.
///
/// A trigger stores a runner id, and runner ids are per computer: a runner re-created here, or one
/// picked while another target was selected, leaves the trigger naming a runner this app does not
/// have — and every job failed at once with `runner not found` (IST-23). So the trigger's runner
/// is used when it is installed here; otherwise the workspace's default runner (with its model,
/// since the trigger's model belongs to the runner it named). With neither, the trigger's id stands
/// and the start reports what is missing.
pub fn pick_runner(
    installed: &[String],
    trigger_runner: Option<&str>,
    trigger_model: Option<&str>,
    mapping: &Workspace,
) -> (String, String) {
    let mapping_model = || mapping.default_model.clone().unwrap_or_default();
    match (trigger_runner, mapping.default_runner_id.as_deref()) {
        (Some(id), _) if installed.iter().any(|r| r == id) => {
            (id.to_string(), trigger_model.map(str::to_string).unwrap_or_else(mapping_model))
        }
        (_, Some(fallback)) if installed.iter().any(|r| r == fallback) => {
            if let Some(id) = trigger_runner {
                eprintln!("[relay] 트리거의 러너({id})가 이 컴퓨터에 없어 프로젝트 기본 러너({fallback})로 실행합니다");
            }
            (fallback.to_string(), mapping_model())
        }
        (Some(id), _) => (id.to_string(), trigger_model.map(str::to_string).unwrap_or_else(mapping_model)),
        (None, fallback) => (fallback.unwrap_or_default().to_string(), mapping_model()),
    }
}

/// The workspace of `org_id`'s project `prefix` on this computer, when it has a folder.
///
/// v1 kept a project mapping per `(deployment, org, prefix)`; v2's page registers the project's
/// folder as a workspace keyed `<orgId>/<PREFIX>` (`workspace.register-root`), which is the same
/// triple. The same prefix in another org is another project with another checkout.
pub fn mapping_of<'a>(workspaces: &'a [Workspace], org_id: &str, prefix: &str) -> Option<&'a Workspace> {
    workspaces.iter().find(|w| {
        w.has_root()
            && w.key.split_once('/').is_some_and(|(org, p)| org == org_id && p.eq_ignore_ascii_case(prefix))
    })
}

/// The project prefix of a `<orgId>/<PREFIX>` workspace key.
fn prefix_of(key: &str) -> &str {
    key.split_once('/').map_or(key, |(_, prefix)| prefix)
}

/// A session title from a prompt: its first non-empty line that is not a heading, at most 80
/// characters (the base's rule for a conversation's title).
fn derive_title(prompt: &str) -> Option<String> {
    prompt
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| l.chars().take(80).collect())
}

/// How far a permission mode reaches, for comparing a session's mode with a job's ceiling.
/// `None` for a mode this app does not know, which is never treated as being under a ceiling.
fn mode_rank(mode: &str) -> Option<u8> {
    match mode {
        "plan" => Some(0),
        "default" => Some(1),
        "acceptEdits" => Some(2),
        "dontAsk" => Some(3),
        "bypassPermissions" => Some(4),
        _ => None,
    }
}

/// Whether a claimed job's `mode` is within the `ceiling` its listing showed. No mode is the runner's
/// own default, which asks; no ceiling is `plan`, the server's own default. A mode or a ceiling this
/// app does not know is never within.
fn within_ceiling(mode: Option<&str>, ceiling: Option<&str>) -> bool {
    let Some(mode) = mode.filter(|m| !m.is_empty()) else {
        return true;
    };
    matches!((mode_rank(mode), mode_rank(ceiling.unwrap_or("plan"))), (Some(mode), Some(ceiling)) if mode <= ceiling)
}

/// Whether `mode` reaches past `acceptEdits` ([`NATIVE_YES_ABOVE_ACCEPT_EDITS`]). An unknown mode
/// does.
fn above_accept_edits(mode: Option<&str>) -> bool {
    mode.filter(|m| !m.is_empty())
        .is_some_and(|m| mode_rank(m).is_none_or(|rank| rank > mode_rank("acceptEdits").unwrap_or(0)))
}

/// Whether a job may go into an existing conversation of its issue (IST-48) — one a trigger job
/// opened or one a person opened from the issue alike.
///
/// The runner has to be the same — one CLI cannot pick up another's thread — and the session's
/// current mode must not reach past the job's ceiling.
pub fn continuable(start: &crate::runtime::conversations::StartMeta, runner_id: &str, ceiling: Option<&str>) -> bool {
    if start.runner_id.is_empty() || start.runner_id != runner_id {
        return false;
    }
    match (mode_rank(&start.mode), mode_rank(ceiling.unwrap_or("plan"))) {
        (Some(session), Some(ceiling)) => session <= ceiling,
        _ => false,
    }
}

/// The issue's most recent conversation on this computer, with its start record: the one whose
/// stored context is `{kind: "issue", id: <code>}`. With `account`, only that account's own
/// conversations are considered (IST-75): a job claimed for one account must not continue in
/// another's session.
fn last_issue_conversation(
    ctx: &dyn RuntimeContext,
    deployment_id: &str,
    issue_code: &str,
    account: Option<&str>,
) -> Option<(String, crate::runtime::conversations::StartMeta)> {
    if issue_code.is_empty() {
        return None;
    }
    crate::runtime::conversations::list(ctx, deployment_id)
        .ok()?
        .into_iter()
        .find(|record| {
            record.start.context.as_ref().is_some_and(|c| c.kind == ISSUE_KIND && c.id == issue_code)
                && account.is_none_or(|account| {
                    crate::runtime::conversations::seen_by(record.start.principal.as_deref(), account)
                })
        })
        .map(|record| (record.conversation_id, record.start))
}

/// The context kind the page files an issue's conversations under (`contextOf` in the web).
const ISSUE_KIND: &str = "issue";

/// A fresh `conv_` id, as a page mints one.
fn new_conversation_id() -> String {
    use base64::Engine;
    use rand_core::RngCore;
    let mut bytes = [0u8; 16];
    rand_core::OsRng.fill_bytes(&mut bytes);
    format!("conv_{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

// ---------------------------------------------------------------------------
// The real launcher
// ---------------------------------------------------------------------------

impl SessionKiller for crate::runtime::sessions::SessionStore {
    fn stop_session<'a>(&'a self, deployment_id: &'a str, session_id: &'a str) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let _ = crate::runtime::sessions::stop(self, deployment_id, session_id).await;
        })
    }
}

/// [`SessionLauncher`] over the base's sessions — a resident CLI session filed as a conversation
/// (S10: the row, the start record with the account and the issue's context, the session and the
/// join, as `conversation.start` writes them).
///
/// A job's tools act with the **job's own token** (§2): `server::tools` routes the conversation's MCP
/// calls through it while the job is supervised, so a write the agent makes is the job's and not its
/// owner's — which is what keeps it from firing the next trigger on the issue (IST-48).
pub struct RuntimeSessionLauncher {
    ctx: crate::runtime::SharedRuntime,
    backend: Arc<crate::runtime::commands::RuntimeBackend>,
    /// The mode each conversation a job continued had before the job (IST-48), keyed
    /// `(origin, conversation)`: what [`SessionLauncher::job_over`] gives back.
    continued: Mutex<HashMap<(String, String), String>>,
}

impl RuntimeSessionLauncher {
    pub fn new(ctx: crate::runtime::SharedRuntime, backend: Arc<crate::runtime::commands::RuntimeBackend>) -> Self {
        RuntimeSessionLauncher { ctx, backend, continued: Mutex::new(HashMap::new()) }
    }

    fn sessions(&self) -> &crate::runtime::sessions::SessionStore {
        self.backend.sessions()
    }

    /// The session's input for this job: the workspace, the trigger's ceiling as its mode, cut off
    /// from the runner's own MCP servers (IST-48), with the server's tools (connect_mcp default).
    fn input(&self, spec: &LaunchSpec, conversation_id: &str, resume: Option<String>, effort: Option<String>) -> crate::runtime::sessions::StartInput {
        crate::runtime::sessions::StartInput {
            deployment_id: spec.deployment_id.clone(),
            runner_id: spec.runner_id.clone(),
            model: spec.model.clone(),
            workspace_id: Some(spec.workspace_id.clone()),
            resume_session_id: resume,
            permission_mode: spec.permission_mode.clone(),
            effort,
            isolated: true,
            connect_mcp: None,
            // The owner's own rule set the ceiling (IST-23: no second approval of the same person).
            allow_skip_permissions: spec.permission_mode.as_deref() == Some("bypassPermissions"),
            conversation_id: Some(conversation_id.to_string()),
        }
    }

    /// Supervision, the job's credential and the prompt, once the session is up. A dead lease
    /// stops the session before the prompt goes in.
    async fn hand_over(&self, spec: &LaunchSpec, conversation_id: &str, session_id: &str) -> Result<(), String> {
        let killer: Arc<dyn SessionKiller> = Arc::new(self.sessions().clone());
        if let Err(e) = jobguard::register(&self.ctx, &killer, &spec.deployment_id, session_id, &spec.lease).await {
            let _ = crate::runtime::sessions::stop(self.sessions(), &spec.deployment_id, session_id).await;
            return Err(e);
        }
        super::credentials::set(&spec.deployment_id, conversation_id, &spec.lease.job_id, &spec.job_token);
        if let Err(e) = record_job_prompt(&self.ctx, spec, conversation_id) {
            eprintln!("[relay] 트리거 프롬프트를 대화에 기록하지 못했습니다: {e}");
        }
        crate::runtime::sessions::send_prompt(self.ctx.as_ref(), self.sessions(), &spec.deployment_id, session_id, &spec.prompt)
            .await
    }

    /// Sends a job into the issue's last conversation (IST-48). `None` when there is none it can go
    /// into, and the caller starts a new one. The child is always started again, resuming the CLI's
    /// own thread, so this turn's tools are this job's and `jobguard` holds this job's lease.
    async fn continue_in_last(&self, spec: &LaunchSpec) -> Option<Result<Launched, String>> {
        use crate::runtime::sessions::SessionStatus;
        let rt = self.ctx.as_ref();
        let deployment_id = spec.deployment_id.as_str();
        let (conversation_id, mut start) =
            last_issue_conversation(rt, deployment_id, &spec.issue_code, Some(&spec.account_user_id))?;
        if !continuable(&start, &spec.runner_id, spec.permission_mode.as_deref()) {
            eprintln!("[relay] {} 의 기존 세션은 러너나 권한이 달라 새 세션으로 시작합니다", spec.issue_code);
            return None;
        }
        // Under the conversation's lock: a person's prompt that got in first has already turned the
        // child to Running, and one that comes later waits for the new child.
        let _held = self.sessions().lock_conversation(deployment_id, &conversation_id).await;
        let previous_id = self.backend.session_for(deployment_id, &conversation_id)?;
        let previous = self.sessions().get(deployment_id, &previous_id).await?;
        let native = previous.native_session_id.clone()?;
        match previous.status {
            SessionStatus::Starting | SessionStatus::Running => return None,
            SessionStatus::Idle => {
                let _ = crate::runtime::sessions::stop(self.sessions(), deployment_id, &previous_id).await;
                // Two CLIs on one thread is not something to find out about.
                let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
                loop {
                    let ended = self
                        .sessions()
                        .get(deployment_id, &previous_id)
                        .await
                        .is_none_or(|s| matches!(s.status, SessionStatus::Exited | SessionStatus::Failed));
                    if ended {
                        break;
                    }
                    if tokio::time::Instant::now() >= deadline {
                        eprintln!("[relay] {previous_id} 가 멈추지 않아 새 세션으로 시작합니다");
                        return None;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
            SessionStatus::Exited | SessionStatus::Failed => {}
        }
        let session = match crate::runtime::sessions::start(
            &self.ctx,
            self.sessions(),
            self.input(spec, &conversation_id, Some(native), start.effort.clone()),
        )
        .await
        {
            Ok(session) => session,
            Err(e) => return Some(Err(e)),
        };
        self.backend.join(deployment_id, &conversation_id, &session.id);
        // The relaunch runs with this job's model and mode; the record says so while the job runs,
        // and `job_over` puts the person's mode back.
        if let Ok(mut continued) = self.continued.lock() {
            continued.insert((deployment_id.to_string(), conversation_id.clone()), start.mode.clone());
        }
        start.model = spec.model.clone();
        start.mode = spec.permission_mode.clone().unwrap_or_default();
        if let Err(e) = crate::runtime::conversations::save_start(rt, deployment_id, &conversation_id, &start) {
            eprintln!("[relay] conversation start arguments not stored: {e}");
        }
        if let Err(e) = self.hand_over(spec, &conversation_id, &session.id).await {
            return Some(Err(e));
        }
        eprintln!("[relay] {} 의 작업을 기존 대화 {conversation_id} 에 이어 보냈습니다 ({})", spec.issue_code, session.id);
        Some(Ok(Launched { session_id: session.id, conversation_id: Some(conversation_id), resumed: true }))
    }

    /// A new conversation for the job, filed where the page lists the issue's conversations.
    async fn start_new(&self, spec: &LaunchSpec) -> Result<Launched, String> {
        let rt = self.ctx.as_ref();
        let deployment_id = spec.deployment_id.as_str();
        // A new conversation: the project's default effort, else the runner's (IST-111).
        let effort = crate::runtime::sessions::initial_effort(rt, &spec.runner_id, spec.effort.as_deref()).await;
        let conversation_id = new_conversation_id();
        crate::runtime::turns::create(
            rt,
            &crate::runtime::turns::ConversationRow {
                deployment_id: deployment_id.to_string(),
                conversation_id: conversation_id.clone(),
                run_path: crate::runtime::oneshot::RUN_PATH_RESIDENT.into(),
                revision: 0,
                generation: 1,
            },
        )
        .map_err(|e| e.to_string())?;
        let mut meta = serde_json::Map::new();
        meta.insert("orgId".into(), spec.org_id.clone().into());
        if let Some(project_id) = &spec.project_id {
            meta.insert("projectId".into(), project_id.clone().into());
        }
        let start = crate::runtime::conversations::StartMeta {
            workspace_id: spec.workspace_id.clone(),
            runner_id: spec.runner_id.clone(),
            model: spec.model.clone(),
            mode: spec.permission_mode.clone().unwrap_or_default(),
            effort: effort.clone(),
            title: Some(spec.title.clone()),
            context: (!spec.issue_code.is_empty()).then(|| crate::runtime::protocol::ConversationContext {
                kind: ISSUE_KIND.into(),
                id: spec.issue_code.clone(),
                title: Some(spec.title.chars().take(512).collect()),
                meta: Some(meta),
            }),
            instructions: None,
            principal: Some(spec.account_user_id.clone()),
            // The base's resident session runs it (`sessions::start_conversation`), not the feature.
            run_by_feature: false,
        };
        let filed = crate::runtime::conversations::save_start(rt, deployment_id, &conversation_id, &start)
            .and_then(|()| crate::runtime::conversations::save_context(rt, deployment_id, &conversation_id, &start));
        if let Err(e) = filed {
            let _ = crate::runtime::conversations::remove(rt, deployment_id, &conversation_id);
            return Err(format!("대화를 기록하지 못했습니다: {e}"));
        }
        let started = crate::runtime::sessions::start_conversation(&self.ctx, self.sessions(), self.input(spec, &conversation_id, None, effort), None).await;
        let session = match started {
            Ok(crate::runtime::sessions::Started::Resident(session)) => session,
            Ok(crate::runtime::sessions::Started::OneShot(_)) => {
                let _ = crate::runtime::conversations::remove(rt, deployment_id, &conversation_id);
                return Err("이 에이전트는 대화형 세션을 지원하지 않아 트리거 작업을 실행할 수 없습니다".to_string());
            }
            Err(e) => {
                let _ = crate::runtime::conversations::remove(rt, deployment_id, &conversation_id);
                return Err(e);
            }
        };
        self.backend.join(deployment_id, &conversation_id, &session.id);
        self.hand_over(spec, &conversation_id, &session.id).await?;
        Ok(Launched { session_id: session.id, conversation_id: Some(conversation_id), resumed: false })
    }
}

/// The job's prompt as the user's line of the conversation, so the transcript shows what each turn
/// was asked.
fn record_job_prompt(ctx: &crate::runtime::SharedRuntime, spec: &LaunchSpec, conversation_id: &str) -> Result<(), String> {
    crate::runtime::outbox::EventLog::new(Arc::clone(ctx))
        .record(
            &spec.deployment_id,
            conversation_id,
            crate::runtime::protocol::InnerEvent::ConversationDelta(crate::runtime::protocol::ConversationDelta {
                conversation_id: conversation_id.to_string(),
                generation: 0,
                seq: 0,
                emitted_at_ms: 0,
                turn_id: format!("job_{}", spec.lease.job_id),
                channel: "user".into(),
                text_delta: spec.prompt.clone(),
                from_app: false,
                parent_tool_use_id: None,
            }),
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
}

impl SessionLauncher for RuntimeSessionLauncher {
    fn start<'a>(&'a self, spec: LaunchSpec) -> Pin<Box<dyn Future<Output = Result<Launched, String>> + Send + 'a>> {
        Box::pin(async move {
            if spec.continue_session {
                if let Some(result) = self.continue_in_last(&spec).await {
                    return result;
                }
            }
            self.start_new(&spec).await
        })
    }

    fn poll<'a>(&'a self, deployment_id: &'a str, session_id: &'a str) -> Pin<Box<dyn Future<Output = SessionState> + Send + 'a>> {
        use crate::runtime::sessions::SessionStatus;
        Box::pin(async move {
            let Some(session) = crate::runtime::sessions::get_session(self.sessions(), deployment_id, session_id).await else {
                return SessionState::Gone;
            };
            match session.status {
                SessionStatus::Starting => SessionState::Starting,
                SessionStatus::Running => {
                    // A turn stopped at a permission prompt has not ended — a person has to answer.
                    if crate::runtime::sessions::pending_permissions(self.sessions(), deployment_id, session_id)
                        .await
                        .is_empty()
                    {
                        SessionState::Running
                    } else {
                        SessionState::WaitingPermission
                    }
                }
                SessionStatus::Idle => SessionState::Idle,
                SessionStatus::Failed => SessionState::Failed(session.error.unwrap_or_else(|| "세션이 실패했습니다".into())),
                SessionStatus::Exited => SessionState::Failed(session.error.unwrap_or_else(|| "세션이 종료되었습니다".into())),
            }
        })
    }

    fn killer(&self) -> Arc<dyn SessionKiller> {
        Arc::new(self.sessions().clone())
    }

    /// Gives a continued conversation its mode back. The child the job relaunched holds the job's
    /// mode (and the skip flag of a `bypassPermissions` trigger, IST-23), so when the modes differ an
    /// idle child is stopped: the person's next prompt starts it again from the record, under what
    /// their own page holds. A child a person's prompt already set running is left to its turn.
    fn job_over<'a>(&'a self, deployment_id: &'a str, launched: &'a Launched) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        use crate::runtime::sessions::SessionStatus;
        Box::pin(async move {
            let Some(conversation_id) = launched.conversation_id.as_deref().filter(|_| launched.resumed) else {
                return;
            };
            let previous = self
                .continued
                .lock()
                .ok()
                .and_then(|mut continued| continued.remove(&(deployment_id.to_string(), conversation_id.to_string())));
            let Some(previous) = previous else {
                return;
            };
            let rt = self.ctx.as_ref();
            let _held = self.sessions().lock_conversation(deployment_id, conversation_id).await;
            let Ok(mut start) = crate::runtime::conversations::load_start(rt, deployment_id, conversation_id) else {
                return;
            };
            if start.mode == previous {
                return;
            }
            start.mode = previous;
            if let Err(e) = crate::runtime::conversations::save_start(rt, deployment_id, conversation_id, &start) {
                eprintln!("[relay] conversation start arguments not stored: {e}");
            }
            let idle = self
                .sessions()
                .get(deployment_id, &launched.session_id)
                .await
                .is_some_and(|session| session.status == SessionStatus::Idle);
            if idle {
                let _ = crate::runtime::sessions::stop(self.sessions(), deployment_id, &launched.session_id).await;
            }
        })
    }

    fn continuation_busy<'a>(&'a self, deployment_id: &'a str, issue_code: &'a str) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
        Box::pin(async move {
            let Some((conversation_id, _)) = last_issue_conversation(self.ctx.as_ref(), deployment_id, issue_code, None) else {
                return false;
            };
            let Some(session_id) = self.backend.session_for(deployment_id, &conversation_id) else {
                return false;
            };
            self.sessions().get(deployment_id, &session_id).await.is_some_and(|session| {
                matches!(
                    session.status,
                    crate::runtime::sessions::SessionStatus::Starting | crate::runtime::sessions::SessionStatus::Running
                )
            })
        })
    }
}

// ---------------------------------------------------------------------------
// The server, over HTTP
// ---------------------------------------------------------------------------

/// How long one queue call may take.
const JOB_TIMEOUT: Duration = Duration::from_secs(20);

fn client() -> Result<reqwest::Client, TriggerApiError> {
    crate::tracker::net::builder()
        .timeout(JOB_TIMEOUT)
        .build()
        .map_err(|e| TriggerApiError::Unreachable(e.to_string()))
}

fn base_of(deployment_id: &str) -> Result<String, TriggerApiError> {
    crate::tracker::net::base_url(deployment_id).map_err(TriggerApiError::Unreachable)
}

/// One answer turned into either its `data` field or a refusal. A 4xx is read for its error code
/// before it is classified: `409` alone cannot tell "the definition changed" from anything else.
async fn take_data(response: reqwest::Response) -> Result<serde_json::Value, TriggerApiError> {
    let status = response.status().as_u16();
    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| TriggerApiError::Unreachable(format!("응답을 해석할 수 없습니다: {e}")))?;
    classify_answer(status, body)
}

fn classify_answer(status: u16, body: serde_json::Value) -> Result<serde_json::Value, TriggerApiError> {
    if status == 200 || status == 201 {
        return Ok(body.get("data").cloned().unwrap_or(serde_json::Value::Null));
    }
    let code = body.get("error").and_then(|e| e.get("code")).and_then(|c| c.as_str());
    if code == Some("TRIGGER_APPROVAL_STALE") {
        return Err(TriggerApiError::DefinitionChanged);
    }
    match status {
        // Answers. The job is not this app's to run, or this credential is finished.
        400..=499 => Err(TriggerApiError::Refused(status)),
        // Silence. A 500 says nothing about the job, and must not read as one.
        other => Err(TriggerApiError::Unreachable(format!("HTTP {other}"))),
    }
}

fn parse<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> Result<T, TriggerApiError> {
    serde_json::from_value(value).map_err(|e| TriggerApiError::Unreachable(format!("응답을 해석할 수 없습니다: {e}")))
}

/// [`TriggerApi`] over HTTP against the deployment server.
pub struct HttpTriggerApi;

impl TriggerApi for HttpTriggerApi {
    fn list_jobs<'a>(&'a self, request: DeviceRequest) -> ApiFuture<'a, Vec<QueuedJob>> {
        Box::pin(async move {
            let base = base_of(&request.deployment_id)?;
            // `device` is in the query and therefore not in the signature — the server compares it
            // with the device the signature proves.
            let url = format!("{base}{JOBS_PATH}?device={}", request.device_id);
            let response = client()?
                .get(url)
                .header("Authorization", &request.authorization)
                .header("X-Org-Id", &request.org_id)
                .send()
                .await
                .map_err(|e| TriggerApiError::Unreachable(e.to_string()))?;
            let data = take_data(response).await?;
            parse(data.get("jobs").cloned().unwrap_or(serde_json::Value::Null))
        })
    }

    fn claim<'a>(&'a self, request: ClaimRequest) -> ApiFuture<'a, ClaimedJob> {
        Box::pin(async move {
            let base = base_of(&request.device.deployment_id)?;
            let response = client()?
                .post(format!("{base}{}", claim_path(&request.job_id)))
                .header("Authorization", &request.device.authorization)
                .header("X-Org-Id", &request.device.org_id)
                // The bytes `claim_body` built and the device signature covers.
                .header("content-type", "application/json")
                .body(request.device.body.clone())
                .send()
                .await
                .map_err(|e| TriggerApiError::Unreachable(e.to_string()))?;
            parse(take_data(response).await?)
        })
    }

    fn report<'a>(&'a self, request: ReportRequest) -> ApiFuture<'a, ReportAck> {
        Box::pin(async move {
            let base = base_of(&request.deployment_id)?;
            let mut body = serde_json::Map::new();
            body.insert("claimedBy".into(), request.claimed_by.clone().into());
            if let Some(status) = request.status.clone() {
                body.insert("status".into(), status.into());
            }
            if let Some(session_id) = request.session_id.clone() {
                body.insert("sessionId".into(), session_id.into());
            }
            if let Some(error) = request.error.clone() {
                body.insert("error".into(), error.into());
            }
            if let Some(conversation_id) = request.conversation_id.clone() {
                body.insert("conversationId".into(), conversation_id.into());
            }
            if let Some(resumed) = request.resumed {
                body.insert("resumed".into(), resumed.into());
            }
            let response = client()?
                .patch(format!("{base}{}", report_path(&request.job_id)))
                // The job token, not the device signature: the server tells this write from one the
                // owner made by hand (§2). Its one scope is `agents:jobs:update` on this path.
                .header("Authorization", format!("Bearer {}", request.job_token))
                .header("X-Org-Id", &request.org_id)
                .json(&serde_json::Value::Object(body))
                .send()
                .await
                .map_err(|e| TriggerApiError::Unreachable(e.to_string()))?;
            parse(take_data(response).await?)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    fn workspace(key: &str, default_runner: Option<&str>, default_model: Option<&str>) -> Workspace {
        Workspace::for_test(key, Some(std::path::PathBuf::from("/tmp/fon")), default_runner, default_model)
    }

    #[test]
    fn the_triggers_runner_is_used_when_it_is_installed_here() {
        let installed = vec!["r_claude".to_string(), "r_codex".to_string()];
        let m = workspace("org_a/FON", Some("r_codex"), Some("gpt"));
        assert_eq!(pick_runner(&installed, Some("r_claude"), Some("sonnet"), &m), ("r_claude".to_string(), "sonnet".to_string()));
    }

    #[test]
    fn a_runner_missing_here_falls_back_to_the_workspaces_default_with_its_model() {
        let installed = vec!["r_codex".to_string()];
        let m = workspace("org_a/FON", Some("r_codex"), Some("gpt"));
        assert_eq!(pick_runner(&installed, Some("gone"), Some("sonnet"), &m), ("r_codex".to_string(), "gpt".to_string()));
    }

    #[test]
    fn with_no_usable_fallback_the_triggers_runner_stands() {
        let m = workspace("org_a/FON", None, None);
        assert_eq!(pick_runner(&[], Some("gone"), Some("sonnet"), &m), ("gone".to_string(), "sonnet".to_string()));
        assert_eq!(pick_runner(&[], None, None, &m), (String::new(), String::new()));
    }

    /// The checkout is the workspace the page registered for `<orgId>/<PREFIX>` — in this device's
    /// org, with a folder.
    #[test]
    fn the_checkout_is_the_orgs_workspace_of_the_prefix() {
        let all = vec![
            workspace("org_b/FON", None, None),
            Workspace::for_test("org_a/FON", None, None, None),
            workspace("org_a/fon", None, None),
        ];
        let found = mapping_of(&all, "org_a", "FON").expect("found");
        assert_eq!(found.key, "org_a/fon", "the folderless one is skipped, the case is not significant");
        assert!(mapping_of(&all, "org_c", "FON").is_none());
        assert_eq!(prefix_of("org_a/FON"), "FON");
    }

    fn start_meta(runner: &str, mode: &str) -> crate::runtime::conversations::StartMeta {
        crate::runtime::conversations::StartMeta { runner_id: runner.into(), mode: mode.into(), ..Default::default() }
    }

    #[test]
    fn a_job_continues_only_a_session_of_its_runner_within_its_ceiling() {
        let s = start_meta("claude", "acceptEdits");
        assert!(continuable(&s, "claude", Some("acceptEdits")));
        assert!(continuable(&s, "claude", Some("bypassPermissions")));
        assert!(!continuable(&s, "claude", Some("plan")));
        assert!(!continuable(&s, "codex", Some("acceptEdits")));
        assert!(!continuable(&start_meta("", "plan"), "", Some("plan")));
        assert!(!continuable(&start_meta("claude", "yolo"), "claude", Some("bypassPermissions")));
    }

    /// IST-75: the issue's last conversation is looked up among the claiming account's own.
    #[test]
    fn the_last_issue_conversation_is_the_accounts_own() {
        const A: &str = "https://a.last-issue.test";
        let ctx = InMemoryRuntimeContext::new();
        ctx.register_deployment(A);
        for (id, account, code) in [("conv_aaaaaaaaaaaaaaaaaaaaaa", "u_alice", "FON-12"), ("conv_bbbbbbbbbbbbbbbbbbbbbb", "u_bob", "FON-12")] {
            crate::runtime::turns::create(
                &ctx,
                &crate::runtime::turns::ConversationRow {
                    deployment_id: A.into(),
                    conversation_id: id.into(),
                    run_path: crate::runtime::oneshot::RUN_PATH_RESIDENT.into(),
                    revision: 0,
                    generation: 1,
                },
            )
            .unwrap();
            let start = crate::runtime::conversations::StartMeta {
                runner_id: "claude".into(),
                principal: Some(account.into()),
                context: Some(crate::runtime::protocol::ConversationContext { kind: "issue".into(), id: code.into(), title: None, meta: None }),
                ..Default::default()
            };
            crate::runtime::conversations::save_start(&ctx, A, id, &start).unwrap();
            crate::runtime::conversations::save_context(&ctx, A, id, &start).unwrap();
        }
        let (id, _) = last_issue_conversation(&ctx, A, "FON-12", Some("u_alice")).expect("alice's");
        assert_eq!(id, "conv_aaaaaaaaaaaaaaaaaaaaaa");
        assert!(last_issue_conversation(&ctx, A, "FON-12", Some("u_carol")).is_none());
        assert!(last_issue_conversation(&ctx, A, "FON-99", None).is_none());
    }

    #[test]
    fn the_checkout_is_found_by_the_subject_codes_prefix() {
        let job = QueuedJob { subject_code: Some("FON-12".into()), ..QueuedJob::default() };
        assert_eq!(job.prefix(), Some("FON"));
        assert_eq!(QueuedJob::default().prefix(), None);
    }

    #[test]
    fn only_a_queued_job_that_is_neither_stale_nor_expired_is_taken() {
        let base = QueuedJob { status: "queued".into(), ..QueuedJob::default() };
        assert!(base.is_takeable());
        assert!(!QueuedJob { stale: true, ..base.clone() }.is_takeable());
        assert!(!QueuedJob { expired: true, ..base.clone() }.is_takeable());
        assert!(!QueuedJob { status: "running".into(), ..base }.is_takeable());
    }

    /// Two different 409s mean two different things to the worker, and only the body tells them
    /// apart; a 5xx says nothing about the job.
    #[test]
    fn a_stale_approval_is_read_out_of_the_body_not_the_status() {
        let stale = classify_answer(409, serde_json::json!({"success": false, "error": {"code": "TRIGGER_APPROVAL_STALE"}}));
        assert_eq!(stale, Err(TriggerApiError::DefinitionChanged));
        let other = classify_answer(409, serde_json::json!({"success": false, "error": {"code": "AGENT_JOB_LOCKED"}}));
        assert_eq!(other, Err(TriggerApiError::Refused(409)));
        assert!(matches!(classify_answer(503, serde_json::json!({})), Err(TriggerApiError::Unreachable(_))));
        assert_eq!(classify_answer(200, serde_json::json!({"data": {"jobs": []}})), Ok(serde_json::json!({"jobs": []})));
    }
}
