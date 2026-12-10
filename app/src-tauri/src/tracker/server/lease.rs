//! Permission leases — how a revocation on a tracker server reaches this computer (IST-122 T3), the
//! v1 app's `auth/lease.rs` (RLY-2-11).
//!
//! Nothing the server does can push into this app, so the app asks: every 15 seconds a device-signed
//! heartbeat (`POST /api/agent/devices/:id/heartbeat`), answered with a lease that runs out 60 seconds
//! later. Work stops because the app stops hearing "yes", not because it was told "no".
//!
//! - **The lease is compared on the wall clock** (`ctx.now_ms()`), corrected by the offset the
//!   server's own `serverNowMs` reveals; a laptop closed mid-session comes back with the lease run
//!   out. The renewal and the check intervals are monotonic (`tokio::time::sleep`).
//! - **One lease per connected account per server** (D8, IST-75): a revoked device on one account
//!   does not stop another's.
//! - **What it gates**: new work on that server (`ServerTrust::active` → the command core's
//!   `lease_inactive`). Reads, stops and interrupts are not gated. A lease that runs out interrupts
//!   the server's running turns; a revocation (404/410 or `revoked: true`) or a lost organisation
//!   (403) ends the account's connection at once (`super::on_lease_ended`). A 401 is a clock or a
//!   signature, not an answer about entitlement: silence, like an unreachable server.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use crate::crypto::device_identity::DeviceIdentity;
use crate::runtime::context::RuntimeContext;

use super::{checks, signing, store};

/// Shaved off the lease so running work stops before the server considers it gone.
pub const SAFETY_MARGIN_MS: i64 = 10_000;
/// Until a server answers with its own `renewEveryMs`.
pub const DEFAULT_RENEW_EVERY_MS: u64 = 15_000;
/// How often the wall clock is read again.
pub const TICK: Duration = Duration::from_secs(2);
const TIMEOUT: Duration = Duration::from_secs(10);

/// What a connection's lease is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseState {
    /// Renewed and inside its window: the only state that admits new work.
    Active,
    /// Past `lease_until - SAFETY_MARGIN` but not yet past `lease_until`.
    Expiring,
    /// Past `lease_until`, or never granted one.
    Expired,
    /// The server says this device is revoked. 다시 인증 필요.
    Revoked,
    /// The account is no longer a member of the device's organisation.
    OrgAccessLost,
    /// The last heartbeat got no answer, and the lease has not run out yet.
    ServerUnreachable,
}

/// Why a heartbeat produced no lease.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LeaseError {
    Revoked,
    OrgAccessLost,
    /// 401 — a clock that drifted, a signature, a stripped header. Can heal on the next try.
    Unauthenticated,
    Unreachable(String),
}

/// A refusal status, turned into what the app does about it. 404 joins 410: a device the server never
/// heard of, or the relay switched off on it (`RELAY_AGENT_ENABLED`), is the same situation from here.
pub fn classify(status: u16) -> LeaseError {
    match status {
        404 | 410 => LeaseError::Revoked,
        401 => LeaseError::Unauthenticated,
        403 => LeaseError::OrgAccessLost,
        other => LeaseError::Unreachable(format!("HTTP {other}")),
    }
}

/// The server's answer. `leaseUntil` and `serverNowMs` are epoch milliseconds from the same reply.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Heartbeat {
    pub lease_until: i64,
    #[serde(default)]
    pub renew_every_ms: u64,
    pub server_now_ms: i64,
    #[serde(default)]
    pub revoked: bool,
}

/// One heartbeat as it goes out.
#[derive(Debug, Clone)]
pub struct HeartbeatRequest {
    pub origin: String,
    pub device_id: String,
    pub org_id: String,
    pub authorization: String,
    /// The exact bytes the signature covers.
    pub body: Vec<u8>,
}

pub type Pending<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The heartbeat call, behind a trait so the manager can be driven with no network.
pub trait LeaseApi: Send + Sync {
    fn heartbeat(&self, request: HeartbeatRequest) -> Pending<'_, Result<Heartbeat, LeaseError>>;
}

/// The real one.
pub struct HttpLeaseApi;

