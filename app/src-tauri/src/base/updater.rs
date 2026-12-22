//! In-app updates (RLY-5-5).
//!
//! The app asks one place: the public GitHub release ([`UPDATE_BASE`]), or the address an
//! organization distributing the app itself has set in the settings window (IST-86-5). The address
//! decides only where the files come from. The updater public key is bundled and checks every
//! update whatever the address is, and nothing here can change it.
//!
//! Screen bundles (`ui_update`) use the same saved address, but without one they come from
//! [`UI_UPDATE_BASE`] rather than [`UPDATE_BASE`].
//!
//! ## The manifest names
//!
//! `latest-{{target}}.json`, falling back to `latest.json`: the old desktop shell's channel (IST-86
//! D2). This app took over the desktop's bundle identifier and signing key, so its version has to
//! stay above the last desktop release (0.2.64).
//!
//! The unsuffixed `latest.json` carries one version for every platform, so it is only rewritten when
//! macOS and Windows ship the same one.
//!
//! ## When it runs
//!
//! Once shortly after startup, every six hours after that, and whenever the user picks 업데이트 확인
//! from the menu (which opens the settings window's 업데이트 section, [`check_now`]) or presses
//! the button there. Every check also looks for a newer screen bundle (`ui_update`) and records what
//! it found in [`UpdateStatusStore`] for that section to read. The periodic check puts a window up
//! only when there is an app update to install, because a tray app that interrupts every six hours
//! to say "최신입니다" is a tray app people quit.
//!
//! That window is the update offer (`shell::update_offer`), one of the app's own pages: the reader's
//! language of the release changes, drawn as a list, and 지금 설치 / 나중에. Only when it cannot be
//! opened does the offer fall back to a native message box ([`offer_in_a_message_box`]), whose text
//! is cleaned up the same way ([`changes_for`]) since a message box shows whatever it is given as is.
//!
//! Nothing published at the address is an ordinary answer rather than a failure. The release
//! repository may not exist yet, and a missing one answers 404 like an empty one.

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::runtime::context::AppFile;
use crate::shell::menu::UiLang;
use crate::ui_update::UiCheck;
use crate::runtime::{RuntimeContext, SharedRuntime};

/// Where the app's own updates are published.
pub const UPDATE_BASE: &str = concat!("https://github.com/", env!("BRAND_UPDATE_REPO"), "/releases/latest/download");
/// Where screen bundles are published when no address is saved: the fixed `ui` release of the same
/// repository. Not `releases/latest/download`, because "latest" there is the app release and the
/// bundles would vanish each time a new app release is cut.
pub const UI_UPDATE_BASE: &str = concat!("https://github.com/", env!("BRAND_UPDATE_REPO"), "/releases/download/ui");
/// In `settings.json`: `{ "updates": { "address": "https://…" } }`. Absent or empty means GitHub.
pub const SETTINGS_KEY: &str = "updates";
pub const ADDRESS_KEY: &str = "address";

/// How long after startup the first check runs. Late enough that it is not competing with the
/// runtime's own startup work (storage, loopback bind, lease loops, session restore).
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(60);
/// The periodic interval. Six hours, from the ticket.
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// How long one request for a manifest may take, connecting included. The updater has no limit of its
/// own, and a stalled connection would leave `checking` set, which also stops the screen bundle check
/// that replaces a broken bundle.
#[cfg(not(test))]
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(test)]
const CHECK_TIMEOUT: Duration = Duration::from_secs(1);
/// How long downloading the app may take. The plugin gives every `Update` no limit whatever the
/// builder was told, so this is set on the `Update` itself.
#[cfg(not(test))]
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(900);
#[cfg(test)]
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(1);

const PRODUCT: &str = env!("BRAND_PRODUCT_NAME");

/// The native message boxes' title, in the language of the app's other native texts — the same as
/// the update offer's window title (`app_windows::AppWindow::Update`).
fn dialog_title(lang: UiLang) -> String {
    format!("{PRODUCT} — {}", lang.pick("업데이트", "Update", "アップデート"))
}

/// A newer build, and where it comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateInfo {
    /// The address that answered, so the user is told where the build is coming from.
    pub source: String,
    pub current_version: String,
    pub version: String,
    pub changes: Option<String>,
    /// When the build was published, as the manifest's `pub_date` (RFC 3339) gives it.
    pub date: Option<String>,
}

/// What a check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckOutcome {
    Available(UpdateInfo),
    UpToDate,
    /// No manifest at the address: nothing published yet, or a repository that does not exist yet.
    NotPublished,
}

/// The manifests to try, in order, under an already validated base. `{{target}}` is substituted by
/// the updater with the running platform (`darwin`, `windows`, `linux`).
///
/// A manifest carries one `version` for every platform in it, so a single shared file forces macOS
/// and Windows to release in lockstep. The per-platform file lets each move on its own; see the
/// module comment for why the unsuffixed one is still written.
fn manifest_urls(base: &str) -> Vec<String> {
    vec![format!("{base}/latest-{{{{target}}}}.json"), format!("{base}/latest.json")]
}

/// Parse the manifest URLs into the endpoint list the updater takes.
fn endpoints(base: &str) -> Result<Vec<tauri::Url>, String> {
    manifest_urls(base)
        .into_iter()
        .map(|u| u.parse::<tauri::Url>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("업데이트 주소가 올바르지 않습니다: {e}"))
}

