//! The server-relayed conversation path (IST-122 R3) — the v1 app's `transport/remote.rs::RemoteLoop`:
//! a browser that cannot reach this computer's loopback (another computer, or this one with the port
//! blocked — "이 컴퓨터 · 서버 경유") drives the agent through its server.
//!
//! One independent polling loop, outbox drain and backoff per connected **account** of a server whose
//! person turned 원격 접근 on ([`remote_access`]) — each account's registration is a device of its
//! own, and the server queues a device's commands for that device only. Nothing listens: every request
//! is this app's own, signed with the device key (`Relay-Device`, no bearer token).
//!
//! ## Why the relayed path has no verification of its own
//!
//! A relayed command is the frame the browser posted, byte for byte, and it goes through
//! `transport::envelope::run_command` — the function the loopback's command route calls — with
//! `local: false`. Dedupe, the scope and per-account visibility (`ScopeCheck::visible_to`), the pause,
//! the lease (`lease_inactive`), `expectedRevision`, the generation and the remote rules of permission
//! prompts are one implementation on both paths (design §8). What this file adds is transport, and
//! three refusals before anything is opened:
//!
//! - the server's routing copy of `commandId` must equal the signed one in the frame;
//! - the frame must name **this** account's device, in the envelope and in the signed binding;
//! - the sender must be a browser `<scheme>://pair` approved **as this account**
//!   (`pairing::approvals::live_of`) — its identity key is what the signature is checked against.
//!
//! ## Keys
//!
//! There is no handshake on this path, so there is no session key. After the browser's approval the
//! only secret both ends share is a conversation's record key, which the browser received in a key
//! envelope wrapped to its verified agreement key; commands and their answers travel under keys
//! derived from it **for that browser and that page load** (`records::crypto::derive_command_keys`:
//! the sender's key id and the frame's `epoch` — 16 random bytes the page draws when it loads — in
//! the derivation, the epoch in both directions' AAD) at the generation the envelope names. The
//! browser's `seq` therefore lives in the page's memory and restarts at 0 only under a new epoch,
//! i.e. new keys; here it must move forward per `(browser, epoch, conversation, generation)`
//! ([`SeqHighWater`]) unless the command is one this app already handled, which the dedupe answers
//! with its record. A conversation the app has not keyed yet (a new one, one nobody shared) is
//! addressed under the account's control key `-`, derived over that conversation's id. Only the
//! **live** generation opens a command — a generation an ordinary rotation retired for
//! [`RETIRED_GRACE`] after it, so a browser that has not fetched the new envelope yet is not cut
//! off mid-sentence; one a revocation retired not at all — and a generation this account does not
//! hold is a refusal, never a fall back to the current one. The answer's nonce counter is persisted
//! beside the key (`records::store::take_command_seq`): a record key outlives the process, and a
//! counter that restarted would reuse a nonce.
//!
//! A refusal has no sealed answer — sealing needs the key that is missing, and a reason in the clear
//! would tell the relay what README §6 says it does not get to know. The ack says `rejected`; the
//! reason is in this app's log.

pub mod commands;
pub mod outbox;

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use rusqlite::OptionalExtension;

use crate::crypto::device_identity::DeviceIdentity;
use crate::crypto::frame::Frame;
use crate::runtime::commands::CommandCore;
use crate::runtime::context::RuntimeContext;
use crate::tracker::pairing::approvals::{self, EnvelopeSink, RecordScope};
use crate::tracker::records::crypto::{derive_command_keys, AppAgreementKey, KeyEnvelope, COMMAND_EPOCH_LEN};
use crate::tracker::records::store::{self as record_store, Owner};
use crate::tracker::server::{checks, signing, store};
use crate::transport::envelope;
use crate::transport::session::Session;

use outbox::DeliveryEvent;

// ---------------------------------------------------------------------------
// Paths and cadence (design §7's values, v1's constants)
// ---------------------------------------------------------------------------

pub fn commands_path(device_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/commands")
}

pub fn ack_path(device_id: &str, command_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/commands/{command_id}/ack")
}

pub fn events_path(device_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/events")
}

pub fn key_envelopes_path(device_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/key-envelopes")
}

pub fn attachments_presign_path(device_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/attachments/presign")
}

pub fn browser_revoke_path(device_id: &str, browser_key_id: &str) -> String {
    format!("/api/agent/devices/{device_id}/browsers/{browser_key_id}/revoke")
}

/// Tells the server the app revoked `browser_key_id` for `(origin, account)`'s device, so the server
/// stops queueing for it and a later pairing of this computer does not carry the browser over to the
/// new registration (`relayDeviceService.finalizePairing`). The app's own refusal does not wait on it.
pub async fn report_browser_revoked(origin: &str, account: &str, browser_key_id: &str) -> Result<(), RemoteApiError> {
    let relay = relay().ok_or_else(|| RemoteApiError::Unreachable("relay not running".into()))?;
    let connection = store::connection_of(origin, account).ok_or(RemoteApiError::Revoked)?;
    relay
        .device_post(origin, account, browser_revoke_path(&connection.device_id, browser_key_id), b"{}".to_vec())
        .await
        .map(drop)
}

/// How long a record key generation an ordinary rotation retired still opens a relayed command. A
/// generation a revocation retired gets none (`records::store::RetireReason`).
pub const RETIRED_GRACE: Duration = Duration::from_secs(30);
/// The most of a server response body the relay reads: a page of [`COMMAND_PAGE`] envelopes at the
/// server's 256 KiB cap each, with room for the routing fields.
pub const MAX_RESPONSE_BYTES: u64 = 10 * 1024 * 1024;

/// The server's long-poll ceiling, in seconds.
pub const MAX_WAIT_SECS: u8 = 25;
/// How long after the last relayed command the device counts as in remote use.
pub const REMOTE_ACTIVE_WINDOW: Duration = Duration::from_secs(60);
pub const ACTIVE_POLL: Duration = Duration::from_secs(1);
pub const IDLE_POLL_MIN: Duration = Duration::from_secs(5);
pub const IDLE_POLL_MAX: Duration = Duration::from_secs(15);
pub const BACKOFF_MIN: Duration = Duration::from_secs(1);
pub const BACKOFF_MAX: Duration = Duration::from_secs(60);
pub const PAUSED_POLL: Duration = Duration::from_secs(1);
pub const COMMAND_PAGE: u32 = 32;
pub const EVENT_BATCH: usize = 64;
const EVENT_BATCHES_PER_PASS: usize = 8;
pub const ENVELOPE_BATCH: usize = 32;
pub const MAX_PENDING_ENVELOPES: usize = 512;
/// The most results waiting for the server before no more commands are taken in — the server's own
/// per-device pending cap.
pub const MAX_PENDING_ACKS: usize = 200;
/// Refusals of one delivery before it is given up (and said so in the log).
pub const MAX_DELIVERY_ATTEMPTS: u32 = 5;
const POLL_TIMEOUT: Duration = Duration::from_secs(40);
const WRITE_TIMEOUT: Duration = Duration::from_secs(20);