impl LeaseApi for HttpLeaseApi {
    fn heartbeat(&self, request: HeartbeatRequest) -> Pending<'_, Result<Heartbeat, LeaseError>> {
        Box::pin(async move {
            let base = checks::base_url(&request.origin).map_err(|e| LeaseError::Unreachable(e.to_string()))?;
            let client = checks::builder()
                .timeout(TIMEOUT)
                .build()
                .map_err(|e| LeaseError::Unreachable(e.to_string()))?;
            let response = client
                .post(format!("{base}{}", heartbeat_path(&request.device_id)))
                .header("Authorization", &request.authorization)
                .header("X-Org-Id", &request.org_id)
                .header("content-type", "application/json")
                .body(request.body.clone())
                .send()
                .await
                .map_err(|e| LeaseError::Unreachable(e.to_string()))?;
            let status = response.status().as_u16();
            if status != 200 {
                return Err(classify(status));
            }
            let body: serde_json::Value = response.json().await.map_err(|e| LeaseError::Unreachable(e.to_string()))?;
            serde_json::from_value(body.get("data").cloned().unwrap_or_default())
                .map_err(|e| LeaseError::Unreachable(format!("unreadable heartbeat: {e}")))
        })
    }
}

/// The path the heartbeat is sent to, and so the path its signature covers.
pub fn heartbeat_path(device_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/heartbeat")
}

/// The heartbeat body, built once: the signature covers these bytes and these bytes are sent.
pub fn heartbeat_body(protocol_versions: &[u32], running_conversations: u32, device_name: Option<&str>) -> Vec<u8> {
    let mut body = json!({ "protocolVersions": protocol_versions, "runningConversations": running_conversations });
    if let Some(name) = device_name.map(str::trim).filter(|name| !name.is_empty()) {
        body["deviceName"] = json!(name);
    }
    serde_json::to_vec(&body).unwrap_or_default()
}

/// What the manager is told when a connection's state moved: `(origin, account, state)`.
pub type Observer = Arc<dyn Fn(&str, &str, LeaseState) + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Ok,
    Unreachable,
    Revoked,
    OrgAccessLost,
}

struct Lease {
    lease_until_ms: i64,
    server_offset_ms: i64,
}

struct Entry {
    row: store::Enrolled,
    lease: Option<Lease>,
    verdict: Verdict,
    renew_every_ms: u64,
    /// The state last announced, so the observer hears about changes only.
    announced: Option<LeaseState>,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
}

type Key = (String, String);

/// One renewal loop per connected account per server.
pub struct LeaseManager {
    ctx: Arc<dyn RuntimeContext>,
    api: Arc<dyn LeaseApi>,
    identity: Arc<DeviceIdentity>,
    entries: Mutex<HashMap<Key, Entry>>,
    observer: Mutex<Option<Observer>>,
}

impl LeaseManager {
    pub fn new(ctx: Arc<dyn RuntimeContext>, api: Arc<dyn LeaseApi>, identity: Arc<DeviceIdentity>) -> Arc<LeaseManager> {
        Arc::new(LeaseManager { ctx, api, identity, entries: Mutex::new(HashMap::new()), observer: Mutex::new(None) })
    }

    pub fn set_observer(&self, observer: Observer) {
        *self.observer.lock().expect("lease lock") = Some(observer);
    }

    /// Records a connection without starting its loop (tests step it with [`renew`](Self::renew) and
    /// [`tick`](Self::tick)).
    pub fn register(&self, row: store::Enrolled) {
        let key = (row.origin.clone(), row.account_user_id.clone());
        self.stop(&key.0, Some(&key.1));
        self.entries.lock().expect("lease lock").insert(
            key,
            Entry { row, lease: None, verdict: Verdict::Ok, renew_every_ms: DEFAULT_RENEW_EVERY_MS, announced: None, task: None },
        );
    }

    /// Records a connection, sends its first heartbeat — a connection with no lease admits no work,
    /// so a window that attaches right after this finds it active — and keeps renewing.
    pub async fn start(self: &Arc<Self>, row: store::Enrolled) {
        let key = (row.origin.clone(), row.account_user_id.clone());
        self.register(row);
        self.renew_key(&key).await;
        let manager = Arc::clone(self);
        let loop_key = key.clone();
        let handle = tauri::async_runtime::spawn(async move { manager.run(loop_key).await });
        match self.entries.lock().expect("lease lock").get_mut(&key) {
            Some(entry) => entry.task = Some(handle),
            // Stopped while the first heartbeat was out.
            None => handle.abort(),
        }
    }

    /// Stops renewing for one account of `origin`, or all of them with `None`.
    pub fn stop(&self, origin: &str, account: Option<&str>) {
        let removed: Vec<Entry> = {
            let mut entries = self.entries.lock().expect("lease lock");
            let keys: Vec<Key> = entries
                .keys()
                .filter(|(o, a)| o == origin && account.is_none_or(|want| want == a))
                .cloned()
                .collect();
            keys.iter().filter_map(|k| entries.remove(k)).collect()
        };
        for task in removed.into_iter().filter_map(|e| e.task) {
            task.abort();
        }
    }

