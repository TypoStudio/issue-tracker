//! Copies of the Standalone data folder, taken before anything a source run does could hurt it:
//! switching the server to the source, every update, every agent job on the folder. The last
//! [`KEEP`] stay, in `<standalone>/backups/`, and the run card can put any of them back.
//!
//! The database is files only while its server is stopped, so the caller stops the server first
//! (`commands::with_server_stopped`). A copy is made under a `.partial` name and renamed when whole,
//! so a crash leaves no half backup that looks like one.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::super::package::Layout;

/// Backups kept. Older ones go when a new one is made.
pub const KEEP: usize = 5;
/// Files in the data folder that belong to a running server, not to the data.
const SKIP: [&str; 2] = ["server.lock", "postmaster.pid"];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    /// The folder's name: `<YYYYMMDD-HHMMSS>-<reason>`.
    pub id: String,
    /// `source`, `update`, `agent`, `restore`, `manual`.
    pub reason: String,
    /// RFC 3339.
    pub created_at: String,
    pub bytes: u64,
}

pub fn dir(layout: &Layout) -> PathBuf {
    layout.root().join("backups")
}

/// Whether `id` names a backup folder and nothing else (it comes from the page).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() < 100
        && !id.starts_with('.')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn id_for(now: chrono::DateTime<chrono::Local>, reason: &str) -> String {
    format!("{}-{reason}", now.format("%Y%m%d-%H%M%S"))
}

/// Copies the data folder as a new backup, keeping the last [`KEEP`]. `None` when there is no data
/// yet. The server must not be running. `migrations` are those a source run may have applied to
/// this data, kept beside the copy (`<id>.json`) so a restore knows them again.
pub fn create(layout: &Layout, reason: &str, migrations: &[String]) -> io::Result<Option<Backup>> {
    create_keeping(layout, reason, migrations, KEEP)
}

fn create_keeping(layout: &Layout, reason: &str, migrations: &[String], keep: usize) -> io::Result<Option<Backup>> {
    let data = layout.data();
    if !data.is_dir() {
        return Ok(None);
    }
    let root = dir(layout);
    fs::create_dir_all(&root)?;
    let mut id = id_for(chrono::Local::now(), reason);
    // Two in one second (a restore right after an update): never overwrite.
    let mut n = 2;
    while root.join(&id).exists() {
        id = format!("{}-{n}", id_for(chrono::Local::now(), reason));
        n += 1;
    }
    let partial = root.join(format!("{id}.partial"));
    let _ = fs::remove_dir_all(&partial);
    let bytes = copy_tree(&data, &partial)?;
    fs::write(root.join(format!("{id}.json")), serde_json::to_vec(&Meta { migrations: migrations.to_vec() }).map_err(io::Error::other)?)?;
    fs::rename(&partial, root.join(&id))?;
    prune(layout, keep)?;
    Ok(Some(Backup { id, reason: reason.to_string(), created_at: chrono::Local::now().to_rfc3339(), bytes }))
}

/// What is kept beside a backup.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(default)]
struct Meta {
    migrations: Vec<String>,
}

/// The migrations a backup's data may carry from a source run.
pub fn migrations_of(layout: &Layout, id: &str) -> Vec<String> {
    fs::read(dir(layout).join(format!("{id}.json")))
        .ok()
        .and_then(|b| serde_json::from_slice::<Meta>(&b).ok())
        .unwrap_or_default()
        .migrations
}

/// The backups there are, newest first.
pub fn list(layout: &Layout) -> Vec<Backup> {
    let mut out: Vec<Backup> = fs::read_dir(dir(layout))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let id = e.file_name().into_string().ok()?;
            if !valid_id(&id) {
                return None; // `.partial` and anything else
            }
            let reason = id.splitn(3, '-').nth(2).unwrap_or("").trim_end_matches(|c: char| c.is_ascii_digit() || c == '-').to_string();
            let created_at = chrono::NaiveDateTime::parse_from_str(&id[..15.min(id.len())], "%Y%m%d-%H%M%S")
                .ok()
                .and_then(|t| t.and_local_timezone(chrono::Local).single())
                .map(|t| t.to_rfc3339())
                .unwrap_or_default();
            Some(Backup { bytes: size_of(&e.path()), id, reason, created_at })
        })
        .collect();
    out.sort_by(|a, b| b.id.cmp(&a.id));
    out
}

fn prune(layout: &Layout, keep: usize) -> io::Result<()> {
    for old in list(layout).into_iter().skip(keep) {
        fs::remove_dir_all(dir(layout).join(&old.id))?;
        let _ = fs::remove_file(dir(layout).join(format!("{}.json", old.id)));
    }
    Ok(())
}

