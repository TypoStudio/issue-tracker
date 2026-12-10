//! The `tracker_record_keys` and `tracker_record_command_seq` tables (v1 `storage/records.rs`).
//!
//! One row per `(server, account, conversation, keyGeneration)`, holding the 32 bytes
//! [`RecordKey`] generated for it, sealed under the storage key like every other business value in
//! this database.
//!
//! Why this is a table and not a field of the conversation: a conversation has *several* live
//! generations. Rotation on revocation adds one and retires the previous, and the app still has to
//! open what it wrote before the rotation. So the generation is part of the key rather than a column
//! that gets overwritten, and nothing here deletes: `retired_at` marks "no longer the one new records
//! are sealed with".
//!
//! Nothing in this module decides *when* to rotate: that is `tracker::pairing::approvals::revoke`.

use rusqlite::OptionalExtension;

use super::crypto::{RecordError, RecordKey};
use crate::storage::{Storage, StorageError};

const KEYS: &str = "tracker_record_keys";

/// Why a generation stopped being the one new records are sealed with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetireReason {
    /// A rotation that takes nobody's access away: a browser still sending under the old generation
    /// gets the relay's short grace while it fetches the new envelope.
    Ordinary,
    /// A browser's approval or the account's connection ended. The old generation is what the revoked
    /// browser holds, so it opens nothing from the moment of the rotation — no grace.
    Revocation,
}

/// Appended to `retired_at` by a [`RetireReason::Revocation`] rotation. The column keeps its one
/// timestamp; the reason rides after it rather than in a column of its own, so the table's shape (and
/// with it schema step 1003) is unchanged.
const REVOCATION_MARK: &str = " revocation";

fn retired_value(now_iso: &str, reason: RetireReason) -> String {
    match reason {
        RetireReason::Ordinary => now_iso.to_string(),
        RetireReason::Revocation => format!("{now_iso}{REVOCATION_MARK}"),
    }
}

/// One generation of one conversation's record key, as the envelope producer needs it.
pub struct StoredRecordKey {
    pub conversation_id: String,
    pub key_generation: u32,
    pub key: RecordKey,
    /// `None` while this is the generation new records are sealed with.
    pub retired_at: Option<String>,
    /// Why it was retired, when it was ([`RetireReason`]).
    pub retired_by: Option<RetireReason>,
}

#[derive(Debug)]
pub enum RecordStoreError {
    Storage(StorageError),
    Record(RecordError),
}

impl std::fmt::Display for RecordStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RecordStoreError::Storage(e) => write!(f, "{e}"),
            RecordStoreError::Record(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for RecordStoreError {}

impl From<StorageError> for RecordStoreError {
    fn from(e: StorageError) -> Self {
        RecordStoreError::Storage(e)
    }
}

impl From<RecordError> for RecordStoreError {
    fn from(e: RecordError) -> Self {
        RecordStoreError::Record(e)
    }
}

impl From<rusqlite::Error> for RecordStoreError {
    fn from(e: rusqlite::Error) -> Self {
        RecordStoreError::Storage(StorageError::Sqlite { context: KEYS.into(), source: e })
    }
}

/// Who a key belongs to: one account on one server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Owner<'a> {
    pub origin: &'a str,
    pub account: &'a str,
}

fn seal(storage: &Storage, owner: Owner<'_>, conversation_id: &str, generation: u32, key: &RecordKey) -> Result<Vec<u8>, StorageError> {
    let generation = generation.to_string();
    storage.encrypt_blob(KEYS, "key_blob", &[owner.origin, owner.account, conversation_id, &generation], key.as_bytes())
}

fn open(storage: &Storage, owner: Owner<'_>, conversation_id: &str, generation: u32, blob: &[u8]) -> Result<RecordKey, RecordStoreError> {
    let generation = generation.to_string();
    let raw = storage.decrypt_blob(KEYS, "key_blob", &[owner.origin, owner.account, conversation_id, &generation], blob)?;
    Ok(RecordKey::from_bytes(&raw)?)
}

/// The generation new records are sealed with, making one if the conversation has none.
///
/// Idempotent per conversation: two callers that both find nothing race on the primary key, and the
/// loser reads the winner's row rather than overwriting it — two record keys for one generation would
/// mean half the uploaded events could not be opened with the key the envelopes carried.
pub fn current_key(storage: &Storage, owner: Owner<'_>, conversation_id: &str, now_iso: &str) -> Result<StoredRecordKey, RecordStoreError> {
    if let Some(found) = live_key(storage, owner, conversation_id)? {
        return Ok(found);
    }
    create_generation(storage, owner, conversation_id, 0, now_iso, RetireReason::Ordinary)
}

