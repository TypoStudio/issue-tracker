//! Jobs and personal triggers (IST-122 J) — the v1 app's `runtime/{jobs, dispatch, jobguard,
//! triggers}.rs`, run by the tracker beside the base.
//!
//! - [`store`] and [`dispatch`]: `tracker.job.*` — one run of a one-shot runner in a workspace, kept
//!   in memory, read by the page with `tracker.job.get`/`list`/`log`.
//! - [`triggers`]: the personal-trigger worker — one polling loop per connected account of a
//!   server (T3), claiming the account's queued jobs and running each as a conversation; read with
//!   `tracker.trigger.list`, poked with `tracker.trigger.poll-now`.
//! - [`guard`]: the local deadline a claimed job's session runs under.
//! - [`credentials`]: the job token that conversation's tools carry while the job runs.
//!
//! [`Work`] is what one runtime holds of all this, found from the runtime context a command runs
//! with ([`of`]).

pub mod credentials;
pub mod dispatch;
pub mod guard;
pub mod store;
#[cfg(feature = "servers")]
pub mod triggers;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use crate::runtime::SharedRuntime;

/// What one runtime holds of the tracker's jobs, trigger worker and quick chat.
pub struct Work {
    pub jobs: store::JobStore,
    #[cfg(feature = "servers")]
    pub triggers: Mutex<Option<Arc<triggers::TriggerWorker>>>,
    pub quick: Arc<crate::tracker::quick::QuickChat>,
    /// The token a Standalone server's pages run with, for the quick chat's and the uploads' calls
    /// to it (T2 has no account token). `None` in a build without the module, or for any other
    /// origin.
    pub standalone_token: Option<Arc<dyn Fn(&str) -> Option<String> + Send + Sync>>,
}

impl Work {
    /// The trigger worker, once one is running.
    #[cfg(feature = "servers")]
    pub fn trigger_worker(&self) -> Option<Arc<triggers::TriggerWorker>> {
        self.triggers.lock().ok()?.as_ref().map(Arc::clone)
    }

    /// Jobs and trigger jobs running now (the tray's count, S8).
    pub fn running(&self) -> usize {
        #[cfg(feature = "servers")]
        let triggers = self.trigger_worker().map_or(0, |w| w.running_count());
        #[cfg(not(feature = "servers"))]
        let triggers = 0;
        self.jobs.live_count() + triggers
    }

    /// 전체 작업 중단: every dispatched job cancelled, every trigger job reported and its session
    /// ended (S8). Answers how many.
    pub async fn stop_all(&self) -> usize {
        let jobs = self.jobs.cancel_all().await;
        #[cfg(feature = "servers")]
        let triggers = match self.trigger_worker() {
            Some(worker) => worker.abort_everything("stop_all").await,
            None => 0,
        };
        #[cfg(not(feature = "servers"))]
        let triggers = 0;
        jobs + triggers
    }
}

/// The address of a runtime context, which is what [`of`] finds its [`Work`] by. The context a
/// command runs with is the one the runtime was built from (`Arc::clone`), so the address is the same.
fn address(ctx: &SharedRuntime) -> usize {
    Arc::as_ptr(ctx) as *const () as usize
}

fn registry() -> &'static Mutex<HashMap<usize, Arc<Work>>> {
    static WORK: OnceLock<Mutex<HashMap<usize, Arc<Work>>>> = OnceLock::new();
    WORK.get_or_init(Default::default)
}

/// Gives the runtime `ctx` its work. `lib.rs` calls it once; a test calls it for its own runtime.
pub fn install(ctx: &SharedRuntime, work: Arc<Work>) {
    if let Ok(mut map) = registry().lock() {
        map.insert(address(ctx), work);
    }
}

/// The work of the runtime `ctx`, when one was installed.
pub fn of(ctx: &SharedRuntime) -> Option<Arc<Work>> {
    registry().lock().ok()?.get(&address(ctx)).map(Arc::clone)
}

/// Every installed runtime's work — what the tray reads (S8).
pub fn all() -> Vec<Arc<Work>> {
    registry().lock().map(|map| map.values().cloned().collect()).unwrap_or_default()
}

