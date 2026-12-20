//! The source install's commands (`standalone_source_*`, the 단독버전 page's alone) and the jobs
//! they start: an install, an update, a rebuild. One job runs at a time ([`Runtime::claim`]); it
//! runs in the background and the page follows it through [`SourceView::job`].
//!
//! Every step that could hurt the data stops the server first and copies the data folder
//! ([`with_server_stopped`]): switching to the source, an update, an update taken back, a restore.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::commands_settings::IpcError;
use crate::shell::servers;

use super::super::commands::{view_of, StandaloneView};
use super::super::package::Layout;
use super::super::{dev_source, ensure_started, standalone, tr, SharedStandalone};
use super::git::{self, Git};
use super::steps::{self, Missing};
use super::toolchain::{self, Toolchain};
use super::{backup, reflect, JobClaim, Mode, PreviousUpdate, SourceState, SourceView, Step, UPSTREAM, UPSTREAM_BRANCH, WORK_BRANCH};

/// How often the background loop looks at the folder (branch, uncommitted files).
const LOOK_EVERY: Duration = Duration::from_secs(10);
/// How often the official repository is asked for what is new.
const FETCH_EVERY: Duration = Duration::from_secs(6 * 3600);
/// How often 자동 반영 compares the server's code.
const REFLECT_EVERY: Duration = Duration::from_secs(2);

type Fail = (String, String);

fn fail(code: &str, detail: impl Into<String>) -> Fail {
    (code.to_string(), detail.into())
}

fn ipc((code, detail): Fail) -> IpcError {
    IpcError::new(&code, detail)
}

fn state_of(app: &AppHandle) -> Result<SharedStandalone, IpcError> {
    let state = standalone(app).ok_or_else(|| IpcError::new("UNAVAILABLE", "단독버전을 사용할 수 없습니다".to_string()))?;
    if !super::offered() {
        return Err(IpcError::new("SOURCE_NOT_OFFERED", tr("이 빌드에서는 소스 설치를 쓸 수 없습니다", "This build offers no source install", "このビルドではソースインストールを使えません").to_string()));
    }
    Ok(state)
}

fn installed_state(layout: &Layout) -> Result<SourceState, IpcError> {
    SourceState::load(layout)
        .filter(|s| s.installed)
        .ok_or_else(|| IpcError::new("SOURCE_NOT_INSTALLED", tr("소스 설치가 끝나지 않았습니다", "The source install is not finished", "ソースインストールが完了していません").to_string()))
}

fn save(layout: &Layout, state: &SourceState) -> Result<(), Fail> {
    state.save(layout).map_err(|e| fail("IO", e.to_string()))
}

/// The page's view of the source install, from what the background loop last saw: nothing here
/// waits on git or walks a folder.
pub fn view(state: &SharedStandalone) -> SourceView {
    let rt = &state.source;
    let source = SourceState::load(&state.layout);
    let look = rt.look.lock().expect("source lock").clone();
    SourceView {
        offered: super::offered(),
        repo: super::SOURCE_REPO.to_string(),
        warning: source.as_ref().and_then(|s| super::app_version_warning(&s.dir, env!("CARGO_PKG_VERSION"))),
        state: source,
        job: rt.view(),
        branch: look.as_ref().and_then(|l| l.branch.clone()),
        uncommitted: look.as_ref().map(|l| l.uncommitted),
        backups: rt.backups.lock().expect("source lock").clone(),
        default_dir: super::default_dir().display().to_string(),
    }
}

// ── git and the toolchain ────────────────────────────────────────────────────────────────────────

/// The git to use: the one found before, or a new look (which may ask a login shell).
fn git_exe(state: &SharedStandalone) -> Option<PathBuf> {
    let mut held = state.source.git.lock().expect("source lock");
    if let Some(exe) = held.as_ref().filter(|p| p.is_file()) {
        return Some(exe.clone());
    }
    let found = toolchain::find_git(Some(&Toolchain::new(&state.layout)));
    held.clone_from(&found);
    found
}

fn need_git(state: &SharedStandalone) -> Result<PathBuf, Fail> {
    git_exe(state).ok_or_else(|| {
        fail(
            "GIT_MISSING",
            tr("git 이 없습니다. 준비물 확인에서 git 을 설치하세요.", "git is missing. Install it from the requirements step.", "git がありません。準備物の確認から git をインストールしてください。"),
        )
    })
}

/// PATH for every command a source install runs: the toolchain's Node and yarn first (when the
/// version is known), git's folder, then the login shell's PATH.
fn path_env(tools: &Toolchain, node_version: Option<&str>, git: Option<&Path>) -> OsString {
    let mut dirs = node_version.map(|v| tools.path_dirs(v)).unwrap_or_default();
    if let Some(dir) = git.and_then(Path::parent) {
        dirs.push(dir.to_path_buf());
    }
    let rest: Option<OsString> = crate::runtime::shellenv::login_path().map(OsString::from).or_else(|| std::env::var_os("PATH"));
    toolchain::prepend_path(&dirs, rest.as_deref())
}

fn git_in(state: &SharedStandalone, dir: &Path, node_version: Option<&str>) -> Result<Git, Fail> {
    let exe = need_git(state)?;
    let tools = Toolchain::new(&state.layout);
    Ok(Git { path_env: path_env(&tools, node_version, Some(&exe)), exe, dir: dir.to_path_buf() })
}

/// The PATH an agent working in `dir` should have, when `dir` is this app's source install: what
/// the build used, so `node`, `yarn` and `npm` are the toolchain's. Read by the agent sessions.
pub fn agent_path_for(layout: &Layout, dir: &Path) -> Option<OsString> {
    let state = SourceState::load(layout).filter(|s| s.installed)?;
    let same = |a: &Path, b: &Path| a.canonicalize().ok().zip(b.canonicalize().ok()).is_some_and(|(a, b)| b.starts_with(a));
    if !same(&state.dir, dir) {
        return None;
    }
    let tools = Toolchain::new(layout);
    let git = toolchain::find_git(Some(&tools));
    Some(path_env(&tools, state.node_version.as_deref(), git.as_deref()))
}

// ── the requirements step ────────────────────────────────────────────────────────────────────────

/// What the wizard's first step shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Requirements {
    /// `macos`, `windows`, `linux`.
    pub platform: &'static str,
    pub git: Option<String>,
    pub git_version: Option<String>,
    /// How this computer gets git: `xcode` (Apple's Command Line Tools), `mingit` (the app
    /// downloads it), `manual` (the user installs it).
    pub git_install: &'static str,
    /// Free space where the toolchain goes, when the system says.
    pub free_bytes: Option<u64>,
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

#[tauri::command]
pub async fn standalone_source_check(app: AppHandle) -> Result<Requirements, IpcError> {
    let state = state_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        *state.source.git.lock().expect("source lock") = None;
        let git = git_exe(&state);
        let git_version = git.as_ref().and_then(|exe| {
            let out = std::process::Command::new(exe).arg("--version").output().ok()?;
            Some(String::from_utf8_lossy(&out.stdout).trim().trim_start_matches("git version ").to_string())
        });
        let _ = std::fs::create_dir_all(state.layout.root());
        Requirements {
            platform: platform(),
            git: git.map(|p| p.display().to_string()),
            git_version,
            git_install: match platform() {
                "macos" => "xcode",
                "windows" => "mingit",
                _ => "manual",
            },
            free_bytes: fs2::available_space(state.layout.root()).ok(),
        }
    })
    .await
    .map_err(|e| IpcError::new("IO", e.to_string()))
}

/// Gets git: Apple's installer for the Command Line Tools on macOS (the page then asks again until
/// it is there), the pinned MinGit on Windows (a job, followed like any other).
#[tauri::command]
pub async fn standalone_source_install_git(app: AppHandle) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    match platform() {
        "macos" => {
            toolchain::ask_for_command_line_tools().map_err(|e| IpcError::new("GIT_INSTALL_FAILED", e.to_string()))?;
        }
        "windows" => {
            let claim = state.source.claim("git", Vec::new()).ok_or_else(busy)?;
            let job_state = state.clone();
            tauri::async_runtime::spawn(async move {
                let rt = Arc::clone(&job_state.source);
                let tools = Toolchain::new(&job_state.layout);
                let progress_rt = Arc::clone(&rt);
                let mut progress = move |done: u64, total: u64, _: bool| progress_rt.set_progress(done, total);
                if let Err(e) = toolchain::install_mingit(&tools, &rt.cancel, &mut progress).await {
                    rt.fail("GIT_INSTALL_FAILED", e.to_string());
                }
                *rt.git.lock().expect("source lock") = None;
                drop(claim);
            });
        }
        _ => {
            return Err(IpcError::new(
                "GIT_INSTALL_MANUAL",
                tr("이 컴퓨터의 패키지 관리자로 git 을 설치하세요", "Install git with this computer's package manager", "このコンピューターのパッケージマネージャーで git をインストールしてください").to_string(),
            ))
        }
    }
    Ok(view_of(&state))
}

