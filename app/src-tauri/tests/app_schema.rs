//! The store as this app composes it: the base's schema steps, and the app's own feature's three —
//! step 1001, the tracker's server connections (`tracker::server::MIGRATION`, IST-122 T3), step
//! 1002, its templates table (`tracker::templates::MIGRATION`, IST-122 L), and step 1003, its
//! browsers, record keys, shares and relay queue (`tracker::records::MIGRATION`, IST-122 R).
//!
//! `fixtures/schema-v4.tsv` is `sqlite_master` of a fresh database made by the template's build in
//! which the base's migration list still held its sample's steps (v1–v4), and `fixtures/schema-v5.tsv`
//! is the template's today, which differs from it in the one table v5 changed. This app's schema is
//! the latter without the sample's table and its indexes, plus the tracker's table: a fresh
//! database, or one left at an earlier base step, must come out exactly like it, with its rows, and
//! record the base's three versions and the feature's three.

use std::path::Path;

use ari_base_lib::storage::db::{self, Migration, BASE_MIGRATIONS, DB_FILE_NAME};
use rusqlite::Connection;

const BEFORE_THE_SPLIT: &str = include_str!("fixtures/schema-v4.tsv");

/// The template's schema today: v5 (security review S-47) sealed the last two plaintext columns of
/// `permissions`, and nothing else moved ([`v5_changes_only_the_permissions_table`]).
const TEMPLATE_TODAY: &str = include_str!("fixtures/schema-v5.tsv");

/// The template's sample's table, whose rows in the fixtures this app does not have.
const SAMPLE_TABLE: &str = "notes";

/// The rows the app's feature adds to `sqlite_master`: its server connections' two tables (step 1001),
/// its templates table (step 1002), and the index SQLite makes for each primary key. Written out
/// rather than read off the steps, so a change to a table is a change here too.
const TRACKER_ROWS: &[&str] = &[
    "index\tsqlite_autoindex_tracker_enrollments_1\ttracker_enrollments\t",
    "index\tsqlite_autoindex_tracker_window_prefs_1\ttracker_window_prefs\t",
    "table\ttracker_enrollments\ttracker_enrollments\tCREATE TABLE tracker_enrollments (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    account_user_id TEXT NOT NULL,\\n    device_id       TEXT NOT NULL,\\n    record_blob     BLOB NOT NULL,\\n    enrolled_at     TEXT NOT NULL,\\n    PRIMARY KEY (origin, account_user_id)\\n)",
    "table\ttracker_window_prefs\ttracker_window_prefs\tCREATE TABLE tracker_window_prefs (\\n    origin           TEXT PRIMARY KEY NOT NULL,\\n    auto_connect_off INTEGER NOT NULL,\\n    reason           TEXT NOT NULL,\\n    set_at           TEXT NOT NULL\\n)",
    "index\tsqlite_autoindex_tracker_templates_1\ttracker_templates\t",
    "table\ttracker_templates\ttracker_templates\tCREATE TABLE tracker_templates (\\n    origin     TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    kind       TEXT NOT NULL,\\n    body_blob  BLOB NOT NULL,\\n    updated_at TEXT NOT NULL,\\n    PRIMARY KEY (origin, kind)\\n)",
    // Step 1003 (IST-122 R): browser approvals, record keys and their counter, shares, the relay queue
    // and 원격 접근.
    "index\tsqlite_autoindex_tracker_browser_approvals_1\ttracker_browser_approvals\t",
    "index\tsqlite_autoindex_tracker_outbox_1\ttracker_outbox\t",
    "index\tsqlite_autoindex_tracker_record_command_seq_1\ttracker_record_command_seq\t",
    "index\tsqlite_autoindex_tracker_record_keys_1\ttracker_record_keys\t",
    "index\tsqlite_autoindex_tracker_remote_access_1\ttracker_remote_access\t",
    "index\tsqlite_autoindex_tracker_shares_1\ttracker_shares\t",
    "table\ttracker_browser_approvals\ttracker_browser_approvals\tCREATE TABLE tracker_browser_approvals (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    browser_key_id  TEXT NOT NULL,\\n    account_user_id TEXT NOT NULL,\\n    record_blob     BLOB NOT NULL,\\n    approved_at     TEXT NOT NULL,\\n    revoked_at      TEXT,\\n    PRIMARY KEY (origin, browser_key_id)\\n)",
    "table\ttracker_outbox\ttracker_outbox\tCREATE TABLE tracker_outbox (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    account_user_id TEXT NOT NULL,\\n    seq             INTEGER NOT NULL,\\n    item_blob       BLOB NOT NULL,\\n    size            INTEGER NOT NULL,\\n    queued_at       TEXT NOT NULL,\\n    PRIMARY KEY (origin, account_user_id, seq)\\n)",
    "table\ttracker_record_command_seq\ttracker_record_command_seq\tCREATE TABLE tracker_record_command_seq (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    account_user_id TEXT NOT NULL,\\n    conversation_id TEXT NOT NULL,\\n    key_generation  INTEGER NOT NULL,\\n    next_seq        INTEGER NOT NULL DEFAULT 0,\\n    PRIMARY KEY (origin, account_user_id, conversation_id, key_generation)\\n)",
    "table\ttracker_record_keys\ttracker_record_keys\tCREATE TABLE tracker_record_keys (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    account_user_id TEXT NOT NULL,\\n    conversation_id TEXT NOT NULL,\\n    key_generation  INTEGER NOT NULL,\\n    key_blob        BLOB NOT NULL,\\n    created_at      TEXT NOT NULL,\\n    retired_at      TEXT,\\n    PRIMARY KEY (origin, account_user_id, conversation_id, key_generation)\\n)",
    "table\ttracker_remote_access\ttracker_remote_access\tCREATE TABLE tracker_remote_access (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    account_user_id TEXT NOT NULL,\\n    enabled_at      TEXT NOT NULL,\\n    PRIMARY KEY (origin, account_user_id)\\n)",
    "table\ttracker_shares\ttracker_shares\tCREATE TABLE tracker_shares (\\n    origin          TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,\\n    conversation_id TEXT NOT NULL,\\n    account_user_id TEXT NOT NULL,\\n    shared_at       TEXT NOT NULL,\\n    PRIMARY KEY (origin, conversation_id)\\n)",
];