/// Diagnostic names of the refusals with no sealed answer (log only, never on the wire).
pub mod refusal {
    pub const NO_SESSION_KEY: &str = "no_session_key";
    pub const ROUTING_MISMATCH: &str = "relay_routing_mismatch";
    pub const TARGET_MISMATCH: &str = "target_mismatch";
    pub const UNKNOWN_SENDER: &str = "unknown_sender";
    pub const PRINCIPAL_MISMATCH: &str = "principal_mismatch";
    pub const NO_EPOCH: &str = "no_command_epoch";
    pub const SEQ_REPLAY: &str = "seq_replay";
}

/// How long an idle `(browser, epoch, conversation, generation)` keeps its high-water mark. Any frame at
/// or below the mark was sealed before the frame that set it, so once the browser's command lifetime
/// has passed since then it is expired anyway; an hour is far past that.
const SEQ_HIGH_WATER_IDLE: Duration = Duration::from_secs(3600);

/// The highest relayed command `seq` opened per `(origin, account, browser, epoch, conversation,
/// generation)` — the relayed path's counterpart of the loopback's per-session inbound counter. In
/// memory: after a restart a replayed frame meets the persistent dedupe instead, and the expiry.
#[derive(Default)]
struct SeqHighWater {
    marks: Mutex<HashMap<String, (u64, Instant)>>,
}

impl SeqHighWater {
    fn key(origin: &str, account: &str, frame: &Frame, epoch: &str) -> String {
        format!(
            "{origin}\u{1f}{account}\u{1f}{}\u{1f}{epoch}\u{1f}{}\u{1f}{}",
            frame.envelope.sender_id, frame.envelope.conversation_id, frame.envelope.key_generation
        )
    }

    /// Whether `seq` moves forward from the mark (or there is none).
    fn ahead(&self, key: &str, seq: u64) -> bool {
        self.marks.lock().expect("seq lock").get(key).is_none_or(|(mark, _)| seq > *mark)
    }

    fn record(&self, key: String, seq: u64) {
        let mut marks = self.marks.lock().expect("seq lock");
        marks.retain(|_, (_, at)| at.elapsed() < SEQ_HIGH_WATER_IDLE);
        let entry = marks.entry(key).or_insert((seq, Instant::now()));
        entry.0 = entry.0.max(seq);
        entry.1 = Instant::now();
    }
}

/// A command epoch as the frame carries it: base64url of exactly [`COMMAND_EPOCH_LEN`] bytes.
fn epoch_ok(epoch: &str) -> bool {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;
    URL_SAFE_NO_PAD.decode(epoch).is_ok_and(|raw| raw.len() == COMMAND_EPOCH_LEN)
}

// ---------------------------------------------------------------------------
// 원격 접근 — the person's decision, per account
// ---------------------------------------------------------------------------

pub mod remote_access {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    const TABLE: &str = "tracker_remote_access";
    const COLUMN: &str = "enabled_at";

    /// Whether `(origin, account)` may be driven through its server. Off until the person turns it on
    /// (design §7: 원격 접근은 별도 활성화). A store that cannot answer is "off", and so is a row whose
    /// value does not open under the storage key for that `(origin, account)`: the decision is sealed,
    /// so a row written into the file by anything but [`set`] turns nothing on.
    pub fn enabled(ctx: &dyn RuntimeContext, origin: &str, account: &str) -> bool {
        let Ok(storage) = ctx.storage() else { return false };
        let sealed: Option<String> = storage
            .conn()
            .query_row(
                "SELECT enabled_at FROM tracker_remote_access WHERE origin = ?1 AND account_user_id = ?2",
                rusqlite::params![origin, account],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        sealed
            .and_then(|text| URL_SAFE_NO_PAD.decode(text).ok())
            .is_some_and(|blob| storage.decrypt_blob(TABLE, COLUMN, &[origin, account], &blob).is_ok())
    }

    /// Records the decision. The origin's row must exist (it does for a connected account). The value
    /// is the time it was turned on, sealed under the storage key with `(origin, account)` bound.
    pub fn set(ctx: &dyn RuntimeContext, origin: &str, account: &str, on: bool) -> Result<(), String> {
        let storage = ctx.storage().map_err(|e| e.to_string())?;
        if !on {
            return storage
                .conn()
                .execute(
                    "DELETE FROM tracker_remote_access WHERE origin = ?1 AND account_user_id = ?2",
                    rusqlite::params![origin, account],
                )
                .map(drop)
                .map_err(|e| e.to_string());
        }
        let now = crate::tracker::records::now_iso(ctx.now_ms());
        let blob = storage.encrypt_blob(TABLE, COLUMN, &[origin, account], now.as_bytes()).map_err(|e| e.to_string())?;
        storage
            .conn()
            .execute(
                "INSERT INTO tracker_remote_access (origin, account_user_id, enabled_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (origin, account_user_id) DO UPDATE SET enabled_at = excluded.enabled_at",
                rusqlite::params![origin, account, URL_SAFE_NO_PAD.encode(blob)],
            )
            .map(drop)
            .map_err(|e| e.to_string())
    }
}

// ---------------------------------------------------------------------------
// Wire shapes and the server calls
// ---------------------------------------------------------------------------

/// One relayed command as `GET /devices/:id/commands` lists it. Not `deny_unknown_fields`: the server
/// sends routing fields this app does not act on; everything it acts on is inside `envelope`.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayedCommand {
    /// Read in order to be compared with the frame's own (§7.1).
    pub command_id: String,
    /// The frame the browser posted, as the server stored it — a string (opaque to the server) or the
    /// object §2.2 documents.
    pub envelope: serde_json::Value,
}

