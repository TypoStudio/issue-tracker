//! The browsers `<scheme>://pair` approved, for the rest of their life (v1 `auth/browser_approval.rs`
//! and the `approved_browsers` half of `auth/enrollment.rs`): recording one, the record agreement key
//! it offers, the key envelopes it is handed, and taking it back.
//!
//! An approval is one browser key on one server, acting as one account — the account whose
//! connection (`tracker::server`) the pairing made or joined. Its rows are schema step 1003's
//! `tracker_browser_approvals`; an in-memory mirror of the live ones answers the transport on every
//! request ([`STORED`], the base's `StoredBrowsers`), so a revocation is refused on the next request.
//!
//! ## Revocation, and the order that is the security property
//!
//! Write `revoked_at`, drop the mirror's entry, close the browser's sessions (the caller holds the
//! transport), then move every keyed conversation of its account to a new record key generation and
//! wrap that generation for the browsers that remain. The write comes first so a crash anywhere after
//! it still leaves the browser refused. Nothing is re-wrapped and nothing is recalled from the server:
//! what the browser already downloaded is its (design §7.2).
//!
//! ## What this module will not do
//!
//! It never wraps a record key for an agreement key that arrived unverified. The browser's agreement
//! key is offered with the browser's own signature over it, made with the identity key the person
//! approved under a compared code, and that signature is stored beside it and re-checked on every
//! publication. A browser with no verified agreement key gets no envelopes.
//!
//! And it never hands one account's keys to another's browser (IST-75): keys are per account
//! (`records::store::Owner`), and a publication for an account wraps for that account's browsers only.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use p256::ecdsa::VerifyingKey;
use p256::PublicKey;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::crypto::device_identity::DeviceIdentity;
use crate::crypto::keys::{jwk_to_public, public_to_jwk, unb64, PublicJwk};
use crate::runtime::context::RuntimeContext;
use crate::storage::Storage;
use crate::tracker::records::crypto::{self as records, AppAgreementKey, KeyEnvelope, RecordError, RecordKey};
use crate::tracker::records::store::{self as record_store, Owner};
use crate::transport::{ApprovedBrowser, StoredBrowsers};

const TABLE: &str = "tracker_browser_approvals";

/// How far back a newly approved browser may read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordScope {
    /// The live generation of every keyed conversation, and nothing older. The default, and what a
    /// window nobody could answer produces.
    #[default]
    CurrentGeneration,
    /// Every generation the app still holds. Only from an explicit 예 in the native window.
    AllGenerations,
}

/// The sealed part of a row.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    /// The account the approval acts as, sealed as well as in its column (and the column in the
    /// associated data): a local edit of the column re-homes nothing, it makes a row that does not open.
    account_user_id: String,
    identity_public_jwk: PublicJwk,
    pairing_id: String,
    device_id: String,
    #[serde(default)]
    agreement_public_jwk: Option<PublicJwk>,
    #[serde(default)]
    agreement_signature: Option<String>,
    #[serde(default)]
    scope: RecordScope,
}

/// One approval to record: what pairing produced.
#[derive(Debug, Clone)]
pub struct NewApproval {
    pub origin: String,
    pub browser_key_id: String,
    pub account_user_id: String,
    pub device_id: String,
    pub pairing_id: String,
    pub identity_public_jwk: PublicJwk,
    pub scope: RecordScope,
}

/// One row, as a page's browser list shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserApproval {
    pub browser_key_id: String,
    pub account_user_id: String,
    pub approved_at: String,
    /// Set means revoked. The row is kept: "이 키는 끝났다" is a different fact from "이런 키는
    /// 없었다".
    pub revoked_at: Option<String>,
    /// Whether this browser offered a record agreement key this app verified.
    pub can_read_records: bool,
}

#[derive(Debug)]
pub enum ApprovalError {
    Storage(String),
    Record(RecordError),
    /// No live `(server, browser key)` row.
    UnknownBrowser,
    /// The stored identity key will not parse, so nothing can be verified against it.
    MalformedStoredKey,
    /// An app window's approval already answers for this browser key id on that server.
    KeyInUse,
}

impl std::fmt::Display for ApprovalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApprovalError::Storage(e) => write!(f, "{e}"),
            ApprovalError::Record(e) => write!(f, "{e}"),
            ApprovalError::UnknownBrowser => write!(f, "승인 목록에 없는 브라우저입니다"),
            ApprovalError::MalformedStoredKey => write!(f, "저장된 브라우저 공개 키를 읽을 수 없습니다"),
            ApprovalError::KeyInUse => write!(f, "이 브라우저 키는 앱 창이 이미 쓰고 있습니다"),
        }
    }
}

impl std::error::Error for ApprovalError {}

impl From<RecordError> for ApprovalError {
    fn from(e: RecordError) -> Self {
        ApprovalError::Record(e)
    }
}

impl From<record_store::RecordStoreError> for ApprovalError {
    fn from(e: record_store::RecordStoreError) -> Self {
        ApprovalError::Storage(e.to_string())
    }
}

impl From<rusqlite::Error> for ApprovalError {
    fn from(e: rusqlite::Error) -> Self {
        ApprovalError::Storage(e.to_string())
    }
}

impl From<crate::storage::StorageError> for ApprovalError {
    fn from(e: crate::storage::StorageError) -> Self {
        ApprovalError::Storage(e.to_string())
    }
}

impl From<crate::runtime::context::RuntimeError> for ApprovalError {
    fn from(e: crate::runtime::context::RuntimeError) -> Self {
        ApprovalError::Storage(e.to_string())
    }
}

// ---------------------------------------------------------------------------
// The mirror the transport reads
// ---------------------------------------------------------------------------

fn mirror() -> &'static Mutex<HashMap<(String, String), ApprovedBrowser>> {
    static MIRROR: OnceLock<Mutex<HashMap<(String, String), ApprovedBrowser>>> = OnceLock::new();
    MIRROR.get_or_init(Default::default)
}