fn busy() -> IpcError {
    IpcError::new("BUSY", tr("소스 설치 작업이 이미 진행 중입니다", "A source install job is already running", "ソースインストールの作業がすでに進行中です").to_string())
}

/// The folder picker, for either choice of the 위치 step. Answers nothing when it was cancelled.
#[tauri::command]
pub async fn standalone_source_pick_folder(app: AppHandle) -> Result<Option<String>, IpcError> {
    use tauri_plugin_dialog::DialogExt;
    state_of(&app)?;
    let title = tr("폴더 선택", "Choose a folder", "フォルダーを選択").to_string();
    let picker = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        picker.dialog().file().set_title(title).blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| p.display().to_string())
    })
    .await
    .map_err(|e| IpcError::new("PICK_FAILED", e.to_string()))
}

// ── the 위치 step ────────────────────────────────────────────────────────────────────────────────

/// What a folder is, for the 위치 step: whether a new install can go there, or whether a
/// repository there can be linked and what linking it would do.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub dir: String,
    /// Usable for the mode asked about.
    pub ok: bool,
    /// Why not, when not.
    pub problem: Option<String>,
    /// A linked folder: its branch (none when detached), and whether that is one work must not
    /// happen on.
    pub branch: Option<String>,
    pub protected_branch: bool,
    /// The branch the work will happen on: the folder's own, or one the app makes from where the
    /// folder is when that is main, develop or a detached HEAD.
    pub work_branch: Option<String>,
    /// Whether `work_branch` is made (or switched to) at install rather than the folder's own.
    pub new_work_branch: bool,
    pub uncommitted: u32,
    /// The remote that points at the official repository, when one does.
    pub official_remote: Option<String>,
    /// The name an `upstream` remote would be added under, when none points there.
    pub add_remote: Option<String>,
    /// What a linked folder still has to build.
    pub missing: Vec<Step>,
}

fn expand(dir: &str) -> PathBuf {
    let dir = dir.trim();
    match dir.strip_prefix("~/").zip(dirs::home_dir()) {
        Some((rest, home)) => home.join(rest),
        None => PathBuf::from(dir),
    }
}

/// Whether a remote URL is a repository with the official one's name (a fork, most likely).
fn looks_like_fork(url: &str) -> bool {
    let name = super::SOURCE_REPO.rsplit('/').next().unwrap_or_default();
    let url = url.trim().trim_end_matches('/').trim_end_matches(".git");
    !name.is_empty() && url.rsplit(['/', ':']).next().is_some_and(|last| last.eq_ignore_ascii_case(name))
}

pub fn inspect_new(dir: &Path) -> Inspection {
    let mut out = Inspection { dir: dir.display().to_string(), ..Default::default() };
    if !dir.is_absolute() {
        out.problem = Some(tr("전체 경로를 적어 주세요", "Give the full path", "フルパスを入力してください").to_string());
    } else if dir.is_file() {
        out.problem = Some(tr("같은 이름의 파일이 있습니다", "A file has that name", "同じ名前のファイルがあります").to_string());
    } else if std::fs::read_dir(dir).is_ok_and(|mut d| d.next().is_some()) {
        out.problem = Some(tr("비어 있지 않은 폴더입니다. 새 폴더 이름을 고르세요", "That folder is not empty. Choose a new folder name", "空でないフォルダーです。新しいフォルダー名を選んでください").to_string());
    } else {
        out.ok = true;
    }
    out
}

fn inspect_linked(git: Option<&Git>, dir: &Path) -> Inspection {
    let mut out = Inspection { dir: dir.display().to_string(), ..Default::default() };
    let refuse = |mut out: Inspection, message: &str| {
        out.problem = Some(message.to_string());
        out
    };
    if !dir.join("server").join("start.js").is_file() || !dir.join("api").is_dir() {
        return refuse(out, tr("이 앱의 소스 폴더가 아닙니다", "This is not this app's source folder", "このアプリのソースフォルダーではありません"));
    }
    let Some(git) = git else {
        return refuse(out, tr("git 이 없습니다", "git is missing", "git がありません"));
    };
    if git.run(&["rev-parse", "--show-toplevel"]).map(|top| PathBuf::from(top.trim())).ok().and_then(|t| t.canonicalize().ok()) != dir.canonicalize().ok() {
        return refuse(out, tr("소스의 맨 위 폴더를 고르세요", "Choose the source's top folder", "ソースの最上位フォルダーを選んでください"));
    }
    let remotes = git.remotes();
    out.official_remote = git::official_remote(&remotes, super::SOURCE_REPO).map(str::to_string);
    if out.official_remote.is_none() {
        if !remotes.iter().any(|(_, url)| looks_like_fork(url)) {
            return refuse(
                out,
                tr(
                    "이 앱의 공식 소스에서 받은 폴더가 아닙니다",
                    "This folder was not got from this app's official source",
                    "このアプリの公式ソースから取得したフォルダーではありません",
                ),
            );
        }
        out.add_remote = Some(git::free_remote_name(&remotes, UPSTREAM));
    }
    let look = git.look();
    out.protected_branch = look.branch.as_deref().is_some_and(|b| super::PROTECTED_BRANCHES.contains(&b));
    let work_branch = work_branch_for(git, &look);
    out.new_work_branch = look.branch.as_deref() != Some(work_branch.as_str());
    out.work_branch = Some(work_branch);
    out.branch = look.branch;
    out.uncommitted = look.uncommitted;
    out.missing = steps::install_plan(Mode::Linked, Missing::of(dir));
    out.ok = true;
    out
}

/// The branch a linked folder's work happens on. The folder's own branch, unless that is main,
/// develop or none (a detached HEAD): agents never work there, so the app makes `my/work` from where
/// the folder is (`git switch -c` keeps uncommitted changes as they are). An existing `my/work` is
/// switched to only from a clean folder, since switching could not carry the changes; otherwise the
/// next free `my/work-N` is made.
fn work_branch_for(git: &Git, look: &git::Look) -> String {
    if let Some(branch) = look.branch.as_deref().filter(|b| !super::PROTECTED_BRANCHES.contains(b)) {
        return branch.to_string();
    }
    (1..)
        .map(|n| if n == 1 { WORK_BRANCH.to_string() } else { format!("{WORK_BRANCH}-{n}") })
        .find(|name| !git.has_branch(name) || look.uncommitted == 0)
        .expect("an unbounded range")
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectInput {
    pub mode: Mode,
    pub dir: String,
}

#[tauri::command]
pub async fn standalone_source_inspect(app: AppHandle, input: InspectInput) -> Result<Inspection, IpcError> {
    let state = state_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = expand(&input.dir);
        match input.mode {
            Mode::Cloned => inspect_new(&dir),
            Mode::Linked => {
                let git = git_in(&state, &dir, None).ok();
                inspect_linked(git.as_ref(), &dir)
            }
        }
    })
    .await
    .map_err(|e| IpcError::new("IO", e.to_string()))
}

// ── the install ──────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeginInput {
    pub mode: Mode,
    pub dir: String,
    pub github: Option<bool>,
    /// 고급: the work branch the user named, instead of the one the app would pick.
    #[serde(default)]
    pub work_branch: Option<String>,
}

/// What the page says of a work branch name [`git::work_branch_problem`] refuses.
fn work_branch_refused(problem: &str) -> IpcError {
    let message = match problem {
        "empty" => tr("작업 브랜치 이름을 적어 주세요", "Give the work branch a name", "作業ブランチの名前を入力してください"),
        "protected" => tr(
            "main·develop 은 공식 저장소를 따라가는 브랜치라 작업 브랜치로 쓸 수 없습니다",
            "main and develop follow the official repository, so they cannot be the work branch",
            "main・develop は公式リポジトリに合わせるブランチのため、作業ブランチにはできません",
        ),
        _ => tr("git 브랜치 이름으로 쓸 수 없는 이름입니다", "That is not a name git takes for a branch", "git のブランチ名として使えない名前です"),
    };
    IpcError::new("WORK_BRANCH", message.to_string())
}

