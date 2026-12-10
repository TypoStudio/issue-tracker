//! What this computer keeps about its connections to tracker servers (IST-122 T3): one row per
//! connected `(server, account)` — the v1 app's `enrollments` (`desktop/src-tauri/src/auth/enrollment.rs`)
//! — and the servers whose windows may not connect on their own (v1 `window_auto_connect_off`,
//! `runtime/deployments.rs::auto_connect`). Schema step 1001 (plan §5.4).
//!
//! The account's credential is not here: it is the base's per-account slot
//! (`RuntimeContext::account_token`, `login-token/<account>` under the server's scope), which is what
//! every caller that acts as that account reads.
//!
//! An in-memory mirror of the rows answers the per-frame question (`ServerTrust::holds`) without the
//! store: it is loaded at startup ([`load_all`]) and moves with every write here.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use crate::runtime::context::RuntimeContext;
use crate::storage::db::Migration;
use crate::storage::secrets::SecretScope;

const TABLE: &str = "tracker_enrollments";

/// The credential-store entry (under the server's scope, `<name>/<account>`) that marks a row the
/// store refused to delete: [`load_all`] never loads it. Kept beside the account's token rather than in
/// the database, because it is written exactly when the database failed.
const NAME_REMOVED: &str = "tracker-removed";

fn tombstone(account: &str) -> String {
    format!("{NAME_REMOVED}/{account}")
}

/// Schema step 1001. `tracker_enrollments` goes with its origin's row. `tracker_window_prefs` does
/// not reference `origins`: an opt-out has to outlive the server's removal from the app, which is one
/// of the things that sets it (v1 `window_auto_connect_off` had no foreign key for the same reason).
pub const MIGRATION: Migration = Migration {
    version: 1001,
    sql: "CREATE TABLE tracker_enrollments (
    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    account_user_id TEXT NOT NULL,
    device_id       TEXT NOT NULL,
    record_blob     BLOB NOT NULL,
    enrolled_at     TEXT NOT NULL,
    PRIMARY KEY (origin, account_user_id)
);
CREATE TABLE tracker_window_prefs (
    origin           TEXT PRIMARY KEY NOT NULL,
    auto_connect_off INTEGER NOT NULL,
    reason           TEXT NOT NULL,
    set_at           TEXT NOT NULL
);",
};

/// One connected account on one server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Enrolled {
    pub origin: String,
    pub account_user_id: String,
    /// What the server knows this computer by, for this account.
    pub device_id: String,
    /// The organisation the device was registered for — the lease is taken for it (`X-Org-Id`).
    pub org_id: String,
}

/// The sealed part of a row: business data.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(default)]
    org_id: String,
}

/// Why a server's windows may not connect on their own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OptOut {
    /// The person ended the connection (this page's 연결 해제, or removing the server in the app).
    Disconnected,
    /// The server revoked this computer, or the account lost the organisation. 다시 인증 필요.
    Revoked,
}

impl OptOut {
    fn as_str(self) -> &'static str {
        match self {
            OptOut::Disconnected => "disconnected",
            OptOut::Revoked => "revoked",
        }
    }
}

fn mirror() -> &'static Mutex<HashMap<(String, String), Enrolled>> {
    static MIRROR: OnceLock<Mutex<HashMap<(String, String), Enrolled>>> = OnceLock::new();
    MIRROR.get_or_init(Default::default)
}