    /// The best state of `origin`'s accounts, or `None` when none is registered.
    pub fn state(&self, origin: &str) -> Option<LeaseState> {
        let entries = self.entries.lock().expect("lease lock");
        entries
            .iter()
            .filter(|((o, _), _)| o == origin)
            .map(|(_, entry)| self.state_of(entry))
            .min_by_key(|state| rank(*state))
    }

    /// One account's state, or `None` when it is not registered.
    pub fn account_state(&self, origin: &str, account: &str) -> Option<LeaseState> {
        let entries = self.entries.lock().expect("lease lock");
        entries.get(&(origin.to_string(), account.to_string())).map(|entry| self.state_of(entry))
    }

    fn state_of(&self, entry: &Entry) -> LeaseState {
        match entry.verdict {
            Verdict::Revoked => return LeaseState::Revoked,
            Verdict::OrgAccessLost => return LeaseState::OrgAccessLost,
            _ => {}
        }
        let Some(lease) = entry.lease.as_ref() else {
            return if entry.verdict == Verdict::Unreachable { LeaseState::ServerUnreachable } else { LeaseState::Expired };
        };
        let now = self.ctx.now_ms() as i64 + lease.server_offset_ms;
        if now >= lease.lease_until_ms {
            LeaseState::Expired
        } else if now >= lease.lease_until_ms - SAFETY_MARGIN_MS {
            LeaseState::Expiring
        } else if entry.verdict == Verdict::Unreachable {
            LeaseState::ServerUnreachable
        } else {
            LeaseState::Active
        }
    }

    async fn run(self: Arc<Self>, key: Key) {
        let mut since = Duration::ZERO;
        loop {
            tokio::time::sleep(TICK).await;
            if self.account_state(&key.0, &key.1).is_none() {
                return;
            }
            self.announce(&key);
            since += TICK;
            let every = self.entries.lock().expect("lease lock").get(&key).map(|e| e.renew_every_ms).unwrap_or(DEFAULT_RENEW_EVERY_MS);
            if since >= Duration::from_millis(jitter(every)) {
                since = Duration::ZERO;
                self.renew_key(&key).await;
            }
        }
    }

    /// One heartbeat for one account. Public so a test steps the loop by hand.
    pub async fn renew(&self, origin: &str, account: &str) {
        self.renew_key(&(origin.to_string(), account.to_string())).await;
    }

    async fn renew_key(&self, key: &Key) {
        let Some(row) = self.entries.lock().expect("lease lock").get(key).map(|e| e.row.clone()) else {
            return;
        };
        let path = heartbeat_path(&row.device_id);
        let name = crate::commands_settings::read_device_name(self.ctx.as_ref());
        let body = heartbeat_body(&checks::SUPPORTED_PROTOCOL_VERSIONS, 0, Some(name.as_str()));
        let ts_ms = self.ctx.now_ms() as i64;
        let answer = match signing::device_auth_header(&self.identity, &row.origin, &row.device_id, ts_ms, "POST", &path, &body) {
            Ok(authorization) => {
                let request = HeartbeatRequest { origin: row.origin.clone(), device_id: row.device_id.clone(), org_id: row.org_id.clone(), authorization, body };
                self.api.heartbeat(request).await
            }
            Err(e) => Err(LeaseError::Unreachable(e.to_string())),
        };
        {
            let mut entries = self.entries.lock().expect("lease lock");
            let Some(entry) = entries.get_mut(key) else {
                return;
            };
            match answer {
                Ok(beat) if beat.revoked => entry.verdict = Verdict::Revoked,
                Ok(beat) => {
                    entry.verdict = Verdict::Ok;
                    if beat.renew_every_ms > 0 {
                        entry.renew_every_ms = beat.renew_every_ms;
                    }
                    entry.lease = Some(Lease {
                        lease_until_ms: beat.lease_until,
                        server_offset_ms: beat.server_now_ms - self.ctx.now_ms() as i64,
                    });
                }
                Err(LeaseError::Revoked) => entry.verdict = Verdict::Revoked,
                Err(LeaseError::OrgAccessLost) => entry.verdict = Verdict::OrgAccessLost,
                Err(LeaseError::Unauthenticated | LeaseError::Unreachable(_)) => entry.verdict = Verdict::Unreachable,
            }
        }
        self.announce(key);
    }

