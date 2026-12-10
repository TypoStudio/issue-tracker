//! Sealed records waiting for the server (v1 `runtime/outbox.rs::Outbox`): schema step 1003's
//! `tracker_outbox`, one queue per `(server, account)` — each account's registration is a device of
//! its own, and its records go up through that device.
//!
//! A row is one [`DeliveryEvent`] — the record's envelope and the routing copy beside it — sealed under
//! the storage key with `(origin, account, seq)` in the associated data. `seq` is a delivery counter,
//! never the record's own: it only orders the queue. Rows leave on the server's 2xx (or when the drain
//! gives up on one), so a restart resumes at the first one not yet taken.
//!
//! Capped per queue ([`MAX_PENDING_BYTES`]): a server that is not answering must not fill the disk
//! (design §8, "저장소·페이로드·첨부 크기를 제한하고 … 중단 후 알린다"). A record that would pass the cap
//! is refused, and the caller reports it.

use serde::{Deserialize, Serialize};

use crate::runtime::context::RuntimeContext;

const TABLE: &str = "tracker_outbox";

/// The most one queue holds, in sealed bytes.
pub const MAX_PENDING_BYTES: i64 = 32 * 1024 * 1024;

/// One outbound record, as `POST /api/agent/devices/:id/events` takes it: the envelope, opaque to the
/// server, and the routing copy (`conversationId`, `seq`, `generation`, `kind`) the server keys on —
/// which the browser compares with the authenticated copy inside.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryEvent {
    pub conversation_id: String,
    pub seq: u64,
    pub generation: u32,
    pub kind: String,
    pub envelope: String,
}

#[derive(Debug)]
pub enum OutboxError {
    Store(String),
    /// The queue is at its cap.
    Full { pending_bytes: i64 },
}

impl std::fmt::Display for OutboxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OutboxError::Store(e) => write!(f, "{e}"),
            OutboxError::Full { pending_bytes } => write!(f, "출력 저장 공간 부족: {pending_bytes}/{MAX_PENDING_BYTES} bytes"),
        }
    }
}

fn store(e: impl std::fmt::Display) -> OutboxError {
    OutboxError::Store(e.to_string())
}

/// Puts one record at the back of `(origin, account)`'s queue.
pub fn enqueue(ctx: &dyn RuntimeContext, origin: &str, account: &str, item: &DeliveryEvent) -> Result<i64, OutboxError> {
    enqueue_checked(ctx, origin, account, item, false).map(|seq| seq.unwrap_or_default())
}

/// [`enqueue`], only while `item.conversation_id` is shared as `account` — checked under the same
/// storage lock as the write, so a share turned off between the caller's own check and this write
/// (`share::disable` removes the row, then the queue) cannot leave a record queued behind it.
/// `None` when it is not shared.
pub fn enqueue_shared(ctx: &dyn RuntimeContext, origin: &str, account: &str, item: &DeliveryEvent) -> Result<Option<i64>, OutboxError> {
    enqueue_checked(ctx, origin, account, item, true)
}

fn enqueue_checked(ctx: &dyn RuntimeContext, origin: &str, account: &str, item: &DeliveryEvent, shared_only: bool) -> Result<Option<i64>, OutboxError> {
    let bytes = serde_json::to_vec(item).map_err(store)?;
    let storage = ctx.storage().map_err(store)?;
    let conn = storage.conn();
    if shared_only {
        let shared: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tracker_shares WHERE origin = ?1 AND conversation_id = ?2 AND account_user_id = ?3",
                rusqlite::params![origin, item.conversation_id, account],
                |r| r.get(0),
            )
            .map_err(store)?;
        if shared == 0 {
            return Ok(None);
        }
    }
    let pending: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(size), 0) FROM tracker_outbox WHERE origin = ?1 AND account_user_id = ?2",
            rusqlite::params![origin, account],
            |r| r.get(0),
        )
        .map_err(store)?;
    if pending + bytes.len() as i64 > MAX_PENDING_BYTES {
        return Err(OutboxError::Full { pending_bytes: pending });
    }
    let seq: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(seq) + 1, 0) FROM tracker_outbox WHERE origin = ?1 AND account_user_id = ?2",
            rusqlite::params![origin, account],
            |r| r.get(0),
        )
        .map_err(store)?;
    let blob = storage.encrypt_blob(TABLE, "item_blob", &[origin, account, &seq.to_string()], &bytes).map_err(store)?;
    conn.execute(
        "INSERT INTO tracker_outbox (origin, account_user_id, seq, item_blob, size, queued_at)
         VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        rusqlite::params![origin, account, seq, blob, bytes.len() as i64],
    )
    .map_err(store)?;
    Ok(Some(seq))
}

