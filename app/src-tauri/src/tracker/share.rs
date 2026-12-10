//! Conversation sharing (IST-122 R4) — v1's `runtime/share.rs`: whether a conversation's records may be
//! copied to its server, sealed, for a paired browser elsewhere to read.
//!
//! Design §7: 원격 접근을 켰다고 기존 로컬 대화를 전부 업로드하지 않는다. `tracker.conversation.share
//! { enabled }` is the per-conversation decision, and an unshared conversation has no row, no event and
//! no key envelope on the server — it is absent, not filtered out of a list.
//!
//! - **On**: the decision is written first (`tracker_shares`), the conversation is keyed — its record
//!   key's envelopes go to the browsers of its account — and its snapshot and the current generation's
//!   backlog are sealed and queued (`relay::outbox`). From then on every event the log records for it is
//!   sealed and queued as it happens ([`event_recorded`], the base's `AppFeature::event_recorded`).
//! - **Off**: the upload stops first, the records still queued are taken back, and only then is the
//!   server asked to delete its copy (`DELETE /api/agent/relay/conversations/:id`, with the account's
//!   credential). Reversed, the next drain would re-upload what was just deleted.
//!
//! A conversation is shared as the account it runs as (its `principal`, IST-75): its records go up
//! through that account's device, keyed for that account's browsers only. A conversation with no
//! account — the app's own windows' — has no server to share to.
//!
//! What goes on the wire is one [`SealedRecord`] per event: the record header (every field of which is
//! in the AEAD's associated data) and the ciphertext, beside the routing copy the server keys on
//! (`relay::outbox::DeliveryEvent`). `(conversationId, generation, seq, kind)` is the event's own, so a
//! re-share re-uploads the same records at the same coordinates and the server counts duplicates —
//! each re-sealed under a fresh salt, and so a fresh key (`records::crypto`, module note).

use std::sync::Arc;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::crypto::device_identity::DeviceIdentity;
use crate::crypto::PROTOCOL_VERSION;
use crate::runtime::context::RuntimeContext;
use crate::runtime::outbox::{EventLog, RecordedEvent, CURSOR_START};
use crate::tracker::pairing::approvals;
use crate::tracker::records::crypto::{new_salt, seal_record, AppAgreementKey, RecordHeader, RecordKind};
use crate::tracker::records::store::{self as record_store, Owner};
use crate::tracker::relay::outbox::{self, DeliveryEvent};

/// One sealed record, as it travels inside the events route's `envelope` string: the header fields
/// flattened (a reader rebuilds the AAD from them) and base64url of `ct ‖ tag`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedRecord {
    #[serde(flatten)]
    pub header: RecordHeader,
    pub ciphertext: String,
}

/// What `tracker.conversation.share` answers with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareResult {
    pub enabled: bool,
    /// How many records the backfill queued. Zero on disable, and on an enable that was already on.
    pub queued: u32,
    /// Whether the app asked the server to delete its copy.
    pub server_delete_requested: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_retention_days: Option<u32>,
}

