//! Dispatched jobs (IST-122 J) — the v1 app's `desktop/src-tauri/src/runtime/jobs.rs`: the job record,
//! the in-memory store and its locks. Kept in memory as in v1: a job is one run of a one-shot runner,
//! and nothing of it outlives the app (`recovery` marks what a restart cut short).
//!
//! What v2 adds is the **account** (`Job::principal`, IST-75): one server can have several accounts
//! connected to this computer, and a page acting as one of them sees, reads and cancels that
//! account's jobs only — as for conversations (`conversations::seen_by`). Every reader takes the
//! asking page's principal; `None` — a page that acts as no one — sees nothing.
//!
//! Concurrency, as v1:
//!   - Different issueCodes may run concurrently
//!   - Same issueCode of the same deployment is serialized (per-issue mutex)
//!   - The same working tree is serialized across every server (`worktree_lock`)
//!   - Global concurrency N (default 4) — Semaphore

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{Mutex, Semaphore};
use uuid::Uuid;

/// Finished jobs kept in memory. Matches the session index's own bound in spirit
/// (`sessions::MAX_PERSISTED`), and comfortably exceeds what a person looks back through.
const MAX_JOBS: usize = 100;

pub const DEFAULT_MAX_CONCURRENT: usize = 4;

/// Unfinished (queued or running) jobs one account of one server may have at once. Dispatch is a
/// page's to call, and every job holds a task waiting on the locks; past this the page waits for
/// one to end.
pub const MAX_ACTIVE_PER_ACCOUNT: usize = 20;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JobMode {
    Design,
    Execute,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String, // "user" | "assistant" | "system"
    pub content: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub issue_code: String,
    pub mode: JobMode,
    pub runner_id: String,
    pub model: String,
    pub status: JobStatus,
    pub created_at: i64,
    /// The deployment server this job was dispatched from. Jobs are per-machine like sessions,
    /// so this is what keeps one server's subscriber from listing another's work. Required, and
    /// deliberately without `#[serde(default)]`: an absent value used to mean "everybody's".
    ///
    /// Renamed in Rust but **not on the wire**. The field was `server` in the desktop app, and
    /// the browser reads it: design §8 and the trust model both have the page re-check `server`
    /// on every payload it hears, because a JS `listen()` is an `Any` target and delivery
    /// filtering alone is not enough. `AgentSession` and `JobStreamEvent` keep the same spelling,
    /// so one job cannot be `server` on `agent://job/stream` and `deploymentId` on
    /// `agent://job/update`.
    #[serde(rename = "server")]
    pub deployment_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Accumulated conversation. Dispatch input messages + this turn's user/assistant messages appended.
    #[serde(default)]
    pub messages: Vec<ChatMessage>,
    /// Session id to pass to the next turn in native session mode (e.g. claude --resume).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// CLI transport only — PID of the spawned child process. Used for UI status display and log lookup.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    /// Child is still alive past the soft timeout and wait is ongoing.
    /// Status remains Running but the UI shows a separate badge.
    #[serde(default)]
    pub detached: bool,
    /// CLI transport only — absolute path of the file to which the child's stdout is redirected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdout_log: Option<String>,
    /// CLI transport only — absolute path of the file to which the child's stderr is redirected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr_log: Option<String>,
    /// The workspace this job runs in (RLY-3-4). `None` for a job dispatched by something that
    /// has no workspace — a personal trigger, or a caller that named a directory directly.
    ///
    /// This is what the browser is told instead of the directory: `job.list` masks every path out
    /// of a record, and an id the browser already holds is the one handle that still identifies
    /// which checkout a job touched (design §5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// The account the dispatching page acted as (IST-75); `None` for an origin with no accounts.
    #[serde(skip)]
    pub principal: Option<String>,
}

impl Job {
    /// Whether a page acting as `principal` may see this job: the account that dispatched it, as
    /// `conversations::seen_by` rules for a conversation. `None` — a page that acts as no one —
    /// sees no job (fail closed).
    pub fn seen_by(&self, principal: Option<&str>) -> bool {
        principal.is_some_and(|p| crate::runtime::conversations::seen_by(self.principal.as_deref(), p))
    }