fn storage_error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Writes (or replaces) the row of `(origin, account)`. The origin's row must exist.
pub fn record(ctx: &dyn RuntimeContext, row: &Enrolled) -> Result<(), String> {
    // A new registration supersedes a removal the store once refused; if the mark cannot be lifted,
    // the row would not load after a restart, so it is not written as if it would.
    ctx.secrets()
        .delete(SecretScope::Deployment(&row.origin), &tombstone(&row.account_user_id))
        .map_err(storage_error)?;
    let storage = ctx.storage().map_err(storage_error)?;
    let body = serde_json::to_vec(&Record { org_id: row.org_id.clone() }).map_err(storage_error)?;
    let blob = storage
        .encrypt_blob(TABLE, "record_blob", &[&row.origin, &row.account_user_id], &body)
        .map_err(storage_error)?;
    storage
        .conn()
        .execute(
            "INSERT INTO tracker_enrollments (origin, account_user_id, device_id, record_blob, enrolled_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (origin, account_user_id) DO UPDATE SET
                 device_id = excluded.device_id, record_blob = excluded.record_blob, enrolled_at = excluded.enrolled_at",
            rusqlite::params![row.origin, row.account_user_id, row.device_id, blob, now_iso()],
        )
        .map_err(storage_error)?;
    if let Ok(mut map) = mirror().lock() {
        map.insert((row.origin.clone(), row.account_user_id.clone()), row.clone());
    }
    Ok(())
}

/// The rows of one server, from the store.
pub fn of_origin(ctx: &dyn RuntimeContext, origin: &str) -> Result<Vec<Enrolled>, String> {
    Ok(rows(ctx)?.into_iter().filter(|row| row.origin == origin).collect())
}

/// `(origin, account)`'s row, from the store.
pub fn find(ctx: &dyn RuntimeContext, origin: &str, account: &str) -> Option<Enrolled> {
    of_origin(ctx, origin).ok()?.into_iter().find(|row| row.account_user_id == account)
}

fn rows(ctx: &dyn RuntimeContext) -> Result<Vec<Enrolled>, String> {
    let storage = ctx.storage().map_err(storage_error)?;
    let mut statement = storage
        .conn()
        .prepare("SELECT origin, account_user_id, device_id, record_blob FROM tracker_enrollments ORDER BY origin, account_user_id")
        .map_err(storage_error)?;
    let raw: Vec<(String, String, String, Vec<u8>)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .map_err(storage_error)?
        .collect::<Result<_, _>>()
        .map_err(storage_error)?;
    let mut out = Vec::new();
    for (origin, account_user_id, device_id, blob) in raw {
        // A row that cannot be opened is no connection: refusing it is the outcome design §7.2 asks
        // for, and the next registration of that account replaces it.
        let Ok(bytes) = storage.decrypt_blob(TABLE, "record_blob", &[&origin, &account_user_id], &blob) else {
            eprintln!("[relay] 서버 연결 기록을 열 수 없어 건너뜁니다");
            continue;
        };
        let record: Record = serde_json::from_slice(&bytes).unwrap_or_default();
        out.push(Enrolled { origin, account_user_id, device_id, org_id: record.org_id });
    }
    Ok(out)
}

/// Every row, read into the mirror. What startup calls; answers the rows. A row a removal could not
/// delete ([`remove`]) is skipped ([`loadable`]).
pub fn load_all(ctx: &dyn RuntimeContext) -> Result<Vec<Enrolled>, String> {
    let all = loadable(ctx)?;
    if let Ok(mut map) = mirror().lock() {
        map.clear();
        for row in &all {
            map.insert((row.origin.clone(), row.account_user_id.clone()), row.clone());
        }
    }
    Ok(all)
}

/// The rows a start may load: every row but the ones a removal could not delete ([`remove`]), which
/// are deleted now when the store lets them.
fn loadable(ctx: &dyn RuntimeContext) -> Result<Vec<Enrolled>, String> {
    let mut all = rows(ctx)?;
    all.retain(|row| {
        let scope = SecretScope::Deployment(&row.origin);
        let name = tombstone(&row.account_user_id);
        match ctx.secrets().get(scope, &name) {
            Ok(None) => return true,
            Ok(Some(_)) => {}
            // Nothing can say whether it was removed: not a connection to start on.
            Err(e) => {
                eprintln!("[relay] 서버 연결 기록의 상태를 확인하지 못해 건너뜁니다: {e}");
                return false;
            }
        }
        match delete_rows(ctx, &row.origin, Some(&row.account_user_id)) {
            Ok(()) => {
                if let Err(e) = ctx.secrets().delete(scope, &name) {
                    eprintln!("[relay] 지운 서버 연결 기록의 표시를 지우지 못했습니다: {e}");
                }
            }
            Err(e) => eprintln!("[relay] 끝난 서버 연결 기록을 아직 지우지 못했습니다: {e}"),
        }
        false
    });
    Ok(all)
}