fn frame_of(envelope: &serde_json::Value) -> Result<Frame, serde_json::Error> {
    match envelope.as_str() {
        Some(text) => serde_json::from_str(text),
        None => serde_json::from_value(envelope.clone()),
    }
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandBatch {
    #[serde(default)]
    pub commands: Vec<RelayedCommand>,
    /// Opaque; sent back so the app keeps asking from the same place.
    #[serde(default)]
    pub cursor: Option<String>,
}

/// One signed device request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceCall {
    pub origin: String,
    pub org_id: String,
    pub authorization: String,
    pub path: String,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteApiError {
    Unreachable(String),
    Refused(u16),
    /// 401/404/410: the server no longer honours this device.
    Revoked,
}

impl std::fmt::Display for RemoteApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RemoteApiError::Unreachable(why) => write!(f, "서버에 연결할 수 없습니다: {why}"),
            RemoteApiError::Refused(status) => write!(f, "서버가 거부했습니다 (HTTP {status})"),
            RemoteApiError::Revoked => write!(f, "이 기기의 등록이 더 이상 유효하지 않습니다"),
        }
    }
}

pub type ApiFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, RemoteApiError>> + Send + 'a>>;

/// The relayed path's calls, behind a trait so the loop can be driven with no network.
pub trait RemoteApi: Send + Sync {
    fn poll_commands(&self, call: DeviceCall, after: Option<String>, wait_secs: u8, limit: u32) -> ApiFuture<'_, CommandBatch>;
    fn post(&self, call: DeviceCall) -> ApiFuture<'_, serde_json::Value>;
}

pub fn ack_body(state: &str, result_envelope: Option<&str>) -> Vec<u8> {
    let mut body = serde_json::Map::new();
    body.insert("state".into(), state.into());
    if let Some(envelope) = result_envelope {
        body.insert("resultEnvelope".into(), envelope.into());
    }
    serde_json::to_vec(&serde_json::Value::Object(body)).unwrap_or_default()
}

pub fn events_body(events: &[DeliveryEvent]) -> Vec<u8> {
    serde_json::to_vec(events).unwrap_or_default()
}

/// The body of `POST …/key-envelopes`, serialised once so the signature and the request carry the
/// same bytes: one item per envelope, as the server's batch takes it (`relayService.putKeyEnvelopes`)
/// — its routing copy (`conversationId`, `keyGeneration`, `browserKeyId`, which it keys the row on and
/// checks against the device's approved browsers) and the envelope itself, stored verbatim and handed
/// back as `envelope` to the browser, which re-checks the copy against the signed envelope.
///
/// (v1 posted `{ "envelopes": [...] }`, which the server reads as one item with no conversation and
/// refuses; its web double answered bare envelopes, so the two never met. Both now follow the server.)
pub fn key_envelope_body(envelopes: &[KeyEnvelope]) -> Vec<u8> {
    let items: Vec<serde_json::Value> = envelopes
        .iter()
        .map(|envelope| {
            serde_json::json!({
                "conversationId": envelope.conversation_id,
                "keyGeneration": envelope.key_generation,
                "browserKeyId": envelope.browser_key_id,
                "envelope": envelope,
            })
        })
        .collect();
    serde_json::to_vec(&items).unwrap_or_else(|_| b"[]".to_vec())
}

/// The real calls: https (or this computer's http), no redirects (`checks::builder`).
pub struct HttpRemoteApi;

impl HttpRemoteApi {
    fn client(timeout: Duration) -> Result<reqwest::Client, RemoteApiError> {
        checks::builder().timeout(timeout).build().map_err(|e| RemoteApiError::Unreachable(e.to_string()))
    }

    fn base(origin: &str) -> Result<String, RemoteApiError> {
        checks::base_url(origin).map_err(|e| RemoteApiError::Unreachable(e.to_string()))
    }

    fn classify(status: u16) -> RemoteApiError {
        match status {
            401 | 404 | 410 => RemoteApiError::Revoked,
            400..=499 => RemoteApiError::Refused(status),
            other => RemoteApiError::Unreachable(format!("HTTP {other}")),
        }
    }

    /// The response's `data`, read up to [`MAX_RESPONSE_BYTES`] and no further: the server decides
    /// how much it sends, and an unbounded read is memory it decides about too.
    async fn finish(mut response: reqwest::Response) -> Result<serde_json::Value, RemoteApiError> {
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(Self::classify(status));
        }
        let too_big = || RemoteApiError::Unreachable("응답이 너무 큽니다".into());
        if response.content_length().is_some_and(|n| n > MAX_RESPONSE_BYTES) {
            return Err(too_big());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| RemoteApiError::Unreachable(e.to_string()))? {
            if bytes.len() as u64 + chunk.len() as u64 > MAX_RESPONSE_BYTES {
                return Err(too_big());
            }
            bytes.extend_from_slice(&chunk);
        }
        let body: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|e| RemoteApiError::Unreachable(format!("응답을 해석할 수 없습니다: {e}")))?;
        Ok(body.get("data").cloned().unwrap_or(serde_json::Value::Null))
    }
}

impl RemoteApi for HttpRemoteApi {
    fn poll_commands(&self, call: DeviceCall, after: Option<String>, wait_secs: u8, limit: u32) -> ApiFuture<'_, CommandBatch> {
        Box::pin(async move {
            let base = Self::base(&call.origin)?;
            let mut request = Self::client(POLL_TIMEOUT)?
                .get(format!("{base}{}", call.path))
                .query(&[("wait", wait_secs.min(MAX_WAIT_SECS).to_string()), ("limit", limit.max(1).to_string())])
                .header("Authorization", &call.authorization)
                .header("X-Org-Id", &call.org_id);
            if let Some(after) = after {
                request = request.query(&[("after", after)]);
            }
            let response = request.send().await.map_err(|e| RemoteApiError::Unreachable(e.to_string()))?;
            let data = Self::finish(response).await?;
            serde_json::from_value(data).map_err(|e| RemoteApiError::Unreachable(format!("응답을 해석할 수 없습니다: {e}")))
        })
    }

    fn post(&self, call: DeviceCall) -> ApiFuture<'_, serde_json::Value> {
        Box::pin(async move {
            let base = Self::base(&call.origin)?;
            let response = Self::client(WRITE_TIMEOUT)?
                .post(format!("{base}{}", call.path))
                .header("Authorization", &call.authorization)
                .header("X-Org-Id", &call.org_id)
                .header("content-type", "application/json")
                .body(call.body)
                .send()
                .await
                .map_err(|e| RemoteApiError::Unreachable(e.to_string()))?;
            Self::finish(response).await
        })
    }
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

/// The intervals, as fields so a test can drive the loop in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelayConfig {
    pub active_poll: Duration,
    pub idle_poll_min: Duration,
    pub idle_poll_max: Duration,
    pub paused_poll: Duration,
    pub backoff_min: Duration,
    pub backoff_max: Duration,
    pub remote_active_window: Duration,
    /// `wait=` while in remote use; zero while idle.
    pub active_wait_secs: u8,
}

