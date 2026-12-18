//! 자동 반영: while it is on, a change to the server's code restarts the server, and the web is
//! rebuilt as it changes (`vite build --watch`), so what an agent or the user edits shows up on its
//! own. The same thing `server/scripts/standalone-dev.mjs` does for a developer, on the app's data
//! folder and under the app's supervisor: the app restarts the server itself rather than running it
//! under `node --watch`, whose child would outlive the run contract's `stop`.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::SystemTime;

/// The folders whose code the server runs, under the repository root.
pub const SERVER_CODE: [&str; 2] = ["api/src", "server"];

/// A cheap summary of a tree: how many files, their total size and the newest change. Equal
/// summaries mean nothing was saved in between, near enough for a restart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Fingerprint {
    pub files: u64,
    pub bytes: u64,
    pub newest: u128,
}

pub fn fingerprint(root: &Path, dirs: &[&str]) -> Fingerprint {
    let mut fp = Fingerprint::default();
    for d in dirs {
        walk(&root.join(d), &mut fp, 0);
    }
    fp
}

fn walk(dir: &Path, fp: &mut Fingerprint, depth: u32) {
    if depth > 12 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') || name == "node_modules" || name == "test" || name == "scripts" {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            walk(&entry.path(), fp, depth + 1);
        } else if name.ends_with(".js") || name.ends_with(".cjs") || name.ends_with(".mjs") || name.ends_with(".json") {
            fp.files += 1;
            fp.bytes += meta.len();
            let at = meta.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis());
            fp.newest = fp.newest.max(at);
        }
    }
}

/// Whether to restart now: the tree changed since the run started, and has stayed the same for one
/// look (an editor or an agent saving many files lands as one restart).
pub fn settled_change(running: Fingerprint, previous: Fingerprint, now: Fingerprint) -> bool {
    now != running && now == previous
}

/// The running watch. Dropping it stops the web build.
pub struct Watch {
    pub stop: Arc<AtomicBool>,
    vite: Option<tokio::process::Child>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(child) = self.vite.as_mut() {
            let _ = child.start_kill();
        }
    }
}

/// Vite's own entry script, where yarn put it (the web's folder, or hoisted to the root).
pub fn vite_js(dir: &Path) -> Option<PathBuf> {
    [dir.join("web/node_modules/vite/bin/vite.js"), dir.join("node_modules/vite/bin/vite.js")].into_iter().find(|p| p.is_file())
}

impl Watch {
    /// Starts the web build watch, when vite is there. The server half is the caller's loop, which
    /// reads [`Watch::stop`].
    pub fn start(dir: &Path, node: &Path, path_env: &std::ffi::OsString) -> Watch {
        let vite = vite_js(dir).and_then(|vite| {
            let mut cmd = tokio::process::Command::new(node);
            cmd.arg(vite)
                .args(["build", "--watch", "--emptyOutDir", "false"])
                .current_dir(dir.join("web"))
                .env("PATH", path_env)
                .env("VITE_API_URL", "/api")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(0x0800_0000);
            cmd.spawn().map_err(|e| eprintln!("[standalone] vite --watch 를 시작하지 못했습니다: {e}")).ok()
        });
        Watch { stop: Arc::new(AtomicBool::new(false)), vite }
    }

    pub fn web_watching(&mut self) -> bool {
        self.vite.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_file_changes_the_fingerprint_and_other_files_do_not() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("api/src/routes")).unwrap();
        std::fs::create_dir_all(root.join("server/node_modules/x")).unwrap();
        std::fs::write(root.join("api/src/routes/a.js"), "1").unwrap();
        std::fs::write(root.join("server/start.js"), "1").unwrap();
        let first = fingerprint(root, &SERVER_CODE);
        assert_eq!(first.files, 2);
        std::fs::write(root.join("server/node_modules/x/i.js"), "dependency").unwrap();
        std::fs::write(root.join("api/src/readme.md"), "doc").unwrap();
        assert_eq!(fingerprint(root, &SERVER_CODE), first, "dependencies and non-code files do not count");
        std::fs::write(root.join("api/src/routes/a.js"), "12").unwrap();
        assert_ne!(fingerprint(root, &SERVER_CODE), first);
    }

    #[test]
    fn a_restart_waits_for_the_saving_to_settle() {
        let a = Fingerprint { files: 1, bytes: 1, newest: 1 };
        let b = Fingerprint { files: 1, bytes: 2, newest: 2 };
        let c = Fingerprint { files: 1, bytes: 3, newest: 3 };
        assert!(!settled_change(a, a, a), "nothing changed");
        assert!(!settled_change(a, a, b), "still being saved");
        assert!(settled_change(a, b, b));
        assert!(!settled_change(a, b, c));
    }
}