/// The first `limit` rows of the queue, oldest first. A row that cannot be opened or read comes back
/// as `None`, so the drain can drop it rather than stall on it.
pub fn pending(ctx: &dyn RuntimeContext, origin: &str, account: &str, limit: usize) -> Result<Vec<(i64, Option<DeliveryEvent>)>, OutboxError> {
    let storage = ctx.storage().map_err(store)?;
    let mut stmt = storage
        .conn()
        .prepare("SELECT seq, item_blob FROM tracker_outbox WHERE origin = ?1 AND account_user_id = ?2 ORDER BY seq LIMIT ?3")
        .map_err(store)?;
    let rows = stmt
        .query_map(rusqlite::params![origin, account, limit as i64], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))
        .map_err(store)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(store)?;
    Ok(rows
        .into_iter()
        .map(|(seq, blob)| {
            let item = storage
                .decrypt_blob(TABLE, "item_blob", &[origin, account, &seq.to_string()], &blob)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok());
            (seq, item)
        })
        .collect())
}

/// Drops every row up to and including `up_to_seq`: the server took them, or the drain gave up.
pub fn ack(ctx: &dyn RuntimeContext, origin: &str, account: &str, up_to_seq: i64) -> Result<usize, OutboxError> {
    let storage = ctx.storage().map_err(store)?;
    storage
        .conn()
        .execute(
            "DELETE FROM tracker_outbox WHERE origin = ?1 AND account_user_id = ?2 AND seq <= ?3",
            rusqlite::params![origin, account, up_to_seq],
        )
        .map_err(store)
}

/// Takes one conversation's not-yet-sent records out of the queue — sharing turned off, so "더 이상
/// 공유하지 않는다" covers the queued ones too. Answers how many went.
pub fn discard_conversation(ctx: &dyn RuntimeContext, origin: &str, account: &str, conversation_id: &str) -> Result<usize, OutboxError> {
    let mut mine = Vec::new();
    let mut after: i64 = -1;
    loop {
        let page = {
            let storage = ctx.storage().map_err(store)?;
            let mut stmt = storage
                .conn()
                .prepare("SELECT seq, item_blob FROM tracker_outbox WHERE origin = ?1 AND account_user_id = ?2 AND seq > ?3 ORDER BY seq LIMIT 256")
                .map_err(store)?;
            let rows = stmt
                .query_map(rusqlite::params![origin, account, after], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))
                .map_err(store)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(store)?;
            rows.into_iter()
                .map(|(seq, blob)| {
                    let item: Option<DeliveryEvent> = storage
                        .decrypt_blob(TABLE, "item_blob", &[origin, account, &seq.to_string()], &blob)
                        .ok()
                        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
                    (seq, item.is_some_and(|item| item.conversation_id == conversation_id))
                })
                .collect::<Vec<_>>()
        };
        let Some(&(last, _)) = page.last() else { break };
        mine.extend(page.into_iter().filter(|(_, hit)| *hit).map(|(seq, _)| seq));
        after = last;
    }
    let storage = ctx.storage().map_err(store)?;
    let mut removed = 0;
    for seq in mine {
        removed += storage
            .conn()
            .execute(
                "DELETE FROM tracker_outbox WHERE origin = ?1 AND account_user_id = ?2 AND seq = ?3",
                rusqlite::params![origin, account, seq],
            )
            .map_err(store)?;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    fn item(conversation: &str, seq: u64) -> DeliveryEvent {
        DeliveryEvent { conversation_id: conversation.into(), seq, generation: 0, kind: "event".into(), envelope: format!("sealed-{conversation}-{seq}") }
    }

    #[test]
    fn a_queue_is_per_account_sealed_ordered_and_trimmed_by_ack() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://outbox-a.example.com";
        ctx.register_deployment(origin);
        for n in 0..3 {
            enqueue(&ctx, origin, "alice", &item("conv_a", n)).unwrap();
        }
        enqueue(&ctx, origin, "bob", &item("conv_b", 0)).unwrap();
        let alice = pending(&ctx, origin, "alice", 10).unwrap();
        assert_eq!(alice.iter().map(|(_, i)| i.clone().unwrap().seq).collect::<Vec<_>>(), vec![0, 1, 2]);
        assert_eq!(pending(&ctx, origin, "bob", 10).unwrap().len(), 1);
        let raw: Vec<u8> = ctx.storage().unwrap().conn().query_row("SELECT item_blob FROM tracker_outbox LIMIT 1", [], |r| r.get(0)).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("sealed-conv"));
        ack(&ctx, origin, "alice", alice[1].0).unwrap();
        assert_eq!(pending(&ctx, origin, "alice", 10).unwrap().len(), 1);
    }

    #[test]
    fn turning_sharing_off_takes_that_conversations_rows_only() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://outbox-b.example.com";
        ctx.register_deployment(origin);
        for n in 0..300 {
            enqueue(&ctx, origin, "alice", &item(if n % 3 == 0 { "conv_x" } else { "conv_y" }, n)).unwrap();
        }
        assert_eq!(discard_conversation(&ctx, origin, "alice", "conv_x").unwrap(), 100);
        let left = pending(&ctx, origin, "alice", 1000).unwrap();
        assert_eq!(left.len(), 200);
        assert!(left.iter().all(|(_, i)| i.as_ref().unwrap().conversation_id == "conv_y"));
    }
}