fn is_loopback(url: &tauri::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => host == "localhost",
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// An address typed into the settings window, as a base URL, or `None` when it is empty (GitHub).
///
/// Https only. Plain http reaches this far only for a loopback address in a debug build, which is
/// `allow_http_loopback`, and the updater refuses http in a release build by itself as well.
pub fn parse_update_address(input: &str, allow_http_loopback: bool) -> Result<Option<String>, String> {
    let input = input.trim();
    if input.is_empty() {
        return Ok(None);
    }
    let url = tauri::Url::parse(input).map_err(|e| format!("주소를 해석할 수 없습니다: {e}"))?;
    let secure = url.scheme() == "https" || (url.scheme() == "http" && allow_http_loopback && is_loopback(&url));
    if !secure || url.host().is_none() {
        return Err("https 주소만 사용할 수 있습니다".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("주소에 사용자 이름이나 비밀번호를 넣을 수 없습니다".to_string());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("주소에 ? 나 # 부분을 넣을 수 없습니다".to_string());
    }
    Ok(Some(url.as_str().trim_end_matches('/').to_string()))
}

/// What the settings window last saved, as typed. Empty for none.
pub fn saved_address(ctx: &dyn RuntimeContext) -> String {
    std::fs::read_to_string(ctx.app_file(AppFile::Settings))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| v.get(SETTINGS_KEY)?.get(ADDRESS_KEY)?.as_str().map(str::to_string))
        .unwrap_or_default()
}

/// The base a check uses. Read each time, so a change applies to the next check. A saved value that
/// no longer validates (the file was edited by hand) falls back to GitHub rather than being trusted.
fn base_or(saved: &str, default: &str) -> String {
    match parse_update_address(saved, cfg!(debug_assertions)) {
        Ok(Some(base)) => base,
        Ok(None) => default.to_string(),
        Err(e) => {
            eprintln!("[relay] 저장된 업데이트 주소를 쓰지 않습니다: {e}");
            default.to_string()
        }
    }
}

fn base_for(saved: &str) -> String {
    base_or(saved, UPDATE_BASE)
}

fn ui_base_for(saved: &str) -> String {
    base_or(saved, UI_UPDATE_BASE)
}

fn saved_address_of<R: Runtime>(app: &AppHandle<R>) -> String {
    app.try_state::<SharedRuntime>()
        .map(|runtime| saved_address(runtime.inner().as_ref()))
        .unwrap_or_default()
}

fn update_base<R: Runtime>(app: &AppHandle<R>) -> String {
    base_for(&saved_address_of(app))
}

fn ui_update_base<R: Runtime>(app: &AppHandle<R>) -> String {
    ui_base_for(&saved_address_of(app))
}

/// What an updater error means. A 404 on every manifest arrives as `ReleaseNotFound`
/// (RLY-5-87), and that is an answer: there is nothing published.
fn outcome_of_error(error: tauri_plugin_updater::Error) -> Result<CheckOutcome, String> {
    match error {
        tauri_plugin_updater::Error::ReleaseNotFound => Ok(CheckOutcome::NotPublished),
        other => Err(format!("업데이트를 확인할 수 없습니다: {other}")),
    }
}

/// Asks the update address whether a newer build exists.
async fn find_update<R: Runtime>(app: &AppHandle<R>) -> Result<CheckOutcome, String> {
    let base = update_base(app);
    let current_version = app.package_info().version.to_string();
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .endpoints(endpoints(&base)?)
        .map_err(|e| format!("업데이트 확인을 준비할 수 없습니다: {e}"))?
        .build()
        .map_err(|e| format!("업데이트 확인을 준비할 수 없습니다: {e}"))?;

    match updater.check().await {
        Ok(Some(update)) => Ok(CheckOutcome::Available(UpdateInfo {
            source: base,
            current_version,
            version: update.version.clone(),
            changes: update.body.clone(),
            date: published_at(&update.raw_json),
        })),
        Ok(None) => Ok(CheckOutcome::UpToDate),
        Err(e) => outcome_of_error(e),
    }
}

/// The manifest's `pub_date`, kept as the text it was published with so the page formats it.
fn published_at(manifest: &serde_json::Value) -> Option<String> {
    let date = manifest.get("pub_date")?.as_str()?.trim();
    (!date.is_empty()).then(|| date.to_string())
}

/// Where an app update stands, for the 업데이트 section.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum AppUpdate {
    #[default]
    NotChecked,
    Latest,
    NotPublished,
    Available {
        version: String,
        /// What changed, as the settings page reads it.
        changes: Option<String>,
        /// When it was published (RFC 3339), if the manifest says.
        date: Option<String>,
        source: String,
    },
    Installing,
    Failed {
        error: String,
    },
}

/// Where a screen bundle stands. `Ready` means verified, stored and waiting for the next launch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UiUpdate {
    #[default]
    NotChecked,
    /// Nothing usable at the update address, so whether this is the latest is unknown.
    NotPublished,
    Latest,
    Downloading,
    Ready {
        build: u64,
    },
    /// A downloaded build that did not start; the embedded screens are in use until a newer one.
    Skipped {
        build: u64,
    },
    Failed {
        error: String,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub checking: bool,
    pub checked_at: Option<String>,
    pub app: AppUpdate,
    pub ui: UiUpdate,
}

/// What the last check found, kept for the settings window to read.
#[derive(Default)]
pub struct UpdateStatusStore(Mutex<UpdateProgress>);

impl UpdateStatusStore {
    fn read(&self) -> UpdateProgress {
        self.0.lock().expect("update status lock").clone()
    }

    fn update(&self, change: impl FnOnce(&mut UpdateProgress)) {
        change(&mut self.0.lock().expect("update status lock"));
    }

