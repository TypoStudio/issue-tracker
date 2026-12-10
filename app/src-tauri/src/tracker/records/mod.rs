//! Record keys (IST-122 R1): the keys a conversation's records are sealed under on their way to the
//! server, and the per-browser envelopes that hand them out — the v1 app's `crypto/records.rs` and
//! `storage/records.rs`, kept byte for byte on the wire (the fixtures under
//! `protocol/tracker/fixtures/{records,sas}/` are written by this module's tests and read by the web).
//!
//! - [`crypto`] — the record key, the sealed record, the key envelope, the command keys a relayed
//!   command travels under, the app's long-term agreement key.
//! - [`store`] — one row per `(server, account, conversation, key generation)`, and the persisted
//!   counter a relayed answer's nonce comes from.
//!
//! What v2 changes from v1 is who a key belongs to. A server can have several accounts connected on
//! one computer (IST-75), each with its own registration and device id (`tracker::server`), and a
//! conversation runs as one account. So a key row names the account too: a browser approved as one
//! account is never handed a key of another's conversation, and the control envelope `-` — which
//! every account uses — gets one key per account rather than one key for all of them.
//!
//! Schema step 1003 holds every table of IST-122 R (plan §5.4), the ones of `tracker::pairing`,
//! `tracker::share` and `tracker::relay` included: a step's number cannot be split once it has run.

pub mod crypto;
#[cfg(test)]
pub(crate) mod fixtures;
pub mod store;

use crate::storage::db::Migration;

/// Schema step 1003 (plan §5.4). Every table hangs off its origin, so removing a server takes its
/// approvals, keys, shares and queued uploads with it.
///
/// - `tracker_browser_approvals` — the browsers `<scheme>://pair` approved (v1 `approved_browsers`).
///   The account, the identity key, the pairing, the device and the record agreement claim are sealed
///   in `record_blob` (the account column in its associated data too): none of them is secret, but a
///   row whose key or account a local edit could swap would be an approval nobody gave.
/// - `tracker_record_keys`, `tracker_record_command_seq` — [`store`].
/// - `tracker_shares` — the conversations whose records go to the server (v1 `conversations.shared`).
/// - `tracker_outbox` — sealed records waiting for the server (v1 `outbox`), per account: each
///   account's registration is a device of its own.
/// - `tracker_remote_access` — the accounts whose server may relay another computer's browser here
///   (v1 `deployments.remote_enabled`, off until the person turns it on). `enabled_at` holds the time
///   sealed under the storage key (`relay::remote_access`), so a row written into the file turns
///   nothing on.
pub const MIGRATION: Migration = Migration {
    version: 1003,
    sql: "CREATE TABLE tracker_browser_approvals (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    browser_key_id  TEXT NOT NULL,
    account_user_id TEXT NOT NULL,
    record_blob     BLOB NOT NULL,
    approved_at     TEXT NOT NULL,
    revoked_at      TEXT,
    PRIMARY KEY (origin, browser_key_id)
);
CREATE TABLE tracker_record_keys (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    account_user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    key_generation  INTEGER NOT NULL,
    key_blob        BLOB NOT NULL,
    created_at      TEXT NOT NULL,
    retired_at      TEXT,
    PRIMARY KEY (origin, account_user_id, conversation_id, key_generation)
);
CREATE TABLE tracker_record_command_seq (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    account_user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    key_generation  INTEGER NOT NULL,
    next_seq        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (origin, account_user_id, conversation_id, key_generation)
);
CREATE TABLE tracker_shares (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    account_user_id TEXT NOT NULL,
    shared_at       TEXT NOT NULL,
    PRIMARY KEY (origin, conversation_id)
);
CREATE TABLE tracker_outbox (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    account_user_id TEXT NOT NULL,
    seq             INTEGER NOT NULL,
    item_blob       BLOB NOT NULL,
    size            INTEGER NOT NULL,
    queued_at       TEXT NOT NULL,
    PRIMARY KEY (origin, account_user_id, seq)
);
CREATE TABLE tracker_remote_access (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    account_user_id TEXT NOT NULL,
    enabled_at      TEXT NOT NULL,
    PRIMARY KEY (origin, account_user_id)
);",
};

/// Now, as the rows write it.
pub(crate) fn now_iso(now_ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(now_ms as i64)
        .unwrap_or_else(chrono::Utc::now)
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
