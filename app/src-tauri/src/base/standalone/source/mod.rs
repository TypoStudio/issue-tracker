//! 소스 설치: running Standalone from a checkout of the product's own repository, in any build.
//!
//! The debug-only `dev_source` runs whatever folder a developer points at. This is the release
//! feature beside it: a folder this app set up itself — cloned from the product's repository
//! (`brand.json` `sourceRepo`), or an existing checkout of it the user linked — built with a
//! toolchain the app downloads (Node from nodejs.org at the version the source's own
//! `server/package.json` names, yarn 1 installed with that npm, git from the system or MinGit), and
//! run on the **real** data folder (`standalone/data`), with backups before every step that could
//! hurt it.
//!
//! What is kept, in `<standalone>/source-install.json` ([`SourceState`]): the folder, how it came
//! (cloned or linked), its work branch and the remote that points at the official repository, the
//! build steps done so far (an install resumes where it stopped), whether the server runs from it,
//! the update check's answer, and the commit and backup an update can be undone to.
//!
//! What the user sees comes from [`SourceView`], polled with the rest of the page.

pub mod backup;
pub mod commands;
pub mod git;
pub mod reflect;
pub mod steps;
pub mod toolchain;

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::package::Layout;
use super::server::{ServerSpec, StartError};
use super::{server_error, tr};

/// The repository a new install clones: `owner/name` from `brand.json` `sourceRepo`, empty when the
/// product offers no source install.
pub const SOURCE_REPO: &str = env!("BRAND_SOURCE_REPO");

/// The branch the work happens on in a folder this app cloned, or suggested for a linked one that
/// sits on a protected branch.
pub const WORK_BRANCH: &str = "my/work";
/// The remote name this app gives the official repository.
pub const UPSTREAM: &str = "upstream";
/// The branch updates come from.
pub const UPSTREAM_BRANCH: &str = "main";
/// Branches a work branch must never be: what a merge into the official repository targets.
pub const PROTECTED_BRANCHES: [&str; 2] = ["main", "develop"];
/// Told to the server of a source run, so it can set up what only a source run needs.
pub const SOURCE_RUN_ENV: &str = "STANDALONE_SOURCE_RUN";
/// Lines of build output the page can show.
const LOG_LINES: usize = 400;

/// Whether this build offers a source install at all.
pub fn offered() -> bool {
    !SOURCE_REPO.is_empty()
}

/// The clone address: the product's repository, or in a debug build the one named by
/// `STANDALONE_SOURCE_REPO` (a local path or URL, for tests that cannot reach the real one).
pub fn clone_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("STANDALONE_SOURCE_REPO") {
        if !url.trim().is_empty() {
            return url.trim().to_string();
        }
    }
    format!("https://github.com/{SOURCE_REPO}.git")
}

/// How the folder came to be this app's source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    /// Cloned by this app into a folder the user chose: its remotes, branch and hook are the app's.
    #[default]
    Cloned,
    /// A checkout the user already had: its remotes, uncommitted work and hooks are theirs.
    Linked,
}

/// One build step. The order here is the order they run in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    /// `git clone` (a new install only).
    Clone,
    /// Branch, remotes, settings and hook: whatever the folder still needs to be a source install.
    Prepare,
    /// Node at the source's `standalone.nodeVersion`, verified against nodejs.org's SHASUMS256.
    Node,
    /// yarn 1, installed with that Node's npm.
    Yarn,
    /// `yarn install --frozen-lockfile` at the root (app, web, packages).
    RootDeps,
    /// `npm ci` in `server/`.
    ServerDeps,
    /// `npm ci` in `api/`.
    ApiDeps,
    /// The web build the server serves, for `/api`.
    Web,
    /// `dev_source::check`: everything a run needs is there.
    Check,
}

impl Step {
    pub const ALL: [Step; 9] =
        [Step::Clone, Step::Prepare, Step::Node, Step::Yarn, Step::RootDeps, Step::ServerDeps, Step::ApiDeps, Step::Web, Step::Check];
}

