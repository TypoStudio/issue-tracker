//! Prompt templates, per origin (IST-122 L) — ported from the v1 app's
//! `desktop/src-tauri/src/runtime/templates.rs`.
//!
//! The shipped text is in the binary (`include_str!`); an origin's own edit wins over it. v1 kept the
//! edit as a file per server; here it is a row of `tracker_templates` (schema step [`MIGRATION`]),
//! keyed by origin and kind, its body sealed with the storage key like every other work field, and
//! gone with the origin (`ON DELETE CASCADE`).
//!
//! The page fills the placeholders itself (`agentPrompt.renderTemplate` in the web), so the app only
//! stores and answers the text — v1's `render` and `truncate_to_tokens` served its job runner and come
//! back with that, if it needs them.

use rusqlite::OptionalExtension;

use crate::runtime::context::RuntimeContext;
use crate::storage::db::Migration;

/// The only kind. v1 once had a `design` one; that is now something to ask for in the conversation.
pub const KIND_EXECUTE: &str = "execute";

const DEFAULT_EXECUTE: &str = include_str!("templates/execute.md");

/// The table, as named in the blob's associated data.
const TABLE: &str = "tracker_templates";

/// Schema step 1002, the number plan §5.4 reserves for this stage (feature steps sit at 1001 and up,
/// clear of the base's own numbers).
pub const MIGRATION: Migration = Migration {
    version: 1002,
    sql: "CREATE TABLE tracker_templates (
    origin     TEXT NOT NULL REFERENCES origins(origin) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    body_blob  BLOB NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (origin, kind)
);",
};

/// The built-in text for a kind, ignoring whatever the origin saved — what a settings screen offers
/// as "load the default". An unknown kind is refused before anything is read or written.
pub fn default_text(kind: &str) -> Result<&'static str, String> {
    match kind {
        KIND_EXECUTE => Ok(DEFAULT_EXECUTE),
        _ => Err(format!("unknown template kind: {kind}")),
    }
}

/// The kind a `templateId` names: `tpl_execute` and `execute` are both the `execute` template (v1
/// took either; the web sends the bare kind).
pub fn kind_of(template_id: &str) -> &str {
    template_id.strip_prefix("tpl_").unwrap_or(template_id)
}

/// Every kind this build ships, and whether `origin` saved its own copy of it.
pub fn list(ctx: &dyn RuntimeContext, origin: &str) -> Result<Vec<(&'static str, bool)>, String> {
    [KIND_EXECUTE]
        .into_iter()
        .map(|kind| Ok((kind, stored(ctx, origin, kind)?.is_some())))
        .collect()
}

/// `origin`'s text for `kind`: its own edit, else the shipped one.
pub fn read(ctx: &dyn RuntimeContext, origin: &str, kind: &str) -> Result<String, String> {
    let default = default_text(kind)?;
    Ok(stored(ctx, origin, kind)?.unwrap_or_else(|| default.to_string()))
}

/// Saves `origin`'s own text for `kind`.
pub fn write(ctx: &dyn RuntimeContext, origin: &str, kind: &str, body: &str) -> Result<(), String> {
    default_text(kind)?;
    let storage = ctx.storage().map_err(|e| e.to_string())?;
    let blob = storage
        .encrypt_blob(TABLE, "body_blob", &[origin, kind], body.as_bytes())
        .map_err(|e| e.to_string())?;
    storage
        .conn()
        .execute(
            "INSERT INTO tracker_templates (origin, kind, body_blob, updated_at)
             VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT (origin, kind) DO UPDATE SET body_blob = excluded.body_blob, updated_at = excluded.updated_at",
            rusqlite::params![origin, kind, blob],
        )
        .map_err(|e| format!("save template: {e}"))?;
    Ok(())
}