/// The token source a Standalone server's calls use (T2), when the build runs one.
pub type StandaloneToken = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// Builds one runtime's work over the base's backend and installs it ([`install`]): the job store,
/// the quick chat on the real server, model and dispatcher, and — with the `servers` module — the
/// trigger worker, gated by the T3 leases. The worker's loops start as accounts connect
/// ([`connect_account`]).
pub fn build(
    ctx: &SharedRuntime,
    backend: Arc<crate::runtime::commands::RuntimeBackend>,
    standalone_token: Option<StandaloneToken>,
) -> Arc<Work> {
    let jobs = store::JobStore::new(store::DEFAULT_MAX_CONCURRENT);
    let credential = Arc::new(crate::tracker::quick::runner::RuntimeCredential { standalone_token: standalone_token.clone() });
    let quick = Arc::new(crate::tracker::quick::QuickChat::new(
        Arc::clone(ctx),
        Arc::new(crate::tracker::quick::runner::HttpTrackerApi),
        Arc::new(crate::tracker::quick::runner::RuntimeModelRunner::new(Arc::clone(ctx), Arc::clone(&backend))),
        Arc::new(crate::tracker::quick::runner::RuntimeJobDispatcher::new(Arc::clone(ctx), jobs.clone())),
        credential,
    ));
    #[cfg(feature = "servers")]
    let triggers = triggers::TriggerWorker::new(
        Arc::clone(ctx),
        Arc::new(triggers::HttpTriggerApi),
        Arc::new(triggers::RuntimeSessionLauncher::new(Arc::clone(ctx), Arc::clone(&backend))),
        jobs.clone(),
        Arc::new(crate::shell::server_trust::ServerLeaseGate(&crate::tracker::server::PROVIDER)),
    );
    let work = Arc::new(Work {
        jobs,
        #[cfg(feature = "servers")]
        triggers: Mutex::new(Some(triggers)),
        quick,
        standalone_token,
    });
    install(ctx, Arc::clone(&work));
    work
}

/// Starts polling the personal-trigger queue of one connected account (T3): at startup for every
/// connection the app holds, and when a server window connects a new one.
#[cfg(feature = "servers")]
pub fn connect_account(ctx: &SharedRuntime, row: &crate::tracker::server::store::Enrolled) {
    let Some(worker) = of(ctx).and_then(|work| work.trigger_worker()) else {
        return;
    };
    worker.start_for(triggers::TriggerDeployment {
        deployment_id: row.origin.clone(),
        device_id: row.device_id.clone(),
        org_id: row.org_id.clone(),
        account_user_id: row.account_user_id.clone(),
        bearer: false,
    });
}

/// The `claimedBy` this app quotes on the Standalone server's queue, which has no device of its own.
#[cfg(all(feature = "servers", feature = "standalone"))]
pub const STANDALONE_CLAIMANT: &str = "app-standalone";