/// Every schema step a database of this app records.
const VERSIONS: [i64; 6] = [1, 2, 5, 1001, 1002, 1003];

/// The storage key these databases open with.
const KEY: [u8; 32] = [7; 32];

/// The template's today without the sample's table and its indexes.
fn template_without_sample() -> String {
    TEMPLATE_TODAY
        .lines()
        .filter(|line| line.split('\t').nth(2) != Some(SAMPLE_TABLE))
        .map(|line| format!("{line}\n"))
        .collect()
}

/// This app's schema: [`template_without_sample`] and the feature's rows, in `sqlite_master`'s
/// order (type, then name — a tab sorts before any name character, so whole lines sort the same).
fn today() -> String {
    let mut lines: Vec<String> = template_without_sample().lines().map(str::to_string).collect();
    lines.extend(TRACKER_ROWS.iter().map(|row| row.to_string()));
    lines.sort();
    lines.into_iter().map(|line| format!("{line}\n")).collect()
}

/// `sqlite_master` in the fixture's form: type, name, table and SQL, newlines escaped.
fn schema(conn: &Connection) -> String {
    let mut stmt = conn
        .prepare("SELECT type, name, tbl_name, COALESCE(sql, '') FROM sqlite_master ORDER BY type, name")
        .unwrap();
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))
        .unwrap();
    rows.map(|row| {
        let (kind, name, table, sql) = row.unwrap();
        format!("{kind}\t{name}\t{table}\t{}\n", sql.replace('\n', "\\n"))
    })
    .collect()
}

fn versions(conn: &Connection) -> Vec<i64> {
    conn.prepare("SELECT version FROM schema_migrations ORDER BY version")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// A file holding `steps` and nothing else, recorded as an earlier build recorded them.
fn left_at(path: &Path, steps: &[Migration]) {
    let conn = Connection::open(path).unwrap();
    // As `storage::db::migrate` has always made it: `sqlite_master` keeps the text.
    conn.execute_batch(
        "PRAGMA foreign_keys=ON;
         CREATE TABLE schema_migrations (
             version    INTEGER PRIMARY KEY NOT NULL,
             applied_at TEXT NOT NULL
         )",
    )
    .unwrap();
    for step in steps {
        conn.execute_batch(step.sql).unwrap();
        conn.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?1, datetime('now'))", [step.version])
            .unwrap();
    }
    conn.execute(
        "INSERT INTO origins (origin, label, trust_kind, added_at) VALUES ('app://bundled', 'App', 'bundled', '2026-11-01T00:00:00Z')",
        [],
    )
    .unwrap();
}