/// The update an install can still be taken back from (업데이트 되돌리기): once.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousUpdate {
    /// The work branch's commit before the merge.
    pub commit: String,
    /// The merge itself: only while the branch is still there can the update be taken back.
    #[serde(default)]
    pub after: String,
    /// The data backup taken just before it.
    pub backup: Option<String>,
}

/// `source-install.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceState {
    pub dir: PathBuf,
    pub mode: Mode,
    /// The branch the source runs from and work is committed to.
    pub work_branch: String,
    /// The remote that points at the official repository (`upstream` unless a linked folder
    /// already had one under another name).
    pub upstream_remote: String,
    /// Steps finished, so an interrupted install goes on from where it stopped.
    pub done: Vec<Step>,
    /// Every step finished at least once: the folder can run.
    pub installed: bool,
    /// The server runs from this folder rather than the package.
    pub active: bool,
    /// What the wizard heard to "GitHub 계정이 있나요?" (phase 1 only records it).
    pub github: Option<bool>,
    /// 자동 반영: code changes restart the server and rebuild the web.
    pub auto_reflect: bool,
    /// The Node version the toolchain's dependencies were built with.
    pub node_version: Option<String>,
    /// Commit the last build was made from.
    pub built_from: Option<String>,
    /// The knex migrations the source run's code carries: what the package must also know before it
    /// may start on this data again.
    pub migrations: Vec<String>,
    /// The update check's last answer.
    pub last_fetch: Option<String>,
    pub behind: Option<u32>,
    pub behind_titles: Vec<String>,
    pub previous: Option<PreviousUpdate>,
}

impl SourceState {
    fn file(layout: &Layout) -> PathBuf {
        layout.root().join("source-install.json")
    }

    pub fn load(layout: &Layout) -> Option<SourceState> {
        let text = fs::read_to_string(Self::file(layout)).ok()?;
        let state: SourceState = serde_json::from_str(&text).ok()?;
        (!state.dir.as_os_str().is_empty()).then_some(state)
    }