    /// What a check found. An install under way outranks it.
    fn record_app(&self, found: AppUpdate) {
        self.update(|progress| {
            if progress.app != AppUpdate::Installing {
                progress.app = found;
            }
        });
    }

    /// Takes the update on offer for installing, under the lock so it can only be taken once.
    /// Answers where it comes from.
    fn claim_install(&self) -> Option<String> {
        let mut progress = self.0.lock().expect("update status lock");
        let AppUpdate::Available { source, .. } = &progress.app else { return None };
        let source = source.clone();
        progress.app = AppUpdate::Installing;
        Some(source)
    }

    /// Claims the one running check; `false` if there already is one.
    fn begin(&self) -> bool {
        let mut progress = self.0.lock().expect("update status lock");
        !std::mem::replace(&mut progress.checking, true)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusView {
    pub app_version: String,
    /// Which build of that version (`tray::build_id`), shown beside it.
    pub build_id: Option<String>,
    pub ui_build: u64,
    /// Whether the screens on show came from a downloaded bundle rather than the executable.
    pub ui_downloaded: bool,
    #[serde(flatten)]
    pub progress: UpdateProgress,
}

pub fn status_view(app: &AppHandle) -> UpdateStatusView {
    let (ui_build, ui_downloaded) = crate::ui_update::running(app);
    UpdateStatusView {
        app_version: app.package_info().version.to_string(),
        build_id: crate::tray::build_id().map(str::to_string),
        ui_build,
        ui_downloaded,
        progress: app.state::<UpdateStatusStore>().read(),
    }
}

fn app_update_of(found: &Result<CheckOutcome, String>) -> AppUpdate {
    match found {
        Ok(CheckOutcome::Available(info)) => AppUpdate::Available {
            version: info.version.clone(),
            changes: info.changes.clone(),
            date: info.date.clone(),
            source: info.source.clone(),
        },
        Ok(CheckOutcome::UpToDate) => AppUpdate::Latest,
        Ok(CheckOutcome::NotPublished) => AppUpdate::NotPublished,
        Err(error) => AppUpdate::Failed { error: error.clone() },
    }
}

fn ui_update_of(found: Result<UiCheck, String>) -> UiUpdate {
    match found {
        Ok(UiCheck::NotPublished) => UiUpdate::NotPublished,
        Ok(UiCheck::Latest) => UiUpdate::Latest,
        Ok(UiCheck::Ready(build)) => UiUpdate::Ready { build },
        Ok(UiCheck::Skipped(build)) => UiUpdate::Skipped { build },
        Err(error) => UiUpdate::Failed { error },
    }
}

/// Puts a message in front of the user and answers whether the primary button was pressed.
///
/// `blocking_show` needs a thread that is not the main one — the main thread has to stay free to
/// pump the dialog — so every caller here is already inside `spawn_blocking`.
fn ask<R: Runtime>(app: &AppHandle<R>, body: String, kind: MessageDialogKind, buttons: MessageDialogButtons) -> bool {
    app.dialog()
        .message(body)
        .title(dialog_title(crate::shell::menu::ui_lang()))
        .kind(kind)
        .buttons(buttons)
        .blocking_show()
}

/// Whether this build is a development build, which must never install an update. `tauri dev` runs
/// the bare binary in `target/debug`, and the updater swaps "the bundle" two levels above the
/// executable: it replaced the whole build folder with the release bundle and then restarted into a
/// binary that was gone. Tests run with debug assertions too and exercise the install path, so they
/// count as a release build here.
const DEV_BUILD: bool = cfg!(all(debug_assertions, not(test)));

/// Why an update may not be installed by a build, if it may not. A development build checks and
/// reports what is published but never downloads or installs the app.
fn install_refusal(dev_build: bool) -> Option<&'static str> {
    dev_build.then_some("개발용(디버그) 빌드는 앱 업데이트를 설치하지 않습니다. 설치된 앱을 업데이트하세요.")
}

/// Download the update, install it and restart into it.
async fn install<R: Runtime>(app: &AppHandle<R>, base: &str) -> Result<(), String> {
    if let Some(refusal) = install_refusal(DEV_BUILD) {
        return Err(refusal.to_string());
    }
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .endpoints(endpoints(base)?)
        .map_err(|e| format!("업데이트를 준비할 수 없습니다: {e}"))?
        .build()
        .map_err(|e| format!("업데이트를 준비할 수 없습니다: {e}"))?;

    let mut update = updater
        .check()
        .await
        .map_err(|e| format!("업데이트를 확인할 수 없습니다: {e}"))?
        .ok_or_else(|| "설치할 업데이트가 없습니다".to_string())?;

    update.timeout = Some(DOWNLOAD_TIMEOUT);
    update
        .download_and_install(|_chunk, _total| {}, || {})
        .await
        .map_err(|e| format!("업데이트를 설치할 수 없습니다: {e}"))?;

    // macOS swaps the bundle in place and Windows hands over to the installer; either way the
    // running process has to go. Every agent session this app is hosting goes with it, which is why
    // the user is asked first rather than the update being applied silently.
    crate::shell::mark_reopen_after_restart(app);
    app.restart();
}

/// How the automatic check puts an app update it found in front of the user ([`offer_app_update`]).
/// A plain function so [`run_check`] stays generic over the runtime its tests mock: the window that
/// offers it is the real app's.
type Offer<R> = fn(AppHandle<R>, UpdateInfo) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>;

/// One check of both the app and the screen bundle. Everything it finds goes in the status store.
///
/// `offer` is the automatic check's: an app update is put in front of the user, since nothing else
/// is on screen to say so. A check the user asked for (`None`) leaves that to the settings window.
async fn run_check<R: Runtime>(app: AppHandle<R>, offer: Option<Offer<R>>) {
    let status = app.state::<UpdateStatusStore>();
    if !status.begin() {
        return;
    }
    let found = find_update(&app).await;
    // Never silent in the logs: a check that has been failing for a month is otherwise
    // indistinguishable from one that keeps finding nothing.
    if let Err(e) = &found {
        eprintln!("[relay] 업데이트 확인 실패: {e}");
    }
    status.record_app(app_update_of(&found));

    if let (Some(offer), Ok(CheckOutcome::Available(info))) = (offer, found) {
        // The fallback message box can stay up for hours. The check is let go meanwhile, so the
        // menu's 업데이트 확인 can still fetch a screen bundle that replaces a broken one. (The
        // window returns at once, and the check carries on.)
        status.update(|progress| progress.checking = false);
        offer(app.clone(), info).await;
        if !status.begin() {
            return;
        }
    }

    let ui = crate::ui_update::check(&app, &ui_update_base(&app), &|| {
        status.update(|progress| progress.ui = UiUpdate::Downloading);
    })
    .await;
    if let Err(e) = &ui {
        eprintln!("[relay] 화면 업데이트 확인 실패: {e}");
    }
    status.update(|progress| {
        progress.ui = ui_update_of(ui);
        progress.checked_at = Some(chrono::Utc::now().to_rfc3339());
        progress.checking = false;
    });
}

/// Puts an app update the automatic check found in front of the user: the update offer's window
/// (`shell::update_offer`), which reads the update from the status store and installs it through
/// [`start_install`] on request. Or, when that window cannot be opened, a native message box.
async fn offer_app_update(app: &AppHandle, info: UpdateInfo) {
    match crate::shell::app_windows::open_update_offer(app) {
        Ok(()) => {}
        Err(e) => {
            eprintln!("[relay] 업데이트 안내 창을 열지 못해 알림 상자로 묻습니다: {e}");
            offer_in_a_message_box(app, info).await;
        }
    }
}

/// [`offer_app_update`] as [`run_check`] takes it.
fn offer_boxed(app: AppHandle, info: UpdateInfo) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
    Box::pin(async move { offer_app_update(&app, info).await })
}

