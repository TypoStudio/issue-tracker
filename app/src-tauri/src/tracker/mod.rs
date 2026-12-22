//! The app's own feature. The app is its server windows: brand.json `"launch": "servers"` makes a
//! launch, a Dock click, a second launch and the restart after an update open them (the saved
//! session, or the picker), and `"pickerAgent": false` leaves the agent's conversations off the
//! picker — they stay in the Conversations window and the menu.
//!
//! The base still takes one feature with one window. This one is the smallest it can be: nothing
//! opens its window (`in_menus: false`, and the launch goes to the servers), it has no window
//! commands, no tools for the agent, no documents folder and no subject conversations; its schema
//! steps are its server connections' (1001), its templates' (1002) and its browsers', record keys',
//! shares' and relay queue's (1003).
//!
//! Its protocol (`protocol`) is the table of `tracker.*` commands the base takes beside its own,
//! grouped as the stages that bring the tracker's features back add them: so far the local git and
//! task commands (`git`) and the prompt templates (`templates`, whose table is schema step 1002).
//!
//! Its work beside the base (IST-122 J, [`start_work`]): dispatched jobs and the personal-trigger
//! worker (`jobs`), the app-run quick chat (`quick`, a base conversation of `context.kind` `quick`
//! the feature claims), a conversation's files onto the issue its runner created
//! (`chat_attachments`), and the tray's count of running work.
//!
//! With the `servers` module it trusts its servers' windows (T3, `server`): the base asks it through
//! `server_trust`, and the server windows get its commands for signing in through the system browser
//! (`oauth`) and for ending this computer's connection (`server_commands`).
//!
//! A third-party page hands it text two ways (D): the `<scheme>://draft` link (`draft`, taken with
//! `tracker.draft.take`) and, in an external window, the site widget (`widget`, its one
//! `external_commands` entry).
//!
//! A browser outside the app's windows connects with the `<scheme>://pair` link (R): `pairing` approves
//! it for an account's connection and answers `/v1/feature/pairings/complete`; `records` keeps the
//! per-account record keys its envelopes wrap; `relay` lets it drive this computer through the server
//! when the person turned 원격 접근 on; `share` copies a conversation's records to the server, sealed,
//! through the base's `event_recorded` hook; `remote_attachments` takes a file it uploaded through
//! the object store. Their tables are schema step 1003.

pub mod chat_attachments;
pub mod command_names;
pub mod draft;
pub mod git;
pub mod jobs;
pub mod net;
#[cfg(feature = "servers")]
pub mod oauth;
#[cfg(feature = "servers")]
pub mod pairing;
pub mod protocol;
pub mod quick;
pub mod records;
#[cfg(feature = "servers")]
pub mod relay;
#[cfg(feature = "servers")]
pub mod remote_attachments;
#[cfg(feature = "servers")]
pub mod share;
#[cfg(all(feature = "servers", feature = "standalone"))]
pub mod source;
#[cfg(feature = "servers")]
pub mod server;
pub mod templates;
#[cfg(feature = "servers")]
pub mod widget;

use std::sync::Arc;
use std::time::Duration;

use crate::feature::{AppFeature, Text};

/// The feature as the base takes it (`feature::AppFeature`): window `tracker` on the bundled
/// `tracker.html`, one window only, out of the menus. The crate root hands it to the base
/// (`crate::APP_FEATURE`).
pub const FEATURE: AppFeature = AppFeature {
    label: "tracker",
    folder: None,
    subject_chat: None,
    name: Text { ko: "시작", en: "Start", ja: "スタート" },
    size: (440.0, 320.0),
    min_size: (360.0, 260.0),
    max_windows: 1,
    // Only further windows close after a delay, and there are none.
    closes_after: Duration::from_secs(1),
    tab_reads_page_title: false,
    // Unused: the window has no menu item (`in_menus`).
    shortcut: "CmdOrCtrl+Shift+H",
    symbol: "house",
    new_window: Text { ko: "시작 창 열기", en: "Open Start Window", ja: "スタートウインドウを開く" },
    in_menus: false,
    commands: command_names::COMMANDS,
    tools: Vec::new,
    session: None,
    attachment_text: None,
    migrations: MIGRATIONS,
    protocol: Some(&protocol::PROTOCOL),
    server_trust: SERVER_TRUST,
    server_commands: command_names::SERVER_COMMANDS,
    server_login_commands: command_names::SERVER_LOGIN_COMMANDS,
    external_commands: command_names::EXTERNAL_COMMANDS,
    event_recorded: EVENT_RECORDED,
    stored_browsers: STORED_BROWSERS,
};