/// The account a shared conversation's records go up as, if it is shared.
pub fn shared_as(ctx: &dyn RuntimeContext, origin: &str, conversation_id: &str) -> Option<String> {
    let storage = ctx.storage().ok()?;
    storage
        .conn()
        .query_row(
            "SELECT account_user_id FROM tracker_shares WHERE origin = ?1 AND conversation_id = ?2",
            rusqlite::params![origin, conversation_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten()
}

/// The account a conversation runs as, or `None` (the app's own windows, or no such conversation).
pub fn account_of(ctx: &dyn RuntimeContext, origin: &str, conversation_id: &str) -> Option<String> {
    crate::runtime::conversations::load_start(ctx, origin, conversation_id)
        .ok()?
        .principal
        .filter(|p| !p.is_empty() && p != crate::runtime::origins::LOCAL_ACCOUNT)
}

/// Whether an event of this type goes to the server. Tool output is held back: the bulkiest thing a
/// turn produces and the least use on another computer — the call itself still travels (v1 RLY-5-66).
fn travels_relayed(event_type: &str) -> bool {
    event_type != "conversation.tool-result"
}

fn now_iso(ctx: &dyn RuntimeContext) -> String {
    crate::tracker::records::now_iso(ctx.now_ms())
}

/// The base's hook: seals and queues an event of a shared conversation. Nothing for any other.
pub fn event_recorded(ctx: &dyn RuntimeContext, event: &RecordedEvent<'_>) {
    if !travels_relayed(event.kind) {
        return;
    }
    let Some(account) = shared_as(ctx, event.deployment_id, event.conversation_id) else {
        return;
    };
    let Ok(plaintext) = serde_json::to_vec(event.payload) else { return };
    if let Err(e) = queue_record(
        ctx,
        Owner { origin: event.deployment_id, account: &account },
        event.conversation_id,
        event.generation,
        event.seq,
        RecordKind::Event,
        &plaintext,
    ) {
        // The event is recorded; what failed is its delivery, which the outbox reports.
        eprintln!("[relay] 공유 중인 대화의 이벤트를 전송 대기열에 넣지 못했습니다: {e}");
    }
}

/// Seals `plaintext` as the conversation's record at `(generation, seq)` — `generation` the execution
/// generation — under its live record key and queues it for the account's device, if the conversation
/// is still shared as that account.
pub fn queue_record(
    ctx: &dyn RuntimeContext,
    owner: Owner<'_>,
    conversation_id: &str,
    generation: u32,
    seq: u64,
    kind: RecordKind,
    plaintext: &[u8],
) -> Result<(), String> {
    let key = {
        let storage = ctx.storage().map_err(|e| e.to_string())?;
        record_store::current_key(&storage, owner, conversation_id, &now_iso(ctx)).map_err(|e| e.to_string())?
    };
    let header = RecordHeader {
        protocol_version: PROTOCOL_VERSION,
        deployment_id: owner.origin.to_string(),
        conversation_id: conversation_id.to_string(),
        key_generation: key.key_generation,
        execution_generation: generation,
        seq,
        kind,
        // Fresh per seal: a re-share re-seals the snapshot and the backlog at the same coordinates.
        salt: new_salt(),
    };
    let ciphertext = seal_record(&key.key, &header, plaintext).map_err(|e| e.to_string())?;
    let record = SealedRecord { header, ciphertext: URL_SAFE_NO_PAD.encode(&ciphertext) };
    let item = DeliveryEvent {
        conversation_id: conversation_id.to_string(),
        seq,
        // The **execution** generation (§4.1): with `seq`, the server's cursor.
        generation,
        kind: kind.as_str().to_string(),
        envelope: serde_json::to_string(&record).map_err(|e| e.to_string())?,
    };
    // Re-checked under the queue's own lock: sharing may have been turned off since the caller looked.
    outbox::enqueue_shared(ctx, owner.origin, owner.account, &item).map(drop).map_err(|e| e.to_string())
}

/// Turns sharing on: the decision first, then the key and its envelopes, then the snapshot and the
/// current generation's backlog. Re-sharing what is shared queues nothing.
pub fn enable(ctx: &Arc<dyn RuntimeContext>, origin: &str, conversation_id: &str, account: &str) -> Result<ShareResult, String> {
    let already = shared_as(ctx.as_ref(), origin, conversation_id).is_some();
    {
        let storage = ctx.storage().map_err(|e| e.to_string())?;
        storage
            .conn()
            .execute(
                "INSERT INTO tracker_shares (origin, conversation_id, account_user_id, shared_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (origin, conversation_id) DO UPDATE SET account_user_id = excluded.account_user_id",
                rusqlite::params![origin, conversation_id, account, now_iso(ctx.as_ref())],
            )
            .map_err(|e| e.to_string())?;
    }
    let owner = Owner { origin, account };
    publish_key(ctx.as_ref(), owner, conversation_id);
    if already {
        return Ok(ShareResult { enabled: true, queued: 0, server_delete_requested: false, backup_retention_days: None });
    }

    let generation = crate::runtime::turns::read(ctx.as_ref(), origin, conversation_id)
        .map_err(|e| e.to_string())?
        .map(|row| row.generation)
        .unwrap_or(0);
    let mut queued = 0u32;
    // The snapshot first, so a browser that starts reading has the state before the transcript. A
    // read of the log, not an entry in it: re-sharing replaces it in place.
    if let Some((event, cursor)) = crate::runtime::conversations::snapshot(ctx, origin, conversation_id).map_err(|e| e.to_string())? {
        let plaintext = serde_json::to_vec(&event).map_err(|e| e.to_string())?;
        queue_record(ctx.as_ref(), owner, conversation_id, generation, cursor.max(0) as u64, RecordKind::Snapshot, &plaintext)?;
        queued += 1;
    }
    let backlog = EventLog::new(Arc::clone(ctx))
        .events_after(origin, conversation_id, generation, CURSOR_START)
        .map_err(|e| e.to_string())?;
    for stored in backlog.iter().filter(|stored| travels_relayed(&stored.kind)) {
        let plaintext = serde_json::to_vec(&stored.payload).map_err(|e| e.to_string())?;
        queue_record(ctx.as_ref(), owner, conversation_id, stored.generation, stored.seq, RecordKind::Event, &plaintext)?;
        queued += 1;
    }
    Ok(ShareResult { enabled: true, queued, server_delete_requested: false, backup_retention_days: None })
}

/// Wraps the conversation's live key for the account's browsers and queues the envelopes, so a
/// browser elsewhere can read it as soon as its records arrive.
fn publish_key(ctx: &dyn RuntimeContext, owner: Owner<'_>, conversation_id: &str) {
    let planned = (|| -> Result<Vec<_>, String> {
        let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| e.to_string())?;
        let agreement = AppAgreementKey::load_or_create(ctx.secrets()).map_err(|e| e.to_string())?;
        let storage = ctx.storage().map_err(|e| e.to_string())?;
        let key = record_store::current_key(&storage, owner, conversation_id, &now_iso(ctx)).map_err(|e| e.to_string())?;
        approvals::plan_for_generation(&storage, &identity, &agreement, owner, conversation_id, key.key_generation, &key.key)
            .map_err(|e| e.to_string())
    })();
    match planned {
        Ok(envelopes) if !envelopes.is_empty() => approvals::sink().put_envelopes(owner.origin, owner.account, envelopes),
        Ok(_) => {}
        Err(e) => eprintln!("[relay] 공유한 대화의 기록 키를 발행하지 못했습니다: {e}"),
    }
}

/// The one call that deletes the server's copy, behind a trait so the order can be tested without a
/// socket. The route is the owner's (`requireHumanActor`), so it carries the account's credential.
pub trait ShareApi: Send + Sync {
    fn delete_conversation<'a>(
        &'a self,
        origin: &'a str,
        token: &'a str,
        conversation_id: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<u32, String>> + Send + 'a>>;
}

pub struct HttpShareApi;

impl ShareApi for HttpShareApi {
    fn delete_conversation<'a>(
        &'a self,
        origin: &'a str,
        token: &'a str,
        conversation_id: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<u32, String>> + Send + 'a>> {
        Box::pin(async move {
            let base = crate::tracker::server::checks::base_url(origin).map_err(str::to_string)?;
            let client = crate::tracker::server::checks::builder()
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .map_err(|e| e.to_string())?;
            let response = client
                .delete(format!("{base}/api/agent/relay/conversations/{conversation_id}"))
                .header("Authorization", format!("Bearer {token}"))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                // The body is not read: it can quote what it refused.
                return Err(format!("HTTP {status}"));
            }
            let body: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
            Ok(body.get("data").and_then(|d| d.get("backupRetentionDays")).and_then(|v| v.as_u64()).unwrap_or(0) as u32)
        })
    }
}