impl Default for RelayConfig {
    fn default() -> Self {
        RelayConfig {
            active_poll: ACTIVE_POLL,
            idle_poll_min: IDLE_POLL_MIN,
            idle_poll_max: IDLE_POLL_MAX,
            paused_poll: PAUSED_POLL,
            backoff_min: BACKOFF_MIN,
            backoff_max: BACKOFF_MAX,
            remote_active_window: REMOTE_ACTIVE_WINDOW,
            active_wait_secs: MAX_WAIT_SECS,
        }
    }
}

/// What one pass did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PassOutcome {
    /// A request went out, or would have.
    Ran,
    /// Nothing was asked: the lease is not active, the server is paused, or a pass is running.
    Skipped,
    /// The result queue is full; no commands were taken in.
    Paused,
    /// The loop ends: 원격 접근 was turned off, the connection is gone, or the server revoked it.
    Stopped,
}

/// Whether `(origin, account)` may take new work right now: its lease is active and its server is not
/// paused. Injected so the loop is testable without a lease manager.
pub type Gate = Arc<dyn Fn(&str, &str) -> bool + Send + Sync>;

struct PendingAck {
    command_id: String,
    state: &'static str,
    result_envelope: Option<String>,
    attempts: u32,
}

struct Entry {
    connection: store::Enrolled,
    cursor: Option<String>,
    last_command: Option<Instant>,
    failures: u32,
    pending_acks: VecDeque<PendingAck>,
    event_attempts: u32,
    pending_envelopes: VecDeque<KeyEnvelope>,
    envelopes_seeded: bool,
    envelope_attempts: u32,
    busy: bool,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
}

fn key_of(origin: &str, account: &str) -> String {
    format!("{origin}\n{account}")
}

/// One loop per `(server, account)` with 원격 접근 on.
pub struct RelayLoop {
    ctx: Arc<dyn RuntimeContext>,
    api: Arc<dyn RemoteApi>,
    core: Arc<CommandCore>,
    identity: Arc<DeviceIdentity>,
    gate: Gate,
    config: RelayConfig,
    entries: Mutex<HashMap<String, Entry>>,
    seqs: SeqHighWater,
}

impl RelayLoop {
    pub fn new(
        ctx: Arc<dyn RuntimeContext>,
        api: Arc<dyn RemoteApi>,
        core: Arc<CommandCore>,
        identity: Arc<DeviceIdentity>,
        gate: Gate,
        config: RelayConfig,
    ) -> Arc<RelayLoop> {
        Arc::new(RelayLoop { ctx, api, core, identity, gate, config, entries: Mutex::new(HashMap::new()), seqs: SeqHighWater::default() })
    }

    /// Registers a connection without starting its task — for a caller that steps the loop itself.
    pub fn register(&self, connection: store::Enrolled) {
        let key = key_of(&connection.origin, &connection.account_user_id);
        self.stop_for(&connection.origin, &connection.account_user_id);
        self.entries.lock().expect("relay lock").insert(
            key,
            Entry {
                connection,
                cursor: None,
                last_command: None,
                failures: 0,
                pending_acks: VecDeque::new(),
                event_attempts: 0,
                pending_envelopes: VecDeque::new(),
                envelopes_seeded: false,
                envelope_attempts: 0,
                busy: false,
                task: None,
            },
        );
    }