/// The live approvals, as the transport takes them (`transport::ApprovedBrowsers::with_stored`).
pub struct Stored;

pub static STORED: Stored = Stored;

/// An approval answers only while its account is connected (`tracker::server::store`), and acts
/// through that connection's device — the one the account's latest registration was given, which a
/// later pairing of the same account replaces.
fn current(entry: &ApprovedBrowser) -> Option<ApprovedBrowser> {
    let connection = crate::tracker::server::store::connection_of(&entry.deployment_id, &entry.principal)?;
    Some(ApprovedBrowser { device_id: connection.device_id, ..entry.clone() })
}

impl StoredBrowsers for Stored {
    fn find(&self, deployment_id: &str, browser_key_id: &str) -> Option<ApprovedBrowser> {
        let entry = mirror().lock().ok()?.get(&(deployment_id.to_string(), browser_key_id.to_string())).cloned()?;
        current(&entry)
    }

    fn knows_deployment(&self, deployment_id: &str) -> bool {
        mirror()
            .lock()
            .is_ok_and(|map| map.values().any(|entry| entry.deployment_id == deployment_id && current(entry).is_some()))
    }

    fn deployments(&self) -> Vec<String> {
        mirror()
            .lock()
            .map(|map| map.values().filter(|entry| current(entry).is_some()).map(|entry| entry.deployment_id.clone()).collect())
            .unwrap_or_default()
    }
}

/// The live approvals of `(origin, account)`: the browsers a relayed command of that account's device
/// may come from.
pub fn live_of(origin: &str, account: &str) -> Vec<ApprovedBrowser> {
    mirror()
        .lock()
        .map(|map| {
            map.values()
                .filter(|b| b.deployment_id == origin && b.principal == account)
                .filter_map(current)
                .collect()
        })
        .unwrap_or_default()
}

/// The live approval a pairing made, for `/v1/feature/pairings/complete`: keyed by the pairing as
/// well as the key, because the question the browser asks is "did *my* registration reach this app?".
pub fn find_by_pairing(origin: &str, pairing_id: &str, browser_key_id: &str) -> Option<ApprovedBrowser> {
    let entry = mirror().lock().ok()?.get(&(origin.to_string(), browser_key_id.to_string())).cloned()?;
    (entry.pairing_id == pairing_id).then_some(entry).as_ref().and_then(current)
}