/// Polls the personal-trigger queue of the Standalone server this app runs (T2), while it runs:
/// v1 enrolled that server like any other, and its queue was this computer's to take. v2 trusts its
/// window without a registration, so the loop reads the queue with the server's own token (its one
/// account is this computer's user) and follows the server as it starts, stops or moves port.
#[cfg(all(feature = "servers", feature = "standalone"))]
pub fn watch_standalone(app: &tauri::AppHandle, ctx: &SharedRuntime) {
    let Some(work) = of(ctx) else {
        return;
    };
    let (Some(worker), Some(tokens)) = (work.trigger_worker(), work.standalone_token.clone()) else {
        return;
    };
    worker.set_bearer_tokens(Arc::clone(&tokens));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut polling: Option<(String, String)> = None;
        // When the server last went away: a restart (an update, 자동 반영, a backup before an agent
        // job) comes back on the same origin within seconds, and a job running meanwhile must not
        // lose its pass. Only an origin gone past the grace, or a new one, stops the old loop.
        let mut gone_since: Option<std::time::Instant> = None;
        let mut synced = crate::tracker::source::Synced::default();
        loop {
            let live = crate::standalone::live_origin(&app);
            let same = live.as_deref() == polling.as_ref().map(|(o, _)| o.as_str());
            if live.is_none() && polling.is_some() {
                let since = *gone_since.get_or_insert_with(std::time::Instant::now);
                if since.elapsed() >= RESTART_GRACE {
                    if let Some((old, _)) = polling.take() {
                        worker.stop_for(&old);
                    }
                    gone_since = None;
                }
            } else if !same {
                gone_since = None;
                if let Some((old, _)) = polling.take() {
                    worker.stop_for(&old);
                }
                if let Some(origin) = live.clone() {
                    match standalone_org(&origin, tokens.as_ref()).await {
                        Some(org_id) => {
                            worker.start_for(triggers::TriggerDeployment {
                                deployment_id: origin.clone(),
                                device_id: STANDALONE_CLAIMANT.to_string(),
                                org_id: org_id.clone(),
                                account_user_id: crate::runtime::origins::LOCAL_ACCOUNT.to_string(),
                                bearer: true,
                            });
                            polling = Some((origin, org_id));
                        }
                        // Asked again on the next look: the server may still be seeding.
                        None => eprintln!("[relay] 단독버전의 조직을 아직 읽지 못했습니다"),
                    }
                }
            } else {
                gone_since = None;
            }
            if let (Some((origin, org)), Some(ctx)) = (polling.as_ref(), of_app(&app)) {
                if live.is_some() {
                    crate::tracker::source::sync(&app, &ctx, &worker, tokens.as_ref(), origin, org, &mut synced).await;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
}

/// How long the Standalone server may be gone before its queue's loop is stopped.
#[cfg(all(feature = "servers", feature = "standalone"))]
const RESTART_GRACE: std::time::Duration = std::time::Duration::from_secs(120);

#[cfg(all(feature = "servers", feature = "standalone"))]
fn of_app(app: &tauri::AppHandle) -> Option<SharedRuntime> {
    use tauri::Manager;
    app.try_state::<SharedRuntime>().map(|s| s.inner().clone())
}

/// The Standalone server's organisation (`GET /api/orgs/me`, its first), for `X-Org-Id`.
#[cfg(all(feature = "servers", feature = "standalone"))]
async fn standalone_org(origin: &str, tokens: &(dyn Fn(&str) -> Option<String> + Send + Sync)) -> Option<String> {
    let token = tokens(origin)?;
    let base = crate::tracker::net::base_url(origin).ok()?;
    let client = crate::tracker::net::builder().timeout(std::time::Duration::from_secs(10)).build().ok()?;
    let body: serde_json::Value =
        client.get(format!("{base}/api/orgs/me")).bearer_auth(token).send().await.ok()?.json().await.ok()?;
    let first = body.get("data")?.as_array()?.first()?.clone();
    ["orgId", "id", "OrgID"]
        .into_iter()
        .find_map(|key| first.get(key).and_then(|v| v.as_str()).map(str::to_string))
}

/// One account's connection ended — disconnected here, revoked by the server, or the server
/// removed from the picker: its loop stops, and each job it was running is reported failed and its
/// session ended (v1 `Lifecycle` → `abort_running_account`). `account` `None` is every account of
/// the origin.
#[cfg(feature = "servers")]
pub fn disconnect_account(ctx: &SharedRuntime, origin: &str, account: Option<&str>, reason: &'static str) {
    let Some(worker) = of(ctx).and_then(|work| work.trigger_worker()) else {
        return;
    };
    let (origin, account) = (origin.to_string(), account.map(str::to_string));
    tauri::async_runtime::spawn(async move {
        match account.as_deref() {
            Some(account) => {
                worker.abort_running_account(&origin, account, reason).await;
                worker.stop_account(&origin, account);
            }
            None => {
                worker.abort_running(&origin, reason).await;
                worker.stop_for(&origin);
            }
        }
    });
}

/// `tracker.job`s whose process is gone are failed with `app_restart`, and trigger jobs still
/// counted as running are reported failed (v1 `recovery::fail_dead_jobs` / `abort_running`). Run by
/// `lib.rs` after the base's own reconciliation of the origin. Answers the jobs it failed.
pub async fn recover(ctx: &SharedRuntime, origin: &str) -> Vec<String> {
    let Some(work) = of(ctx) else {
        return Vec::new();
    };
    let failed = work.jobs.fail_dead(origin, crate::runtime::recovery::process_alive).await;
    #[cfg(feature = "servers")]
    if let Some(worker) = work.trigger_worker() {
        worker.abort_running(origin, REASON_APP_RESTART).await;
    }
    failed
}

/// The `error` of a job the last run left unfinished — the base's `turn.unverified` reason.
pub const REASON_APP_RESTART: &str = "app_restart";