    /// Registers a connection and starts its task.
    pub fn start_for(self: &Arc<Self>, connection: store::Enrolled) {
        let (origin, account) = (connection.origin.clone(), connection.account_user_id.clone());
        self.register(connection);
        let looper = Arc::clone(self);
        let (o, a) = (origin.clone(), account.clone());
        let handle = tauri::async_runtime::spawn(async move { looper.run_loop(o, a).await });
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(&origin, &account)) {
            entry.task = Some(handle);
        }
    }

    /// Ends `(origin, account)`'s loop — or every loop of `origin`, `None`.
    pub fn stop(&self, origin: &str, account: Option<&str>) {
        let removed: Vec<Entry> = {
            let mut entries = self.entries.lock().expect("relay lock");
            let keys: Vec<String> = entries
                .iter()
                .filter(|(_, e)| e.connection.origin == origin && account.is_none_or(|a| e.connection.account_user_id == a))
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| entries.remove(&k)).collect()
        };
        for entry in removed {
            if let Some(task) = entry.task {
                task.abort();
            }
        }
    }

    fn stop_for(&self, origin: &str, account: &str) {
        self.stop(origin, Some(account));
    }

    pub fn is_registered(&self, origin: &str, account: &str) -> bool {
        self.entries.lock().expect("relay lock").contains_key(&key_of(origin, account))
    }

    /// Whether a browser elsewhere drove `(origin, account)` within the active window.
    pub fn is_remote_active(&self, origin: &str, account: &str) -> bool {
        self.entries.lock().expect("relay lock").get(&key_of(origin, account)).is_some_and(|e| self.active(e))
    }

    pub fn pending_acks(&self, origin: &str, account: &str) -> usize {
        self.entries.lock().expect("relay lock").get(&key_of(origin, account)).map(|e| e.pending_acks.len()).unwrap_or(0)
    }

    pub fn pending_key_envelopes(&self, origin: &str, account: &str) -> usize {
        self.entries.lock().expect("relay lock").get(&key_of(origin, account)).map(|e| e.pending_envelopes.len()).unwrap_or(0)
    }

    fn active(&self, entry: &Entry) -> bool {
        entry.last_command.is_some_and(|at| at.elapsed() < self.config.remote_active_window)
    }

    async fn run_loop(self: Arc<Self>, origin: String, account: String) {
        loop {
            let outcome = self.poll_once(&origin, &account).await;
            if outcome == PassOutcome::Stopped {
                self.stop_for(&origin, &account);
                return;
            }
            tokio::time::sleep(self.next_wait(&origin, &account, outcome)).await;
            if !self.is_registered(&origin, &account) {
                return;
            }
        }
    }

    /// How long to wait before the next pass: backoff after failures, the active cadence while in
    /// remote use, an idle one otherwise.
    pub fn next_wait(&self, origin: &str, account: &str, outcome: PassOutcome) -> Duration {
        let entries = self.entries.lock().expect("relay lock");
        let Some(entry) = entries.get(&key_of(origin, account)) else {
            return self.config.idle_poll_max;
        };
        if entry.failures > 0 {
            let steps = entry.failures.saturating_sub(1).min(16);
            return jitter(self.config.backoff_min.saturating_mul(1u32 << steps).min(self.config.backoff_max));
        }
        if outcome == PassOutcome::Paused {
            return self.config.paused_poll;
        }
        if self.active(entry) {
            return jitter(self.config.active_poll);
        }
        between(self.config.idle_poll_min, self.config.idle_poll_max)
    }

    /// One pass for `(origin, account)`. Public so a test can step the loop.
    pub async fn poll_once(&self, origin: &str, account: &str) -> PassOutcome {
        let Some(connection) = self.enter(origin, account) else {
            return PassOutcome::Skipped;
        };
        let outcome = self.pass(&connection).await;
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(origin, account)) {
            entry.busy = false;
        }
        outcome
    }

    fn enter(&self, origin: &str, account: &str) -> Option<store::Enrolled> {
        let mut entries = self.entries.lock().expect("relay lock");
        let entry = entries.get_mut(&key_of(origin, account))?;
        if entry.busy {
            return None;
        }
        entry.busy = true;
        Some(entry.connection.clone())
    }

    async fn pass(&self, connection: &store::Enrolled) -> PassOutcome {
        let (origin, account) = (connection.origin.as_str(), connection.account_user_id.as_str());
        // The person's decision and the connection itself are read every pass, so turning 원격 접근 off
        // or ending the connection stops the loop without reaching into it.
        if !remote_access::enabled(self.ctx.as_ref(), origin, account) {
            return PassOutcome::Stopped;
        }
        if store::connection_of(origin, account).is_none_or(|current| current.device_id != connection.device_id) {
            return PassOutcome::Stopped;
        }
        // Design §8: no new work without an active lease, nor while paused — not even the pending acks,
        // whose credential the server may have stopped accepting.
        if !(self.gate)(origin, account) {
            return PassOutcome::Skipped;
        }

        self.flush_acks(connection).await;
        self.drain_key_envelopes(connection).await;

        let room = MAX_PENDING_ACKS.saturating_sub(self.pending_acks(origin, account));
        if room == 0 {
            eprintln!("[relay] {origin} 의 결과 대기열이 가득 차 명령 수신을 멈춥니다 ({MAX_PENDING_ACKS}건)");
            return PassOutcome::Paused;
        }
        let (cursor, wait) = {
            let entries = self.entries.lock().expect("relay lock");
            let entry = entries.get(&key_of(origin, account));
            let wait = match entry {
                Some(entry) if self.active(entry) => self.config.active_wait_secs,
                _ => 0,
            };
            (entry.and_then(|e| e.cursor.clone()), wait)
        };
        let Some(call) = self.call(connection, "GET", commands_path(&connection.device_id), Vec::new()) else {
            self.fail(origin, account);
            return PassOutcome::Ran;
        };
        let batch = match self.api.poll_commands(call, cursor, wait, COMMAND_PAGE.min(room as u32)).await {
            Ok(batch) => batch,
            Err(RemoteApiError::Revoked) => {
                eprintln!("[relay] {origin} 가 이 기기의 등록을 거부했습니다");
                return PassOutcome::Stopped;
            }
            Err(e) => {
                self.fail(origin, account);
                eprintln!("[relay] {origin} 의 명령 대기열을 읽지 못했습니다: {e}");
                return PassOutcome::Ran;
            }
        };
        self.recover(origin, account);
        {
            let mut entries = self.entries.lock().expect("relay lock");
            if let Some(entry) = entries.get_mut(&key_of(origin, account)) {
                if let Some(cursor) = batch.cursor.clone() {
                    entry.cursor = Some(cursor);
                }
                if !batch.commands.is_empty() {
                    entry.last_command = Some(Instant::now());
                }
            }
        }
        for command in batch.commands {
            let (state, sealed) = self.execute(connection, &command).await;
            self.queue_ack(origin, account, command.command_id, state, sealed);
            self.flush_acks(connection).await;
        }
        self.drain_events(connection).await;
        PassOutcome::Ran
    }

    // ---- one command --------------------------------------------------------------------------

    /// Opens and runs one relayed command, answering the ack state and the sealed result. Every
    /// refusal returns `("rejected", None)`, and the caller acknowledges every outcome — a command
    /// that is not acknowledged is one the server keeps re-delivering.
    async fn execute(&self, connection: &store::Enrolled, command: &RelayedCommand) -> (&'static str, Option<String>) {
        let origin = connection.origin.as_str();
        let account = connection.account_user_id.as_str();
        let frame: Frame = match frame_of(&command.envelope) {
            Ok(frame) => frame,
            Err(e) => {
                // serde's message names a shape, not a value.
                eprintln!("[relay] {origin} 에서 온 봉투를 프레임으로 읽지 못했습니다: {e}");
                return ("rejected", None);
            }
        };
        if frame.binding.command_id.as_str() != command.command_id {
            eprintln!("[relay] {origin} 의 명령 ID 가 프레임의 것과 다릅니다 ({})", refusal::ROUTING_MISMATCH);
            return ("rejected", None);
        }
        // §5 step 2: the frame names this account's device, in the AAD and in the signed binding.
        let device_id = connection.device_id.as_str();
        if frame.envelope.target_id != device_id || frame.binding.target_device_id != device_id {
            eprintln!("[relay] {origin} 의 명령이 다른 기기를 가리킵니다 ({})", refusal::TARGET_MISMATCH);
            return ("rejected", None);
        }
        // The sender: a browser approved as this account, whose identity key the signature is checked
        // against. `senderId` is in the AAD, so the server cannot change it.
        let sender = frame.envelope.sender_id.clone();
        let Some(approval) = approvals::live_of(origin, account).into_iter().find(|b| b.browser_key_id == sender) else {
            eprintln!("[relay] {origin} 의 {sender} 는 이 계정으로 승인된 브라우저가 아닙니다 ({})", refusal::UNKNOWN_SENDER);
            return ("rejected", None);
        };
        // The core acts as the account its scope resolves for the sender's key id; that must be this
        // approval's account and nothing else (a key id another approval answers for is not this one).
        if self.core.scope().principal(origin, &sender).as_deref() != Some(approval.principal.as_str()) {
            eprintln!("[relay] {origin} 의 {sender} 가 다른 계정으로 해석되어 거부합니다 ({})", refusal::PRINCIPAL_MISMATCH);
            return ("rejected", None);
        }
        // The page load's epoch picks the keys; a frame without one has none to open under.
        let Some(epoch) = frame.envelope.epoch.clone().filter(|e| epoch_ok(e)) else {
            eprintln!("[relay] {origin} 의 명령에 올바른 명령 epoch 가 없습니다 ({})", refusal::NO_EPOCH);
            return ("rejected", None);
        };
        // The seq moves forward per (browser, epoch, conversation, generation); a frame at or below the
        // mark is only taken when it is a command this app already handled — a redelivery the dedupe
        // answers with its record rather than running again.
        let high_water = SeqHighWater::key(origin, account, &frame, &epoch);
        if !self.seqs.ahead(&high_water, frame.envelope.seq)
            && !matches!(self.core.dedupe().peek(origin, &frame.binding.command_id), Ok(Some(_)))
        {
            eprintln!("[relay] {origin} 의 명령 순번이 앞으로 가지 않아 거부합니다 ({})", refusal::SEQ_REPLAY);
            return ("rejected", None);
        }
        // The keys: derived from the record key at the generation the envelope names.
        let owner = Owner { origin, account };
        let conversation_id = frame.envelope.conversation_id.as_str().to_string();
        let key_generation = frame.envelope.key_generation;
        let Some(session) = self.record_session(owner, &approval, &conversation_id, key_generation, &epoch) else {
            eprintln!(
                "[relay] {origin} 의 {conversation_id} 세대 {key_generation} 기록 키가 없어 거부합니다 ({})",
                refusal::NO_SESSION_KEY
            );
            return ("rejected", None);
        };

        let now_ms = self.ctx.now_ms();
        let outcome = envelope::run_command(&frame, &session, now_ms, self.core.as_ref(), envelope::PathExpectation::default()).await;
        let (state, event) = match outcome {
            Ok(event) => {
                // Opened: the signature and the AEAD held, so this seq is the sender's.
                self.seqs.record(high_water, frame.envelope.seq);
                let rejected = event.get("type").and_then(|t| t.as_str()) == Some("command.rejected");
                (if rejected { "rejected" } else { "completed" }, Some(event))
            }
            Err(e) => {
                eprintln!("[relay] {origin} 의 봉투를 열 수 없습니다: {}", e.reason());
                ("rejected", None)
            }
        };
        // Sealed under the same record-derived keys, with `seq` from the persisted counter beside the
        // key — never a counter that restarts with the process.
        let sealed = event.as_ref().and_then(|event| {
            let seq = {
                let storage = self.ctx.storage().ok()?;
                match record_store::take_command_seq(&storage, owner, &conversation_id, key_generation) {
                    Ok(seq) => seq,
                    Err(e) => {
                        eprintln!("[relay] {origin} 의 기록 명령 순번을 읽지 못해 결과를 봉인하지 않습니다: {e}");
                        return None;
                    }
                }
            };
            match envelope::seal_json(&session, seq, &conversation_id, now_ms, event) {
                Ok(sealed) => serde_json::to_string(&sealed).ok(),
                Err(e) => {
                    eprintln!("[relay] {origin} 로 보낼 결과를 봉인하지 못했습니다: {e}");
                    None
                }
            }
        });
        (state, sealed)
    }

    /// The relayed path's key material: the approved browser's identity with the record key's
    /// command keys for the frame's epoch, as the `Session` every downstream function already takes —
    /// its `epoch` makes the answer carry the same one in its AAD.
    fn record_session(
        &self,
        owner: Owner<'_>,
        approval: &crate::transport::ApprovedBrowser,
        conversation_id: &str,
        key_generation: u32,
        epoch: &str,
    ) -> Option<Session> {
        let storage = self.ctx.storage().ok()?;
        // The conversation's own keys; or, for a conversation the app has not keyed (a new one, one
        // nobody shared), the account's control key — derived over this conversation's id, so the
        // command keys are not `-`'s own. Once a conversation has keys of its own only those open it.
        let own = record_store::all_generations(&storage, owner, conversation_id).ok()?;
        let rows = if own.is_empty() && conversation_id != crate::runtime::protocol::CONTROL_CONVERSATION_ID {
            record_store::all_generations(&storage, owner, crate::runtime::protocol::CONTROL_CONVERSATION_ID).ok()?
        } else {
            own
        };
        let now_ms = self.ctx.now_ms();
        let stored = rows
            .into_iter()
            .find(|row| row.key_generation == key_generation && open_generation(row.retired_at.as_deref(), row.retired_by, now_ms))?;
        let keys = derive_command_keys(&stored.key, owner.origin, conversation_id, key_generation, &approval.browser_key_id, epoch).ok()?;
        Some(Session {
            id: format!("relay:{}", approval.browser_key_id),
            deployment_id: owner.origin.to_string(),
            browser_key_id: approval.browser_key_id.clone(),
            device_id: approval.device_id.clone(),
            key_generation,
            keys,
            browser_identity: approval.identity_public,
            epoch: Some(epoch.to_string()),
        })
    }

    // ---- signing ------------------------------------------------------------------------------

    fn call(&self, connection: &store::Enrolled, method: &str, path: String, body: Vec<u8>) -> Option<DeviceCall> {
        let ts = i64::try_from(self.ctx.now_ms()).unwrap_or(i64::MAX);
        match signing::device_auth_header(&self.identity, &connection.origin, &connection.device_id, ts, method, &path, &body) {
            Ok(authorization) => Some(DeviceCall { origin: connection.origin.clone(), org_id: connection.org_id.clone(), authorization, path, body }),
            Err(e) => {
                eprintln!("[relay] {} 로 보낼 요청에 서명하지 못했습니다: {e}", connection.origin);
                None
            }
        }
    }

    fn fail(&self, origin: &str, account: &str) {
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(origin, account)) {
            entry.failures = entry.failures.saturating_add(1);
        }
    }

    fn recover(&self, origin: &str, account: &str) {
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(origin, account)) {
            entry.failures = 0;
        }
    }

    // ---- acks ---------------------------------------------------------------------------------

    fn queue_ack(&self, origin: &str, account: &str, command_id: String, state: &'static str, result_envelope: Option<String>) {
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(origin, account)) {
            entry.pending_acks.push_back(PendingAck { command_id, state, result_envelope, attempts: 0 });
        }
    }

    /// Sends the result queue from the front, stopping at the first one the server did not take — the
    /// browser reads results in the order the commands went out.
    async fn flush_acks(&self, connection: &store::Enrolled) {
        let (origin, account) = (connection.origin.as_str(), connection.account_user_id.as_str());
        loop {
            let next = {
                let entries = self.entries.lock().expect("relay lock");
                entries
                    .get(&key_of(origin, account))
                    .and_then(|e| e.pending_acks.front())
                    .map(|ack| (ack.command_id.clone(), ack_body(ack.state, ack.result_envelope.as_deref())))
            };
            let Some((command_id, body)) = next else { return };
            let Some(call) = self.call(connection, "POST", ack_path(&connection.device_id, &command_id), body) else { return };
            match self.api.post(call).await {
                Ok(_) => {
                    self.pop_ack(origin, account);
                    self.recover(origin, account);
                }
                Err(RemoteApiError::Unreachable(why)) => {
                    self.fail(origin, account);
                    eprintln!("[relay] {origin} 에 결과를 전달하지 못했습니다: {why}");
                    return;
                }
                Err(e) => {
                    let attempts = {
                        let mut entries = self.entries.lock().expect("relay lock");
                        entries
                            .get_mut(&key_of(origin, account))
                            .and_then(|e| e.pending_acks.front_mut())
                            .map(|ack| {
                                ack.attempts += 1;
                                ack.attempts
                            })
                            .unwrap_or(MAX_DELIVERY_ATTEMPTS)
                    };
                    if attempts >= MAX_DELIVERY_ATTEMPTS {
                        self.pop_ack(origin, account);
                        eprintln!("[relay] {origin} 가 결과를 계속 거부해 전달을 포기합니다 ({e})");
                    } else {
                        eprintln!("[relay] {origin} 가 결과를 거부했습니다 ({e})");
                    }
                    return;
                }
            }
        }
    }

    fn pop_ack(&self, origin: &str, account: &str) {
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(origin, account)) {
            entry.pending_acks.pop_front();
        }
    }

    // ---- events -------------------------------------------------------------------------------

    /// Sends the outbox in batches; rows leave only on the server's 2xx, or after
    /// [`MAX_DELIVERY_ATTEMPTS`] refusals (said so in the log).
    async fn drain_events(&self, connection: &store::Enrolled) {
        let (origin, account) = (connection.origin.as_str(), connection.account_user_id.as_str());
        for _ in 0..EVENT_BATCHES_PER_PASS {
            let pending = match outbox::pending(self.ctx.as_ref(), origin, account, EVENT_BATCH) {
                Ok(pending) => pending,
                Err(e) => {
                    eprintln!("[relay] {origin} 의 전송 대기 기록을 읽지 못했습니다: {e}");
                    return;
                }
            };
            let Some(high_water) = pending.last().map(|(seq, _)| *seq) else { return };
            let events: Vec<DeliveryEvent> = pending.into_iter().filter_map(|(_, item)| item).collect();
            if events.is_empty() {
                let _ = outbox::ack(self.ctx.as_ref(), origin, account, high_water);
                continue;
            }
            let Some(call) = self.call(connection, "POST", events_path(&connection.device_id), events_body(&events)) else { return };
            match self.api.post(call).await {
                Ok(_) => {
                    self.recover(origin, account);
                    self.set_event_attempts(origin, account, 0);
                    let _ = outbox::ack(self.ctx.as_ref(), origin, account, high_water);
                }
                Err(RemoteApiError::Unreachable(why)) => {
                    self.fail(origin, account);
                    eprintln!("[relay] {origin} 에 이벤트를 보내지 못했습니다: {why}");
                    return;
                }
                Err(e) => {
                    let attempts = self.bump_event_attempts(origin, account);
                    if attempts >= MAX_DELIVERY_ATTEMPTS {
                        eprintln!("[relay] {origin} 가 이벤트 {}건을 계속 거부해 전달을 포기합니다 ({e})", events.len());
                        self.set_event_attempts(origin, account, 0);
                        let _ = outbox::ack(self.ctx.as_ref(), origin, account, high_water);
                    } else {
                        eprintln!("[relay] {origin} 가 이벤트를 거부했습니다 ({e})");
                    }
                    return;
                }
            }
        }
    }

    fn bump_event_attempts(&self, origin: &str, account: &str) -> u32 {
        let mut entries = self.entries.lock().expect("relay lock");
        entries
            .get_mut(&key_of(origin, account))
            .map(|e| {
                e.event_attempts += 1;
                e.event_attempts
            })
            .unwrap_or(MAX_DELIVERY_ATTEMPTS)
    }

    fn set_event_attempts(&self, origin: &str, account: &str, value: u32) {
        if let Some(entry) = self.entries.lock().expect("relay lock").get_mut(&key_of(origin, account)) {
            entry.event_attempts = value;
        }
    }

    // ---- key envelopes ------------------------------------------------------------------------

    /// Puts wrapped record keys on `(origin, account)`'s publication queue — queued, not sent, so a
    /// revocation is never held up by a server that is not answering. Capped by dropping the oldest:
    /// an envelope is recomputable from the stored keys, and the newest generation is what matters.
    pub fn queue_key_envelopes(&self, origin: &str, account: &str, envelopes: Vec<KeyEnvelope>) {
        if envelopes.is_empty() {
            return;
        }
        let mut entries = self.entries.lock().expect("relay lock");
        // Not relayed: the loop's own seeding re-publishes when 원격 접근 is turned on.
        let Some(entry) = entries.get_mut(&key_of(origin, account)) else { return };
        entry.pending_envelopes.extend(envelopes);
        while entry.pending_envelopes.len() > MAX_PENDING_ENVELOPES {
            entry.pending_envelopes.pop_front();
        }
    }

    async fn drain_key_envelopes(&self, connection: &store::Enrolled) {
        let (origin, account) = (connection.origin.as_str(), connection.account_user_id.as_str());
        self.seed_key_envelopes(connection);
        for _ in 0..EVENT_BATCHES_PER_PASS {
            let batch: Vec<KeyEnvelope> = {
                let entries = self.entries.lock().expect("relay lock");
                let Some(entry) = entries.get(&key_of(origin, account)) else { return };
                entry.pending_envelopes.iter().take(ENVELOPE_BATCH).cloned().collect()
            };
            if batch.is_empty() {
                return;
            }
            let Some(call) = self.call(connection, "POST", key_envelopes_path(&connection.device_id), key_envelope_body(&batch)) else { return };
            let outcome = self.api.post(call).await;
            let mut entries = self.entries.lock().expect("relay lock");
            let Some(entry) = entries.get_mut(&key_of(origin, account)) else { return };
            match outcome {
                Ok(_) => {
                    entry.envelope_attempts = 0;
                    entry.failures = 0;
                    for _ in 0..batch.len() {
                        entry.pending_envelopes.pop_front();
                    }
                }
                Err(RemoteApiError::Unreachable(why)) => {
                    entry.failures = entry.failures.saturating_add(1);
                    eprintln!("[relay] {origin} 에 기록 키 봉투를 보내지 못했습니다: {why}");
                    return;
                }
                Err(e) => {
                    entry.envelope_attempts += 1;
                    if entry.envelope_attempts >= MAX_DELIVERY_ATTEMPTS {
                        eprintln!(
                            "[relay] {origin} 가 기록 키 봉투 {}건을 계속 거부해 전달을 포기합니다 — 해당 브라우저는 이 세대를 읽지 못합니다 ({e})",
                            batch.len()
                        );
                        entry.envelope_attempts = 0;
                        for _ in 0..batch.len() {
                            entry.pending_envelopes.pop_front();
                        }
                    } else {
                        eprintln!("[relay] {origin} 가 기록 키 봉투를 거부했습니다 ({e})");
                    }
                    return;
                }
            }
        }
    }

    /// Once per loop: re-wraps the live generation of every keyed conversation of the account for each
    /// of its browsers — a restart, a rotation while the app was closed and a refused upload are all
    /// fixed the same way, and the server keys a row on `(conversation, generation, browser)`. The
    /// live generation only: a browser's history scope was granted when it was approved.
    fn seed_key_envelopes(&self, connection: &store::Enrolled) {
        let (origin, account) = (connection.origin.as_str(), connection.account_user_id.as_str());
        {
            let mut entries = self.entries.lock().expect("relay lock");
            let Some(entry) = entries.get_mut(&key_of(origin, account)) else { return };
            if entry.envelopes_seeded {
                return;
            }
            entry.envelopes_seeded = true;
        }
        let Ok(agreement) = AppAgreementKey::load_or_create(self.ctx.secrets()) else {
            eprintln!("[relay] {origin} 의 기록 합의 키를 열지 못해 기록 키를 발행하지 못합니다");
            return;
        };
        let planned = {
            let Ok(storage) = self.ctx.storage() else { return };
            let now = crate::tracker::records::now_iso(self.ctx.now_ms());
            let mut planned = Vec::new();
            for browser in approvals::live_of(origin, account) {
                match approvals::plan_for_browser(
                    &storage,
                    &self.identity,
                    &agreement,
                    Owner { origin, account },
                    &browser.browser_key_id,
                    RecordScope::CurrentGeneration,
                    &now,
                ) {
                    Ok(envelopes) => planned.extend(envelopes),
                    Err(e) => eprintln!("[relay] {origin} 의 브라우저에 줄 기록 키를 준비하지 못했습니다: {e}"),
                }
            }
            planned
        };
        self.queue_key_envelopes(origin, account, planned);
    }

    /// Signs and posts `body` to `path` as `(origin, account)`'s device — for the calls other modules
    /// make through the relay's credential (the attachment presign, `tracker::remote_attachments`).
    pub async fn device_post(&self, origin: &str, account: &str, path: String, body: Vec<u8>) -> Result<serde_json::Value, RemoteApiError> {
        let connection = store::connection_of(origin, account).ok_or(RemoteApiError::Revoked)?;
        let call = self
            .call(&connection, "POST", path, body)
            .ok_or_else(|| RemoteApiError::Unreachable("signing failed".into()))?;
        self.api.post(call).await
    }
}