    /// Written to a temp file and renamed, so a crash never leaves half a state.
    pub fn save(&self, layout: &Layout) -> std::io::Result<()> {
        fs::create_dir_all(layout.root())?;
        let file = Self::file(layout);
        let tmp = file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?)?;
        fs::rename(tmp, file)
    }

    pub fn forget(layout: &Layout) -> std::io::Result<()> {
        match fs::remove_file(Self::file(layout)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    pub fn mark_done(&mut self, step: Step) {
        if !self.done.contains(&step) {
            self.done.push(step);
            self.done.sort();
        }
    }
}

/// The folder the server runs from now, when a finished source install is switched on.
pub fn active(layout: &Layout) -> Option<SourceState> {
    if !offered() {
        return None;
    }
    SourceState::load(layout).filter(|s| s.installed && s.active)
}

/// The run of a source install: its own `server/start.js` with the toolchain's Node, on the real
/// data folder, told it is a source run.
pub fn spec(layout: &Layout, state: &SourceState) -> Result<ServerSpec, StartError> {
    super::dev_source::check(&state.dir)?;
    let contract = read_standalone_field(&state.dir, "runContract").and_then(|v| v.as_u64());
    if let Err(message) = contract_allows(contract) {
        return Err(server_error("SOURCE_CONTRACT", message));
    }
    let node = toolchain::Toolchain::new(layout).node_for(&state.dir).ok_or_else(|| {
        server_error(
            "SOURCE_NODE_MISSING",
            tr(
                "소스 설치의 Node 가 없습니다. 소스 설치 카드에서 다시 빌드하세요.",
                "The source install's Node is missing. Rebuild it from the source install card.",
                "ソースインストールの Node がありません。ソースインストールのカードから再ビルドしてください。",
            ),
        )
    })?;
    Ok(ServerSpec {
        node,
        script: state.dir.join("server").join("start.js"),
        data_dir: layout.data(),
        port: None,
        resources: Some(super::resources::load(layout.root())),
        env: vec![(SOURCE_RUN_ENV.to_string(), "1".to_string())],
    })
}

/// A field of `server/package.json`'s `standalone` block.
pub fn read_standalone_field(dir: &Path, key: &str) -> Option<serde_json::Value> {
    let text = fs::read_to_string(dir.join("server").join("package.json")).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json.get("standalone")?.get(key).cloned()
}

/// The Node version the source wants (`standalone.nodeVersion`), when it names a plain version.
pub fn wanted_node_version(dir: &Path) -> Option<String> {
    let v = read_standalone_field(dir, "nodeVersion")?;
    let v = v.as_str()?.trim().trim_start_matches('v').to_string();
    semver::Version::parse(&v).is_ok().then_some(v)
}

/// The source's run contract against this app's: another contract cannot be run (the server and
/// the app would not understand each other). An unstated one is the first.
pub fn contract_allows(contract: Option<u64>) -> Result<(), String> {
    let contract = contract.unwrap_or(1);
    if contract == super::package::RUN_CONTRACT {
        Ok(())
    } else {
        Err(format!(
            "{} ({contract} / {})",
            tr(
                "이 소스는 이 앱과 실행 계약이 다릅니다. 앱을 업데이트하거나 소스를 맞는 버전으로 바꾸세요",
                "This source has another run contract than this app. Update the app or the source",
                "このソースはこのアプリと実行契約が異なります。アプリを更新するか、ソースを合うバージョンにしてください",
            ),
            super::package::RUN_CONTRACT
        ))
    }
}

/// The source's `appVersionRange` against this app: a warning only, since code ahead of the last
/// release (develop) often names a range the released app is not in yet.
pub fn app_version_warning(dir: &Path, app_version: &str) -> Option<String> {
    let range = read_standalone_field(dir, "appVersionRange")?.as_str()?.to_string();
    (!super::package::in_range(app_version, &range)).then(|| {
        format!(
            "{} ({app_version} / {range})",
            tr(
                "이 소스는 다른 앱 버전용입니다. 실행은 되지만 맞지 않는 곳이 있을 수 있습니다",
                "This source is meant for another app version. It runs, but some parts may not fit",
                "このソースは別のアプリバージョン向けです。実行はできますが、合わない部分があるかもしれません",
            )
        )
    })
}

/// The knex migrations a tree carries: the file names in `api/src/repositories/postgres/migrations`.
pub fn migrations_in(api_root: &Path) -> Vec<String> {
    let dir = api_root.join("src").join("repositories").join("postgres").join("migrations");
    let mut names: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".js") || n.ends_with(".cjs") || n.ends_with(".mjs"))
        .collect();
    names.sort();
    names
}

/// The migrations a source run may have applied that `known` (the package's) does not have:
/// started on such data, the package refuses it (`DATA_TOO_NEW`), so the app says so before.
pub fn unknown_migrations(applied: &[String], known: &[String]) -> Vec<String> {
    let stem = |n: &str| n.rsplit_once('.').map_or(n, |(s, _)| s).to_string();
    let known: std::collections::HashSet<String> = known.iter().map(|n| stem(n)).collect();
    applied.iter().filter(|n| !known.contains(&stem(n))).cloned().collect()
}

/// The migrations the installed package knows, beside its entry script (`<pkg>/api/...`).
pub fn package_migrations(layout: &Layout) -> Option<Vec<String>> {
    let manifest = super::package::installed_manifest(layout).ok()?;
    let script = super::package::entry_path(&layout.package(), &manifest.entry.script).ok()?;
    let api = script.parent()?.parent()?.join("api");
    api.is_dir().then(|| migrations_in(&api))
}