/// Puts backup `id` back as the data folder. What is there now is first kept as a backup of its
/// own (`restore`, with `current` as its migrations), so a restore can itself be undone. The server
/// must not be running.
pub fn restore(layout: &Layout, id: &str, current: &[String]) -> io::Result<Option<Backup>> {
    if !valid_id(id) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "backup id"));
    }
    let source = dir(layout).join(id);
    if !source.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, id.to_string()));
    }
    // Pruning must not take the very backup being restored: keep one more for the moment.
    let before = create_keeping(layout, "restore", current, KEEP + 1)?;
    let data = layout.data();
    let incoming = layout.root().join("data.restoring");
    let _ = fs::remove_dir_all(&incoming);
    copy_tree(&source, &incoming)?;
    let outgoing = layout.root().join("data.replaced");
    let _ = fs::remove_dir_all(&outgoing);
    if data.exists() {
        fs::rename(&data, &outgoing)?;
    }
    fs::rename(&incoming, &data)?;
    let _ = fs::remove_dir_all(&outgoing);
    prune(layout, KEEP)?;
    Ok(before)
}

/// Copies a folder tree, answering the bytes copied. Symbolic links are copied as links.
fn copy_tree(from: &Path, to: &Path) -> io::Result<u64> {
    fs::create_dir_all(to)?;
    let mut bytes = 0;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if SKIP.iter().any(|s| name == *s) {
            continue;
        }
        let kind = entry.file_type()?;
        let target = to.join(&name);
        if kind.is_dir() {
            bytes += copy_tree(&entry.path(), &target)?;
        } else if kind.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(entry.path())?, &target)?;
        } else {
            bytes += fs::copy(entry.path(), &target)?;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The data folder is the owner's alone (start.js makes it 0700); so is every copy.
        fs::set_permissions(to, fs::Permissions::from_mode(0o700))?;
    }
    Ok(bytes)
}

fn size_of(path: &Path) -> u64 {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => size_of(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(layout: &Layout, text: &str) {
        fs::create_dir_all(layout.data().join("pg")).unwrap();
        fs::write(layout.data().join("pg/PG_VERSION"), text).unwrap();
        fs::write(layout.data().join("server.lock"), "{}").unwrap();
    }

    #[test]
    fn a_backup_copies_the_data_and_only_the_last_few_stay() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        assert_eq!(create(&layout, "source", &[]).unwrap(), None, "nothing to copy yet");
        data(&layout, "16");
        let first = create(&layout, "source", &[]).unwrap().unwrap();
        assert_eq!(first.reason, "source");
        let copy = dir(&layout).join(&first.id);
        assert_eq!(fs::read_to_string(copy.join("pg/PG_VERSION")).unwrap(), "16");
        assert!(!copy.join("server.lock").exists(), "a running server's lock is not data");
        for _ in 0..(KEEP + 2) {
            create(&layout, "update", &[]).unwrap();
        }
        let all = list(&layout);
        assert_eq!(all.len(), KEEP);
        assert!(all.windows(2).all(|w| w[0].id > w[1].id), "newest first");
        assert!(!all.iter().any(|b| b.id == first.id), "the oldest went");
        assert!(all.iter().all(|b| b.reason == "update" && b.bytes > 0), "{all:?}");
        assert!(fs::read_dir(dir(&layout)).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".partial")));
    }

    #[test]
    fn a_restore_puts_the_copy_back_and_keeps_what_was_there() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        data(&layout, "old");
        let saved = create(&layout, "update", &["m1.js".to_string()]).unwrap().unwrap();
        assert_eq!(migrations_of(&layout, &saved.id), vec!["m1.js"]);
        data(&layout, "new");
        let before = restore(&layout, &saved.id, &["m2.js".to_string()]).unwrap().unwrap();
        assert_eq!(migrations_of(&layout, &before.id), vec!["m2.js"], "what was there keeps its own");
        assert_eq!(fs::read_to_string(layout.data().join("pg/PG_VERSION")).unwrap(), "old");
        assert_eq!(before.reason, "restore");
        assert_eq!(fs::read_to_string(dir(&layout).join(&before.id).join("pg/PG_VERSION")).unwrap(), "new");
        assert!(dir(&layout).join(&saved.id).is_dir(), "the restored backup stays");
        assert!(!layout.root().join("data.restoring").exists() && !layout.root().join("data.replaced").exists());
    }

    #[test]
    fn only_a_backup_name_is_restored() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        for bad in ["../data", "", ".partial", "a/b", "x.partial"] {
            assert!(restore(&layout, bad, &[]).is_err(), "{bad}");
        }
        assert_eq!(restore(&layout, "20260101-000000-none", &[]).unwrap_err().kind(), io::ErrorKind::NotFound);
    }
}