fn work_branch_taken(name: &str) -> String {
    format!(
        "{} ({name})",
        tr(
            "고치던 파일이 있어 이미 있는 브랜치로 바꿀 수 없습니다. 먼저 저장하거나 새 브랜치 이름을 적으세요",
            "There are files being changed, so it cannot switch to a branch that exists. Save them first, or name a new branch",
            "編集中のファイルがあるため、既存のブランチには切り替えられません。先に保存するか、新しいブランチ名を入力してください",
        )
    )
}

/// Starts an install: saves what was chosen and runs the steps in the background.
#[tauri::command]
pub async fn standalone_source_begin(app: AppHandle, input: BeginInput) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    if SourceState::load(&state.layout).is_some_and(|s| s.installed) {
        return Err(IpcError::new("SOURCE_INSTALLED", tr("이미 소스 설치가 있습니다. 먼저 삭제하거나 연결을 해제하세요", "There is a source install already. Remove or unlink it first", "すでにソースインストールがあります。先に削除するか接続を解除してください").to_string()));
    }
    let dir = expand(&input.dir);
    let wanted = input.work_branch.as_deref().map(str::trim).filter(|b| !b.is_empty()).map(str::to_string);
    if let Some(problem) = wanted.as_deref().and_then(git::work_branch_problem) {
        return Err(work_branch_refused(problem));
    }
    let check_state = state.clone();
    let check_dir = dir.clone();
    let check_wanted = wanted.clone();
    let (inspection, taken) = tauri::async_runtime::spawn_blocking(move || match input.mode {
        Mode::Cloned => (inspect_new(&check_dir), false),
        Mode::Linked => {
            let git = git_in(&check_state, &check_dir, None).ok();
            let inspection = inspect_linked(git.as_ref(), &check_dir);
            // `git switch` to a branch that exists cannot carry uncommitted changes; `-c` can.
            let taken = check_wanted.as_deref().is_some_and(|name| {
                inspection.branch.as_deref() != Some(name) && inspection.uncommitted > 0 && git.as_ref().is_some_and(|g| g.has_branch(name))
            });
            (inspection, taken)
        }
    })
    .await
    .map_err(|e| IpcError::new("IO", e.to_string()))?;
    if !inspection.ok {
        return Err(IpcError::new("SOURCE_FOLDER", inspection.problem.unwrap_or_default()));
    }
    if taken {
        return Err(IpcError::new("WORK_BRANCH", work_branch_taken(wanted.as_deref().unwrap_or_default())));
    }
    let work_branch = match (input.mode, wanted, inspection.work_branch) {
        (_, Some(branch), _) => branch,
        (Mode::Linked, None, Some(branch)) => branch,
        _ => WORK_BRANCH.to_string(),
    };
    let source = SourceState {
        dir: dir.clone(),
        mode: input.mode,
        work_branch,
        upstream_remote: inspection.official_remote.or(inspection.add_remote).unwrap_or_else(|| UPSTREAM.to_string()),
        github: input.github,
        ..Default::default()
    };
    let plan = match input.mode {
        Mode::Cloned => steps::install_plan(Mode::Cloned, Missing::default()),
        Mode::Linked => inspection.missing,
    };
    let claim = state.source.claim("install", plan.clone()).ok_or_else(busy)?;
    source.save(&state.layout).map_err(|e| IpcError::new("IO", e.to_string()))?;
    spawn_install(app, state.clone(), claim, plan);
    Ok(view_of(&state))
}

/// Goes on with an install that stopped (an error, a cancel, the app quit): the steps not done yet.
#[tauri::command]
pub async fn standalone_source_resume(app: AppHandle) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    let source = SourceState::load(&state.layout).ok_or_else(|| IpcError::new("SOURCE_NOT_STARTED", "no source install".to_string()))?;
    let plan = if source.installed {
        // A finished install asked again is a full rebuild of what the folder lacks.
        steps::install_plan(Mode::Linked, Missing::of(&source.dir))
    } else {
        let full = match source.mode {
            Mode::Cloned => steps::install_plan(Mode::Cloned, Missing::default()),
            Mode::Linked => steps::install_plan(Mode::Linked, Missing::of(&source.dir)),
        };
        steps::remaining(&full, &source.done)
    };
    let claim = state.source.claim(if source.installed { "rebuild" } else { "install" }, plan.clone()).ok_or_else(busy)?;
    spawn_install(app, state.clone(), claim, plan);
    Ok(view_of(&state))
}

fn spawn_install(app: AppHandle, state: SharedStandalone, claim: JobClaim, plan: Vec<Step>) {
    tauri::async_runtime::spawn(async move {
        let rt = Arc::clone(&state.source);
        match run_steps(&state, &plan).await {
            Ok(()) => rt.log(tr("✓ 끝났습니다", "✓ Done", "✓ 完了しました")),
            Err((code, detail)) => {
                rt.log(format!("✗ {detail}"));
                rt.fail(&code, detail);
            }
        }
        refresh(&state).await;
        drop(claim);
        // A rebuild of the folder the server runs from takes effect with a restart.
        if plan.contains(&Step::Check) && super::active(&state.layout).is_some() && state.supervisor.ready().is_some() {
            restart(&app, &state).await;
        }
    });
}

/// Runs `plan` in order, saving each step as done, so a stop goes on from the next.
async fn run_steps(state: &SharedStandalone, plan: &[Step]) -> Result<(), Fail> {
    let rt = Arc::clone(&state.source);
    for &step in plan {
        if rt.cancel.load(Ordering::SeqCst) {
            return Err(fail("CANCELLED", tr("취소했습니다", "Cancelled", "キャンセルしました")));
        }
        rt.set_step(Some(step));
        rt.log(format!("▶ {}", step_label(step)));
        let mut source = SourceState::load(&state.layout).ok_or_else(|| fail("SOURCE_NOT_STARTED", "source-install.json"))?;
        run_step(state, &mut source, step).await?;
        source.mark_done(step);
        save(&state.layout, &source)?;
        rt.step_done(step);
    }
    rt.set_step(None);
    Ok(())
}

pub fn step_label(step: Step) -> &'static str {
    match step {
        Step::Clone => tr("소스 받기", "Getting the source", "ソースの取得"),
        Step::Prepare => tr("고친 내용을 따로 저장할 곳 준비", "Setting up a separate place for your changes", "直した内容を別に保存する場所の準備"),
        Step::Node => tr("Node 받기", "Getting Node", "Node の取得"),
        Step::Yarn => tr("yarn 설치", "Installing yarn", "yarn のインストール"),
        Step::RootDeps => tr("의존성 설치 (yarn install)", "Installing dependencies (yarn install)", "依存関係のインストール (yarn install)"),
        Step::ServerDeps => tr("서버 의존성 설치 (server)", "Installing the server's dependencies", "サーバーの依存関係のインストール"),
        Step::ApiDeps => tr("API 의존성 설치 (api)", "Installing the API's dependencies", "API の依存関係のインストール"),
        Step::Web => tr("화면 빌드 (web)", "Building the web", "画面のビルド (web)"),
        Step::Check => tr("실행 준비 확인", "Checking it can run", "実行準備の確認"),
    }
}