    /// A clock check for every connection. Public for the same reason as [`renew`](Self::renew).
    pub fn tick(&self) {
        let keys: Vec<Key> = self.entries.lock().expect("lease lock").keys().cloned().collect();
        for key in keys {
            self.announce(&key);
        }
    }

    /// Tells the observer when a connection's state moved.
    fn announce(&self, key: &Key) {
        let moved = {
            let mut entries = self.entries.lock().expect("lease lock");
            let Some(entry) = entries.get_mut(key) else {
                return;
            };
            let now = self.state_of(entry);
            let moved = entry.announced != Some(now);
            entry.announced = Some(now);
            moved.then_some(now)
        };
        let Some(state) = moved else {
            return;
        };
        let observer = self.observer.lock().expect("lease lock").clone();
        if let Some(observer) = observer {
            observer(&key.0, &key.1, state);
        }
    }
}

fn rank(state: LeaseState) -> u8 {
    match state {
        LeaseState::Active => 0,
        LeaseState::Expiring => 1,
        LeaseState::ServerUnreachable => 2,
        LeaseState::Expired => 3,
        LeaseState::OrgAccessLost => 4,
        LeaseState::Revoked => 5,
    }
}

/// `base` ± 10%, so ten servers registered at once do not beat in the same millisecond forever.
fn jitter(base: u64) -> u64 {
    use rand_core::RngCore;
    let spread = base / 10;
    if spread == 0 {
        return base;
    }
    let offset = (rand_core::OsRng.next_u64() % (spread * 2 + 1)) as i64 - spread as i64;
    (base as i64 + offset).max(1) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;
    use crate::storage::secrets::InMemorySecretStore;

    /// Answers whatever is next in its script, and remembers what it was sent.
    #[derive(Default)]
    struct Scripted {
        next: Mutex<Vec<Result<Heartbeat, LeaseError>>>,
        sent: Mutex<Vec<HeartbeatRequest>>,
    }

    impl LeaseApi for Scripted {
        fn heartbeat(&self, request: HeartbeatRequest) -> Pending<'_, Result<Heartbeat, LeaseError>> {
            self.sent.lock().unwrap().push(request);
            let answer = self.next.lock().unwrap().remove(0);
            Box::pin(async move { answer })
        }
    }

    fn row(account: &str) -> store::Enrolled {
        store::Enrolled { origin: "https://lease.test".into(), account_user_id: account.into(), device_id: format!("dev_{account}"), org_id: "org_1".into() }
    }

    fn manager(ctx: Arc<InMemoryRuntimeContext>, api: Arc<Scripted>) -> Arc<LeaseManager> {
        let identity = Arc::new(DeviceIdentity::load_or_create(&InMemorySecretStore::new()).unwrap());
        LeaseManager::new(ctx, api, identity)
    }

    fn granted(ctx: &InMemoryRuntimeContext, for_ms: i64) -> Result<Heartbeat, LeaseError> {
        let now = ctx.now_ms() as i64;
        Ok(Heartbeat { lease_until: now + for_ms, renew_every_ms: 15_000, server_now_ms: now, revoked: false })
    }

    #[tokio::test]
    async fn a_granted_lease_is_active_until_the_clock_runs_it_out() {
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        let api = Arc::new(Scripted::default());
        api.next.lock().unwrap().push(granted(&ctx, 60_000));
        let leases = manager(Arc::clone(&ctx), Arc::clone(&api));
        let heard: Arc<Mutex<Vec<LeaseState>>> = Arc::default();
        let log = Arc::clone(&heard);
        leases.set_observer(Arc::new(move |_, _, state| log.lock().unwrap().push(state)));

        leases.register(row("alice"));
        assert_eq!(leases.state("https://lease.test"), Some(LeaseState::Expired), "nothing granted yet");
        leases.renew("https://lease.test", "alice").await;
        assert_eq!(leases.state("https://lease.test"), Some(LeaseState::Active));

        // The request is signed for this device, with the bytes it sends.
        let sent = api.sent.lock().unwrap()[0].clone();
        assert!(sent.authorization.starts_with("Relay-Device dev_alice."), "{}", sent.authorization);
        assert_eq!(sent.org_id, "org_1");
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&sent.body).unwrap()["protocolVersions"], json!([2]));

        ctx.advance_ms(51_000);
        leases.tick();
        assert_eq!(leases.state("https://lease.test"), Some(LeaseState::Expiring));
        ctx.advance_ms(10_000);
        leases.tick();
        assert_eq!(leases.state("https://lease.test"), Some(LeaseState::Expired));
        assert_eq!(*heard.lock().unwrap(), vec![LeaseState::Active, LeaseState::Expiring, LeaseState::Expired]);
    }

    #[tokio::test]
    async fn a_404_is_a_revocation_and_a_401_is_silence() {
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        let api = Arc::new(Scripted::default());
        api.next.lock().unwrap().extend([granted(&ctx, 60_000), Err(classify(401)), Err(classify(404))]);
        let leases = manager(Arc::clone(&ctx), Arc::clone(&api));
        leases.register(row("alice"));
        leases.renew("https://lease.test", "alice").await;
        leases.renew("https://lease.test", "alice").await;
        assert_eq!(leases.account_state("https://lease.test", "alice"), Some(LeaseState::ServerUnreachable));
        leases.renew("https://lease.test", "alice").await;
        assert_eq!(leases.account_state("https://lease.test", "alice"), Some(LeaseState::Revoked));
        assert_eq!(classify(403), LeaseError::OrgAccessLost);
        assert_eq!(classify(410), LeaseError::Revoked);
        assert!(matches!(classify(502), LeaseError::Unreachable(_)));
    }

    /// IST-75: each account holds its own lease, and the server reads as its best account.
    #[tokio::test]
    async fn one_accounts_lease_does_not_decide_anothers() {
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        let api = Arc::new(Scripted::default());
        api.next.lock().unwrap().extend([granted(&ctx, 60_000), Err(LeaseError::Revoked)]);
        let leases = manager(Arc::clone(&ctx), Arc::clone(&api));
        leases.register(row("alice"));
        leases.register(row("bob"));
        leases.renew("https://lease.test", "alice").await;
        leases.renew("https://lease.test", "bob").await;
        assert_eq!(leases.account_state("https://lease.test", "alice"), Some(LeaseState::Active));
        assert_eq!(leases.account_state("https://lease.test", "bob"), Some(LeaseState::Revoked));
        assert_eq!(leases.state("https://lease.test"), Some(LeaseState::Active));
        leases.stop("https://lease.test", Some("alice"));
        assert_eq!(leases.state("https://lease.test"), Some(LeaseState::Revoked));
        leases.stop("https://lease.test", None);
        assert_eq!(leases.state("https://lease.test"), None);
    }

    /// The command core's gate asks for the caller's own account: bob's dead lease does not borrow
    /// alice's live one, and a caller that names no account starts nothing on a managed origin.
    #[tokio::test]
    async fn new_work_is_gated_on_the_callers_own_lease() {
        use super::super::active_for;
        const ORIGIN: &str = "https://lease.test";
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        ctx.register_deployment(ORIGIN);
        let api = Arc::new(Scripted::default());
        api.next.lock().unwrap().extend([granted(&ctx, 60_000), Err(LeaseError::Revoked)]);
        let leases = manager(Arc::clone(&ctx), Arc::clone(&api));
        for account in ["alice", "bob"] {
            store::record(ctx.as_ref(), &row(account)).unwrap();
            leases.register(row(account));
        }
        leases.renew(ORIGIN, "alice").await;
        leases.renew(ORIGIN, "bob").await;
        assert_eq!(leases.state(ORIGIN), Some(LeaseState::Active), "the server's best account is live");

        assert!(active_for(Some(&leases), ORIGIN, Some("alice")));
        assert!(!active_for(Some(&leases), ORIGIN, Some("bob")), "not on alice's lease");
        assert!(!active_for(Some(&leases), ORIGIN, Some("carol")), "an account with no lease");
        assert!(!active_for(Some(&leases), ORIGIN, None));
        assert!(!active_for(None, ORIGIN, Some("alice")), "no lease manager, no lease");
        assert!(active_for(Some(&leases), "https://unmanaged.lease.test", None), "an origin with no connection");
        store::remove(ctx.as_ref(), ORIGIN, None).unwrap();
    }

    #[test]
    fn an_unnamed_machine_says_nothing_about_its_name() {
        for name in [None, Some(""), Some("  ")] {
            let body: serde_json::Value = serde_json::from_slice(&heartbeat_body(&[2], 0, name)).unwrap();
            assert!(body.get("deviceName").is_none());
        }
        let body: serde_json::Value = serde_json::from_slice(&heartbeat_body(&[2], 0, Some(" 집 PC \n"))).unwrap();
        assert_eq!(body["deviceName"], "집 PC");
    }
}
