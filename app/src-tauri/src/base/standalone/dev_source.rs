//! Running Standalone from a source checkout instead of the installed package: debug builds only.
//!
//! A developer points the 단독버전 page at a repository root (the folder holding `server/`, `api/`
//! and `web/`), and the app runs `<root>/server/start.js` with a real `node` from this computer. The
//! choice lives in `dev-source.json` beside the package, never in the release settings, and its data
//! in `data-dev/`, never in the real data folder. A release build reads none of it: `chosen` answers
//! `None` and the commands that change it refuse.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::package::Layout;
use super::server::{ServerSpec, StartError};
use super::{server_error, tr};

/// Whether this build may run from a source folder at all.
pub fn allowed() -> bool {
    cfg!(debug_assertions)
}

/// `dev-source.json`: the folder chosen, as it was chosen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Saved {
    dir: PathBuf,
}

fn file(layout: &Layout) -> PathBuf {
    layout.root().join("dev-source.json")
}

/// The data folder of a source run: beside the real one, never inside it.
pub fn data_dir(layout: &Layout) -> PathBuf {
    layout.root().join("data-dev")
}

/// The source folder in use, in a debug build that has one chosen.
pub fn chosen(layout: &Layout) -> Option<PathBuf> {
    if !allowed() {
        return None;
    }
    read(layout)
}

fn read(layout: &Layout) -> Option<PathBuf> {
    let text = fs::read_to_string(file(layout)).ok()?;
    let saved: Saved = serde_json::from_str(&text).ok()?;
    (!saved.dir.as_os_str().is_empty()).then_some(saved.dir)
}