async fn run_step(state: &SharedStandalone, source: &mut SourceState, step: Step) -> Result<(), Fail> {
    let rt = Arc::clone(&state.source);
    let log_rt = Arc::clone(&rt);
    let log = move |line: String| log_rt.log(line);
    let tools = Toolchain::new(&state.layout);
    let dir = source.dir.clone();
    match step {
        Step::Clone => {
            if dir.join(".git").exists() {
                rt.log(tr("이미 받아 두었습니다", "Already there", "取得済みです"));
                return Ok(());
            }
            let parent = dir.parent().ok_or_else(|| fail("SOURCE_FOLDER", dir.display().to_string()))?;
            std::fs::create_dir_all(parent).map_err(|e| fail("IO", e.to_string()))?;
            let git = git_in(state, parent, None)?;
            let url = super::clone_url();
            let target = dir.display().to_string();
            let cloned = git
                .stream(&["clone", "--progress", "--origin", UPSTREAM, "--branch", UPSTREAM_BRANCH, &url, &target], &log)
                .await;
            if let Err(e) = cloned {
                // A half clone is not resumable by git; the next try starts over in an empty folder.
                let _ = std::fs::remove_dir_all(&dir);
                return Err(fail("CLONE_FAILED", e));
            }
            Ok(())
        }
        Step::Prepare => prepare(state, source, &log).await,
        Step::Node => {
            let version = super::wanted_node_version(&dir).ok_or_else(|| {
                fail("NODE_VERSION_MISSING", tr("server/package.json 에 standalone.nodeVersion 이 없습니다", "server/package.json names no standalone.nodeVersion", "server/package.json に standalone.nodeVersion がありません"))
            })?;
            if !tools.has_node(&version) {
                let progress_rt = Arc::clone(&rt);
                let mut progress = move |done: u64, total: u64, _: bool| progress_rt.set_progress(done, total);
                toolchain::install_node(&tools, &version, &rt.cancel, &mut progress).await.map_err(|e| fail("NODE_FAILED", e.to_string()))?;
            }
            rt.log(format!("Node {version}"));
            source.node_version = Some(version);
            Ok(())
        }
        Step::Check => {
            dev_source::check(&dir).map_err(|e| fail(&e.code, e.message))?;
            let contract = super::read_standalone_field(&dir, "runContract").and_then(|v| v.as_u64());
            super::contract_allows(contract).map_err(|m| fail("SOURCE_CONTRACT", m))?;
            let git = git_in(state, &dir, source.node_version.as_deref())?;
            source.built_from = git.head();
            source.installed = true;
            Ok(())
        }
        _ => {
            let version = source.node_version.clone().or_else(|| super::wanted_node_version(&dir)).ok_or_else(|| fail("NODE_VERSION_MISSING", "nodeVersion"))?;
            let node = tools.node_exe(&version);
            if !node.is_file() {
                return Err(fail("SOURCE_NODE_MISSING", node.display().to_string()));
            }
            if step == Step::Yarn && tools.has_yarn() {
                rt.log(format!("yarn {}", toolchain::YARN_VERSION));
                return Ok(());
            }
            let git = git_exe(state);
            let path = path_env(&tools, Some(&version), git.as_deref());
            for call in steps::invocations(step, &dir, &tools, &version) {
                steps::run(&call, &node, &path, &rt.cancel, &log).await.map_err(|e| {
                    if e == "CANCELLED" {
                        fail("CANCELLED", tr("취소했습니다", "Cancelled", "キャンセルしました"))
                    } else {
                        fail("BUILD_FAILED", format!("{}: {e}", step_label(step)))
                    }
                })?;
            }
            Ok(())
        }
    }
}

/// The work branch, the remote to the official repository, this computer's git settings and the
/// hook. A cloned folder is the app's; a linked one is only added to.
async fn prepare(state: &SharedStandalone, source: &mut SourceState, log: &(dyn Fn(String) + Send + Sync)) -> Result<(), Fail> {
    let git = git_in(state, &source.dir, None)?;
    let run = |args: &[&str]| git.run(args).map_err(|e| fail("GIT_FAILED", e));
    let remotes = git.remotes();
    if !remotes.iter().any(|(name, _)| name == &source.upstream_remote) {
        // Added, never renamed or rewritten: the folder's other remotes are the user's.
        let url = format!("https://github.com/{}.git", super::SOURCE_REPO);
        run(&["remote", "add", &source.upstream_remote, &url])?;
        log(format!("git remote add {} {url}", source.upstream_remote));
    }
    if source.mode == Mode::Linked {
        git.stream(&["fetch", "--progress", &source.upstream_remote, UPSTREAM_BRANCH], log).await.map_err(|e| fail("FETCH_FAILED", e))?;
    }
    let branch = git.look().branch;
    if branch.as_deref() != Some(source.work_branch.as_str()) {
        if git.has_branch(&source.work_branch) {
            run(&["switch", &source.work_branch])?;
        } else if source.mode == Mode::Cloned {
            let from = format!("{}/{UPSTREAM_BRANCH}", source.upstream_remote);
            run(&["switch", "-c", &source.work_branch, "--no-track", &from])?;
        } else {
            // From where the folder is, uncommitted changes and all (switch carries them).
            run(&["switch", "-c", &source.work_branch])?;
        }
        log(format!("git switch {}", source.work_branch));
    }
    if source.mode == Mode::Cloned {
        if cfg!(windows) {
            run(&["config", "core.longpaths", "true"])?;
            run(&["config", "core.autocrlf", "false"])?;
        }
        if git.run(&["config", "user.email"]).map(|s| s.trim().is_empty()).unwrap_or(true) {
            // Commits made here (an update's save, an agent's work) need an author; this one stays
            // in this folder and never reaches the official repository unless the user sends it.
            let user = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "me".to_string());
            run(&["config", "user.name", &user])?;
            run(&["config", "user.email", &format!("{user}@localhost")])?;
        }
        let git_dir = PathBuf::from(run(&["rev-parse", "--absolute-git-dir"])?.trim());
        if git::install_hook(&git_dir, env!("BRAND_PRODUCT_NAME")).map_err(|e| fail("IO", e.to_string()))? {
            log("pre-commit hook".to_string());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn standalone_source_cancel(app: AppHandle) -> Result<(), IpcError> {
    state_of(&app)?.source.cancel.store(true, Ordering::SeqCst);
    Ok(())
}

/// Closes a finished job's panel.
#[tauri::command]
pub fn standalone_source_dismiss(app: AppHandle) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    state.source.dismiss();
    Ok(view_of(&state))
}

// ── the server and its data ──────────────────────────────────────────────────────────────────────

/// Stops the server, holds every start off while `work` runs on the data, and brings the server back
/// when it was running. `work` runs off the async workers.
async fn with_server_stopped<T: Send + 'static>(
    app: &AppHandle,
    state: &SharedStandalone,
    work: impl FnOnce(&Layout) -> T + Send + 'static,
) -> Result<T, Fail> {
    let was_running = state.supervisor.ready().is_some();
    state.supervisor.stop().await;
    let result = {
        let _no_start = state.start_lock.lock().await;
        // A start already past its check finished first: stop that too.
        state.supervisor.stop().await;
        let layout = state.layout.clone();
        tauri::async_runtime::spawn_blocking(move || work(&layout)).await.map_err(|e| fail("IO", e.to_string()))?
    };
    if was_running {
        if let Err(e) = ensure_started(app).await {
            eprintln!("[standalone] 소스 작업 뒤 시작 실패: {e}");
        }
    }
    Ok(result)
}

/// The migrations the data may carry now: a source run's, or the package's when the data has only
/// ever seen the package.
fn data_migrations(layout: &Layout) -> Vec<String> {
    SourceState::load(layout)
        .map(|s| s.migrations)
        .filter(|m| !m.is_empty())
        .or_else(|| super::package_migrations(layout))
        .unwrap_or_default()
}

fn take_backup(layout: &Layout, reason: &str) -> Result<Option<backup::Backup>, Fail> {
    backup::create(layout, reason, &data_migrations(layout)).map_err(|e| fail("BACKUP_FAILED", e.to_string()))
}

/// Backs the data up with the server stopped and brought back: what an agent job on the source
/// folder does first. Called by the product's trigger worker.
pub async fn backup_now(app: &AppHandle, reason: &'static str) -> Result<(), String> {
    let state = standalone(app).ok_or("단독버전을 사용할 수 없습니다")?;
    let made = with_server_stopped(app, &state, move |layout| take_backup(layout, reason)).await.map_err(|(_, d)| d)?;
    made.map_err(|(_, d)| d)?;
    refresh(&state).await;
    Ok(())
}