/// Whether a generation retired at `retired_at` (`None`: live) for `retired_by` still opens a relayed
/// command at `now_ms`: only an ordinary rotation has the grace; one a revocation made is closed at
/// once, because the old generation is the one the revoked browser holds. An unreadable timestamp is
/// closed.
fn open_generation(retired_at: Option<&str>, retired_by: Option<record_store::RetireReason>, now_ms: u64) -> bool {
    let Some(retired_at) = retired_at else { return true };
    if retired_by != Some(record_store::RetireReason::Ordinary) {
        return false;
    }
    chrono::DateTime::parse_from_rfc3339(retired_at)
        .ok()
        .and_then(|at| u64::try_from(at.timestamp_millis()).ok())
        .is_some_and(|at| now_ms < at.saturating_add(RETIRED_GRACE.as_millis() as u64))
}

fn jitter(base: Duration) -> Duration {
    let ms = base.as_millis() as u64;
    Duration::from_millis(ms + random_below(ms / 5 + 1))
}

fn between(low: Duration, high: Duration) -> Duration {
    let (low, high) = (low.as_millis() as u64, high.as_millis() as u64);
    Duration::from_millis(low + random_below(high.saturating_sub(low) + 1))
}

fn random_below(n: u64) -> u64 {
    if n == 0 {
        return 0;
    }
    let mut raw = [0u8; 8];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut raw);
    u64::from_le_bytes(raw) % n
}