/// A removal the store refused. The rows went from memory all the same — nothing in this process holds
/// them — and each is marked so the next start does not load it either ([`load_all`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unremoved {
    pub rows: Vec<Enrolled>,
    pub error: String,
}

fn delete_rows(ctx: &dyn RuntimeContext, origin: &str, account: Option<&str>) -> Result<(), String> {
    let storage = ctx.storage().map_err(storage_error)?;
    match account {
        Some(account) => storage.conn().execute(
            "DELETE FROM tracker_enrollments WHERE origin = ?1 AND account_user_id = ?2",
            rusqlite::params![origin, account],
        ),
        None => storage
            .conn()
            .execute("DELETE FROM tracker_enrollments WHERE origin = ?1", rusqlite::params![origin]),
    }
    .map(|_| ())
    .map_err(storage_error)
}

/// Deletes `(origin, account)`'s row, or every row of `origin` when `account` is `None` — from the store
/// first, then from memory. Answers the rows that went (from the mirror, so a removal whose cascade
/// already took the rows still learns which accounts there were). When the store refuses, the rows
/// still leave memory, each is marked so it never loads again, and the refusal is the error.
pub fn remove(ctx: &dyn RuntimeContext, origin: &str, account: Option<&str>) -> Result<Vec<Enrolled>, Unremoved> {
    let deleted = delete_rows(ctx, origin, account);
    let gone: Vec<Enrolled> = mirror()
        .lock()
        .map(|mut map| {
            let keys: Vec<(String, String)> = map
                .keys()
                .filter(|(o, a)| o == origin && account.is_none_or(|want| want == a))
                .cloned()
                .collect();
            keys.iter().filter_map(|k| map.remove(k)).collect()
        })
        .unwrap_or_default();
    let Err(mut error) = deleted else {
        return Ok(gone);
    };
    for row in &gone {
        if let Err(e) = ctx.secrets().put(SecretScope::Deployment(origin), &tombstone(&row.account_user_id), "1") {
            error = format!("{error}; not marked either: {e}");
        }
    }
    Err(Unremoved { rows: gone, error })
}

/// Whether `(origin, account)` is connected, from memory — the per-frame answer.
pub fn holds(origin: &str, account: &str) -> bool {
    mirror()
        .lock()
        .map(|map| map.contains_key(&(origin.to_string(), account.to_string())))
        .unwrap_or(false)
}

/// `(origin, account)`'s connection, from memory: what a browser approved as that account acts
/// through (`tracker::pairing::approvals`).
pub fn connection_of(origin: &str, account: &str) -> Option<Enrolled> {
    mirror().lock().ok()?.get(&(origin.to_string(), account.to_string())).cloned()
}

/// Every connection in memory.
pub fn connections() -> Vec<Enrolled> {
    mirror().lock().map(|map| map.values().cloned().collect()).unwrap_or_default()
}

/// Whether any account of `origin` is connected, from memory.
pub fn any_of(origin: &str) -> bool {
    mirror()
        .lock()
        .map(|map| map.keys().any(|(o, _)| o == origin))
        .unwrap_or(false)
}

/// The connected accounts of `origin`, from memory.
pub fn accounts_of(origin: &str) -> Vec<String> {
    let mut out: Vec<String> = mirror()
        .lock()
        .map(|map| map.keys().filter(|(o, _)| o == origin).map(|(_, a)| a.clone()).collect())
        .unwrap_or_default();
    out.sort();
    out
}