/// The release changes as plain text, for a message box: the reader's `### <lang>` section when the
/// text has one per language (English when theirs is missing), else all of it — the same choice as
/// the screens' `changesFor` (`app/src/base/releaseChanges.tsx`). A message box draws no Markdown, so
/// what would show as markup goes: `**` around emphasis, heading lines, and a list item's `- ` or
/// `* ` becomes a bullet. Runs of blank lines become one.
pub fn changes_for(text: &str, lang: &str) -> String {
    // The text before the first heading, then each `### <code>` heading with the lines under it.
    let mut sections: Vec<(String, Vec<&str>)> = Vec::new();
    for line in text.lines() {
        match heading_code(line) {
            Some(code) => sections.push((code, Vec::new())),
            None => {
                if let Some((_, lines)) = sections.last_mut() {
                    lines.push(line);
                }
            }
        }
    }
    let section = |code: &str| sections.iter().find(|(c, _)| c == code).map(|(_, lines)| lines.clone());
    let chosen = section(lang).or_else(|| section("en")).unwrap_or_else(|| text.lines().collect());

    let mut out: Vec<String> = Vec::new();
    for line in chosen {
        let line = line.trim_end();
        if line.trim_start().starts_with('#') {
            continue;
        }
        let plain = line.replace("**", "");
        let indent = plain.len() - plain.trim_start().len();
        let rest = plain.trim_start();
        let plain = match rest.strip_prefix("- ").or_else(|| rest.strip_prefix("* ")) {
            Some(item) => format!("{}• {item}", &plain[..indent]),
            None => plain,
        };
        if plain.trim().is_empty() && out.last().is_none_or(|last| last.is_empty()) {
            continue;
        }
        out.push(if plain.trim().is_empty() { String::new() } else { plain });
    }
    while out.last().is_some_and(|last| last.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// The language code of a `### <code>` heading line, lowercase; `None` for any other line.
fn heading_code(line: &str) -> Option<String> {
    let rest = line.strip_prefix("###")?;
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    Some(rest.trim().to_lowercase())
}

/// The day an update was published, `YYYY-MM-DD`, from the manifest's RFC 3339 `pub_date`.
fn published_day(date: Option<&str>) -> Option<String> {
    let date = chrono::DateTime::parse_from_rfc3339(date?).ok()?;
    Some(date.date_naive().format("%Y-%m-%d").to_string())
}

/// What the fallback message box says: a one-line headline, the installed and the new version with
/// the day it was published, what changed in the reader's language ([`changes_for`]) and what
/// installing does to the agents. Not the update address: where the build comes from is the
/// settings window's to show, and the signature check is the same wherever that is.
fn offer_text(info: &UpdateInfo, lang: UiLang) -> String {
    let headline = match lang {
        UiLang::Ko => format!("{PRODUCT} 새 버전이 나왔습니다."),
        UiLang::En => format!("A new version of {PRODUCT} is available."),
        UiLang::Ja => format!("{PRODUCT} の新しいバージョンがあります。"),
    };
    let day = published_day(info.date.as_deref())
        .map(|day| format!(" · {day}"))
        .unwrap_or_default();
    let versions = format!(
        "{} {} → {} {}{day}",
        lang.pick("지금", "Installed", "現在"),
        info.current_version,
        lang.pick("새 버전", "New", "新しいバージョン"),
        info.version,
    );
    let code = lang.pick("ko", "en", "ja");
    let changes = info
        .changes
        .as_deref()
        .map(|text| changes_for(text, code))
        .filter(|changes| !changes.is_empty())
        .map(|changes| format!("\n\n{}\n{changes}", lang.pick("바뀐 점", "What's new", "変更点")))
        .unwrap_or_default();
    let restart = lang.pick(
        "설치하면 앱이 다시 시작되고, 실행 중인 에이전트 세션은 모두 끝납니다.",
        "Installing restarts the app and ends any agent sessions that are running.",
        "インストールするとアプリが再起動し、実行中のエージェントのセッションはすべて終了します。",
    );
    format!("{headline}\n{versions}{changes}\n\n{restart}")
}

/// The update offer as a native message box, for when its window cannot be opened. Answering yes
/// installs it, and restarts unless that fails.
async fn offer_in_a_message_box(app: &AppHandle, info: UpdateInfo) {
    let handle = app.clone();
    let wanted = tauri::async_runtime::spawn_blocking(move || {
        let lang = crate::shell::menu::ui_lang();
        ask(
            &handle,
            offer_text(&info, lang),
            MessageDialogKind::Info,
            MessageDialogButtons::OkCancelCustom(
                lang.pick("지금 설치", "Install now", "今すぐインストール").into(),
                lang.pick("나중에", "Later", "後で").into(),
            ),
        )
    })
    .await;
    if !matches!(wanted, Ok(true)) {
        return;
    }
    // The dialog can stay up for hours, and in that time the settings window may have started the
    // install or a later check may have found something else.
    let Some(source) = app.state::<UpdateStatusStore>().claim_install() else {
        show_install_error(app, "이미 설치 중이거나 업데이트 확인 결과가 바뀌었습니다. 업데이트를 다시 확인해 주세요.".to_string()).await;
        return;
    };
    if let Err(e) = install_and_record(app, &source).await {
        show_install_error(app, e).await;
    }
}

async fn show_install_error<R: Runtime>(app: &AppHandle<R>, reason: String) {
    let handle = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        ask(
            &handle,
            format!(
                "{}\n\n{reason}",
                crate::shell::menu::ui_lang().pick(
                    "업데이트를 설치하지 못했습니다.",
                    "The update could not be installed.",
                    "アップデートをインストールできませんでした。"
                )
            ),
            MessageDialogKind::Error,
            MessageDialogButtons::Ok,
        )
    })
    .await;
}