async fn restart(app: &AppHandle, state: &SharedStandalone) {
    state.supervisor.stop().await;
    if let Err(e) = ensure_started(app).await {
        eprintln!("[standalone] 소스 실행을 다시 시작하지 못했습니다: {e}");
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UseInput {
    /// The source (`true`) or the package (`false`).
    pub source: bool,
}

/// 실행 전환: the server from the source folder, or back from the installed package. To the source,
/// the data is backed up first; back to the package, only when the package knows every migration
/// the source run may have made (otherwise the page offers a restore, or staying on the source).
#[tauri::command]
pub async fn standalone_source_use(app: AppHandle, input: UseInput) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    if let Some(error) = state.start_refused() {
        return Err(IpcError::new(&error.code, error.message));
    }
    let mut source = installed_state(&state.layout)?;
    if source.active == input.source {
        return Ok(view_of(&state));
    }
    if !input.source {
        if !state.layout.is_installed() {
            return Err(IpcError::new("PACKAGE_MISSING", tr("설치된 패키지가 없습니다. 먼저 패키지를 설치하세요", "No package is installed. Install it first", "インストール済みのパッケージがありません。先にインストールしてください").to_string()));
        }
        package_guard(&state.layout)?;
    }
    let wanted = input.source;
    let result = with_server_stopped(&app, &state, move |layout| -> Result<(), Fail> {
        if wanted {
            take_backup(layout, "source")?;
        }
        source.active = wanted;
        save(layout, &source)
    })
    .await
    .and_then(|r| r);
    result.map_err(ipc)?;
    refresh(&state).await;
    if state.supervisor.ready().is_none() {
        if let Err(error) = ensure_started(&app).await {
            return Err(IpcError::new(&error.code, super::super::failure_text(&error.code, &error.message)));
        }
    }
    Ok(view_of(&state))
}

/// Refuses the package on data a source run took past it (`SOURCE_DATA_AHEAD`, naming the
/// migrations): the package itself would refuse it as `DATA_TOO_NEW`.
pub fn package_guard(layout: &Layout) -> Result<(), IpcError> {
    let Some(source) = SourceState::load(layout) else {
        return Ok(());
    };
    let Some(known) = super::package_migrations(layout) else {
        return Ok(());
    };
    let unknown = super::unknown_migrations(&source.migrations, &known);
    if unknown.is_empty() {
        return Ok(());
    }
    Err(IpcError::new(
        "SOURCE_DATA_AHEAD",
        format!(
            "{}\n{}",
            tr(
                "소스 실행이 데이터에 패키지가 모르는 변경을 했습니다. 소스 실행 전 백업으로 되돌리거나 소스로 계속 실행하세요.",
                "The source run changed the data in ways the package does not know. Restore a backup from before it, or keep running from the source.",
                "ソース実行がパッケージの知らない変更をデータに加えました。ソース実行前のバックアップに戻すか、ソースで実行を続けてください。",
            ),
            unknown.join(", ")
        ),
    ))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreInput {
    pub id: String,
}

/// Puts a backup back as the data folder (what is there now becomes a backup of its own).
#[tauri::command]
pub async fn standalone_source_restore(app: AppHandle, input: RestoreInput) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    if !backup::valid_id(&input.id) {
        return Err(IpcError::new("BACKUP_INVALID", input.id));
    }
    if let Some(error) = state.start_refused() {
        return Err(IpcError::new(&error.code, error.message));
    }
    let _claim = state.source.claim("restore", Vec::new()).ok_or_else(busy)?;
    let id = input.id.clone();
    with_server_stopped(&app, &state, move |layout| restore_data(layout, &id)).await.and_then(|r| r).map_err(ipc)?;
    refresh(&state).await;
    Ok(view_of(&state))
}

/// The restore itself, with the migrations the data carries put back to the backup's.
fn restore_data(layout: &Layout, id: &str) -> Result<(), Fail> {
    backup::restore(layout, id, &data_migrations(layout)).map_err(|e| fail("RESTORE_FAILED", e.to_string()))?;
    if let Some(mut source) = SourceState::load(layout) {
        source.migrations = backup::migrations_of(layout, id);
        save(layout, &source)?;
    }
    Ok(())
}

// ── updates ──────────────────────────────────────────────────────────────────────────────────────

/// Asks the official repository what is new (`git fetch`), and how far behind the work branch is.
async fn fetch(state: &SharedStandalone) -> Result<(), Fail> {
    let source = SourceState::load(&state.layout).filter(|s| s.installed).ok_or_else(|| fail("SOURCE_NOT_INSTALLED", ""))?;
    let git = git_in(state, &source.dir, source.node_version.as_deref())?;
    let layout = state.layout.clone();
    tauri::async_runtime::spawn_blocking(move || {
        git.run(&["fetch", "--quiet", &source.upstream_remote, UPSTREAM_BRANCH]).map_err(|e| fail("FETCH_FAILED", e))?;
        let (behind, titles) = git.behind(&source.upstream_remote, UPSTREAM_BRANCH).map_err(|e| fail("GIT_FAILED", e))?;
        // Saved over a fresh read: a job may have changed the file meanwhile.
        let mut now = SourceState::load(&layout).unwrap_or(source);
        now.behind = Some(behind);
        now.behind_titles = titles;
        now.last_fetch = Some(chrono::Local::now().to_rfc3339());
        save(&layout, &now)
    })
    .await
    .map_err(|e| fail("IO", e.to_string()))?
}

#[tauri::command]
pub async fn standalone_source_update_check(app: AppHandle) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    if state.source.busy() {
        return Err(busy());
    }
    fetch(&state).await.map_err(ipc)?;
    Ok(view_of(&state))
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInput {
    /// Commit what is uncommitted first ("커밋하고 업데이트").
    #[serde(default)]
    pub commit_first: bool,
}

/// 소스 업데이트: merges the official repository's main into the work branch, rebuilds what the
/// merge touched and restarts. A conflict takes the merge back and says so.
#[tauri::command]
pub async fn standalone_source_update(app: AppHandle, input: UpdateInput) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    installed_state(&state.layout)?;
    let claim = state.source.claim("update", Vec::new()).ok_or_else(busy)?;
    let job_state = state.clone();
    tauri::async_runtime::spawn(async move {
        let rt = Arc::clone(&job_state.source);
        if let Err((code, detail)) = update(&app, &job_state, input.commit_first).await {
            rt.log(format!("✗ {detail}"));
            rt.fail(&code, detail);
        }
        refresh(&job_state).await;
        drop(claim);
    });
    Ok(view_of(&state))
}