/// Saves `dir` as the source folder, or forgets it with `None`.
pub fn save(layout: &Layout, dir: Option<&Path>) -> std::io::Result<()> {
    match dir {
        Some(dir) => {
            fs::create_dir_all(layout.root())?;
            let text = serde_json::to_string_pretty(&Saved { dir: dir.to_path_buf() }).map_err(std::io::Error::other)?;
            fs::write(file(layout), text)
        }
        None => match fs::remove_file(file(layout)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }
}

/// The data folder the server uses now: the source run's while a source folder is chosen.
pub fn active_data_dir(layout: &Layout) -> PathBuf {
    if chosen(layout).is_some() {
        data_dir(layout)
    } else {
        layout.data()
    }
}

/// Removes the source run's data folder; the real one is never touched from here.
pub fn delete_data(layout: &Layout) -> std::io::Result<()> {
    match fs::remove_dir_all(data_dir(layout)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Whether `dir` is a repository root at all, before it is saved. What it still lacks to start
/// (dependencies, the web build) is told at start, by `check`.
pub fn looks_like_source(dir: &Path) -> Result<(), String> {
    if dir.join("server").join("start.js").is_file() {
        Ok(())
    } else {
        Err(format!(
            "{} ({})",
            tr(
                "저장소 루트 폴더를 선택하세요. server/start.js 가 없습니다",
                "Choose the repository root folder: it has no server/start.js",
                "リポジトリのルートフォルダーを選択してください。server/start.js がありません",
            ),
            dir.display()
        ))
    }
}

/// What a source folder needs before `server/start.js` can run, each with the command that fixes it.
fn requirements(dir: &Path) -> [(PathBuf, &'static str); 4] {
    [
        (dir.join("server").join("start.js"), ""),
        (dir.join("server").join("node_modules"), "cd server && npm ci"),
        (dir.join("api").join("node_modules"), "cd api && npm ci"),
        (dir.join("web").join("dist").join("index.html"), "yarn install && VITE_API_URL=/api yarn --cwd web build-only"),
    ]
}

/// Everything missing from `dir`, in one message a developer can act on.
pub fn check(dir: &Path) -> Result<(), StartError> {
    let missing: Vec<String> = requirements(dir)
        .into_iter()
        .filter(|(path, _)| !path.exists())
        .map(|(path, fix)| {
            let shown = path.strip_prefix(dir).unwrap_or(&path).display().to_string();
            if fix.is_empty() {
                format!("- {shown}")
            } else {
                format!("- {shown}  →  {fix}")
            }
        })
        .collect();
    let mut problems = missing;
    if let Some(base) = web_api_base(dir).filter(|base| base != "/api") {
        problems.push(format!(
            "- web/dist: VITE_API_URL={base}  →  VITE_API_URL=/api yarn --cwd web build-only"
        ));
    }
    if problems.is_empty() {
        return Ok(());
    }
    Err(server_error(
        "DEV_SOURCE_INCOMPLETE",
        format!(
            "{} ({})\n{}",
            tr("소스 폴더에서 실행할 준비가 되지 않았습니다", "The source folder is not ready to run", "ソースフォルダーから実行する準備ができていません"),
            dir.display(),
            problems.join("\n")
        ),
    ))
}

/// The API base the web build was made with, when a `.well-known` file of it says (`api.baseUrl`):
/// a build for another server would send every request elsewhere.
pub(crate) fn web_api_base(dir: &Path) -> Option<String> {
    let entries = fs::read_dir(dir.join("web").join("dist").join(".well-known")).ok()?;
    entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).find_map(|path| {
        let json: serde_json::Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
        json.get("api")?.get("baseUrl")?.as_str().map(str::to_string)
    })
}

/// A `node` on this computer. An app started from Finder or the Dock has no shell PATH, so this asks
/// `STANDALONE_DEV_NODE`, then the login shell, then the usual install places.
pub fn find_node() -> Result<PathBuf, StartError> {
    if let Some(path) = std::env::var_os("STANDALONE_DEV_NODE").map(PathBuf::from) {
        return if path.is_file() {
            Ok(path)
        } else {
            Err(server_error(
                "DEV_NODE_MISSING",
                format!("STANDALONE_DEV_NODE: {} {}", path.display(), tr("파일이 없습니다", "does not exist", "ファイルがありません")),
            ))
        };
    }
    from_shell()
        .or_else(|| common_places().into_iter().find(|p| p.is_file()))
        .ok_or_else(|| {
            server_error(
                "DEV_NODE_MISSING",
                tr(
                    "node 를 찾지 못했습니다. Node.js 를 설치하거나 STANDALONE_DEV_NODE 에 node 경로를 지정하세요.",
                    "node was not found. Install Node.js or set STANDALONE_DEV_NODE to its path.",
                    "node が見つかりませんでした。Node.js をインストールするか、STANDALONE_DEV_NODE に node のパスを指定してください。",
                ),
            )
        })
}

#[cfg(unix)]
fn from_shell() -> Option<PathBuf> {
    use std::process::{Command, Stdio};
    // A login shell first (Homebrew's PATH); an interactive one for version managers set up in rc files.
    for flags in ["-lc", "-ilc"] {
        let out = Command::new("/bin/zsh")
            .args([flags, "command -v node"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if let Some(path) = last_absolute_file(&String::from_utf8_lossy(&out.stdout)) {
            return Some(path);
        }
    }
    None
}

#[cfg(windows)]
fn from_shell() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("where").arg("node").creation_flags(0x0800_0000).output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| PathBuf::from(l.trim()))
        .find(|p| p.is_absolute() && p.is_file())
}

/// The last line of a shell's answer that names a file: rc files may print before it.
#[cfg_attr(windows, allow(dead_code))]
fn last_absolute_file(text: &str) -> Option<PathBuf> {
    text.lines()
        .rev()
        .map(|l| PathBuf::from(l.trim()))
        .find(|p| p.is_absolute() && p.is_file())
}

fn common_places() -> Vec<PathBuf> {
    let mut places = Vec::new();
    #[cfg(unix)]
    {
        places.push(PathBuf::from("/opt/homebrew/bin/node"));
        places.push(PathBuf::from("/usr/local/bin/node"));
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            places.push(home.join(".volta/bin/node"));
        }
    }
    #[cfg(windows)]
    if let Some(files) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
        places.push(files.join("nodejs").join("node.exe"));
    }
    places
}

/// The run of a source folder: its own `server/start.js` with this computer's `node`, on the data
/// folder kept for source runs, at the level the page set. No manifest and no compatibility check:
/// the source is what it is.
pub fn spec(layout: &Layout, dir: &Path, node: PathBuf) -> Result<ServerSpec, StartError> {
    check(dir)?;
    Ok(ServerSpec {
        node,
        script: dir.join("server").join("start.js"),
        data_dir: data_dir(layout),
        port: None,
        // The page's performance level applies to a source run as it does to the package.
        resources: Some(super::resources::load(layout.root())),
        env: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A repository root with everything a source run needs.
    fn ready_source(root: &Path) -> PathBuf {
        let dir = root.join("repo");
        for sub in ["server/node_modules", "api/node_modules", "web/dist/.well-known"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        fs::write(dir.join("server/start.js"), "").unwrap();
        fs::write(dir.join("web/dist/index.html"), "").unwrap();
        fs::write(dir.join("web/dist/.well-known/agent.json"), r#"{"api":{"baseUrl":"/api"}}"#).unwrap();
        dir
    }

    #[cfg(debug_assertions)]
    #[test]
    fn the_choice_is_saved_beside_the_package_and_forgotten() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        assert_eq!(chosen(&layout), None);
        save(&layout, Some(Path::new("/src/repo"))).unwrap();
        assert!(tmp.path().join("standalone/dev-source.json").is_file());
        assert_eq!(chosen(&layout), Some(PathBuf::from("/src/repo")), "debug builds read it");
        save(&layout, None).unwrap();
        assert_eq!(chosen(&layout), None);
        save(&layout, None).expect("forgetting nothing is fine");
    }

    #[cfg(debug_assertions)]
    #[test]
    fn a_source_run_never_uses_the_real_data_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        assert_eq!(active_data_dir(&layout), layout.data());
        let dir = ready_source(tmp.path());
        save(&layout, Some(&dir)).unwrap();
        assert_eq!(active_data_dir(&layout), data_dir(&layout));
        assert_ne!(data_dir(&layout), layout.data());
        assert!(!data_dir(&layout).starts_with(layout.data()), "not inside it either");

        let spec = spec(&layout, &dir, PathBuf::from("/usr/bin/node")).unwrap();
        assert_eq!(spec.script, dir.join("server/start.js"));
        assert_eq!(spec.node, PathBuf::from("/usr/bin/node"));
        assert_eq!(spec.data_dir, data_dir(&layout));
    }

    /// A release build reads no choice, even one left on disk by a debug build.
    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_ignores_a_saved_source_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        save(&layout, Some(Path::new("/src/repo"))).unwrap();
        assert_eq!(chosen(&layout), None);
        assert_eq!(active_data_dir(&layout), layout.data());
    }

    #[test]
    fn resetting_source_data_leaves_the_real_data_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        fs::create_dir_all(layout.data()).unwrap();
        fs::create_dir_all(data_dir(&layout)).unwrap();
        delete_data(&layout).unwrap();
        assert!(!data_dir(&layout).exists());
        assert!(layout.data().exists());
        delete_data(&layout).expect("nothing left to delete is fine");
    }

    #[test]
    fn a_folder_without_the_server_is_not_saved() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(looks_like_source(tmp.path()).is_err());
        assert!(looks_like_source(&ready_source(tmp.path())).is_ok());
    }

    #[test]
    fn a_source_folder_missing_its_dependencies_says_what_to_run() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = ready_source(tmp.path());
        assert_eq!(check(&dir).map_err(|e| e.code), Ok(()));

        fs::remove_dir_all(dir.join("server/node_modules")).unwrap();
        fs::remove_file(dir.join("web/dist/index.html")).unwrap();
        let error = check(&dir).unwrap_err();
        assert_eq!(error.code, "DEV_SOURCE_INCOMPLETE");
        assert!(error.message.contains("cd server && npm ci"), "{}", error.message);
        assert!(error.message.contains("build-only"), "{}", error.message);
        assert!(!error.message.contains("cd api"), "only what is missing: {}", error.message);
        let layout = Layout::new(tmp.path().join("standalone"));
        assert!(spec(&layout, &dir, PathBuf::from("node")).is_err(), "no spec until it is ready");
    }

    #[test]
    fn a_web_build_for_another_api_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = ready_source(tmp.path());
        fs::write(
            dir.join("web/dist/.well-known/agent.json"),
            r#"{"api":{"baseUrl":"http://localhost:4000/api"}}"#,
        )
        .unwrap();
        let error = check(&dir).unwrap_err();
        assert!(error.message.contains("VITE_API_URL=http://localhost:4000/api"), "{}", error.message);
    }

    /// The whole path the app takes, against a real checkout: `node` found as a GUI app would, the
    /// folder checked, and the server brought to `ready` on a throwaway data folder. Run with
    /// `STANDALONE_DEV_SOURCE=<repository root> cargo test --features standalone -- --ignored source_run`.
    #[ignore = "needs a source checkout with its dependencies: STANDALONE_DEV_SOURCE"]
    #[tokio::test]
    async fn a_source_run_reaches_ready() {
        let Some(dir) = std::env::var_os("STANDALONE_DEV_SOURCE").map(PathBuf::from) else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        let node = find_node().unwrap();
        eprintln!("node: {}", node.display());
        let spec = spec(&layout, &dir, node).unwrap();
        let supervisor = std::sync::Arc::new(super::super::server::Supervisor::new());
        let ready = supervisor.start(spec).await.unwrap();
        eprintln!("{ready:?}");
        assert!(ready.origin.starts_with("http://127.0.0.1:"), "{ready:?}");
        assert!(ready.data_dir.starts_with(&data_dir(&layout).display().to_string()), "{ready:?}");
        supervisor.stop().await;
    }

    #[cfg(unix)]
    #[test]
    fn the_shells_answer_is_its_last_line_naming_a_file() {
        assert_eq!(last_absolute_file("Welcome!\n/bin/sh\n"), Some(PathBuf::from("/bin/sh")));
        assert_eq!(last_absolute_file("/bin/sh\nnot a path\n"), Some(PathBuf::from("/bin/sh")));
        assert_eq!(last_absolute_file("node not found\n"), None);
        assert_eq!(last_absolute_file("/no/such/node\n"), None);
    }
}