/// The live (not retired) generation, or `None`.
pub fn live_key(storage: &Storage, owner: Owner<'_>, conversation_id: &str) -> Result<Option<StoredRecordKey>, RecordStoreError> {
    let row: Option<(u32, Vec<u8>)> = storage
        .conn()
        .query_row(
            "SELECT key_generation, key_blob FROM tracker_record_keys
              WHERE origin = ?1 AND account_user_id = ?2 AND conversation_id = ?3 AND retired_at IS NULL
              ORDER BY key_generation DESC LIMIT 1",
            rusqlite::params![owner.origin, owner.account, conversation_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        None => Ok(None),
        Some((generation, blob)) => Ok(Some(StoredRecordKey {
            conversation_id: conversation_id.to_string(),
            key_generation: generation,
            key: open(storage, owner, conversation_id, generation, &blob)?,
            retired_at: None,
            retired_by: None,
        })),
    }
}

/// Writes a new generation with a fresh random key, retiring every earlier generation of the same
/// conversation in the same transaction (for `reason`), so there is never more than one live generation.
pub fn create_generation(
    storage: &Storage,
    owner: Owner<'_>,
    conversation_id: &str,
    generation: u32,
    now_iso: &str,
    reason: RetireReason,
) -> Result<StoredRecordKey, RecordStoreError> {
    let retired = retired_value(now_iso, reason);
    let key = RecordKey::generate();
    let blob = seal(storage, owner, conversation_id, generation, &key)?;
    let conn = storage.conn();

    conn.execute("BEGIN IMMEDIATE", [])?;
    let applied = (|| -> Result<Option<(u32, Vec<u8>)>, rusqlite::Error> {
        // An existing row for this generation wins (see `current_key`).
        let inserted = conn.execute(
            "INSERT OR IGNORE INTO tracker_record_keys
                 (origin, account_user_id, conversation_id, key_generation, key_blob, created_at, retired_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
            rusqlite::params![owner.origin, owner.account, conversation_id, generation, blob, now_iso],
        )?;
        conn.execute(
            "UPDATE tracker_record_keys SET retired_at = ?5
              WHERE origin = ?1 AND account_user_id = ?2 AND conversation_id = ?3
                AND key_generation < ?4 AND retired_at IS NULL",
            rusqlite::params![owner.origin, owner.account, conversation_id, generation, retired],
        )?;
        if inserted == 1 {
            return Ok(None);
        }
        conn.query_row(
            "SELECT key_generation, key_blob FROM tracker_record_keys
              WHERE origin = ?1 AND account_user_id = ?2 AND conversation_id = ?3 AND key_generation = ?4",
            rusqlite::params![owner.origin, owner.account, conversation_id, generation],
            |r| Ok(Some((r.get(0)?, r.get(1)?))),
        )
    })();

    match applied {
        Ok(existing) => {
            conn.execute("COMMIT", [])?;
            match existing {
                None => Ok(StoredRecordKey {
                    conversation_id: conversation_id.to_string(),
                    key_generation: generation,
                    key,
                    retired_at: None,
                    retired_by: None,
                }),
                Some((generation, blob)) => Ok(StoredRecordKey {
                    conversation_id: conversation_id.to_string(),
                    key_generation: generation,
                    key: open(storage, owner, conversation_id, generation, &blob)?,
                    retired_at: None,
                    retired_by: None,
                }),
            }
        }
        Err(e) => {
            // A row inserted without its predecessors retired would leave two live generations.
            let _ = conn.execute("ROLLBACK", []);
            Err(e.into())
        }
    }
}

/// Moves a conversation to the next generation and answers the new live key — what revocation does
/// instead of re-wrapping (design §7.2). The old key stays, retired for `reason`: the app keeps reading
/// its own history, and the revoked browser never gets the next generation's envelope.
pub fn rotate(storage: &Storage, owner: Owner<'_>, conversation_id: &str, now_iso: &str, reason: RetireReason) -> Result<StoredRecordKey, RecordStoreError> {
    let highest: Option<u32> = storage
        .conn()
        .query_row(
            "SELECT MAX(key_generation) FROM tracker_record_keys
              WHERE origin = ?1 AND account_user_id = ?2 AND conversation_id = ?3",
            rusqlite::params![owner.origin, owner.account, conversation_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    // From the highest ever rather than the live one: a generation number is inside every record's
    // associated data and every envelope's wrap transcript, so it is never reused.
    let next = highest.map(|g| g.saturating_add(1)).unwrap_or(0);
    create_generation(storage, owner, conversation_id, next, now_iso, reason)
}

/// Every generation of one conversation, newest first — retired ones included, so a browser still
/// reading an older generation is answerable under the key it holds.
pub fn all_generations(storage: &Storage, owner: Owner<'_>, conversation_id: &str) -> Result<Vec<StoredRecordKey>, RecordStoreError> {
    let conn = storage.conn();
    let mut stmt = conn.prepare(
        "SELECT key_generation, key_blob, retired_at FROM tracker_record_keys
          WHERE origin = ?1 AND account_user_id = ?2 AND conversation_id = ?3
          ORDER BY key_generation DESC",
    )?;
    let rows = stmt
        .query_map(rusqlite::params![owner.origin, owner.account, conversation_id], |r| {
            Ok((r.get::<_, u32>(0)?, r.get::<_, Vec<u8>>(1)?, r.get::<_, Option<String>>(2)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (generation, blob, retired) in rows {
        let (retired_at, retired_by) = match retired {
            None => (None, None),
            Some(text) => match text.strip_suffix(REVOCATION_MARK) {
                Some(at) => (Some(at.to_string()), Some(RetireReason::Revocation)),
                None => (Some(text), Some(RetireReason::Ordinary)),
            },
        };
        out.push(StoredRecordKey {
            conversation_id: conversation_id.to_string(),
            key_generation: generation,
            key: open(storage, owner, conversation_id, generation, &blob)?,
            retired_at,
            retired_by,
        });
    }
    Ok(out)
}

/// Hands out the next AEAD nonce counter for a relayed command under one record key generation.
///
/// **Persisted, and that is the whole point.** A relayed command travels under keys derived from the
/// conversation's record key ([`super::crypto::derive_command_keys`]), and a record key outlives the
/// process; a counter kept in memory would restart at 0 against a key that did not, and the first
/// relayed answer after every restart would reuse `(key, direction ‖ 0)` — plaintext XOR and tag
/// forgery in GCM. Read-and-increment in one statement, so two callers cannot be handed one value; a
/// rotation is a new row, so a new key starts a new counter.
pub fn take_command_seq(storage: &Storage, owner: Owner<'_>, conversation_id: &str, key_generation: u32) -> Result<u64, RecordStoreError> {
    let conn = storage.conn();
    conn.execute(
        "INSERT OR IGNORE INTO tracker_record_command_seq (origin, account_user_id, conversation_id, key_generation, next_seq)
         VALUES (?1, ?2, ?3, ?4, 0)",
        rusqlite::params![owner.origin, owner.account, conversation_id, key_generation],
    )?;
    let taken: i64 = conn.query_row(
        "UPDATE tracker_record_command_seq SET next_seq = next_seq + 1
          WHERE origin = ?1 AND account_user_id = ?2 AND conversation_id = ?3 AND key_generation = ?4
      RETURNING next_seq - 1",
        rusqlite::params![owner.origin, owner.account, conversation_id, key_generation],
        |row| row.get(0),
    )?;
    Ok(taken as u64)
}

/// Every conversation of one account that has a record key — what revocation rotates and what a new
/// browser is handed keys for.
pub fn keyed_conversations(storage: &Storage, owner: Owner<'_>) -> Result<Vec<String>, RecordStoreError> {
    let conn = storage.conn();
    let mut stmt = conn.prepare(
        "SELECT DISTINCT conversation_id FROM tracker_record_keys
          WHERE origin = ?1 AND account_user_id = ?2 ORDER BY conversation_id",
    )?;
    let rows = stmt.query_map(rusqlite::params![owner.origin, owner.account], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::context::RuntimeContext;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    const A: &str = "https://records-a.example.com";
    const B: &str = "https://records-b.example.com";
    const NOW: &str = "2026-09-12T00:00:00.000Z";
    const ALICE: Owner<'static> = Owner { origin: A, account: "alice" };

    fn ctx() -> InMemoryRuntimeContext {
        let ctx = InMemoryRuntimeContext::new();
        ctx.register_deployment(A);
        ctx.register_deployment(B);
        ctx
    }

    #[test]
    fn the_first_read_makes_a_key_and_the_second_reads_the_same_one() {
        let ctx = ctx();
        let storage = ctx.storage().unwrap();
        let first = current_key(&storage, ALICE, "conv_1", NOW).unwrap();
        let second = current_key(&storage, ALICE, "conv_1", NOW).unwrap();
        assert_eq!(first.key_generation, 0);
        assert_eq!(first.key.as_bytes(), second.key.as_bytes(), "one generation has one key");
    }

    #[test]
    fn a_record_key_is_sealed_in_the_file() {
        let ctx = ctx();
        let storage = ctx.storage().unwrap();
        let stored = current_key(&storage, ALICE, "conv_1", NOW).unwrap();
        let blob: Vec<u8> = storage.conn().query_row("SELECT key_blob FROM tracker_record_keys", [], |r| r.get(0)).unwrap();
        assert!(!blob.windows(32).any(|w| w == stored.key.as_bytes()));
    }

    #[test]
    fn rotation_adds_a_generation_retires_the_old_one_and_never_reuses_a_number() {
        let ctx = ctx();
        let storage = ctx.storage().unwrap();
        let gen0 = current_key(&storage, ALICE, "conv_1", NOW).unwrap();
        let gen1 = rotate(&storage, ALICE, "conv_1", NOW, RetireReason::Ordinary).unwrap();
        assert_eq!(gen1.key_generation, 1);
        assert_ne!(gen0.key.as_bytes(), gen1.key.as_bytes());
        assert_eq!(live_key(&storage, ALICE, "conv_1").unwrap().unwrap().key_generation, 1);
        let all = all_generations(&storage, ALICE, "conv_1").unwrap();
        assert_eq!(all.iter().map(|g| g.key_generation).collect::<Vec<_>>(), vec![1, 0]);
        assert_eq!(all[1].retired_at.as_deref(), Some(NOW));
        assert_eq!(all[1].retired_by, Some(RetireReason::Ordinary));
        assert_eq!(rotate(&storage, ALICE, "conv_1", NOW, RetireReason::Revocation).unwrap().key_generation, 2);
        // The reason is kept beside the time, which reads back unchanged.
        let all = all_generations(&storage, ALICE, "conv_1").unwrap();
        assert_eq!((all[1].retired_at.as_deref(), all[1].retired_by), (Some(NOW), Some(RetireReason::Revocation)));
        assert_eq!(all[0].retired_by, None);
    }

    /// Two servers, and two accounts of one server, keep their own keys for the same conversation id
    /// — the control envelope `-` above all, which every account uses.
    #[test]
    fn servers_and_accounts_keep_their_own_keys() {
        let ctx = ctx();
        let storage = ctx.storage().unwrap();
        let bob = Owner { origin: A, account: "bob" };
        let other = Owner { origin: B, account: "alice" };
        let a = current_key(&storage, ALICE, "-", NOW).unwrap();
        let b = current_key(&storage, bob, "-", NOW).unwrap();
        let c = current_key(&storage, other, "-", NOW).unwrap();
        assert_ne!(a.key.as_bytes(), b.key.as_bytes());
        assert_ne!(a.key.as_bytes(), c.key.as_bytes());
        rotate(&storage, ALICE, "-", NOW, RetireReason::Ordinary).unwrap();
        assert_eq!(live_key(&storage, bob, "-").unwrap().unwrap().key_generation, 0);
        assert_eq!(keyed_conversations(&storage, ALICE).unwrap(), vec!["-".to_string()]);
    }

    #[test]
    fn the_command_counter_never_repeats_and_restarts_with_a_new_generation() {
        let ctx = ctx();
        let storage = ctx.storage().unwrap();
        let taken: Vec<u64> = (0..3).map(|_| take_command_seq(&storage, ALICE, "conv_1", 0).unwrap()).collect();
        assert_eq!(taken, vec![0, 1, 2]);
        assert_eq!(take_command_seq(&storage, ALICE, "conv_1", 1).unwrap(), 0);
        assert_eq!(take_command_seq(&storage, Owner { origin: A, account: "bob" }, "conv_1", 0).unwrap(), 0);
    }
}