async fn update(app: &AppHandle, state: &SharedStandalone, commit_first: bool) -> Result<(), Fail> {
    let rt = Arc::clone(&state.source);
    let log_rt = Arc::clone(&rt);
    let log = move |line: String| log_rt.log(line);
    let source = SourceState::load(&state.layout).ok_or_else(|| fail("SOURCE_NOT_INSTALLED", ""))?;
    let git = git_in(state, &source.dir, source.node_version.as_deref())?;
    let look = git.look();
    if look.branch.as_deref() != Some(source.work_branch.as_str()) {
        return Err(fail(
            "SOURCE_BRANCH",
            format!(
                "{} ({} → {})",
                tr("소스 폴더가 앱이 준비한 작업 상태가 아닙니다", "The source folder is not where the app set it up to work", "ソースフォルダーがアプリの準備した作業状態ではありません"),
                look.branch.unwrap_or_default(),
                source.work_branch
            ),
        ));
    }
    if look.uncommitted > 0 {
        if !commit_first {
            return Err(fail(
                "SOURCE_UNCOMMITTED",
                tr("아직 저장 전인 변경이 있습니다. 저장하고 업데이트하세요", "There are changes not saved yet. Save them, then update", "まだ保存していない変更があります。保存してから更新してください"),
            ));
        }
        git.run(&["add", "-A"]).map_err(|e| fail("GIT_FAILED", e))?;
        git.run(&["commit", "--no-verify", "-m", "chore: save work before update"]).map_err(|e| fail("GIT_FAILED", e))?;
        log("git commit (chore: save work before update)".to_string());
    }
    rt.log(tr("▶ 새 내용 받기 (git fetch)", "▶ Fetching (git fetch)", "▶ 新しい内容の取得 (git fetch)"));
    git.stream(&["fetch", "--progress", &source.upstream_remote, UPSTREAM_BRANCH], &log).await.map_err(|e| fail("FETCH_FAILED", e))?;
    let (behind, _) = git.behind(&source.upstream_remote, UPSTREAM_BRANCH).map_err(|e| fail("GIT_FAILED", e))?;
    let before = git.head().ok_or_else(|| fail("GIT_FAILED", "HEAD"))?;
    if behind == 0 {
        rt.log(tr("이미 최신입니다", "Already up to date", "すでに最新です"));
        let mut now = SourceState::load(&state.layout).unwrap_or(source);
        now.behind = Some(0);
        now.behind_titles.clear();
        return save(&state.layout, &now);
    }

    // The data first: the new code may migrate it on its first start.
    let active = source.active;
    let backup = if active {
        rt.log(tr("▶ 데이터 백업", "▶ Backing up the data", "▶ データのバックアップ"));
        state.supervisor.stop().await;
        let layout = state.layout.clone();
        tauri::async_runtime::spawn_blocking(move || take_backup(&layout, "update")).await.map_err(|e| fail("IO", e.to_string()))??
    } else {
        None
    };

    rt.log(tr("▶ 합치기 (git merge)", "▶ Merging (git merge)", "▶ マージ (git merge)"));
    let upstream = format!("{}/{UPSTREAM_BRANCH}", source.upstream_remote);
    if let Err(e) = git.stream(&["merge", "--no-edit", &upstream], &log).await {
        let conflicted = git.run(&["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
        let _ = git.run(&["merge", "--abort"]);
        rt.log(tr("충돌이 나서 합치기를 되돌렸습니다", "It conflicted, so the merge was taken back", "競合したため、マージを取り消しました"));
        for f in conflicted.lines().filter(|l| !l.trim().is_empty()) {
            rt.log(format!("  {f}"));
        }
        rt.set_conflict();
        if active {
            restart(app, state).await;
        }
        return Err(fail("SOURCE_CONFLICT", e));
    }
    let after = git.head().unwrap_or_default();
    let changed = git.changed_files(&before, &after);
    let node_changed = super::wanted_node_version(&source.dir) != source.node_version;
    let plan = steps::rebuild_plan(&changed, node_changed);
    rt.set_steps(plan.clone());
    let mut now = SourceState::load(&state.layout).unwrap_or(source);
    now.previous = Some(PreviousUpdate { commit: before, after, backup: backup.map(|b| b.id) });
    now.behind = Some(0);
    now.behind_titles.clear();
    save(&state.layout, &now)?;
    let built = run_steps(state, &plan).await;
    if active {
        restart(app, state).await;
    }
    built
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkBranchInput {
    pub name: String,
}

/// 작업 브랜치 바꾸기 (고급): the folder goes to another work branch, an existing one (only from a
/// clean folder) or a new one made where the folder is (uncommitted changes go along), and what
/// differs between the two is rebuilt. The update before it can no longer be taken back.
#[tauri::command]
pub async fn standalone_source_set_work_branch(app: AppHandle, input: WorkBranchInput) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    let source = installed_state(&state.layout)?;
    let name = input.name.trim().to_string();
    if let Some(problem) = git::work_branch_problem(&name) {
        return Err(work_branch_refused(problem));
    }
    if name == source.work_branch {
        return Ok(view_of(&state));
    }
    let git = git_in(&state, &source.dir, source.node_version.as_deref()).map_err(ipc)?;
    let claim = state.source.claim("git", Vec::new()).ok_or_else(busy)?;
    let job_state = state.clone();
    tauri::async_runtime::spawn(async move {
        let rt = Arc::clone(&job_state.source);
        let mut moved = false;
        let switched = async {
            if git::operation_in_progress(&source.dir) {
                return Err(fail(
                    "GIT_BUSY",
                    tr("소스 폴더에서 합치기가 진행 중입니다. 끝내거나 되돌린 뒤 바꾸세요", "A merge is under way in the source folder. Finish or abort it first", "ソースフォルダーでマージが進行中です。完了するか取り消してから切り替えてください"),
                ));
            }
            let look = git.look();
            let before = git.head().unwrap_or_default();
            if git.has_branch(&name) {
                if look.uncommitted > 0 {
                    return Err(fail("SOURCE_UNCOMMITTED", work_branch_taken(&name)));
                }
                git.run(&["switch", &name]).map_err(|e| fail("GIT_FAILED", e))?;
            } else {
                git.run(&["switch", "-c", &name]).map_err(|e| fail("GIT_FAILED", e))?;
            }
            rt.log(format!("git switch {name}"));
            let after = git.head().unwrap_or_default();
            let mut now = SourceState::load(&job_state.layout).ok_or_else(|| fail("SOURCE_NOT_INSTALLED", ""))?;
            now.work_branch = name.clone();
            now.previous = None;
            if let Ok((behind, titles)) = git.behind(&now.upstream_remote, UPSTREAM_BRANCH) {
                now.behind = Some(behind);
                now.behind_titles = titles;
            }
            save(&job_state.layout, &now)?;
            let changed = git.changed_files(&before, &after);
            moved = !changed.is_empty();
            let plan = steps::rebuild_plan(&changed, super::wanted_node_version(&now.dir) != now.node_version);
            rt.set_steps(plan.clone());
            run_steps(&job_state, &plan).await
        }
        .await;
        if let Err((code, detail)) = switched {
            rt.log(format!("✗ {detail}"));
            rt.fail(&code, detail);
        }
        if moved && super::active(&job_state.layout).is_some() && job_state.supervisor.ready().is_some() {
            restart(&app, &job_state).await;
        }
        refresh(&job_state).await;
        drop(claim);
    });
    Ok(view_of(&state))
}

/// 업데이트 되돌리기: the work branch back to before the last update (only while that update is
/// still its tip), the data back to the backup taken before it, and the build to match.
#[tauri::command]
pub async fn standalone_source_update_revert(app: AppHandle) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    let source = installed_state(&state.layout)?;
    let previous = source.previous.clone().ok_or_else(|| IpcError::new("NOTHING_TO_REVERT", tr("되돌릴 업데이트가 없습니다", "There is no update to take back", "取り消す更新がありません").to_string()))?;
    let git = git_in(&state, &source.dir, source.node_version.as_deref()).map_err(ipc)?;
    if git.head().as_deref() != Some(previous.after.as_str()) {
        return Err(IpcError::new(
            "REVERT_MOVED",
            tr("업데이트 뒤에 저장한 변경이 있어 되돌릴 수 없습니다", "Changes were saved after the update, so it cannot be taken back", "更新の後に保存した変更があるため、取り消せません").to_string(),
        ));
    }
    let claim = state.source.claim("revert", Vec::new()).ok_or_else(busy)?;
    let job_state = state.clone();
    tauri::async_runtime::spawn(async move {
        let rt = Arc::clone(&job_state.source);
        let reverted = async {
            // `--keep` refuses rather than lose an uncommitted change.
            git.run(&["reset", "--keep", &previous.commit]).map_err(|e| fail("GIT_FAILED", e))?;
            rt.log(format!("git reset --keep {}", &previous.commit[..previous.commit.len().min(10)]));
            if let Some(id) = previous.backup.clone() {
                rt.log(tr("▶ 데이터 되돌리기", "▶ Restoring the data", "▶ データの復元"));
                with_server_stopped(&app, &job_state, move |layout| restore_data(layout, &id)).await??;
            }
            let mut now = SourceState::load(&job_state.layout).ok_or_else(|| fail("SOURCE_NOT_INSTALLED", ""))?;
            now.previous = None;
            save(&job_state.layout, &now)?;
            let changed = git.changed_files(&previous.commit, &previous.after);
            let plan = steps::rebuild_plan(&changed, super::wanted_node_version(&now.dir) != now.node_version);
            rt.set_steps(plan.clone());
            run_steps(&job_state, &plan).await
        }
        .await;
        if let Err((code, detail)) = reverted {
            rt.log(format!("✗ {detail}"));
            rt.fail(&code, detail);
        }
        if super::active(&job_state.layout).is_some() {
            restart(&app, &job_state).await;
        }
        refresh(&job_state).await;
        drop(claim);
    });
    Ok(view_of(&state))
}

/// 에이전트에게 충돌 해결 맡기기: the product makes an issue of the conflict for its agent.
#[tauri::command]
pub async fn standalone_source_conflict_to_agent(app: AppHandle) -> Result<(), IpcError> {
    let state = state_of(&app)?;
    let source = installed_state(&state.layout)?;
    let feature = super::feature().ok_or_else(|| IpcError::new("UNAVAILABLE", "no feature".to_string()))?;
    let origin = super::super::live_origin(&app).ok_or_else(not_running)?;
    let titles = source.behind_titles.iter().take(15).map(|t| format!("- {t}")).collect::<Vec<_>>().join("\n");
    let conflicted = state.source.view().map(|j| j.log.iter().filter(|l| l.starts_with("  ")).map(|l| format!("- {}", l.trim())).collect::<Vec<_>>().join("\n")).unwrap_or_default();
    let detail = format!(
        "upstream: {}/{UPSTREAM_BRANCH} → {}\n\n{}\n{titles}\n\n{}\n{conflicted}",
        source.upstream_remote,
        source.work_branch,
        tr("받아 올 커밋", "Commits to bring in", "取り込むコミット"),
        tr("충돌한 파일", "Conflicting files", "競合したファイル"),
    );
    let path = feature.conflict_to_agent(origin.clone(), detail).await.map_err(|e| IpcError::new("CONFLICT_ISSUE_FAILED", e))?;
    open_on_server(&app, &origin, &path).await
}

fn not_running() -> IpcError {
    IpcError::new("NOT_RUNNING", tr("단독버전 서버가 실행 중이 아닙니다", "The Standalone server is not running", "スタンドアロン版サーバーが実行されていません").to_string())
}

async fn open_on_server(app: &AppHandle, origin: &str, path: &str) -> Result<(), IpcError> {
    let target = format!("{origin}{}", if path.starts_with('/') { path.to_string() } else { format!("/{path}") });
    servers::open_link_beside(app, &target).await.map(|_| ()).map_err(|e| IpcError::new("OPEN_FAILED", e))
}

/// 이슈로 기능 고치기: the product's page for writing the change down.
#[tauri::command]
pub async fn standalone_source_new_issue(app: AppHandle) -> Result<(), IpcError> {
    state_of(&app)?;
    let feature = super::feature().ok_or_else(|| IpcError::new("UNAVAILABLE", "no feature".to_string()))?;
    let origin = super::super::live_origin(&app).ok_or_else(not_running)?;
    let path = feature.new_issue_path(origin.clone()).await.map_err(|e| IpcError::new("OPEN_FAILED", e))?;
    open_on_server(&app, &origin, &path).await
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoReflectInput {
    pub on: bool,
}

#[tauri::command]
pub fn standalone_source_set_auto_reflect(app: AppHandle, input: AutoReflectInput) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    let mut source = installed_state(&state.layout)?;
    source.auto_reflect = input.on;
    source.save(&state.layout).map_err(|e| IpcError::new("IO", e.to_string()))?;
    if !input.on {
        *state.source.reflect.lock().expect("source lock") = None;
    }
    Ok(view_of(&state))
}

/// 폴더 열기. Takes no path: only the install's own folder.
#[tauri::command]
pub fn standalone_source_open_folder(app: AppHandle) -> Result<(), IpcError> {
    let state = state_of(&app)?;
    let source = SourceState::load(&state.layout).ok_or_else(|| IpcError::new("SOURCE_NOT_STARTED", String::new()))?;
    app.opener().reveal_item_in_dir(source.dir.join("server")).map_err(|e| IpcError::new("REVEAL_FAILED", e.to_string()))
}

/// 소스 설치 삭제 (a cloned folder) / 연결 해제 (a linked one): the app forgets the folder and its
/// toolchain, and runs the package again. **The folder itself is never deleted**: it holds the
/// user's work. Refused while the data is ahead of the package (the same guard as switching).
#[tauri::command]
pub async fn standalone_source_remove(app: AppHandle) -> Result<StandaloneView, IpcError> {
    let state = state_of(&app)?;
    let _claim = state.source.claim("remove", Vec::new()).ok_or_else(busy)?;
    let source = SourceState::load(&state.layout);
    if source.as_ref().is_some_and(|s| s.active) {
        package_guard(&state.layout)?;
    }
    *state.source.reflect.lock().expect("source lock") = None;
    let was_active = source.as_ref().is_some_and(|s| s.active);
    with_server_stopped(&app, &state, move |layout| -> Result<(), Fail> {
        SourceState::forget(layout).map_err(|e| fail("IO", e.to_string()))?;
        let tools = Toolchain::new(layout);
        match std::fs::remove_dir_all(tools.root()) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(fail("IO", e.to_string())),
            _ => Ok(()),
        }
    })
    .await
    .and_then(|r| r)
    .map_err(ipc)?;
    *state.source.look.lock().expect("source lock") = None;
    *state.source.git.lock().expect("source lock") = None;
    if was_active && state.layout.is_installed() && state.supervisor.ready().is_none() {
        let _ = ensure_started(&app).await;
    }
    drop(_claim);
    state.source.dismiss();
    Ok(view_of(&state))
}