fn to_entry(origin: &str, browser_key_id: &str, record: &Record) -> Option<ApprovedBrowser> {
    let public = jwk_to_public(&record.identity_public_jwk).ok()?;
    Some(ApprovedBrowser {
        deployment_id: origin.to_string(),
        browser_key_id: browser_key_id.to_string(),
        identity_public: VerifyingKey::from(public),
        pairing_id: record.pairing_id.clone(),
        device_id: record.device_id.clone(),
        principal: record.account_user_id.clone(),
    })
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/// Sealed with the row's account in the associated data beside its key.
fn seal(storage: &Storage, origin: &str, browser_key_id: &str, record: &Record) -> Result<Vec<u8>, ApprovalError> {
    let body = serde_json::to_vec(record).map_err(|e| ApprovalError::Storage(e.to_string()))?;
    Ok(storage.encrypt_blob(TABLE, "record_blob", &[origin, browser_key_id, &record.account_user_id], &body)?)
}

fn open(storage: &Storage, origin: &str, browser_key_id: &str, account: &str, blob: &[u8]) -> Result<Record, ApprovalError> {
    let bytes = storage.decrypt_blob(TABLE, "record_blob", &[origin, browser_key_id, account], blob)?;
    let record: Record = serde_json::from_slice(&bytes).map_err(|_| ApprovalError::MalformedStoredKey)?;
    if record.account_user_id != account {
        return Err(ApprovalError::MalformedStoredKey);
    }
    Ok(record)
}

struct Row {
    browser_key_id: String,
    account_user_id: String,
    approved_at: String,
    revoked_at: Option<String>,
    record: Record,
}

/// Every row of one server (or of every server), revoked ones included. A row that cannot be opened
/// is skipped: it approves nothing.
fn rows(storage: &Storage, origin: Option<&str>) -> Result<Vec<(String, Row)>, ApprovalError> {
    let conn = storage.conn();
    let mut stmt = conn.prepare(
        "SELECT origin, browser_key_id, account_user_id, record_blob, approved_at, revoked_at
           FROM tracker_browser_approvals
          WHERE ?1 IS NULL OR origin = ?1
          ORDER BY origin, approved_at, browser_key_id",
    )?;
    let raw = stmt
        .query_map(rusqlite::params![origin], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Vec<u8>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (origin, browser_key_id, account_user_id, blob, approved_at, revoked_at) in raw {
        let Ok(record) = open(storage, &origin, &browser_key_id, &account_user_id, &blob) else {
            eprintln!("[relay] 브라우저 승인 기록을 열 수 없어 건너뜁니다");
            continue;
        };
        out.push((origin, Row { browser_key_id, account_user_id, approved_at, revoked_at, record }));
    }
    Ok(out)
}

/// Reads every live approval into the mirror. What startup calls.
pub fn load_all(ctx: &dyn RuntimeContext) -> Result<usize, ApprovalError> {
    let storage = ctx.storage()?;
    let all = rows(&storage, None)?;
    let known: Vec<(String, String)> = all.iter().map(|(origin, row)| (origin.clone(), row.browser_key_id.clone())).collect();
    let live: Vec<ApprovedBrowser> = all
        .into_iter()
        .filter(|(_, row)| row.revoked_at.is_none())
        .filter_map(|(origin, row)| to_entry(&origin, &row.browser_key_id, &row.record))
        .collect();
    let count = live.len();
    if let Ok(mut map) = mirror().lock() {
        // The store's rows replace what the mirror held of them; nothing else is in a fresh process.
        for key in &known {
            map.remove(key);
        }
        for entry in live {
            map.insert((entry.deployment_id.clone(), entry.browser_key_id.clone()), entry);
        }
    }
    Ok(count)
}

/// Records an approval, replacing any earlier row of the same `(server, browser key)` — a browser
/// that pairs again starts over: its earlier agreement key is dropped with the row, and it offers one
/// again over its new session.
///
/// A live earlier row of **another account** is revoked first, with everything a revocation does
/// (its account's conversations rotate): re-homing the key in place would leave the old account's
/// current keys with a browser that no longer acts as it.
///
/// `windows` is the transport's approval table, when there is one: a key id an app window answers for
/// is refused ([`ApprovalError::KeyInUse`]), and the row is written under that table's lock, so a
/// window cannot claim the key id between the check and the write.
pub fn approve(ctx: &dyn RuntimeContext, windows: Option<&crate::transport::ApprovedBrowsers>, new: &NewApproval) -> Result<(), ApprovalError> {
    if windows.is_some_and(|w| w.window_holds(&new.origin, &new.browser_key_id)) {
        return Err(ApprovalError::KeyInUse);
    }
    let previous: Option<(String, Option<String>)> = ctx
        .storage()?
        .conn()
        .query_row(
            "SELECT account_user_id, revoked_at FROM tracker_browser_approvals WHERE origin = ?1 AND browser_key_id = ?2",
            rusqlite::params![new.origin, new.browser_key_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((account, None)) = previous {
        if account != new.account_user_id {
            revoke(ctx, sink(), &new.origin, &new.browser_key_id)?;
        }
    }
    let record = Record {
        account_user_id: new.account_user_id.clone(),
        identity_public_jwk: new.identity_public_jwk.clone(),
        pairing_id: new.pairing_id.clone(),
        device_id: new.device_id.clone(),
        agreement_public_jwk: None,
        agreement_signature: None,
        scope: new.scope,
    };
    let entry = to_entry(&new.origin, &new.browser_key_id, &record).ok_or(ApprovalError::MalformedStoredKey)?;
    let store = || -> Result<(), ApprovalError> {
        {
            let storage = ctx.storage()?;
            let blob = seal(&storage, &new.origin, &new.browser_key_id, &record)?;
            storage.conn().execute(
                "INSERT INTO tracker_browser_approvals (origin, browser_key_id, account_user_id, record_blob, approved_at, revoked_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL)
                 ON CONFLICT (origin, browser_key_id) DO UPDATE SET
                     account_user_id = excluded.account_user_id, record_blob = excluded.record_blob,
                     approved_at = excluded.approved_at, revoked_at = NULL",
                rusqlite::params![new.origin, new.browser_key_id, new.account_user_id, blob, crate::tracker::records::now_iso(ctx.now_ms())],
            )?;
        }
        if let Ok(mut map) = mirror().lock() {
            map.insert((new.origin.clone(), new.browser_key_id.clone()), entry);
        }
        Ok(())
    };
    match windows {
        Some(windows) => windows.unless_window_holds(&new.origin, &new.browser_key_id, store).ok_or(ApprovalError::KeyInUse)?,
        None => store(),
    }
}

/// Every approval this server has had, revoked ones included, oldest first — or only one account's.
pub fn list(ctx: &dyn RuntimeContext, origin: &str, account: Option<&str>) -> Result<Vec<BrowserApproval>, ApprovalError> {
    let storage = ctx.storage()?;
    Ok(rows(&storage, Some(origin))?
        .into_iter()
        .map(|(_, row)| row)
        .filter(|row| account.is_none_or(|a| row.account_user_id == a))
        .map(|row| BrowserApproval {
            can_read_records: row.record.agreement_public_jwk.is_some() && row.record.agreement_signature.is_some(),
            browser_key_id: row.browser_key_id,
            account_user_id: row.account_user_id,
            approved_at: row.approved_at,
            revoked_at: row.revoked_at,
        })
        .collect())
}

/// The record scope a live approval was given.
pub fn scope_of(ctx: &dyn RuntimeContext, origin: &str, browser_key_id: &str) -> Option<RecordScope> {
    let storage = ctx.storage().ok()?;
    rows(&storage, Some(origin))
        .ok()?
        .into_iter()
        .find(|(_, row)| row.browser_key_id == browser_key_id && row.revoked_at.is_none())
        .map(|(_, row)| row.record.scope)
}

// ---------------------------------------------------------------------------
// The browser's record agreement key
// ---------------------------------------------------------------------------

/// What a browser offers so the app can wrap record keys for it (`tracker.browser.register-agreement`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementKeyClaim {
    pub browser_key_id: String,
    pub agreement_public_key: PublicJwk,
    /// base64url of the 64-byte `r ‖ s` the browser's identity key made over
    /// `records::agreement_claim_payload`.
    pub signature: String,
}

/// Records a browser's record agreement key, after checking the browser signed for it with the
/// identity key this app approved. A claim that does not verify is not stored. Replacing an earlier
/// key is allowed (it carries its own signature from the same identity); it costs the browser the
/// envelopes wrapped to the old key.
pub fn register_agreement_key(ctx: &dyn RuntimeContext, origin: &str, claim: &AgreementKeyClaim) -> Result<(), ApprovalError> {
    let storage = ctx.storage()?;
    let (_, mut row) = rows(&storage, Some(origin))?
        .into_iter()
        .find(|(_, row)| row.browser_key_id == claim.browser_key_id && row.revoked_at.is_none())
        .ok_or(ApprovalError::UnknownBrowser)?;
    let identity = jwk_to_public(&row.record.identity_public_jwk).map_err(|_| ApprovalError::MalformedStoredKey)?;
    let public = jwk_to_public(&claim.agreement_public_key).map_err(|_| ApprovalError::Record(RecordError::AgreementClaim))?;
    let signature = unb64(&claim.signature).map_err(|_| ApprovalError::Record(RecordError::AgreementClaim))?;
    records::verify_agreement_claim(&VerifyingKey::from(identity), origin, &claim.browser_key_id, &public, &signature)?;

    row.record.agreement_public_jwk = Some(claim.agreement_public_key.clone());
    row.record.agreement_signature = Some(claim.signature.clone());
    let blob = seal(&storage, origin, &claim.browser_key_id, &row.record)?;
    let changed = storage.conn().execute(
        "UPDATE tracker_browser_approvals SET record_blob = ?3
          WHERE origin = ?1 AND browser_key_id = ?2 AND revoked_at IS NULL",
        rusqlite::params![origin, claim.browser_key_id, blob],
    )?;
    if changed == 0 {
        return Err(ApprovalError::UnknownBrowser);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Key envelopes
// ---------------------------------------------------------------------------

/// One recipient: a live approval of the account with a verified agreement key.
struct Recipient {
    browser_key_id: String,
    agreement_public: PublicKey,
}

/// The browsers of `owner` a record key may be wrapped for, every stored claim re-checked: a signature
/// verified only on the way in is one a direct edit of the database could get past.
fn recipients(storage: &Storage, owner: Owner<'_>) -> Result<Vec<Recipient>, ApprovalError> {
    let mut out = Vec::new();
    for (_, row) in rows(storage, Some(owner.origin))? {
        if row.revoked_at.is_some() || row.account_user_id != owner.account {
            continue;
        }
        let (Some(agreement_jwk), Some(signature)) = (&row.record.agreement_public_jwk, &row.record.agreement_signature) else {
            continue;
        };
        let (Ok(identity), Ok(agreement_public), Ok(raw)) =
            (jwk_to_public(&row.record.identity_public_jwk), jwk_to_public(agreement_jwk), unb64(signature))
        else {
            continue;
        };
        // One damaged row must not stop the account's other browsers from being handed their keys.
        if records::verify_agreement_claim(&VerifyingKey::from(identity), owner.origin, &row.browser_key_id, &agreement_public, &raw)
            .is_err()
        {
            continue;
        }
        out.push(Recipient { browser_key_id: row.browser_key_id, agreement_public });
    }
    Ok(out)
}

fn wrap_for(
    identity: &DeviceIdentity,
    agreement: &AppAgreementKey,
    origin: &str,
    conversation_id: &str,
    recipient: &Recipient,
    key_generation: u32,
    key: &RecordKey,
) -> Result<KeyEnvelope, ApprovalError> {
    Ok(records::wrap_record_key(
        agreement,
        identity.signing_key(),
        origin,
        conversation_id,
        key_generation,
        &recipient.browser_key_id,
        &recipient.agreement_public,
        key,
    )?)
}

/// Wraps the generations `scope` names of every keyed conversation of the browser's account for one
/// browser — "신규 브라우저에 과거 기록을 열어 줄 때는 앱이 별도로 승인한 범위의 키만 전달한다".
///
/// The control envelope `-` is keyed here first: it is what a relayed `capabilities.get` travels
/// under, the first thing a browser sends over the relay, and nothing else would ever key it.
pub fn plan_for_browser(
    storage: &Storage,
    identity: &DeviceIdentity,
    agreement: &AppAgreementKey,
    owner: Owner<'_>,
    browser_key_id: &str,
    scope: RecordScope,
    now_iso: &str,
) -> Result<Vec<KeyEnvelope>, ApprovalError> {
    let Some(recipient) = recipients(storage, owner)?.into_iter().find(|r| r.browser_key_id == browser_key_id) else {
        // No verified agreement key yet: nothing can be wrapped.
        return Ok(Vec::new());
    };
    record_store::current_key(storage, owner, crate::runtime::protocol::CONTROL_CONVERSATION_ID, now_iso)?;
    let mut envelopes = Vec::new();
    for conversation in record_store::keyed_conversations(storage, owner)? {
        let generations = match scope {
            RecordScope::AllGenerations => record_store::all_generations(storage, owner, &conversation)?,
            RecordScope::CurrentGeneration => record_store::live_key(storage, owner, &conversation)?.into_iter().collect(),
        };
        for generation in generations {
            envelopes.push(wrap_for(identity, agreement, owner.origin, &conversation, &recipient, generation.key_generation, &generation.key)?);
        }
    }
    Ok(envelopes)
}

/// Wraps one conversation's generation for every browser of the account that may read it — after a
/// rotation (the revoked browser is not a recipient any more), or when a conversation is first keyed.
pub fn plan_for_generation(
    storage: &Storage,
    identity: &DeviceIdentity,
    agreement: &AppAgreementKey,
    owner: Owner<'_>,
    conversation_id: &str,
    key_generation: u32,
    key: &RecordKey,
) -> Result<Vec<KeyEnvelope>, ApprovalError> {
    recipients(storage, owner)?
        .iter()
        .map(|recipient| wrap_for(identity, agreement, owner.origin, conversation_id, recipient, key_generation, key))
        .collect()
}

/// Where a publication goes: the relayed path's queue for the account's device (`tracker::relay`).
/// A trait so revocation can be tested without a server, and so it can never do more with the device
/// credential than queue envelopes.
pub trait EnvelopeSink: Send + Sync {
    fn put_envelopes(&self, origin: &str, account: &str, envelopes: Vec<KeyEnvelope>);
}

/// What a server with no relay running gets: nothing is queued. The relay's own start re-publishes
/// from the stored keys (`tracker::relay`), so nothing is lost.
pub struct NoSink;

impl EnvelopeSink for NoSink {
    fn put_envelopes(&self, _origin: &str, _account: &str, _envelopes: Vec<KeyEnvelope>) {}
}

/// Where this process's publications go: the relayed path's queue once it runs (`tracker::relay`),
/// nothing before.
static SINK: OnceLock<&'static dyn EnvelopeSink> = OnceLock::new();

/// Installs the publication queue. Once.
pub fn set_sink(sink: &'static dyn EnvelopeSink) {
    let _ = SINK.set(sink);
}

pub fn sink() -> &'static dyn EnvelopeSink {
    SINK.get().copied().unwrap_or(&NoSink)
}

/// Queues the envelopes a browser's approval entitles it to (its scope of its account's keys), now
/// that it offered a verified agreement key. Best effort: a later start of the relay re-publishes.
pub fn grant(ctx: &dyn RuntimeContext, origin: &str, browser_key_id: &str) {
    let Some(entry) = mirror().lock().ok().and_then(|map| map.get(&(origin.to_string(), browser_key_id.to_string())).cloned()) else {
        return;
    };
    let scope = scope_of(ctx, origin, browser_key_id).unwrap_or_default();
    let planned = (|| -> Result<Vec<KeyEnvelope>, ApprovalError> {
        let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| ApprovalError::Storage(e.to_string()))?;
        let agreement = AppAgreementKey::load_or_create(ctx.secrets())?;
        let storage = ctx.storage()?;
        let owner = Owner { origin, account: &entry.principal };
        plan_for_browser(&storage, &identity, &agreement, owner, browser_key_id, scope, &crate::tracker::records::now_iso(ctx.now_ms()))
    })();
    match planned {
        Ok(envelopes) if !envelopes.is_empty() => sink().put_envelopes(origin, &entry.principal, envelopes),
        Ok(_) => {}
        Err(e) => eprintln!("[relay] {origin} 의 브라우저에 줄 기록 키를 준비하지 못했습니다: {e}"),
    }
}

// ---------------------------------------------------------------------------
// Revocation
// ---------------------------------------------------------------------------

/// What one revocation did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revoked {
    pub browser_key_id: String,
    pub revoked_at: String,
    /// The conversations whose record key generation moved on.
    pub rotated_conversations: Vec<String>,
    /// How many envelopes were queued for the browsers that remain.
    pub envelopes_published: usize,
}

/// Revokes one browser key (see the module note for the order). Revoking a revoked key is not an
/// error and does nothing; an unknown key is [`ApprovalError::UnknownBrowser`]. The caller closes the
/// browser's sessions (`SessionRegistry::revoke_browser`) — the transport already refuses them, since
/// the mirror no longer has the key.
pub fn revoke(ctx: &dyn RuntimeContext, sink: &dyn EnvelopeSink, origin: &str, browser_key_id: &str) -> Result<Revoked, ApprovalError> {
    let revoked_at = crate::tracker::records::now_iso(ctx.now_ms());
    let account = {
        let storage = ctx.storage()?;
        let account: Option<(String, Option<String>)> = storage
            .conn()
            .query_row(
                "SELECT account_user_id, revoked_at FROM tracker_browser_approvals WHERE origin = ?1 AND browser_key_id = ?2",
                rusqlite::params![origin, browser_key_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (account, already) = account.ok_or(ApprovalError::UnknownBrowser)?;
        if let Some(revoked_at) = already {
            forget(origin, browser_key_id);
            return Ok(Revoked { browser_key_id: browser_key_id.to_string(), revoked_at, rotated_conversations: Vec::new(), envelopes_published: 0 });
        }
        // 1. The write, first.
        storage.conn().execute(
            "UPDATE tracker_browser_approvals SET revoked_at = ?3 WHERE origin = ?1 AND browser_key_id = ?2 AND revoked_at IS NULL",
            rusqlite::params![origin, browser_key_id, revoked_at],
        )?;
        account
    };
    // 2. The mirror, so the next request of its sessions is refused.
    forget(origin, browser_key_id);
    // 3. Rotate every keyed conversation of the account, and publish to whoever is left.
    let (rotated_conversations, envelopes_published) = rotate_account(ctx, sink, Owner { origin, account: &account }, &revoked_at)?;
    Ok(Revoked { browser_key_id: browser_key_id.to_string(), revoked_at, rotated_conversations, envelopes_published })
}

/// Revokes every live approval of one account on one server — or of every account, `None` — when the
/// connection they hang off ended (the server revoked the device, the person disconnected, or the
/// server was removed). Answers the revoked key ids, whose sessions the caller closes.
///
/// Ending a connection is a revocation of everything that acted through it, so it does what a single
/// revocation does to keys: every keyed conversation of the account moves to a new generation (with
/// no browser left to wrap it for), so a browser that held the old keys reads and sends nothing new if
/// the account connects again. And 원격 접근 is turned off: a later connection asks the person again.
pub fn revoke_account(ctx: &dyn RuntimeContext, origin: &str, account: Option<&str>) -> Vec<String> {
    let revoked_at = crate::tracker::records::now_iso(ctx.now_ms());
    let keys: Vec<String> = mirror()
        .lock()
        .map(|map| {
            map.values()
                .filter(|b| b.deployment_id == origin && account.is_none_or(|a| b.principal == a))
                .map(|b| b.browser_key_id.clone())
                .collect()
        })
        .unwrap_or_default();
    for key in &keys {
        forget(origin, key);
    }
    let accounts: Vec<String> = match ctx.storage() {
        Ok(storage) => {
            let conn = storage.conn();
            if let Err(e) = conn.execute(
                "UPDATE tracker_browser_approvals SET revoked_at = ?3
                  WHERE origin = ?1 AND (?2 IS NULL OR account_user_id = ?2) AND revoked_at IS NULL",
                rusqlite::params![origin, account, revoked_at],
            ) {
                eprintln!("[relay] 브라우저 승인 회수를 기록하지 못했습니다: {e}");
            }
            if let Err(e) = conn.execute(
                "DELETE FROM tracker_remote_access WHERE origin = ?1 AND (?2 IS NULL OR account_user_id = ?2)",
                rusqlite::params![origin, account],
            ) {
                eprintln!("[relay] 원격 접근 설정을 지우지 못했습니다: {e}");
            }
            let accounts: Result<Vec<String>, rusqlite::Error> = conn
                .prepare(
                    "SELECT DISTINCT account_user_id FROM tracker_record_keys
                      WHERE origin = ?1 AND (?2 IS NULL OR account_user_id = ?2)",
                )
                .and_then(|mut stmt| {
                    stmt.query_map(rusqlite::params![origin, account], |r| r.get::<_, String>(0))?.collect()
                });
            accounts.unwrap_or_else(|e| {
                eprintln!("[relay] 회수할 기록 키를 읽지 못했습니다: {e}");
                Vec::new()
            })
        }
        Err(e) => {
            eprintln!("[relay] 브라우저 승인 회수를 기록하지 못했습니다: {e}");
            Vec::new()
        }
    };
    for owner_account in &accounts {
        // Nothing to publish to: the account's browsers were all just revoked.
        if let Err(e) = rotate_account(ctx, &NoSink, Owner { origin, account: owner_account }, &revoked_at) {
            eprintln!("[relay] 연결이 끝난 계정의 기록 키를 교체하지 못했습니다: {e}");
        }
    }
    keys
}

fn forget(origin: &str, browser_key_id: &str) {
    if let Ok(mut map) = mirror().lock() {
        map.remove(&(origin.to_string(), browser_key_id.to_string()));
    }
}

/// Moves every keyed conversation of `owner` to a new generation and queues the new generation's
/// envelopes for the account's remaining browsers. Answers the rotated conversations and the envelope
/// count.
fn rotate_account(ctx: &dyn RuntimeContext, sink: &dyn EnvelopeSink, owner: Owner<'_>, now_iso: &str) -> Result<(Vec<String>, usize), ApprovalError> {
    let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| ApprovalError::Storage(e.to_string()))?;
    let agreement = AppAgreementKey::load_or_create(ctx.secrets())?;
    let mut rotated = Vec::new();
    let mut envelopes = Vec::new();
    {
        let storage = ctx.storage()?;
        for conversation in record_store::keyed_conversations(&storage, owner)? {
            // Every rotation here takes a browser's (or the whole account's) access away: no grace.
            let next = record_store::rotate(&storage, owner, &conversation, now_iso, record_store::RetireReason::Revocation)?;
            envelopes.extend(plan_for_generation(&storage, &identity, &agreement, owner, &conversation, next.key_generation, &next.key)?);
            rotated.push(conversation);
        }
    }
    let count = envelopes.len();
    if count > 0 {
        sink.put_envelopes(owner.origin, owner.account, envelopes);
    }
    Ok((rotated, count))
}

/// The app's record agreement public key, as a browser asks which key its envelopes are wrapped by.
pub fn app_agreement_public(agreement: &AppAgreementKey) -> PublicJwk {
    public_to_jwk(&agreement.public())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::keys::b64;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;
    use p256::ecdsa::SigningKey;
    use p256::SecretKey;
    use rand_core::OsRng;

    struct Collect(Mutex<Vec<(String, String, Vec<KeyEnvelope>)>>);

    impl EnvelopeSink for Collect {
        fn put_envelopes(&self, origin: &str, account: &str, envelopes: Vec<KeyEnvelope>) {
            self.0.lock().unwrap().push((origin.into(), account.into(), envelopes));
        }
    }

    struct Browser {
        key_id: String,
        identity: SigningKey,
        agreement: SecretKey,
    }

    fn browser(n: u8) -> Browser {
        Browser { key_id: format!("brw_approvalstest{n:06}"), identity: SigningKey::random(&mut OsRng), agreement: SecretKey::random(&mut OsRng) }
    }

    fn approve_as(ctx: &dyn RuntimeContext, origin: &str, account: &str, b: &Browser) {
        // An approval acts through its account's connection.
        crate::tracker::server::store::record(
            ctx,
            &crate::tracker::server::store::Enrolled {
                origin: origin.into(),
                account_user_id: account.into(),
                device_id: format!("dev_{account}"),
                org_id: "org_1".into(),
            },
        )
        .unwrap();
        approve(
            ctx,
            None,
            &NewApproval {
                origin: origin.into(),
                browser_key_id: b.key_id.clone(),
                account_user_id: account.into(),
                device_id: format!("dev_{account}"),
                pairing_id: "pair_approvals".into(),
                identity_public_jwk: public_to_jwk(&b.identity.verifying_key().into()),
                scope: RecordScope::CurrentGeneration,
            },
        )
        .unwrap();
    }

    fn claim(origin: &str, b: &Browser) -> AgreementKeyClaim {
        let public = b.agreement.public_key();
        let payload = records::agreement_claim_payload(origin, &b.key_id, &public).unwrap();
        let signature: p256::ecdsa::Signature = ecdsa::signature::Signer::sign(&b.identity, &payload);
        AgreementKeyClaim { browser_key_id: b.key_id.clone(), agreement_public_key: public_to_jwk(&public), signature: b64(&signature.to_bytes()) }
    }

    /// A key id an app window answers for is refused with `KeyInUse` and nothing is stored; a free one
    /// is stored, after which a window cannot claim it (`approve_window` reads the stored approvals
    /// under the lock `approve` wrote under).
    #[test]
    fn a_key_id_an_app_window_holds_is_refused_and_a_stored_one_is_refused_to_windows() {
        use crate::transport::{ApprovedBrowser, ApprovedBrowsers, WindowApproval, WindowApprovalRefused};
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-window.example.com";
        ctx.register_deployment(origin);
        // An approval acts through its account's connection.
        crate::tracker::server::store::record(
            &ctx,
            &crate::tracker::server::store::Enrolled {
                origin: origin.into(),
                account_user_id: "alice".into(),
                device_id: "dev_alice".into(),
                org_id: "org_1".into(),
            },
        )
        .unwrap();
        let windows = ApprovedBrowsers::with_stored(&STORED);
        let (held, free) = (browser(41), browser(42));
        let window = |label: &str, b: &Browser| WindowApproval {
            label: label.into(),
            epoch: 1,
            entry: ApprovedBrowser {
                deployment_id: origin.into(),
                browser_key_id: b.key_id.clone(),
                identity_public: *b.identity.verifying_key(),
                pairing_id: "pair_window".into(),
                device_id: "dev_window".into(),
                principal: "alice".into(),
            },
        };
        windows.approve_window(window("server-1", &held)).unwrap();
        let new = |b: &Browser| NewApproval {
            origin: origin.into(),
            browser_key_id: b.key_id.clone(),
            account_user_id: "alice".into(),
            device_id: "dev_alice".into(),
            pairing_id: "pair_approvals".into(),
            identity_public_jwk: public_to_jwk(&b.identity.verifying_key().into()),
            scope: RecordScope::CurrentGeneration,
        };
        assert!(matches!(approve(&ctx, Some(&windows), &new(&held)), Err(ApprovalError::KeyInUse)));
        assert!(STORED.find(origin, &held.key_id).is_none());
        assert!(list(&ctx, origin, None).unwrap().is_empty());

        approve(&ctx, Some(&windows), &new(&free)).unwrap();
        assert!(STORED.find(origin, &free.key_id).is_some());
        assert!(matches!(windows.approve_window(window("server-2", &free)), Err(WindowApprovalRefused::KeyInUse)));
    }

    #[test]
    fn an_approval_is_sealed_mirrored_and_answers_as_its_account() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-a.example.com";
        ctx.register_deployment(origin);
        let b = browser(1);
        approve_as(&ctx, origin, "alice", &b);
        let found = STORED.find(origin, &b.key_id).expect("mirrored");
        assert_eq!(found.principal, "alice");
        assert_eq!(found.device_id, "dev_alice");
        assert!(STORED.knows_deployment(origin));
        let raw: Vec<u8> = ctx.storage().unwrap().conn().query_row("SELECT record_blob FROM tracker_browser_approvals", [], |r| r.get(0)).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("pair_approvals"));
        // A restart reads it back.
        forget(origin, &b.key_id);
        load_all(&ctx).unwrap();
        assert!(STORED.find(origin, &b.key_id).is_some());
    }

    /// Without its account's connection an approval answers nothing, and it follows the device the
    /// account's latest registration was given.
    #[test]
    fn an_approval_answers_only_through_its_accounts_connection() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-f.example.com";
        ctx.register_deployment(origin);
        let b = browser(9);
        approve_as(&ctx, origin, "alice", &b);
        let renewed = crate::tracker::server::store::Enrolled {
            origin: origin.into(),
            account_user_id: "alice".into(),
            device_id: "dev_renewed".into(),
            org_id: "org_1".into(),
        };
        crate::tracker::server::store::record(&ctx, &renewed).unwrap();
        assert_eq!(STORED.find(origin, &b.key_id).unwrap().device_id, "dev_renewed");
        crate::tracker::server::store::remove(&ctx, origin, Some("alice")).unwrap();
        assert!(STORED.find(origin, &b.key_id).is_none());
        assert!(!STORED.knows_deployment(origin));
    }

    #[test]
    fn an_agreement_claim_must_be_signed_by_the_approved_identity() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-b.example.com";
        ctx.register_deployment(origin);
        let b = browser(2);
        approve_as(&ctx, origin, "alice", &b);
        let mut forged = claim(origin, &b);
        forged.agreement_public_key = public_to_jwk(&SecretKey::random(&mut OsRng).public_key());
        assert!(register_agreement_key(&ctx, origin, &forged).is_err());
        assert!(!list(&ctx, origin, None).unwrap()[0].can_read_records);
        register_agreement_key(&ctx, origin, &claim(origin, &b)).unwrap();
        assert!(list(&ctx, origin, None).unwrap()[0].can_read_records);
        // Another server's claim for the same key id does not verify here.
        assert!(register_agreement_key(&ctx, origin, &claim("https://elsewhere.example.com", &b)).is_err());
    }

    /// Revocation: refused at once, the account's conversations rotate, and the new generation is
    /// wrapped for the account's remaining browsers — never for the revoked one, never for another
    /// account's.
    #[test]
    fn revocation_rotates_and_publishes_to_the_accounts_remaining_browsers_only() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-c.example.com";
        ctx.register_deployment(origin);
        let (gone, stays, other) = (browser(3), browser(4), browser(5));
        approve_as(&ctx, origin, "alice", &gone);
        approve_as(&ctx, origin, "alice", &stays);
        approve_as(&ctx, origin, "bob", &other);
        for b in [&gone, &stays, &other] {
            register_agreement_key(&ctx, origin, &claim(origin, b)).unwrap();
        }
        {
            let storage = ctx.storage().unwrap();
            record_store::current_key(&storage, Owner { origin, account: "alice" }, "conv_a", "t").unwrap();
            record_store::current_key(&storage, Owner { origin, account: "bob" }, "conv_b", "t").unwrap();
        }
        let sink = Collect(Mutex::new(Vec::new()));
        let revoked = revoke(&ctx, &sink, origin, &gone.key_id).unwrap();
        assert!(STORED.find(origin, &gone.key_id).is_none());
        assert_eq!(revoked.rotated_conversations, vec!["conv_a".to_string()]);
        let published = sink.0.lock().unwrap();
        assert_eq!(published.len(), 1);
        let (_, account, envelopes) = &published[0];
        assert_eq!(account, "alice");
        assert!(envelopes.iter().all(|e| e.browser_key_id == stays.key_id && e.key_generation == 1));
        // Again: nothing more happens.
        assert!(revoke(&ctx, &sink, origin, &gone.key_id).unwrap().rotated_conversations.is_empty());
        assert!(matches!(revoke(&ctx, &sink, origin, "brw_never"), Err(ApprovalError::UnknownBrowser)));
    }

    #[test]
    fn a_new_browser_gets_the_scope_it_was_given_of_its_own_accounts_keys() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-d.example.com";
        ctx.register_deployment(origin);
        let b = browser(6);
        approve_as(&ctx, origin, "alice", &b);
        let identity = DeviceIdentity::load_or_create(ctx.secrets()).unwrap();
        let agreement = AppAgreementKey::load_or_create(ctx.secrets()).unwrap();
        let alice = Owner { origin, account: "alice" };
        let storage = ctx.storage().unwrap();
        // No agreement key yet: nothing.
        assert!(plan_for_browser(&storage, &identity, &agreement, alice, &b.key_id, RecordScope::AllGenerations, "t").unwrap().is_empty());
        drop(storage);
        register_agreement_key(&ctx, origin, &claim(origin, &b)).unwrap();
        let storage = ctx.storage().unwrap();
        record_store::current_key(&storage, alice, "conv_1", "t").unwrap();
        record_store::rotate(&storage, alice, "conv_1", "t", record_store::RetireReason::Ordinary).unwrap();
        record_store::current_key(&storage, Owner { origin, account: "bob" }, "conv_2", "t").unwrap();
        let current = plan_for_browser(&storage, &identity, &agreement, alice, &b.key_id, RecordScope::CurrentGeneration, "t").unwrap();
        let mut seen: Vec<(String, u32)> = current.iter().map(|e| (e.conversation_id.clone(), e.key_generation)).collect();
        seen.sort();
        assert_eq!(seen, vec![("-".to_string(), 0), ("conv_1".to_string(), 1)]);
        let all = plan_for_browser(&storage, &identity, &agreement, alice, &b.key_id, RecordScope::AllGenerations, "t").unwrap();
        assert_eq!(all.len(), 3);
        assert!(all.iter().all(|e| e.conversation_id != "conv_2"));
    }

    #[test]
    fn ending_an_accounts_connection_revokes_its_browsers_only() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-e.example.com";
        ctx.register_deployment(origin);
        let (a, b) = (browser(7), browser(8));
        approve_as(&ctx, origin, "alice", &a);
        approve_as(&ctx, origin, "bob", &b);
        assert_eq!(revoke_account(&ctx, origin, Some("alice")), vec![a.key_id.clone()]);
        assert!(STORED.find(origin, &a.key_id).is_none());
        assert!(STORED.find(origin, &b.key_id).is_some());
        load_all(&ctx).unwrap();
        assert!(STORED.find(origin, &a.key_id).is_none(), "a restart does not bring it back");
        assert_eq!(revoke_account(&ctx, origin, None), vec![b.key_id.clone()]);
    }

    /// Ending a connection rotates the account's record keys and turns 원격 접근 off; the other
    /// account's keys and decision are untouched.
    #[test]
    fn ending_a_connection_rotates_its_keys_and_turns_remote_access_off() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-g.example.com";
        ctx.register_deployment(origin);
        let (a, b) = (browser(10), browser(11));
        approve_as(&ctx, origin, "alice", &a);
        approve_as(&ctx, origin, "bob", &b);
        let alice = Owner { origin, account: "alice" };
        let bob = Owner { origin, account: "bob" };
        {
            let storage = ctx.storage().unwrap();
            record_store::current_key(&storage, alice, "conv_a", "t").unwrap();
            record_store::current_key(&storage, bob, "conv_b", "t").unwrap();
        }
        crate::tracker::relay::remote_access::set(&ctx, origin, "alice", true).unwrap();
        crate::tracker::relay::remote_access::set(&ctx, origin, "bob", true).unwrap();
        revoke_account(&ctx, origin, Some("alice"));
        let storage = ctx.storage().unwrap();
        assert_eq!(record_store::live_key(&storage, alice, "conv_a").unwrap().unwrap().key_generation, 1);
        assert_eq!(record_store::live_key(&storage, bob, "conv_b").unwrap().unwrap().key_generation, 0);
        drop(storage);
        assert!(!crate::tracker::relay::remote_access::enabled(&ctx, origin, "alice"));
        assert!(crate::tracker::relay::remote_access::enabled(&ctx, origin, "bob"));
    }

    /// A key id re-approved as another account: the first account's approval is revoked (and its keys
    /// rotate) before the row is re-homed.
    #[test]
    fn re_approving_a_key_as_another_account_revokes_and_rotates_first() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-h.example.com";
        ctx.register_deployment(origin);
        let b = browser(12);
        approve_as(&ctx, origin, "alice", &b);
        let alice = Owner { origin, account: "alice" };
        record_store::current_key(&ctx.storage().unwrap(), alice, "conv_a", "t").unwrap();
        approve_as(&ctx, origin, "bob", &b);
        assert_eq!(STORED.find(origin, &b.key_id).unwrap().principal, "bob");
        assert_eq!(record_store::live_key(&ctx.storage().unwrap(), alice, "conv_a").unwrap().unwrap().key_generation, 1);
        assert_eq!(list(&ctx, origin, Some("alice")).unwrap().len(), 0, "the row moved, and alice's revocation happened");
    }

    /// The account column is bound into the sealed record: editing it in place re-homes nothing.
    #[test]
    fn an_edited_account_column_makes_a_row_that_approves_nothing() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://approvals-i.example.com";
        ctx.register_deployment(origin);
        let b = browser(13);
        approve_as(&ctx, origin, "alice", &b);
        ctx.storage().unwrap().conn().execute("UPDATE tracker_browser_approvals SET account_user_id = 'mallory'", []).unwrap();
        forget(origin, &b.key_id);
        load_all(&ctx).unwrap();
        assert!(STORED.find(origin, &b.key_id).is_none());
    }
}