/// [`install`], for an update already claimed. Only a failure returns, and it leaves `Failed`, which
/// the next check can replace with the offer again.
async fn install_and_record<R: Runtime>(app: &AppHandle<R>, base: &str) -> Result<(), String> {
    let result = install(app, base).await;
    if let Err(error) = &result {
        eprintln!("[relay] 업데이트 설치 실패: {error}");
        app.state::<UpdateStatusStore>().update(|progress| progress.app = AppUpdate::Failed { error: error.clone() });
    }
    result
}

/// Starts a check without a dialog; its result goes to the status store.
pub fn start_check(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(run_check(app, None));
}

/// The settings window's 설치 button and the update offer's 지금 설치, for the update the last check
/// found. Whichever asks first claims it; the other is told there is none to install.
pub fn start_install(app: &AppHandle) -> Result<(), String> {
    if let Some(refusal) = install_refusal(DEV_BUILD) {
        return Err(refusal.to_string());
    }
    let Some(source) = app.state::<UpdateStatusStore>().claim_install() else {
        return Err("설치할 업데이트가 없습니다".to_string());
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = install_and_record(&app, &source).await;
    });
    Ok(())
}

/// Why the app may not restart for a screen bundle right now, if it may not.
fn ui_restart_refusal(progress: &UpdateProgress) -> Option<&'static str> {
    if progress.app == AppUpdate::Installing {
        return Some("앱 업데이트를 설치하는 중이라 다시 시작할 수 없습니다");
    }
    if !matches!(progress.ui, UiUpdate::Ready { .. }) {
        return Some("적용할 화면 업데이트가 없습니다");
    }
    None
}

/// The settings window's 다시 시작 button: a stored bundle applies at launch.
pub fn restart_for_ui(app: &AppHandle) -> Result<(), String> {
    if let Some(refusal) = ui_restart_refusal(&app.state::<UpdateStatusStore>().read()) {
        return Err(refusal.to_string());
    }
    crate::shell::mark_reopen_after_restart(app);
    app.restart();
}

/// The menu's 업데이트 확인 entry. Opens the section that shows the result and starts the check here
/// rather than from that page, so a screen bundle too broken to draw it can still be replaced.
pub fn check_now(app: &AppHandle) {
    crate::open_update_settings(app);
    start_check(app);
}