// ---------------------------------------------------------------------------
// The process's loop
// ---------------------------------------------------------------------------

fn running() -> &'static OnceLock<Arc<RelayLoop>> {
    static LOOP: OnceLock<Arc<RelayLoop>> = OnceLock::new();
    &LOOP
}

/// The process's relay, once started.
pub fn relay() -> Option<Arc<RelayLoop>> {
    running().get().cloned()
}

/// Queues key envelopes on the running relay (`pairing::approvals::set_sink`).
struct Sink;

impl EnvelopeSink for Sink {
    fn put_envelopes(&self, origin: &str, account: &str, envelopes: Vec<KeyEnvelope>) {
        if let Some(relay) = relay() {
            relay.queue_key_envelopes(origin, account, envelopes);
        }
    }
}

static SINK: Sink = Sink;

/// Starts the relay: one loop per connected account with 원격 접근 on. What `lib.rs` calls once the
/// command core, the connections and the device identity exist.
pub fn start(ctx: Arc<dyn RuntimeContext>, core: Arc<CommandCore>, identity: Arc<DeviceIdentity>, gate: Gate) {
    let relay = RelayLoop::new(Arc::clone(&ctx), Arc::new(HttpRemoteApi), core, identity, gate, RelayConfig::default());
    if running().set(Arc::clone(&relay)).is_err() {
        return;
    }
    approvals::set_sink(&SINK);
    for connection in store::connections() {
        if remote_access::enabled(ctx.as_ref(), &connection.origin, &connection.account_user_id) {
            relay.start_for(connection);
        }
    }
}

/// Starts `(origin, account)`'s loop if 원격 접근 is on and it is connected.
pub fn resume(ctx: &dyn RuntimeContext, origin: &str, account: &str) {
    let (Some(relay), Some(connection)) = (relay(), store::connection_of(origin, account)) else { return };
    if remote_access::enabled(ctx, origin, account) {
        relay.start_for(connection);
    }
}

/// Ends `(origin, account)`'s loop — or every loop of `origin`.
pub fn halt(origin: &str, account: Option<&str>) {
    if let Some(relay) = relay() {
        relay.stop(origin, account);
    }
}

#[cfg(test)]
mod tests;