/// What one long job (install, update, rebuild) is doing, for the page.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    /// `install`, `update`, `rebuild`, `git`.
    pub kind: String,
    pub steps: Vec<Step>,
    pub step: Option<Step>,
    pub done: Vec<Step>,
    /// Bytes of a download, when one is running.
    pub progress: Option<(u64, u64)>,
    pub log: Vec<String>,
    pub running: bool,
    pub error: Option<super::commands::Failure>,
    /// An update that stopped on a conflict (the merge was taken back).
    pub conflict: bool,
}

/// What the app holds of the source install while it runs.
#[derive(Default)]
pub struct Runtime {
    job: Mutex<Option<JobView>>,
    log: Mutex<VecDeque<String>>,
    busy: AtomicBool,
    pub cancel: Arc<AtomicBool>,
    pub reflect: Mutex<Option<reflect::Watch>>,
    /// The last git look at the folder, refreshed in the background (the page polls every second
    /// and must not wait on git).
    pub look: Mutex<Option<git::Look>>,
    /// The backups there are, likewise refreshed in the background (their sizes are a walk).
    pub backups: Mutex<Vec<backup::Backup>>,
    /// The git found last, so a login shell is asked once.
    pub git: Mutex<Option<PathBuf>>,
}

/// Holds the source install's one job, and lets go of it on every way out.
#[must_use]
pub struct JobClaim(Arc<Runtime>);

impl Drop for JobClaim {
    fn drop(&mut self) {
        if let Ok(mut job) = self.0.job.lock() {
            if let Some(job) = job.as_mut() {
                job.running = false;
                job.step = None;
                job.progress = None;
            }
        }
        self.0.busy.store(false, Ordering::SeqCst);
    }
}

impl Runtime {
    /// Takes the one job, or `None` when another is running.
    pub fn claim(self: &Arc<Self>, kind: &str, steps: Vec<Step>) -> Option<JobClaim> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return None;
        }
        self.cancel.store(false, Ordering::SeqCst);
        self.log.lock().expect("source lock").clear();
        *self.job.lock().expect("source lock") = Some(JobView { kind: kind.to_string(), steps, running: true, ..Default::default() });
        Some(JobClaim(Arc::clone(self)))
    }

    /// The steps of the job, once its plan is known (an update learns it after the merge).
    pub fn set_steps(&self, steps: Vec<Step>) {
        if let Some(job) = self.job.lock().expect("source lock").as_mut() {
            job.steps = steps;
        }
    }

    pub fn busy(&self) -> bool {
        self.busy.load(Ordering::SeqCst)
    }

    pub fn log(&self, line: impl Into<String>) {
        let line = line.into();
        let mut log = self.log.lock().expect("source lock");
        for part in line.split(['\n', '\r']).filter(|l| !l.trim().is_empty()) {
            if log.len() >= LOG_LINES {
                log.pop_front();
            }
            log.push_back(part.chars().take(500).collect());
        }
    }

    pub fn set_step(&self, step: Option<Step>) {
        if let Some(job) = self.job.lock().expect("source lock").as_mut() {
            job.step = step;
            job.progress = None;
        }
    }

    pub fn step_done(&self, step: Step) {
        if let Some(job) = self.job.lock().expect("source lock").as_mut() {
            if !job.done.contains(&step) {
                job.done.push(step);
            }
        }
    }

    pub fn set_progress(&self, done: u64, total: u64) {
        if let Some(job) = self.job.lock().expect("source lock").as_mut() {
            job.progress = Some((done, total));
        }
    }

    pub fn fail(&self, code: &str, detail: String) {
        if let Some(job) = self.job.lock().expect("source lock").as_mut() {
            job.error = Some(super::commands::Failure { code: code.to_string(), detail });
        }
    }

    pub fn set_conflict(&self) {
        if let Some(job) = self.job.lock().expect("source lock").as_mut() {
            job.conflict = true;
        }
    }

    pub fn view(&self) -> Option<JobView> {
        let mut job = self.job.lock().expect("source lock").clone()?;
        job.log = self.log.lock().expect("source lock").iter().cloned().collect();
        Some(job)
    }

    /// Clears a finished job's view (the page's 닫기).
    pub fn dismiss(&self) {
        if !self.busy() {
            *self.job.lock().expect("source lock") = None;
        }
    }
}