/// The steps keep the numbers a database on disk records them by: the base's 1, 2 and 5, and the
/// app's feature's 1001, 1002 and 1003 (plan §5.4: feature steps sit at 1001 and up, clear of the base's).
#[test]
fn the_steps_keep_their_numbers() {
    let numbers = |steps: &[Migration]| steps.iter().map(|s| s.version).collect::<Vec<_>>();
    assert_eq!(numbers(BASE_MIGRATIONS), [1, 2, 5]);
    let mut feature = numbers(ari_base_lib::APP_FEATURE.migrations);
    feature.sort_unstable();
    assert_eq!(feature, [1001, 1002, 1003]);
    assert_eq!(numbers(&db::steps(ari_base_lib::APP_FEATURE.migrations).unwrap()), VERSIONS);
}

/// v5 rewrote one table — `permissions`, its two plaintext columns sealed — and left every other
/// table and index as the split left them.
#[test]
fn v5_changes_only_the_permissions_table() {
    let changed: Vec<(&str, &str)> = BEFORE_THE_SPLIT
        .lines()
        .zip(TEMPLATE_TODAY.lines())
        .filter(|(before, today)| before != today)
        .collect();
    assert_eq!(BEFORE_THE_SPLIT.lines().count(), TEMPLATE_TODAY.lines().count());
    assert_eq!(changed.len(), 1, "{changed:?}");
    let (before, today) = changed[0];
    assert!(before.starts_with("table\tpermissions\t") && today.starts_with("table\tpermissions\t"));
    assert!(before.contains("options_json") && before.contains("tool_name "));
    assert!(!today.contains("options_json") && !today.contains("tool_name "), "{today}");
    assert!(today.contains("options_blob BLOB") && today.contains("tool_name_blob BLOB"), "{today}");
}

/// What this app leaves out of the template's schema is the sample's table and its indexes, and
/// nothing else.
#[test]
fn the_apps_schema_is_the_templates_without_the_samples_table() {
    let kept = template_without_sample();
    let dropped: Vec<&str> = TEMPLATE_TODAY.lines().filter(|line| !kept.lines().any(|k| k == *line)).collect();
    let names: Vec<&str> = dropped.iter().map(|line| line.split('\t').nth(1).unwrap()).collect();
    assert_eq!(names, ["notes_by_edit", "notes_by_time", "sqlite_autoindex_notes_1", "notes"], "{dropped:?}");
}

#[test]
fn a_fresh_database_is_todays_schema() {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join(DB_FILE_NAME), &KEY).unwrap();
    assert_eq!(schema(&conn), today());
    assert_eq!(versions(&conn), VERSIONS);
}

/// A database left at v1 or v2 (before S-47) opens into today's schema, keeps its rows, and records
/// each version once. (v5 has a Rust half, so a file is never left at it by SQL alone.)
#[test]
fn a_database_left_at_each_earlier_version_opens_unchanged() {
    let all: Vec<Migration> = db::steps(&[]).unwrap();
    for at in 1..all.len() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DB_FILE_NAME);
        left_at(&path, &all[..at]);
        let conn = db::open(&path, &KEY).unwrap_or_else(|e| panic!("v{}: {e}", all[at - 1].version));
        assert_eq!(schema(&conn), today(), "left at step {at}");
        assert_eq!(versions(&conn), VERSIONS, "left at step {at}");
        let origins: i64 = conn.query_row("SELECT COUNT(*) FROM origins", [], |r| r.get(0)).unwrap();
        assert_eq!(origins, 1, "left at step {at}: its rows survive");
        drop(conn);
        // And a second open changes nothing.
        let conn = db::open(&path, &KEY).unwrap();
        assert_eq!(schema(&conn), today());
        assert_eq!(versions(&conn), VERSIONS);
    }
}

/// A database that records a feature step this build does not have — the template's sample's v3, say
/// — is refused, not opened and migrated around.
#[test]
fn a_database_with_another_features_steps_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(DB_FILE_NAME);
    let other = [Migration { version: 3, sql: "CREATE TABLE cards (origin TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (origin, id));" }];
    drop(db::open_with(&path, &other, &KEY).unwrap());
    assert!(db::open(&path, &KEY).is_err());
}