/// Opt-outs the store refused to write, held for the life of the process so that refusal does not
/// let the server's windows connect on their own (`set_opt_out`).
fn unwritten_opt_outs() -> &'static Mutex<HashMap<String, OptOut>> {
    static UNWRITTEN: OnceLock<Mutex<HashMap<String, OptOut>>> = OnceLock::new();
    UNWRITTEN.get_or_init(Default::default)
}

/// Why `origin`'s windows may not connect on their own, or `None` when they may. A store that cannot
/// be read answers "may not": a registration must not start on a fact nobody could check.
pub fn opt_out(ctx: &dyn RuntimeContext, origin: &str) -> Option<OptOut> {
    if let Some(held) = unwritten_opt_outs().lock().ok().and_then(|map| map.get(origin).copied()) {
        return Some(held);
    }
    let Ok(storage) = ctx.storage() else {
        return Some(OptOut::Disconnected);
    };
    let reason: Option<String> = match storage
        .conn()
        .query_row(
            "SELECT reason FROM tracker_window_prefs WHERE origin = ?1 AND auto_connect_off = 1",
            [origin],
            |row| row.get(0),
        )
        .optional()
    {
        Ok(reason) => reason,
        Err(_) => return Some(OptOut::Disconnected),
    };
    reason.map(|r| if r == OptOut::Revoked.as_str() { OptOut::Revoked } else { OptOut::Disconnected })
}