/// The saved text, if `origin` has one. A row this build cannot open is an error, not the default:
/// answering the shipped text would hide that the edit is there.
fn stored(ctx: &dyn RuntimeContext, origin: &str, kind: &str) -> Result<Option<String>, String> {
    let storage = ctx.storage().map_err(|e| e.to_string())?;
    let blob: Option<Vec<u8>> = storage
        .conn()
        .query_row(
            "SELECT body_blob FROM tracker_templates WHERE origin = ?1 AND kind = ?2",
            rusqlite::params![origin, kind],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read template: {e}"))?;
    let Some(blob) = blob else { return Ok(None) };
    let bytes = storage
        .decrypt_blob(TABLE, "body_blob", &[origin, kind], &blob)
        .map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map(Some).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    /// RLY-5-118 / IST-114, as v1 pinned it: the shipped instruction puts the issue on its own
    /// branch, made from the main branch, before any change, and stops over unrelated work.
    #[test]
    fn the_work_instruction_puts_the_issue_on_its_own_branch() {
        let instruction = &DEFAULT_EXECUTE[DEFAULT_EXECUTE.find("## 작업 지시").expect("instruction")..];
        assert!(instruction.contains("git switch -c feature/{{issue.code}}-<슬러그> <메인 브랜치>"), "{instruction}");
        assert!(!instruction.contains("현재 브랜치에서 새로 만들어"), "{instruction}");
        assert!(instruction.contains("refs/remotes/origin/HEAD"), "{instruction}");
        let branch = instruction.find("feature/{{issue.code}}").unwrap();
        let apply = instruction.find("필요한 변경을 적용한다").expect("the apply step");
        assert!(branch < apply);
        assert!(instruction.contains("무관한 커밋되지 않은 변경"));
    }

    #[test]
    fn an_unknown_kind_is_refused_before_anything_is_read() {
        assert!(default_text("execute").is_ok());
        assert!(default_text("design").is_err());
        assert!(default_text("../../runners").is_err());
        let ctx = InMemoryRuntimeContext::new();
        ctx.register_deployment("https://a.test");
        assert!(read(&ctx, "https://a.test", "design").is_err());
        assert!(write(&ctx, "https://a.test", "design", "x").is_err());
    }

    #[test]
    fn a_template_id_names_its_kind_with_or_without_the_prefix() {
        assert_eq!(kind_of("tpl_execute"), "execute");
        assert_eq!(kind_of("execute"), "execute");
    }

    /// Per origin: one origin's edit is not another's, an origin that has not edited it reads the
    /// shipped text, a second save replaces the first, and the edit goes with its origin.
    #[test]
    fn each_origin_keeps_its_own_edit() {
        let ctx = InMemoryRuntimeContext::new();
        let (a, b) = ("https://a.test", "https://b.test");
        ctx.register_deployment(a);
        ctx.register_deployment(b);

        assert_eq!(read(&ctx, a, KIND_EXECUTE).unwrap(), DEFAULT_EXECUTE);
        assert_eq!(list(&ctx, a).unwrap(), [(KIND_EXECUTE, false)]);

        write(&ctx, a, KIND_EXECUTE, "A의 템플릿").unwrap();
        write(&ctx, a, KIND_EXECUTE, "A의 두 번째 템플릿").unwrap();
        assert_eq!(read(&ctx, a, KIND_EXECUTE).unwrap(), "A의 두 번째 템플릿");
        assert_eq!(list(&ctx, a).unwrap(), [(KIND_EXECUTE, true)]);
        assert_eq!(read(&ctx, b, KIND_EXECUTE).unwrap(), DEFAULT_EXECUTE, "B must not see A's edit");
        assert_eq!(list(&ctx, b).unwrap(), [(KIND_EXECUTE, false)]);

        // Sealed: the body is not in the row as text.
        let storage = ctx.storage().unwrap();
        let raw: Vec<u8> = storage
            .conn()
            .query_row("SELECT body_blob FROM tracker_templates WHERE origin = ?1", [a], |r| r.get(0))
            .unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("두 번째"));
        storage.conn().execute("DELETE FROM origins WHERE origin = ?1", [a]).unwrap();
        drop(storage);
        assert_eq!(list(&ctx, b).unwrap(), [(KIND_EXECUTE, false)]);
        let left: i64 = ctx
            .storage()
            .unwrap()
            .conn()
            .query_row("SELECT COUNT(*) FROM tracker_templates", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "the edit goes with its origin");
    }
}