/// Turns sharing off: stops the upload, takes back what is queued, then asks the server to delete its
/// copy. Without the account's credential the upload has still stopped — the half only this app can do
/// — and the answer says it did not delete.
pub async fn disable(ctx: &dyn RuntimeContext, api: &dyn ShareApi, origin: &str, conversation_id: &str, account: &str) -> Result<ShareResult, String> {
    {
        let storage = ctx.storage().map_err(|e| e.to_string())?;
        storage
            .conn()
            .execute(
                "DELETE FROM tracker_shares WHERE origin = ?1 AND conversation_id = ?2",
                rusqlite::params![origin, conversation_id],
            )
            .map_err(|e| e.to_string())?;
    }
    outbox::discard_conversation(ctx, origin, account, conversation_id).map_err(|e| e.to_string())?;
    let Some(token) = ctx.account_token(origin, account) else {
        return Ok(ShareResult { enabled: false, queued: 0, server_delete_requested: false, backup_retention_days: None });
    };
    let days = api
        .delete_conversation(origin, &token, conversation_id)
        .await
        .map_err(|why| format!("서버 사본을 지우지 못했습니다: {why}"))?;
    Ok(ShareResult { enabled: false, queued: 0, server_delete_requested: true, backup_retention_days: Some(days) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::conversations::{save_start, StartMeta};
    use crate::runtime::protocol::InnerEvent;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;
    use crate::runtime::turns::{self, ConversationRow};
    use crate::storage::secrets::{SecretScope, NAME_LOGIN_TOKEN};
    use std::sync::Mutex;

    const CONV: &str = "conv_sharetest_conversat";

    struct FakeDelete(Mutex<Vec<(String, String)>>);

    impl ShareApi for FakeDelete {
        fn delete_conversation<'a>(
            &'a self,
            _origin: &'a str,
            token: &'a str,
            conversation_id: &'a str,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<u32, String>> + Send + 'a>> {
            self.0.lock().unwrap().push((token.into(), conversation_id.into()));
            Box::pin(async { Ok(30) })
        }
    }

    fn conversation(ctx: &Arc<dyn RuntimeContext>, origin: &str, principal: Option<&str>) {
        turns::create(
            ctx.as_ref(),
            &ConversationRow { deployment_id: origin.into(), conversation_id: CONV.into(), run_path: "resident".into(), revision: 0, generation: 0 },
        )
        .unwrap();
        save_start(ctx.as_ref(), origin, CONV, &StartMeta { principal: principal.map(str::to_string), ..StartMeta::default() }).unwrap();
    }

    /// One event of `kind`, from the base protocol's own fixture, in this conversation.
    fn record(ctx: &Arc<dyn RuntimeContext>, origin: &str, kind: &str) {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("../../protocol/fixtures/{kind}.json"));
        let doc: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let mut inner = doc["inner"].clone();
        inner["conversationId"] = CONV.into();
        let event: InnerEvent = serde_json::from_value(inner).unwrap_or_else(|e| panic!("{kind}: {e}"));
        EventLog::new(Arc::clone(ctx)).record(origin, CONV, event).unwrap();
    }

    fn queued(ctx: &Arc<dyn RuntimeContext>, origin: &str) -> Vec<DeliveryEvent> {
        outbox::pending(ctx.as_ref(), origin, "alice", 1000).unwrap().into_iter().filter_map(|(_, i)| i).collect()
    }

    /// Sharing on: the backlog and the snapshot go up sealed, and every later event as it is recorded —
    /// never a tool result. Sharing off: the queue is taken back, then the server's copy deleted with
    /// the account's credential; nothing more goes up.
    #[tokio::test]
    async fn sharing_seals_and_queues_and_unsharing_stops_first_then_deletes() {
        let origin = "https://share-a.example.com";
        let ctx: Arc<dyn RuntimeContext> = Arc::new({
            let c = InMemoryRuntimeContext::new();
            c.register_deployment(origin);
            c
        });
        conversation(&ctx, origin, Some("alice"));
        record(&ctx, origin, "turn.ended");
        // Not shared: nothing goes anywhere.
        assert!(queued(&ctx, origin).is_empty());

        assert_eq!(account_of(ctx.as_ref(), origin, CONV).as_deref(), Some("alice"));
        let on = enable(&ctx, origin, CONV, "alice").unwrap();
        assert!(on.enabled && on.queued >= 2, "{on:?}");
        let backlog = queued(&ctx, origin);
        assert!(backlog.iter().any(|e| e.kind == "snapshot"));
        assert!(backlog.iter().all(|e| !e.envelope.contains("turn.ended")), "sealed, not in the clear");
        // Re-sharing queues nothing more.
        assert_eq!(enable(&ctx, origin, CONV, "alice").unwrap().queued, 0);

        let before = queued(&ctx, origin).len();
        record(&ctx, origin, "turn.ended");
        record(&ctx, origin, "conversation.tool-result");
        assert_eq!(queued(&ctx, origin).len(), before + 1, "a later event goes up; a tool result does not");

        // The record opens with the conversation's key.
        let item = queued(&ctx, origin).pop().unwrap();
        let sealed: SealedRecord = serde_json::from_str(&item.envelope).unwrap();
        let key = {
            let storage = ctx.storage().unwrap();
            record_store::live_key(&storage, Owner { origin, account: "alice" }, CONV).unwrap().unwrap()
        };
        let plain = crate::tracker::records::crypto::open_record(&key.key, &sealed.header, &URL_SAFE_NO_PAD.decode(&sealed.ciphertext).unwrap()).unwrap();
        assert!(String::from_utf8_lossy(&plain).contains("turn.ended"));

        ctx.secrets().put(SecretScope::Deployment(origin), &format!("{NAME_LOGIN_TOKEN}/alice"), "itk_test").unwrap();
        let api = FakeDelete(Mutex::new(Vec::new()));
        let off = disable(ctx.as_ref(), &api, origin, CONV, "alice").await.unwrap();
        assert!(!off.enabled && off.server_delete_requested && off.backup_retention_days == Some(30));
        assert_eq!(api.0.lock().unwrap().clone(), vec![("itk_test".to_string(), CONV.to_string())]);
        assert!(queued(&ctx, origin).is_empty(), "what was queued is taken back");
        record(&ctx, origin, "turn.ended");
        assert!(queued(&ctx, origin).is_empty(), "nothing goes up once off");
        // A caller that looked before the share was turned off is refused at the queue itself.
        queue_record(ctx.as_ref(), Owner { origin, account: "alice" }, CONV, 0, 99, RecordKind::Event, b"{}").unwrap();
        assert!(queued(&ctx, origin).is_empty(), "the share is re-checked where the record is queued");
    }

    #[test]
    fn a_conversation_of_the_apps_own_windows_has_no_account_to_share_as() {
        let origin = "https://share-b.example.com";
        let ctx: Arc<dyn RuntimeContext> = Arc::new({
            let c = InMemoryRuntimeContext::new();
            c.register_deployment(origin);
            c
        });
        conversation(&ctx, origin, None);
        assert_eq!(account_of(ctx.as_ref(), origin, CONV), None);
    }
}