/// The browsers a pairing approved outside an app window (`pairing::approvals`), kept across restarts.
#[cfg(feature = "servers")]
const STORED_BROWSERS: Option<&'static dyn crate::transport::StoredBrowsers> = Some(&pairing::approvals::STORED);
#[cfg(not(feature = "servers"))]
const STORED_BROWSERS: Option<&'static dyn crate::transport::StoredBrowsers> = None;

/// A shared conversation's events go to its server, sealed (`share`, IST-122 R4).
#[cfg(feature = "servers")]
const EVENT_RECORDED: Option<crate::runtime::outbox::EventRecordedHook> = Some(share::event_recorded);
#[cfg(not(feature = "servers"))]
const EVENT_RECORDED: Option<crate::runtime::outbox::EventRecordedHook> = None;

/// The feature's schema steps: the server connections' (1001) with the `servers` module, which every
/// build of this app has (brand.json `modules`), and the templates' (1002).
#[cfg(feature = "servers")]
const MIGRATIONS: &[crate::storage::db::Migration] = &[server::MIGRATION, templates::MIGRATION, records::MIGRATION];
#[cfg(not(feature = "servers"))]
const MIGRATIONS: &[crate::storage::db::Migration] = &[templates::MIGRATION, records::MIGRATION];

#[cfg(feature = "servers")]
const SERVER_TRUST: Option<&'static dyn crate::shell::server_trust::ServerTrust> = Some(&server::PROVIDER);
#[cfg(not(feature = "servers"))]
const SERVER_TRUST: Option<&'static dyn crate::shell::server_trust::ServerTrust> = None;

/// Starts the tracker's own work over the base's runtime (IST-122 J): jobs, the quick chat and, with
/// the `servers` module, the personal-trigger worker, which leaves a server the user paused alone
/// (`pauses`, the table the core refuses new work with). `lib.rs` calls it once the runtime backend
/// is built and before the server connections start (`server::start`), which connect the worker's
/// accounts.
pub fn start_work(
    app: &tauri::AppHandle,
    ctx: crate::runtime::SharedRuntime,
    backend: Arc<crate::runtime::commands::RuntimeBackend>,
    pauses: Arc<crate::transport::PausedDeployments>,
) {
    #[cfg(feature = "standalone")]
    let standalone_token: Option<jobs::StandaloneToken> = {
        let app = app.clone();
        Some(Arc::new(move |origin: &str| crate::standalone::token_for(&app, origin)))
    };
    #[cfg(not(feature = "standalone"))]
    let standalone_token: Option<jobs::StandaloneToken> = {
        let _ = app;
        None
    };
    let work = jobs::build(&ctx, backend, standalone_token);
    #[cfg(feature = "servers")]
    if let Some(worker) = work.trigger_worker() {
        worker.set_pauses(pauses);
    }
    #[cfg(not(feature = "servers"))]
    let _ = (work, pauses);
    // The Standalone server's own personal-trigger queue, while it runs (T2).
    #[cfg(all(feature = "servers", feature = "standalone"))]
    {
        source::install(app);
        jobs::watch_standalone(app, &ctx);
    }
}

/// The app is exiting (`RunEvent::Exit`): every dispatched job is cancelled and its process group
/// killed now — the process ends before a transport would look at a cancel flag again.
pub fn on_exit() {
    for work in jobs::all() {
        let killed = work.jobs.kill_all_now();
        if killed > 0 {
            eprintln!("[relay] 앱 종료로 작업 {killed}개를 멈췄습니다");
        }
    }
}