/// The source install, as the page shows it.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    /// This build offers the feature.
    pub offered: bool,
    pub repo: String,
    pub state: Option<SourceState>,
    pub job: Option<JobView>,
    /// The folder's branch now, and what git says of it (when the folder is there).
    pub branch: Option<String>,
    pub uncommitted: Option<u32>,
    /// Not the app's version range, as a warning.
    pub warning: Option<String>,
    pub backups: Vec<backup::Backup>,
    /// The suggested folder for a new install.
    pub default_dir: String,
}

/// What the product built on this base adds to a source install: the pages and issues that are its
/// own. Set once at startup ([`set_feature`]); without one the buttons that need it say so.
pub trait Feature: Send + Sync + 'static {
    /// The page (path and query on the server at `origin`) where the user writes down a change they
    /// want, for an agent to make in the source.
    fn new_issue_path(&self, origin: String) -> futures::future::BoxFuture<'static, Result<String, String>>;
    /// Hands an update that stopped on a conflict to an agent: `detail` says what upstream brought
    /// and which files met. Answers the page to show.
    fn conflict_to_agent(&self, origin: String, detail: String) -> futures::future::BoxFuture<'static, Result<String, String>>;
}

static FEATURE: std::sync::OnceLock<Box<dyn Feature>> = std::sync::OnceLock::new();

pub fn set_feature(feature: Box<dyn Feature>) {
    let _ = FEATURE.set(feature);
}

pub fn feature() -> Option<&'static dyn Feature> {
    FEATURE.get().map(|f| f.as_ref())
}