/// Sets the opt-out of `origin` (`Some`) or clears it (`None`). An opt-out the store refuses still
/// holds in this process (and the error says it will not survive a restart); a clear the store
/// refuses leaves the opt-out standing.
pub fn set_opt_out(ctx: &dyn RuntimeContext, origin: &str, opt_out: Option<OptOut>) -> Result<(), String> {
    let written = ctx.storage().map_err(storage_error).and_then(|storage| {
        match opt_out {
            Some(why) => storage.conn().execute(
                "INSERT INTO tracker_window_prefs (origin, auto_connect_off, reason, set_at) VALUES (?1, 1, ?2, ?3)
                 ON CONFLICT (origin) DO UPDATE SET auto_connect_off = 1, reason = excluded.reason, set_at = excluded.set_at",
                rusqlite::params![origin, why.as_str(), now_iso()],
            ),
            None => storage
                .conn()
                .execute("DELETE FROM tracker_window_prefs WHERE origin = ?1", [origin]),
        }
        .map(|_| ())
        .map_err(storage_error)
    });
    if let Ok(mut held) = unwritten_opt_outs().lock() {
        match (&written, opt_out) {
            (Err(_), Some(why)) => {
                held.insert(origin.to_string(), why);
            }
            (Ok(()), _) => {
                held.remove(origin);
            }
            (Err(_), None) => {}
        }
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    const A: &str = "https://store-a.example.com";

    fn row(origin: &str, account: &str) -> Enrolled {
        Enrolled { origin: origin.into(), account_user_id: account.into(), device_id: format!("dev_{account}"), org_id: "org_1".into() }
    }

    #[test]
    fn a_row_is_sealed_mirrored_and_goes_with_its_origin() {
        let ctx = InMemoryRuntimeContext::new();
        ctx.register_deployment(A);
        record(&ctx, &row(A, "alice@store.test")).unwrap();
        record(&ctx, &row(A, "bob@store.test")).unwrap();
        assert!(holds(A, "alice@store.test") && any_of(A));
        assert_eq!(find(&ctx, A, "alice@store.test"), Some(row(A, "alice@store.test")));
        // The organisation is not in the clear.
        let raw: Vec<u8> = ctx
            .storage()
            .unwrap()
            .conn()
            .query_row("SELECT record_blob FROM tracker_enrollments WHERE account_user_id = 'alice@store.test'", [], |r| r.get(0))
            .unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("org_1"));

        let gone = remove(&ctx, A, Some("alice@store.test")).unwrap();
        assert_eq!(gone, vec![row(A, "alice@store.test")]);
        assert!(!holds(A, "alice@store.test") && holds(A, "bob@store.test"));
        assert_eq!(accounts_of(A), vec!["bob@store.test".to_string()]);
        assert_eq!(remove(&ctx, A, None).unwrap().len(), 1);
        assert!(!any_of(A));
        assert!(of_origin(&ctx, A).unwrap().is_empty());
    }

    /// The store refuses the delete: the row still leaves memory, the error says so, and the next
    /// start neither loads it nor keeps it once the store lets go — and a new registration of the
    /// account is not held back by the old mark.
    #[test]
    fn a_removal_the_store_refuses_ends_the_row_now_and_after_a_restart() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://store-c.example.com";
        ctx.register_deployment(origin);
        record(&ctx, &row(origin, "alice@store.test")).unwrap();
        record(&ctx, &row(origin, "bob@store.test")).unwrap();
        let refuse = |on: bool| {
            let sql = if on {
                "CREATE TRIGGER refuse_delete BEFORE DELETE ON tracker_enrollments BEGIN SELECT RAISE(ABORT, 'refused'); END;"
            } else {
                "DROP TRIGGER refuse_delete;"
            };
            ctx.storage().unwrap().conn().execute_batch(sql).unwrap();
        };

        refuse(true);
        let refused = remove(&ctx, origin, Some("alice@store.test")).unwrap_err();
        assert_eq!(refused.rows, vec![row(origin, "alice@store.test")]);
        assert!(refused.error.contains("refused"), "{}", refused.error);
        assert!(!holds(origin, "alice@store.test"), "gone from this process");
        assert_eq!(of_origin(&ctx, origin).unwrap().len(), 2, "the store kept it");

        // A restart (`load_all` reads `loadable`; the mirror it fills is process-wide, so not here),
        // with the store still refusing: alice is not loaded, bob is.
        assert_eq!(loadable(&ctx).unwrap(), vec![row(origin, "bob@store.test")]);
        // And once it lets go, the row is deleted for good.
        refuse(false);
        assert_eq!(loadable(&ctx).unwrap(), vec![row(origin, "bob@store.test")]);
        assert_eq!(of_origin(&ctx, origin).unwrap(), vec![row(origin, "bob@store.test")]);

        // A new registration of a marked account loads again.
        refuse(true);
        let _ = remove(&ctx, origin, Some("bob@store.test")).unwrap_err();
        refuse(false);
        record(&ctx, &row(origin, "bob@store.test")).unwrap();
        assert_eq!(loadable(&ctx).unwrap(), vec![row(origin, "bob@store.test")]);
        remove(&ctx, origin, None).unwrap();
    }

    /// An opt-out the store refuses to write still holds in this process, and the caller is told.
    #[test]
    fn an_opt_out_the_store_refuses_still_holds() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://store-d.example.com";
        let conn = || ctx.storage().unwrap();
        conn().conn().execute_batch(
            "CREATE TRIGGER refuse_opt_out BEFORE INSERT ON tracker_window_prefs BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        ).unwrap();
        assert!(set_opt_out(&ctx, origin, Some(OptOut::Revoked)).is_err());
        assert_eq!(opt_out(&ctx, origin), Some(OptOut::Revoked));
        conn().conn().execute_batch("DROP TRIGGER refuse_opt_out;").unwrap();
        set_opt_out(&ctx, origin, None).unwrap();
        assert_eq!(opt_out(&ctx, origin), None);
    }

    #[test]
    fn the_opt_out_outlives_the_server_and_says_why() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://store-b.example.com";
        assert_eq!(opt_out(&ctx, origin), None, "a server never heard of may connect");
        set_opt_out(&ctx, origin, Some(OptOut::Disconnected)).unwrap();
        assert_eq!(opt_out(&ctx, origin), Some(OptOut::Disconnected));
        set_opt_out(&ctx, origin, Some(OptOut::Revoked)).unwrap();
        assert_eq!(opt_out(&ctx, origin), Some(OptOut::Revoked));
        set_opt_out(&ctx, origin, None).unwrap();
        assert_eq!(opt_out(&ctx, origin), None);
    }
}