    fn active(&self) -> bool {
        matches!(self.status, JobStatus::Queued | JobStatus::Running)
    }
}

impl Job {
    pub fn new(
        deployment_id: String,
        issue_code: String,
        mode: JobMode,
        runner_id: String,
        model: String,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            issue_code,
            mode,
            runner_id,
            model,
            status: JobStatus::Queued,
            created_at: now_ms(),
            deployment_id,
            started_at: None,
            finished_at: None,
            output: None,
            error: None,
            messages: Vec::new(),
            session_id: None,
            pid: None,
            detached: false,
            stdout_log: None,
            stderr_log: None,
            workspace_id: None,
            principal: None,
        }
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// The unfinished jobs of one account of one server.
fn active_of(g: &StoreInner, deployment_id: &str, principal: Option<&str>) -> usize {
    g.jobs
        .values()
        .filter(|j| j.deployment_id == deployment_id && j.principal.as_deref() == principal && j.active())
        .count()
}

// ---------- Store ----------

#[derive(Default)]
struct StoreInner {
    jobs: HashMap<String, Job>,
    issue_locks: HashMap<String, Arc<Mutex<()>>>,
    worktree_locks: HashMap<String, Arc<Mutex<()>>>,
    cancel_flags: HashMap<String, Arc<std::sync::atomic::AtomicBool>>,
}

#[derive(Clone)]
pub struct JobStore {
    inner: Arc<Mutex<StoreInner>>,
    semaphore: Arc<Semaphore>,
}

impl JobStore {
    pub fn new(max_concurrent: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(StoreInner::default())),
            semaphore: Arc::new(Semaphore::new(max_concurrent)),
        }
    }

    /// Jobs dispatched from `deployment_id`, newest first.
    ///
    /// The server is required rather than optional. Every subscriber shares one store, so an
    /// unscoped list is one server reading another's work.
    pub async fn list(&self, deployment_id: &str, principal: Option<&str>) -> Vec<Job> {
        let g = self.inner.lock().await;
        let mut v: Vec<Job> = g
            .jobs
            .values()
            .filter(|j| j.deployment_id == deployment_id && j.seen_by(principal))
            .cloned()
            .collect();
        v.sort_by_key(|j| std::cmp::Reverse(j.created_at));
        v
    }

    /// One job, if it belongs to `deployment_id`. None either way, so an id from another server is
    /// indistinguishable from an id that does not exist.
    pub async fn get(&self, deployment_id: &str, principal: Option<&str>, id: &str) -> Option<Job> {
        let g = self.inner.lock().await;
        g.jobs
            .get(id)
            .filter(|j| j.deployment_id == deployment_id && j.seen_by(principal))
            .cloned()
    }

    /// Unscoped lookup for the dispatch pipeline, which is already working on a known job.
    /// Never reachable from a remote caller — see `get`.
    pub async fn get_internal(&self, id: &str) -> Option<Job> {
        let g = self.inner.lock().await;
        g.jobs.get(id).cloned()
    }

    /// Whether one issue already has work in flight (Queued|Running). Scoped by server as well
    /// as by code: two backends hand out the same project prefixes, so the code alone would have
    /// a run against one of them block a run against the other.
    pub async fn has_active_for(&self, issue_code: &str, deployment_id: &str) -> bool {
        let g = self.inner.lock().await;
        g.jobs.values().any(|j| {
            j.issue_code == issue_code
                && j.deployment_id == deployment_id
                && matches!(j.status, JobStatus::Queued | JobStatus::Running)
        })
    }

    pub async fn insert(&self, job: Job) {
        {
            let mut g = self.inner.lock().await;
            g.cancel_flags
                .insert(job.id.clone(), Arc::new(false.into()));
            g.jobs.insert(job.id.clone(), job);
        }
        // At the one moment the map grows, so it cannot climb.
        self.evict_old().await;
    }

    /// Whether the job's account of its server is below [`MAX_ACTIVE_PER_ACCOUNT`] unfinished jobs.
    pub async fn has_room_for(&self, deployment_id: &str, principal: Option<&str>) -> bool {
        let g = self.inner.lock().await;
        active_of(&g, deployment_id, principal) < MAX_ACTIVE_PER_ACCOUNT
    }

    /// [`insert`](JobStore::insert), unless the job's account of its server already has
    /// [`MAX_ACTIVE_PER_ACCOUNT`] unfinished jobs — checked and inserted under one lock, so two
    /// dispatches racing for the last place cannot both take it. Answers whether it was inserted.
    pub async fn insert_capped(&self, job: Job) -> bool {
        {
            let mut g = self.inner.lock().await;
            if active_of(&g, &job.deployment_id, job.principal.as_deref()) >= MAX_ACTIVE_PER_ACCOUNT {
                return false;
            }
            g.cancel_flags.insert(job.id.clone(), Arc::new(false.into()));
            g.jobs.insert(job.id.clone(), job);
        }
        self.evict_old().await;
        true
    }

    /// Whether `session_id` is the runner session of a job of `deployment_id` that a page acting as
    /// `principal` may see — the only session a dispatch may continue (`previousSessionId`).
    pub async fn session_visible(&self, deployment_id: &str, principal: Option<&str>, session_id: &str) -> bool {
        let g = self.inner.lock().await;
        g.jobs.values().any(|j| {
            j.deployment_id == deployment_id && j.seen_by(principal) && j.session_id.as_deref() == Some(session_id)
        })
    }

    pub async fn update<F: FnOnce(&mut Job)>(&self, id: &str, f: F) -> Option<Job> {
        let mut g = self.inner.lock().await;
        if let Some(j) = g.jobs.get_mut(id) {
            f(j);
            return Some(j.clone());
        }
        None
    }

    /// Serialises runs against one issue — of one server.
    ///
    /// Keyed by code alone, two backends that hand out the same project prefixes would block
    /// each other: server A's `DEV-1` job running to the hard timeout would hold server B's
    /// `DEV-1` for four hours. `has_active_for` is scoped for exactly this reason; the lock was
    /// not, which left the same cross-server stall reachable one step later.
    pub async fn issue_lock(&self, deployment_id: &str, issue_code: &str) -> Arc<Mutex<()>> {
        let key = format!("{deployment_id}|{issue_code}");
        let mut g = self.inner.lock().await;
        g.issue_locks
            .entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    /// Serialises runs against one working tree — of every server at once.
    ///
    /// The opposite scoping to [`issue_lock`](JobStore::issue_lock), and deliberately so. Two
    /// deployment servers can have project mappings pointing at the same folder on this machine
    /// (inventory §4: "`source_path` 는 로컬 경로라 서버별이 아니다"), and two agents editing one
    /// checkout at the same time corrupt it whatever their issue codes say. So the key is the
    /// path and nothing else.
    ///
    /// Pass a canonical path — `sandbox::ensure_allowed_cwd` returns one, which is the path the
    /// spawn uses.
    pub async fn worktree_lock(&self, path: &std::path::Path) -> Arc<Mutex<()>> {
        let key = path.to_string_lossy().into_owned();
        let mut g = self.inner.lock().await;
        g.worktree_locks
            .entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn cancel_flag(&self, id: &str) -> Option<Arc<std::sync::atomic::AtomicBool>> {
        let g = self.inner.lock().await;
        g.cancel_flags.get(id).cloned()
    }

    /// Cancel a job of `deployment_id`'s. Another server's id reads as not found, which is what it
    /// is from that caller's point of view.
    pub async fn request_cancel(&self, deployment_id: &str, principal: Option<&str>, id: &str) -> Result<(), String> {
        let g = self.inner.lock().await;
        let owned = g
            .jobs
            .get(id)
            .is_some_and(|j| j.deployment_id == deployment_id && j.seen_by(principal));
        match g.cancel_flags.get(id).filter(|_| owned) {
            Some(flag) => {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            }
            None => Err(format!("job not found: {id}")),
        }
    }

    pub fn semaphore(&self) -> Arc<Semaphore> {
        self.semaphore.clone()
    }

    /// Drop the oldest finished jobs, and the per-job state that went with them.
    ///
    /// Nothing evicted before: one entry per dispatch, each holding the whole conversation and
    /// its output, plus a lock and a cancel flag that outlived the job. Dispatch is remotely
    /// callable with a caller-chosen issue code, so the count is the caller's to decide.
    /// `MAX_JOB_DIRS` bounded the logs on disk; this is the same bound in memory.
    ///
    /// Running and queued jobs are never dropped regardless of age.
    async fn evict_old(&self) {
        let mut g = self.inner.lock().await;
        let mut finished: Vec<(i64, String)> = g
            .jobs
            .values()
            .filter(|j| !matches!(j.status, JobStatus::Queued | JobStatus::Running))
            .map(|j| (j.finished_at.unwrap_or(j.created_at), j.id.clone()))
            .collect();
        if finished.len() <= MAX_JOBS {
            return;
        }
        finished.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        for (_, id) in finished.into_iter().skip(MAX_JOBS) {
            if let Some(job) = g.jobs.remove(&id) {
                // The job's output goes with it (S-18): its log folder is in the origin's scratch.
                if let Some(dir) = job.stdout_log.as_deref().and_then(|p| std::path::Path::new(p).parent()) {
                    let _ = std::fs::remove_dir_all(dir);
                }
            }
            g.cancel_flags.remove(&id);
        }
        // A lock nobody holds is an entry nobody needs. Ones still in use have a strong count
        // above one, so they stay.
        g.issue_locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        g.worktree_locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    }

    /// How many jobs have not finished (the tray's count, S8). `try_lock`: the tray must not wait on a
    /// store a dispatch is writing — a busy store counts as it did a moment ago, which is none.
    pub fn live_count(&self) -> usize {
        self.inner
            .try_lock()
            .map(|g| g.jobs.values().filter(|j| matches!(j.status, JobStatus::Queued | JobStatus::Running)).count())
            .unwrap_or(0)
    }

    /// `running` jobs of `deployment_id` whose process is gone become `failed { app_restart }`
    /// (v1 `recovery::fail_dead_jobs`). Their logs stay: they are the only record of what the agent
    /// did before the app died. Answers the ids it failed.
    pub async fn fail_dead(&self, deployment_id: &str, alive: fn(u32) -> bool) -> Vec<String> {
        let mut g = self.inner.lock().await;
        let mut failed = Vec::new();
        for job in g.jobs.values_mut() {
            if job.deployment_id != deployment_id || job.status != JobStatus::Running {
                continue;
            }
            if job.pid.is_some_and(alive) {
                continue;
            }
            mark_failed(job, super::REASON_APP_RESTART.to_string());
            job.detached = false;
            failed.push(job.id.clone());
        }
        failed
    }

    /// Ids of the jobs that have not finished. Used to keep their logs out of the sweep.
    pub async fn live_ids(&self) -> Vec<String> {
        let g = self.inner.lock().await;
        g.jobs
            .values()
            .filter(|j| matches!(j.status, JobStatus::Queued | JobStatus::Running))
            .map(|j| j.id.clone())
            .collect()
    }

    /// Stop every running job's process tree.
    ///
    /// Called when the app is going away. A detached job outlives the task that was waiting on
    /// it, so without this it also outlives the app — still burning CPU and network, with
    /// nothing left that could cancel it and no PID the user was told about.
    ///
    /// Raises every unfinished job's cancel flag — 전체 작업 중단 (S8). The transport stops the
    /// child's process group on its next check and the job ends `cancelled`. Answers how many.
    pub async fn cancel_all(&self) -> usize {
        let g = self.inner.lock().await;
        let mut count = 0;
        for job in g.jobs.values().filter(|j| matches!(j.status, JobStatus::Queued | JobStatus::Running)) {
            if let Some(flag) = g.cancel_flags.get(&job.id) {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
                count += 1;
            }
        }
        count
    }

    /// The app is exiting (`RunEvent::Exit`): every unfinished job's cancel flag is raised and the
    /// process group of every one with a child is killed now, without waiting for the transport's
    /// next check — the process ends before that check would come. Synchronous, for the exit
    /// handler; a store held by a task at that moment is waited on for at most a second. Answers how
    /// many process groups were killed.
    pub fn kill_all_now(&self) -> usize {
        let mut guard = None;
        for _ in 0..100 {
            if let Ok(g) = self.inner.try_lock() {
                guard = Some(g);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let Some(g) = guard else {
            return 0;
        };
        let mut killed = 0;
        for job in g.jobs.values().filter(|j| j.active()) {
            if let Some(flag) = g.cancel_flags.get(&job.id) {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            if let Some(pid) = job.pid {
                crate::runtime::transports::util::kill_process_group(pid);
                killed += 1;
            }
        }
        killed
    }
}

pub fn mark_started(job: &mut Job) {
    job.status = JobStatus::Running;
    job.started_at = Some(now_ms());
}

pub fn mark_succeeded(job: &mut Job, output: String) {
    job.status = JobStatus::Succeeded;
    job.finished_at = Some(now_ms());
    job.output = Some(output);
}

pub fn mark_failed(job: &mut Job, error: String) {
    job.status = JobStatus::Failed;
    job.finished_at = Some(now_ms());
    job.error = Some(error);
}

pub fn mark_cancelled(job: &mut Job) {
    job.status = JobStatus::Cancelled;
    job.finished_at = Some(now_ms());
}

/// Transition to the state where wait continues past the soft timeout.
pub fn mark_detached(job: &mut Job) {
    job.detached = true;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// The account of a page on an origin that has no server accounts (`origins::LOCAL_ACCOUNT`).
    const LOCAL: Option<&str> = Some("local");

    fn job_from(deployment: &str, issue: &str) -> Job {
        Job::new(
            deployment.into(),
            issue.into(),
            JobMode::Execute,
            "r".into(),
            "m".into(),
        )
    }

    /// Two servers open at once share one store. Before the origin was part of the key, either
    /// side could list the other's jobs and then read, tail or cancel any of them by id.
    #[tokio::test]
    async fn one_server_sees_only_its_own_jobs() {
        let store = JobStore::new(2);
        let a = job_from("https://a.example.com", "A-1");
        let b = job_from("https://b.example.com", "B-1");
        let (a_id, b_id) = (a.id.clone(), b.id.clone());
        store.insert(a).await;
        store.insert(b).await;

        let listed = store.list("https://a.example.com", LOCAL).await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, a_id);

        assert!(store.get("https://a.example.com", LOCAL, &a_id).await.is_some());
        assert!(store.get("https://a.example.com", LOCAL, &b_id).await.is_none());
        assert!(store
            .request_cancel("https://a.example.com", LOCAL, &b_id)
            .await
            .is_err());
        assert!(store
            .request_cancel("https://b.example.com", LOCAL, &b_id)
            .await
            .is_ok());
    }

    /// An origin that merely looks similar is a different server.
    #[tokio::test]
    async fn a_lookalike_origin_is_not_a_match() {
        let store = JobStore::new(1);
        let j = job_from("https://a.example.com", "A-1");
        let id = j.id.clone();
        store.insert(j).await;
        for other in [
            "https://a.example.com.evil.net",
            "http://a.example.com",
            "https://a.example.com:8443",
            "https://A.example.com",
        ] {
            assert!(store.get(other, LOCAL, &id).await.is_none(), "{other} matched");
            assert!(store.list(other, LOCAL).await.is_empty(), "{other} listed");
        }
    }

    /// D8, the in-flight check: the same issue code on two servers is two different issues, so
    /// one running does not block the other.
    #[tokio::test]
    async fn the_same_issue_code_on_two_servers_does_not_collide() {
        let store = JobStore::new(2);
        let mut a = job_from("https://a.example.com", "DEV-1");
        mark_started(&mut a);
        store.insert(a).await;

        assert!(store.has_active_for("DEV-1", "https://a.example.com").await);
        assert!(
            !store.has_active_for("DEV-1", "https://b.example.com").await,
            "server B's DEV-1 is a different issue"
        );

        // And the lock that serialises them is keyed the same way, so B's run is not queued
        // behind A's for the whole hard timeout.
        let a_lock = store.issue_lock("https://a.example.com", "DEV-1").await;
        let b_lock = store.issue_lock("https://b.example.com", "DEV-1").await;
        let _held = a_lock.lock().await;
        assert!(b_lock.try_lock().is_ok(), "B blocked behind A");
        // The same (server, code) is one lock, which is the serialisation that must stay.
        let a_again = store.issue_lock("https://a.example.com", "DEV-1").await;
        assert!(a_again.try_lock().is_err());
    }

    /// The browser re-checks `server` on every payload it hears, because a JS `listen()` is an
    /// `Any` target and delivery filtering alone does not stop one server's event being handled
    /// by another's page. So the Rust rename to `deployment_id` must not reach the wire, and the
    /// two events of one job must not disagree about what the field is called.
    #[test]
    fn the_server_field_keeps_its_wire_name() {
        let job = job_from("https://a.example.com", "A-1");
        let wire = serde_json::to_value(&job).expect("serialize");
        assert_eq!(wire["server"], "https://a.example.com");
        assert!(
            wire.get("deploymentId").is_none(),
            "a second spelling is how a re-check gets written against the wrong key"
        );
    }

    /// The other half of the split: one directory on this disk is one directory however many
    /// servers point at it, so the worktree lock ignores the deployment entirely.
    #[tokio::test]
    async fn one_worktree_is_locked_across_every_server() {
        let store = JobStore::new(2);
        let tree = PathBuf::from("/work/shared-checkout");
        let from_a = store.worktree_lock(&tree).await;
        let from_b = store.worktree_lock(&tree).await;

        let _held = from_a.lock().await;
        assert!(
            from_b.try_lock().is_err(),
            "two servers editing one checkout must serialise"
        );

        // A different tree is a different lock.
        let other = store.worktree_lock(&PathBuf::from("/work/other")).await;
        assert!(other.try_lock().is_ok());
    }

    /// IST-75: two accounts of one server share the origin, and each sees, reads and cancels only
    /// the jobs its own page dispatched.
    #[tokio::test]
    async fn one_account_does_not_see_anothers_jobs() {
        let store = JobStore::new(2);
        let mut alice = job_from("https://a.example.com", "A-1");
        alice.principal = Some("u_alice".into());
        let id = alice.id.clone();
        store.insert(alice).await;

        assert_eq!(store.list("https://a.example.com", Some("u_alice")).await.len(), 1);
        assert!(store.list("https://a.example.com", Some("u_bob")).await.is_empty());
        assert!(store.get("https://a.example.com", Some("u_bob"), &id).await.is_none());
        assert!(store.request_cancel("https://a.example.com", Some("u_bob"), &id).await.is_err());
        assert!(store.request_cancel("https://a.example.com", Some("u_alice"), &id).await.is_ok());
        // A job with no account is the app's own (`origins::LOCAL_ACCOUNT`), never a server account's.
        let mine = job_from("https://a.example.com", "A-2");
        store.insert(mine).await;
        assert_eq!(store.list("https://a.example.com", Some("u_alice")).await.len(), 1);
        assert_eq!(store.list("https://a.example.com", Some("local")).await.len(), 1);
    }

    /// A running job whose process is gone is failed `app_restart`; one whose process lives, a
    /// queued one and another server's are left alone.
    #[tokio::test]
    async fn a_running_job_whose_process_is_gone_fails_with_app_restart() {
        let store = JobStore::new(2);
        let mut dead = job_from("https://a.example.com", "A-1");
        mark_started(&mut dead);
        dead.pid = Some(1);
        let mut live = job_from("https://a.example.com", "A-2");
        mark_started(&mut live);
        live.pid = Some(2);
        let queued = job_from("https://a.example.com", "A-3");
        let mut other = job_from("https://b.example.com", "B-1");
        mark_started(&mut other);
        let (dead_id, live_id, queued_id, other_id) = (dead.id.clone(), live.id.clone(), queued.id.clone(), other.id.clone());
        for job in [dead, live, queued, other] {
            store.insert(job).await;
        }
        let failed = store.fail_dead("https://a.example.com", |pid| pid == 2).await;
        assert_eq!(failed, vec![dead_id.clone()]);
        let dead = store.get_internal(&dead_id).await.unwrap();
        assert_eq!(dead.status, JobStatus::Failed);
        assert_eq!(dead.error.as_deref(), Some("app_restart"));
        assert_eq!(store.get_internal(&live_id).await.unwrap().status, JobStatus::Running);
        assert_eq!(store.get_internal(&queued_id).await.unwrap().status, JobStatus::Queued);
        assert_eq!(store.get_internal(&other_id).await.unwrap().status, JobStatus::Running);
    }

    /// A page that acts as no one reads, cancels and continues nothing (fail closed).
    #[tokio::test]
    async fn a_page_with_no_account_sees_no_job() {
        let store = JobStore::new(1);
        let mut job = job_from("https://a.example.com", "A-1");
        job.session_id = Some("sess_1".into());
        let id = job.id.clone();
        store.insert(job).await;
        assert!(store.list("https://a.example.com", None).await.is_empty());
        assert!(store.get("https://a.example.com", None, &id).await.is_none());
        assert!(store.request_cancel("https://a.example.com", None, &id).await.is_err());
        assert!(!store.session_visible("https://a.example.com", None, "sess_1").await);
        assert!(store.session_visible("https://a.example.com", LOCAL, "sess_1").await);
    }

    /// `previousSessionId` continues only a session of a job the asking account can see, of its
    /// own server.
    #[tokio::test]
    async fn a_session_is_continued_only_from_the_accounts_own_job() {
        let store = JobStore::new(1);
        let mut alice = job_from("https://a.example.com", "A-1");
        alice.principal = Some("u_alice".into());
        alice.session_id = Some("sess_alice".into());
        store.insert(alice).await;
        assert!(store.session_visible("https://a.example.com", Some("u_alice"), "sess_alice").await);
        assert!(!store.session_visible("https://a.example.com", Some("u_bob"), "sess_alice").await);
        assert!(!store.session_visible("https://b.example.com", Some("u_alice"), "sess_alice").await);
        assert!(!store.session_visible("https://a.example.com", Some("u_alice"), "sess_other").await);
    }

    /// At most [`MAX_ACTIVE_PER_ACCOUNT`] unfinished jobs per account of a server; another account,
    /// another server and a finished job do not count.
    #[tokio::test]
    async fn an_account_has_at_most_its_cap_of_unfinished_jobs() {
        let store = JobStore::new(1);
        let of = |deployment: &str, account: &str, n: usize| {
            let mut job = job_from(deployment, &format!("A-{n}"));
            job.principal = Some(account.into());
            job
        };
        for n in 0..MAX_ACTIVE_PER_ACCOUNT {
            assert!(store.insert_capped(of("https://a.example.com", "u_alice", n)).await, "{n}");
        }
        assert!(!store.insert_capped(of("https://a.example.com", "u_alice", 99)).await, "past the cap");
        assert!(!store.has_room_for("https://a.example.com", Some("u_alice")).await);
        assert!(store.insert_capped(of("https://a.example.com", "u_bob", 0)).await, "another account");
        assert!(store.insert_capped(of("https://b.example.com", "u_alice", 0)).await, "another server");
        let first = store.list("https://a.example.com", Some("u_alice")).await.pop().expect("a job");
        store.update(&first.id, |j| mark_failed(j, "x".into())).await;
        assert!(store.insert_capped(of("https://a.example.com", "u_alice", 100)).await, "a finished job frees its place");
    }

    /// At exit every unfinished job's process group is killed at once, not at the transport's next
    /// look at the cancel flag.
    #[cfg(unix)]
    #[test]
    fn at_exit_a_running_jobs_process_group_is_killed() {
        use std::os::unix::process::CommandExt;
        let mut child = std::process::Command::new("sleep").arg("30").process_group(0).spawn().expect("sleep");
        let store = JobStore::new(1);
        let mut job = job_from("https://a.example.com", "A-1");
        mark_started(&mut job);
        job.pid = Some(child.id());
        let id = job.id.clone();
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(store.insert(job));
        assert_eq!(store.kill_all_now(), 1);
        let status = child.wait().expect("wait");
        assert!(!status.success(), "killed, not finished");
        let flag = runtime.block_on(store.cancel_flag(&id)).expect("flag");
        assert!(flag.load(std::sync::atomic::Ordering::SeqCst));
    }
}