pub fn default_dir() -> PathBuf {
    let docs = dirs::document_dir().or_else(dirs::home_dir).unwrap_or_default();
    docs.join(format!("{} Source", env!("BRAND_PRODUCT_NAME")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_state_round_trips_and_is_forgotten() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        assert_eq!(SourceState::load(&layout), None);
        let mut state = SourceState { dir: "/src/it".into(), work_branch: WORK_BRANCH.into(), ..Default::default() };
        state.mark_done(Step::Node);
        state.mark_done(Step::Clone);
        state.mark_done(Step::Node);
        assert_eq!(state.done, vec![Step::Clone, Step::Node], "in order, once each");
        state.save(&layout).unwrap();
        assert_eq!(SourceState::load(&layout), Some(state));
        assert!(!layout.root().join("source-install.json.tmp").exists());
        SourceState::forget(&layout).unwrap();
        assert_eq!(SourceState::load(&layout), None);
        SourceState::forget(&layout).expect("forgetting nothing is fine");
    }

    #[test]
    fn an_older_or_partial_state_file_still_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        fs::create_dir_all(layout.root()).unwrap();
        fs::write(layout.root().join("source-install.json"), r#"{"dir":"/x","mode":"linked","future":1}"#).unwrap();
        let state = SourceState::load(&layout).unwrap();
        assert_eq!(state.mode, Mode::Linked);
        assert!(!state.installed && !state.active);
        fs::write(layout.root().join("source-install.json"), r#"{"dir":""}"#).unwrap();
        assert_eq!(SourceState::load(&layout), None, "no folder is no install");
    }

    #[test]
    fn only_a_finished_and_chosen_install_runs() {
        if !offered() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        let mut state = SourceState { dir: "/src/it".into(), active: true, ..Default::default() };
        state.save(&layout).unwrap();
        assert!(active(&layout).is_none(), "not built yet");
        state.installed = true;
        state.save(&layout).unwrap();
        assert!(active(&layout).is_some());
        state.active = false;
        state.save(&layout).unwrap();
        assert!(active(&layout).is_none(), "back on the package");
    }

    fn server_package(dir: &Path, standalone: &str) {
        fs::create_dir_all(dir.join("server")).unwrap();
        fs::write(dir.join("server/package.json"), format!(r#"{{"name":"x","standalone":{standalone}}}"#)).unwrap();
    }

    #[test]
    fn the_node_version_is_the_sources_own() {
        let tmp = tempfile::tempdir().unwrap();
        server_package(tmp.path(), r#"{"nodeVersion":"26.15.1","runContract":1}"#);
        assert_eq!(wanted_node_version(tmp.path()).as_deref(), Some("26.15.1"));
        server_package(tmp.path(), r#"{"nodeVersion":"v27.0.0"}"#);
        assert_eq!(wanted_node_version(tmp.path()).as_deref(), Some("27.0.0"));
        server_package(tmp.path(), r#"{"nodeVersion":"lts/*"}"#);
        assert_eq!(wanted_node_version(tmp.path()), None, "only a plain version is downloaded");
        assert_eq!(wanted_node_version(&tmp.path().join("nothing")), None);
    }

    #[test]
    fn another_run_contract_is_refused_and_another_app_range_only_warned() {
        assert!(contract_allows(Some(super::super::package::RUN_CONTRACT)).is_ok());
        assert!(contract_allows(None).is_ok(), "unstated is the first");
        assert!(contract_allows(Some(super::super::package::RUN_CONTRACT + 1)).is_err());
        let tmp = tempfile::tempdir().unwrap();
        server_package(tmp.path(), r#"{"appVersionRange":">=0.3.7 <1.0.0"}"#);
        assert_eq!(app_version_warning(tmp.path(), "0.4.0"), None);
        assert!(app_version_warning(tmp.path(), "1.2.0").unwrap().contains(">=0.3.7 <1.0.0"));
        server_package(tmp.path(), r#"{}"#);
        assert_eq!(app_version_warning(tmp.path(), "9.9.9"), None, "no range, nothing to say");
    }

    #[test]
    fn migrations_the_package_does_not_know_are_named() {
        let tmp = tempfile::tempdir().unwrap();
        let api = tmp.path().join("api");
        let dir = api.join("src/repositories/postgres/migrations");
        fs::create_dir_all(&dir).unwrap();
        for n in ["20260101_a.js", "20260202_b.js", "README.md"] {
            fs::write(dir.join(n), "").unwrap();
        }
        let tree = migrations_in(&api);
        assert_eq!(tree, vec!["20260101_a.js", "20260202_b.js"]);
        let applied = vec!["20260101_a.js".to_string(), "20260202_b.js".to_string(), "20261212_c.js".to_string()];
        assert_eq!(unknown_migrations(&applied, &tree), vec!["20261212_c.js"]);
        assert!(unknown_migrations(&tree, &applied).is_empty());
        assert!(unknown_migrations(&["20260101_a.cjs".to_string()], &tree).is_empty(), "the stem is what knex compares");
    }

    #[test]
    fn a_job_is_one_at_a_time_and_its_log_is_bounded() {
        let runtime = Arc::new(Runtime::default());
        let claim = runtime.claim("install", vec![Step::Clone, Step::Check]).unwrap();
        assert!(runtime.claim("update", vec![]).is_none(), "one job");
        for i in 0..(LOG_LINES + 20) {
            runtime.log(format!("line {i}"));
        }
        runtime.log("a\r\nb\n\n");
        runtime.set_step(Some(Step::Clone));
        runtime.step_done(Step::Clone);
        let view = runtime.view().unwrap();
        assert_eq!(view.log.len(), LOG_LINES);
        assert_eq!(view.log.last().map(String::as_str), Some("b"));
        assert_eq!(view.step, Some(Step::Clone));
        assert!(view.running);
        drop(claim);
        let view = runtime.view().unwrap();
        assert!(!view.running && view.step.is_none(), "every way out ends it");
        assert!(runtime.claim("update", vec![]).is_some());
    }
}