// ── the background loop ──────────────────────────────────────────────────────────────────────────

/// Reads what the page shows of the folder and the backups, off the async workers.
pub async fn refresh(state: &SharedStandalone) {
    let state = state.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let source = SourceState::load(&state.layout);
        let look = source.as_ref().filter(|s| s.dir.join(".git").exists()).and_then(|s| git_in(&state, &s.dir, None).ok()).map(|g| g.look());
        *state.source.look.lock().expect("source lock") = look;
        *state.source.backups.lock().expect("source lock") = if source.is_some() { backup::list(&state.layout) } else { Vec::new() };
    })
    .await;
}

/// The source install's background work while the app runs: the folder's look, the six-hourly
/// update check, and 자동 반영.
pub async fn watch(app: AppHandle, state: SharedStandalone) {
    if !super::offered() {
        return;
    }
    let mut last_look: Option<Instant> = None;
    let mut last_fetch: Option<Instant> = None;
    // 자동 반영: the code the running server started with, and the last look at it.
    let mut running: Option<(String, reflect::Fingerprint)> = None;
    let mut previous = reflect::Fingerprint::default();
    // A restart of 자동 반영 that did not come up, with the code it tried: tried again once the code
    // has changed from that and settled, rather than leaving the server down for good.
    let mut broken: Option<reflect::Fingerprint> = None;
    loop {
        tokio::time::sleep(REFLECT_EVERY).await;
        let Some(source) = SourceState::load(&state.layout) else {
            *state.source.reflect.lock().expect("source lock") = None;
            continue;
        };
        if last_look.is_none_or(|at| at.elapsed() >= LOOK_EVERY) {
            refresh(&state).await;
            last_look = Some(Instant::now());
        }
        if !source.installed {
            continue;
        }
        if !state.source.busy() && last_fetch.is_none_or(|at| at.elapsed() >= FETCH_EVERY) {
            last_fetch = Some(Instant::now());
            if let Err((_, e)) = fetch(&state).await {
                eprintln!("[standalone] 소스 업데이트를 확인하지 못했습니다: {e}");
            }
        }

        let origin = super::super::live_origin(&app);
        if let Some(tried) = broken {
            if !(source.active && source.auto_reflect) || origin.is_some() {
                // Switched off, or started some other way.
                broken = None;
            } else if !state.source.busy() {
                let dir = source.dir.clone();
                let (now, mid_merge) = tauri::async_runtime::spawn_blocking(move || {
                    (reflect::fingerprint(&dir, &reflect::SERVER_CODE), git::operation_in_progress(&dir))
                })
                .await
                .unwrap_or_default();
                if !mid_merge && reflect::settled_change(tried, previous, now) {
                    eprintln!("[standalone] 서버 코드가 다시 바뀌어 시작해 봅니다 (자동 반영)");
                    broken = match ensure_started(&app).await {
                        Ok(_) => None,
                        Err(e) => {
                            eprintln!("[standalone] 소스 실행을 다시 시작하지 못했습니다: {e}");
                            Some(now)
                        }
                    };
                }
                previous = now;
                continue;
            }
        }
        let reflecting = source.active && source.auto_reflect && origin.is_some() && !state.source.busy();
        if !reflecting {
            *state.source.reflect.lock().expect("source lock") = None;
            running = None;
            continue;
        }
        let origin = origin.unwrap_or_default();
        {
            let mut watch = state.source.reflect.lock().expect("source lock");
            if watch.is_none() {
                let tools = Toolchain::new(&state.layout);
                if let (Some(version), Some(node)) = (source.node_version.as_deref(), tools.node_for(&source.dir)) {
                    let path = path_env(&tools, Some(version), git_exe(&state).as_deref());
                    *watch = Some(reflect::Watch::start(&source.dir, &node, &path));
                }
            }
        }
        let dir = source.dir.clone();
        let (now, mid_merge) = tauri::async_runtime::spawn_blocking(move || {
            (reflect::fingerprint(&dir, &reflect::SERVER_CODE), git::operation_in_progress(&dir))
        })
        .await
        .unwrap_or_default();
        match &running {
            // A new run (a restart, a port change): what it started with is what is there now.
            Some((at, _)) if *at == origin => {}
            _ => {
                running = Some((origin.clone(), now));
                previous = now;
                continue;
            }
        }
        let started_with = running.as_ref().map(|(_, fp)| *fp).unwrap_or_default();
        // A merge, rebase or cherry-pick under way leaves conflict markers in the code: the server
        // keeps running the code it has until that is finished or taken back.
        if !mid_merge && reflect::settled_change(started_with, previous, now) {
            eprintln!("[standalone] 서버 코드가 바뀌어 다시 시작합니다 (자동 반영)");
            state.supervisor.stop().await;
            if let Err(e) = ensure_started(&app).await {
                eprintln!("[standalone] 소스 실행을 다시 시작하지 못했습니다: {e}");
                broken = Some(now);
            }
            running = None;
        }
        previous = now;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_install_wants_an_empty_or_new_folder() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(inspect_new(&tmp.path().join("new")).ok, "a folder still to be made");
        assert!(inspect_new(tmp.path()).ok, "an empty one");
        std::fs::write(tmp.path().join("x"), "").unwrap();
        assert!(!inspect_new(tmp.path()).ok, "not one with files");
        assert!(!inspect_new(&tmp.path().join("x")).ok, "not a file");
        assert!(!inspect_new(Path::new("relative/dir")).ok);
    }

    #[test]
    fn a_fork_is_a_remote_with_the_official_name() {
        if !super::super::offered() {
            return;
        }
        let name = super::super::SOURCE_REPO.rsplit('/').next().unwrap();
        assert!(looks_like_fork(&format!("https://github.com/someone/{name}.git")));
        assert!(looks_like_fork(&format!("git@github.com:someone/{name}")));
        assert!(!looks_like_fork("https://github.com/someone/other.git"));
    }

    #[test]
    fn a_linked_folder_must_be_the_products_repository() {
        let tmp = tempfile::tempdir().unwrap();
        let found = inspect_linked(None, tmp.path());
        assert!(!found.ok && found.problem.is_some(), "no server/start.js");
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_checkout_is_read_without_being_changed() {
        if !super::super::offered() {
            return;
        }
        let Some(exe) = toolchain::find_git(None) else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        std::fs::create_dir_all(dir.join("server")).unwrap();
        std::fs::create_dir_all(dir.join("api")).unwrap();
        std::fs::write(dir.join("server/start.js"), "").unwrap();
        let git = Git { exe, dir: dir.clone(), path_env: std::env::var_os("PATH").unwrap_or_default() };
        git.run(&["init", "-q", "-b", "main"]).unwrap();
        let found = inspect_linked(Some(&git), &dir);
        assert!(!found.ok, "no remote that is the product's: {found:?}");
        let name = super::super::SOURCE_REPO.rsplit('/').next().unwrap();
        git.run(&["remote", "add", "origin", &format!("https://github.com/me/{name}.git")]).unwrap();
        git.run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]).unwrap();
        let found = inspect_linked(Some(&git), &dir);
        assert!(found.ok, "{found:?}");
        assert_eq!(found.add_remote.as_deref(), Some(UPSTREAM), "a fork gets the official repository added");
        assert!(found.protected_branch, "on main");
        assert!(found.uncommitted > 0, "server/ and api/ are untracked");
        assert_eq!(git.remotes().len(), 1, "inspecting adds nothing");
        git.run(&["remote", "add", "upstream", &format!("https://github.com/{}.git", super::super::SOURCE_REPO)]).unwrap();
        let found = inspect_linked(Some(&git), &dir);
        assert_eq!((found.official_remote.as_deref(), found.add_remote), (Some("upstream"), None));
    }

    /// main, develop and a detached HEAD get a branch of the app's own, made from where the folder
    /// is; another branch is kept. A `my/work` that exists is reused only from a clean folder, and
    /// making the branch leaves uncommitted changes as they are.
    #[cfg(unix)]
    #[test]
    fn a_linked_checkout_gets_a_work_branch_of_its_own_from_main_or_develop() {
        if !super::super::offered() {
            return;
        }
        let Some(exe) = toolchain::find_git(None) else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        std::fs::create_dir_all(dir.join("server")).unwrap();
        std::fs::create_dir_all(dir.join("api")).unwrap();
        std::fs::write(dir.join("server/start.js"), "one").unwrap();
        let git = Git { exe, dir: dir.clone(), path_env: std::env::var_os("PATH").unwrap_or_default() };
        let commit = |message: &str| {
            git.run(&["add", "-A"]).unwrap();
            git.run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message]).unwrap();
        };
        git.run(&["init", "-q", "-b", "main"]).unwrap();
        git.run(&["remote", "add", "origin", &format!("https://github.com/{}.git", super::super::SOURCE_REPO)]).unwrap();
        commit("one");
        let found = |what: &str| {
            let found = inspect_linked(Some(&git), &dir);
            assert!(found.ok, "{what}: {found:?}");
            (found.work_branch.unwrap(), found.new_work_branch)
        };

        assert_eq!(found("clean main"), (WORK_BRANCH.to_string(), true));
        git.run(&["switch", "-q", "-c", "develop"]).unwrap();
        std::fs::write(dir.join("server/start.js"), "two").unwrap();
        assert_eq!(found("dirty develop"), (WORK_BRANCH.to_string(), true));
        git.run(&["branch", WORK_BRANCH]).unwrap();
        assert_eq!(found("dirty, my/work taken"), (format!("{WORK_BRANCH}-2"), true));
        git.run(&["branch", &format!("{WORK_BRANCH}-2")]).unwrap();
        assert_eq!(found("dirty, my/work-2 taken too"), (format!("{WORK_BRANCH}-3"), true));

        // What `prepare` does with it: the changes ride along onto the new branch, untouched.
        let (branch, _) = found("dirty develop");
        git.run(&["switch", "-q", "-c", &branch]).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("server/start.js")).unwrap(), "two");
        assert_eq!(git.look().uncommitted, 1);
        assert_eq!(found("its own branch"), (branch.clone(), false));

        git.run(&["switch", "-q", "develop"]).unwrap();
        commit("two");
        assert_eq!(found("clean develop, my/work there"), (WORK_BRANCH.to_string(), true));
        git.run(&["switch", "-q", "-c", "feature/x"]).unwrap();
        assert_eq!(found("another branch"), ("feature/x".to_string(), false));
        git.run(&["switch", "-q", "--detach"]).unwrap();
        assert_eq!(found("detached"), (WORK_BRANCH.to_string(), true));
    }

    #[test]
    fn the_package_is_refused_on_data_a_source_run_took_past_it() {
        let tmp = tempfile::tempdir().unwrap();
        let layout = Layout::new(tmp.path().join("standalone"));
        assert!(package_guard(&layout).is_ok(), "no source install");
        let pkg_api = layout.package().join("api/src/repositories/postgres/migrations");
        std::fs::create_dir_all(&pkg_api).unwrap();
        std::fs::write(pkg_api.join("20260101_a.js"), "").unwrap();
        std::fs::create_dir_all(layout.package().join("server")).unwrap();
        std::fs::write(
            layout.package().join("manifest.json"),
            r#"{"name":"x","version":"1.0.0","runContract":1,"appVersionRange":"*","entry":{"node":"node/bin/node","script":"server/start.js"}}"#,
        )
        .unwrap();
        if super::super::package_migrations(&layout).is_none() {
            // The manifest's shape belongs to `package`; this test only needs the guard's logic.
            return;
        }
        let mut source = SourceState { dir: "/s".into(), migrations: vec!["20260101_a.js".into()], ..Default::default() };
        source.save(&layout).unwrap();
        assert!(package_guard(&layout).is_ok(), "nothing the package does not know");
        source.migrations.push("20261212_b.js".into());
        source.save(&layout).unwrap();
        let refused = package_guard(&layout).unwrap_err();
        assert_eq!(refused.code, "SOURCE_DATA_AHEAD");
        assert!(refused.message.contains("20261212_b.js"));
    }
}