/// The startup check and the six-hourly one after it. Called once from `lib::run`'s setup hook.
///
/// A development build has none: its version trails the released one, so every automatic check
/// would offer to "update" it. The menu's 업데이트 확인 still checks and reports.
pub fn spawn_periodic(app: &AppHandle) {
    if DEV_BUILD {
        eprintln!("[relay] 개발용 빌드: 자동 업데이트 확인을 하지 않습니다");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        loop {
            run_check(app.clone(), Some(offer_boxed)).await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// The changes as they are published: a title, then one `###` section per language.
    const CHANGES: &str = "## 0.3.18\n\n### ko\n- **기능 수정 가능하게 설치**에서 작업 브랜치를 정할 수 있습니다.\n- 서버가 꺼진 채 남던 문제를 고쳤습니다.\n\n\n### en\n- **Install so features can be changed** lets you name the work branch.\n- Fixed a server left stopped.\n";

    #[test]
    fn the_changes_are_the_readers_section_without_markup() {
        assert_eq!(
            changes_for(CHANGES, "ko"),
            "• 기능 수정 가능하게 설치에서 작업 브랜치를 정할 수 있습니다.\n• 서버가 꺼진 채 남던 문제를 고쳤습니다."
        );
        assert_eq!(
            changes_for(CHANGES, "en"),
            "• Install so features can be changed lets you name the work branch.\n• Fixed a server left stopped."
        );
        // A language the changes do not have reads the English section.
        assert_eq!(changes_for(CHANGES, "ja"), changes_for(CHANGES, "en"));
        // Headings are matched whatever their case and spacing.
        assert_eq!(changes_for("###\tKO \n- 하나\n### EN\n- one", "ko"), "• 하나");
    }

    #[test]
    fn changes_without_sections_are_shown_whole_without_their_headings() {
        assert_eq!(changes_for("## 0.3.18\n\nSome **bold** text.\n\n\n* a\n  - b\n\n", "ko"), "Some bold text.\n\n• a\n  • b");
        // Sections in neither the reader's language nor English: all of it, headings dropped.
        assert_eq!(changes_for("### de\n- eins\n### fr\n- un", "ko"), "• eins\n• un");
        // `####` is not a language section, and `###x` is not a heading the screens read.
        assert_eq!(changes_for("#### ko\n- a", "ko"), "• a");
        assert_eq!(heading_code("###ko"), None);
        assert_eq!(changes_for("", "ko"), "");
    }

    #[test]
    fn the_message_box_says_the_versions_and_the_readers_changes_but_not_the_address() {
        let info = UpdateInfo {
            source: UPDATE_BASE.to_string(),
            current_version: "0.3.17".into(),
            version: "0.3.18".into(),
            changes: Some(CHANGES.into()),
            date: Some("2026-12-20T13:41:02Z".into()),
        };
        let ko = offer_text(&info, UiLang::Ko);
        assert!(ko.starts_with(&format!("{PRODUCT} 새 버전이 나왔습니다.\n지금 0.3.17 → 새 버전 0.3.18 · 2026-12-20\n\n바뀐 점\n• 기능")), "{ko}");
        assert!(ko.ends_with("실행 중인 에이전트 세션은 모두 끝납니다."), "{ko}");
        let en = offer_text(&info, UiLang::En);
        assert!(en.contains("Installed 0.3.17 → New 0.3.18 · 2026-12-20"), "{en}");
        assert!(en.contains("• Fixed a server left stopped."), "{en}");
        for text in [&ko, &en, &offer_text(&info, UiLang::Ja)] {
            for gone in ["###", "**", "https://", "받는 곳", "github.com"] {
                assert!(!text.contains(gone), "{gone} in {text}");
            }
        }
        assert!(!ko.contains("Install so"), "only the reader's language");
        // No changes and no date: the headline, the versions and what installing does.
        let bare = offer_text(&UpdateInfo { changes: Some("  ".into()), date: Some("yesterday".into()), ..info }, UiLang::En);
        assert_eq!(
            bare,
            format!("A new version of {PRODUCT} is available.\nInstalled 0.3.17 → New 0.3.18\n\nInstalling restarts the app and ends any agent sessions that are running.")
        );
    }

    #[test]
    fn the_publish_date_comes_from_the_manifest() {
        let date = |v: serde_json::Value| published_at(&v);
        assert_eq!(date(serde_json::json!({ "pub_date": "2026-12-20T13:41:02Z" })).as_deref(), Some("2026-12-20T13:41:02Z"));
        assert_eq!(date(serde_json::json!({ "pub_date": "" })), None);
        assert_eq!(date(serde_json::json!({ "version": "0.3.16" })), None);
    }

    #[test]
    fn by_default_the_app_asks_github() {
        assert_eq!(
            manifest_urls(&base_for("")),
            vec![
                format!("{UPDATE_BASE}/latest-{{{{target}}}}.json"),
                format!("{UPDATE_BASE}/latest.json"),
            ]
        );
    }

    #[test]
    fn by_default_the_screen_manifest_is_read_from_the_fixed_ui_tag() {
        let url = format!("{}/{}", ui_base_for(""), crate::ui_update::MANIFEST_NAME);
        assert_eq!(url, format!("{UI_UPDATE_BASE}/ui-latest.json"));
        assert!(!url.contains("/latest/"), "{url}");
    }

    #[test]
    fn a_saved_address_takes_precedence_for_screens_and_a_bad_one_does_not() {
        assert_eq!(ui_base_for("https://issue.example.com/d/"), "https://issue.example.com/d");
        assert_eq!(ui_base_for("http://evil.example.com/x"), UI_UPDATE_BASE);
    }

    #[test]
    fn a_custom_address_gets_the_same_manifest_names() {
        let base = parse_update_address(" https://issue.example.com/upload/downloads/ ", false).unwrap().unwrap();
        assert_eq!(base, "https://issue.example.com/upload/downloads");
        assert_eq!(
            manifest_urls(&base),
            vec![
                "https://issue.example.com/upload/downloads/latest-{{target}}.json".to_string(),
                "https://issue.example.com/upload/downloads/latest.json".to_string(),
            ]
        );
        for url in manifest_urls(&base) {
            assert!(!url.contains("latest-relay"), "{url}");
        }
    }

    #[test]
    fn the_manifest_urls_parse_into_endpoints() {
        assert_eq!(endpoints(UPDATE_BASE).unwrap().len(), 2);
    }

    #[test]
    fn empty_means_github() {
        for empty in ["", "   "] {
            assert_eq!(parse_update_address(empty, false), Ok(None));
        }
    }

    #[test]
    fn an_address_has_to_be_plain_https() {
        for bad in [
            "http://issue.example.com/x",
            "ftp://issue.example.com/x",
            "file:///tmp/x",
            "issue.example.com/x",
            "not a url",
            "https://user@issue.example.com/x",
            "https://user:secret@issue.example.com/x",
            "https://issue.example.com/x?a=1",
            "https://issue.example.com/x?",
            "https://issue.example.com/x#frag",
        ] {
            assert!(parse_update_address(bad, true).is_err(), "{bad}");
        }
    }

    #[test]
    fn http_is_for_loopback_in_a_debug_build_only() {
        for local in ["http://127.0.0.1:8080/d", "http://localhost:8080/d", "http://[::1]:8080/d"] {
            assert!(parse_update_address(local, true).unwrap().is_some(), "{local}");
            assert!(parse_update_address(local, false).is_err(), "{local} in a release build");
        }
        assert!(parse_update_address("http://192.168.0.2/d", true).is_err());
        assert!(parse_update_address("http://localhost.example.com/d", true).is_err());
    }

    #[test]
    fn a_saved_address_that_no_longer_validates_is_not_used() {
        assert_eq!(base_for("http://evil.example.com/x"), UPDATE_BASE);
        assert_eq!(base_for("https://issue.example.com/d"), "https://issue.example.com/d");
    }

    #[test]
    fn saving_applies_to_the_next_check_and_empty_goes_back_to_github() {
        let ctx = InMemoryRuntimeContext::new();
        assert_eq!(base_for(&saved_address(&ctx)), UPDATE_BASE);

        let saved = crate::commands_settings::save_update_address(&ctx, "https://issue.example.com/d/").unwrap();
        assert_eq!(saved, "https://issue.example.com/d");
        assert_eq!(base_for(&saved_address(&ctx)), "https://issue.example.com/d");

        let saved = crate::commands_settings::save_update_address(&ctx, "").unwrap();
        assert_eq!(saved, "");
        assert_eq!(base_for(&saved_address(&ctx)), UPDATE_BASE);
    }

    #[test]
    fn a_refused_address_leaves_the_saved_one_alone() {
        let ctx = InMemoryRuntimeContext::new();
        crate::commands_settings::save_update_address(&ctx, "https://issue.example.com/d").unwrap();
        let error = crate::commands_settings::save_update_address(&ctx, "ftp://x.example.com").unwrap_err();
        assert_eq!(error.code, "INVALID_UPDATE_ADDRESS");
        assert_eq!(saved_address(&ctx), "https://issue.example.com/d");
    }

    #[test]
    fn each_app_answer_has_its_own_state() {
        assert_eq!(app_update_of(&Ok(CheckOutcome::UpToDate)), AppUpdate::Latest);
        assert_eq!(
            app_update_of(&outcome_of_error(tauri_plugin_updater::Error::ReleaseNotFound)),
            AppUpdate::NotPublished
        );
        assert!(matches!(
            app_update_of(&outcome_of_error(tauri_plugin_updater::Error::FormatDate)),
            AppUpdate::Failed { .. }
        ));
    }

    #[test]
    fn each_ui_answer_has_its_own_state() {
        assert_eq!(ui_update_of(Ok(UiCheck::Ready(12))), UiUpdate::Ready { build: 12 });
        assert_eq!(ui_update_of(Ok(UiCheck::Skipped(12))), UiUpdate::Skipped { build: 12 });
        assert_eq!(ui_update_of(Ok(UiCheck::Latest)), UiUpdate::Latest);
        assert_eq!(ui_update_of(Ok(UiCheck::NotPublished)), UiUpdate::NotPublished);
        assert_eq!(ui_update_of(Err("x".into())), UiUpdate::Failed { error: "x".into() });
    }

    fn available() -> AppUpdate {
        AppUpdate::Available { version: "0.4.0".into(), changes: None, date: None, source: "https://x".into() }
    }

    #[test]
    fn an_update_can_be_claimed_for_install_once() {
        let status = UpdateStatusStore::default();
        assert_eq!(status.claim_install(), None);
        status.record_app(available());
        assert_eq!(status.claim_install().as_deref(), Some("https://x"));
        assert_eq!(status.claim_install(), None);
    }

    #[test]
    fn a_finishing_check_does_not_undo_an_install_under_way() {
        let status = UpdateStatusStore::default();
        status.record_app(available());
        status.claim_install();
        status.record_app(available());
        assert_eq!(status.read().app, AppUpdate::Installing);
    }

    #[test]
    fn a_development_build_never_installs_an_update() {
        assert!(install_refusal(true).is_some());
        assert_eq!(install_refusal(false), None);
        assert!(!DEV_BUILD, "tests take the release path so the install tests below exercise it");
    }

    #[test]
    fn only_one_check_runs_at_a_time() {
        let status = UpdateStatusStore::default();
        assert!(status.begin());
        assert!(!status.begin());
        status.update(|progress| progress.checking = false);
        assert!(status.begin());
    }

    /// Answers the manifest paths with `manifest` when there is one. Anything else is accepted and
    /// then left hanging, which is what a stalled connection looks like from here. Also answers how
    /// many requests arrived, because a check that failed before sending any proves nothing.
    async fn stalling_server(
        manifest: impl Fn(&str) -> Option<serde_json::Value> + Send + 'static,
    ) -> (String, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://127.0.0.1:{}/d", listener.local_addr().unwrap().port());
        let origin = base.clone();
        let requests = Arc::new(AtomicUsize::new(0));
        let counter = requests.clone();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut head = Vec::new();
                let mut buf = [0u8; 2048];
                while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                    match socket.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => head.extend_from_slice(&buf[..n]),
                    }
                }
                counter.fetch_add(1, Ordering::SeqCst);
                let text = String::from_utf8_lossy(&head).into_owned();
                let path = text.split_whitespace().nth(1).unwrap_or("").to_string();
                match path.ends_with(".json").then(|| manifest(&origin)).flatten() {
                    Some(body) => {
                        let body = body.to_string();
                        let reply = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = socket.write_all(reply.as_bytes()).await;
                    }
                    None => held.push(socket),
                }
            }
        });
        (base, requests)
    }

    fn app_at(address: &str) -> tauri::App<MockRuntime> {
        // The plugin refuses to build under such a path, which would fail these checks before any
        // request and look just like the timeout they are about.
        // Unix only: Windows canonicalizes to a `\\?\` path, which is no symlink.
        #[cfg(unix)]
        {
            let exe = std::env::current_exe().unwrap();
            assert_eq!(
                exe.canonicalize().unwrap(),
                exe,
                "the test binary's path has a symlink in it; on macOS use /private/tmp, not /tmp, for CARGO_TARGET_DIR"
            );
        }
        let runtime = InMemoryRuntimeContext::new();
        crate::commands_settings::save_update_address(&runtime, address).unwrap();
        let shared: SharedRuntime = Arc::new(runtime);
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert("updater".to_string(), serde_json::json!({ "pubkey": "unused" }));
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(UpdateStatusStore::default())
            .manage(shared)
            .build(context)
            .unwrap()
    }

    #[tokio::test]
    async fn a_stalled_check_ends_and_lets_the_next_one_run() {
        let (base, requests) = stalling_server(|_| None).await;
        let app = app_at(&base);
        let status = app.state::<UpdateStatusStore>();
        // The bound is what is under test: two endpoints at `CHECK_TIMEOUT` each, and some slack.
        tokio::time::timeout(CHECK_TIMEOUT * 5, run_check(app.handle().clone(), None))
            .await
            .expect("a stalled connection must not hold the check open");
        let progress = status.read();
        assert_eq!(requests.load(Ordering::SeqCst), 2, "one per manifest name: {:?}", progress.app);
        assert!(!progress.checking);
        assert!(matches!(progress.app, AppUpdate::Failed { .. }), "{:?}", progress.app);
        assert_eq!(progress.ui, UiUpdate::Latest, "the screen check still ran");
        assert!(status.begin(), "and a new check can start");
    }

    /// The manifest answers and the download then stalls. Afterwards the install can be offered and
    /// claimed again, rather than `Installing` staying set for the life of the process.
    #[tokio::test]
    async fn a_stalled_install_ends_in_a_state_that_can_be_retried() {
        let (base, requests) = stalling_server(|origin| {
            Some(serde_json::json!({
                "version": "99.0.0",
                "url": format!("{origin}/app.tar.gz"),
                "signature": "unused",
            }))
        })
        .await;
        let app = app_at(&base);
        let status = app.state::<UpdateStatusStore>();
        run_check(app.handle().clone(), None).await;
        assert!(matches!(status.read().app, AppUpdate::Available { .. }), "{:?}", status.read().app);

        let source = status.claim_install().unwrap();
        assert_eq!(status.read().app, AppUpdate::Installing);
        let outcome = tokio::time::timeout(DOWNLOAD_TIMEOUT * 5, install_and_record(app.handle(), &source))
            .await
            .expect("a stalled download must not hold the install open");
        assert!(outcome.is_err());
        // The check, then the install's own check and its download.
        assert_eq!(requests.load(Ordering::SeqCst), 3, "{outcome:?}");
        assert!(matches!(status.read().app, AppUpdate::Failed { .. }), "{:?}", status.read().app);

        run_check(app.handle().clone(), None).await;
        assert!(status.claim_install().is_some(), "the next check offers it again");
    }

    #[test]
    fn a_restart_for_screens_needs_a_ready_bundle_and_no_install_running() {
        let ready = UiUpdate::Ready { build: 3 };
        let with = |app, ui| UpdateProgress { app, ui, ..Default::default() };
        assert_eq!(ui_restart_refusal(&with(AppUpdate::Latest, ready.clone())), None);
        assert_eq!(ui_restart_refusal(&with(available(), ready.clone())), None);
        assert!(ui_restart_refusal(&with(AppUpdate::Installing, ready)).unwrap().contains("설치"));
        for ui in [UiUpdate::NotChecked, UiUpdate::Latest, UiUpdate::Downloading, UiUpdate::Skipped { build: 3 }] {
            assert!(ui_restart_refusal(&with(AppUpdate::Latest, ui)).is_some());
        }
    }

    /// The field names the settings window reads (`api.ts`).
    #[test]
    fn the_status_view_uses_the_screens_field_names() {
        let view = UpdateStatusView {
            app_version: "0.3.0".into(),
            build_id: Some("251208.1545.56859b4".into()),
            ui_build: 2,
            ui_downloaded: true,
            progress: UpdateProgress { ui: UiUpdate::Ready { build: 3 }, ..Default::default() },
        };
        assert_eq!(
            serde_json::to_value(&view).unwrap(),
            serde_json::json!({
                "appVersion": "0.3.0", "buildId": "251208.1545.56859b4", "uiBuild": 2, "uiDownloaded": true,
                "checking": false, "checkedAt": null,
                "app": { "state": "notChecked" }, "ui": { "state": "ready", "build": 3 },
            })
        );
    }
}
