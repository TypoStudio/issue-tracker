//! Server windows get this computer's agent (IST-122 T3): the tracker's rules for trusting a server
//! window that is not the app's own (`shell::server_trust`, the base's seam), ported from the v1 app's
//! `desktop/src-tauri/src/shell/agent_window.rs` and `auth/*`.
//!
//! Who gets one (the v1 review's §2.1): a server window (O1), asking from its committed document (O2),
//! over https or loopback http (O4) — those three the base checks before it asks here — on an origin
//! the user connected to on the app's picker (O3), whose server has the relay on, declares that origin
//! and speaks this build's relay version (O5, `checks`), signed in as an account the server confirms
//! for the window's own login (O6, `checks`). Then [`next_step`]: the account's connection attaches;
//! otherwise, unless the server's windows were set not to connect on their own or the person said no,
//! the page registers this computer for the account — after the person says yes here, in the app's
//! own window (`enroll`).
//!
//! What a connection is: a row (`store`), the account's agent token in the base's per-account slot,
//! and a lease renewed every 15 seconds (`lease`). Every relayed frame asks whether the row still
//! stands ([`ServerWindows::holds`]); new work asks whether the lease is active
//! ([`ServerWindows::active`] → `lease_inactive`). The server revoking the device (404/410) ends the
//! account's connection and the page reads `reauth_required` (다시 인증 필요). The page's
//! "이 서버 연결 해제" ends it from this side (`agent_window_disconnect`).

pub mod checks;
pub mod disconnect;
pub mod enroll;
pub mod lease;
pub mod signing;
pub mod store;
pub mod tools;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

use crate::crypto::device_identity::DeviceIdentity;
use crate::crypto::keys::PublicJwk;
use crate::runtime::context::RuntimeContext;
use crate::runtime::{origins, NativeConfirm, NativeConfirmKind, NativeDecision, SharedRuntime};
use crate::shell::menu::UiLang;
use crate::shell::server_trust::{Answer, ServerGrant, ServerStep, ServerTrust, ServerWindow};
use crate::shell::window_login::{self, CommittedDocument};
use crate::transport::LocalTransportHandle;

pub use store::MIGRATION;

/// The reason codes the page shows (`web/src/agent/relay/appWindow.ts`, `agent.appWindow.reason.*`).
pub mod codes {
    pub const NOT_CONFIRMED: &str = "not_confirmed";
    pub const INSECURE_ORIGIN: &str = "insecure_origin";
    pub const RELAY_DISABLED: &str = "relay_disabled";
    pub const ORIGIN_MISMATCH: &str = "origin_mismatch";
    pub const PROTOCOL_MISMATCH: &str = "protocol_mismatch";
    pub const UNREACHABLE: &str = "unreachable";
    pub const NOT_SIGNED_IN: &str = "not_signed_in";
    pub const AUTO_CONNECT_OFF: &str = "auto_connect_off";
    /// The server revoked this computer for the account, or the account lost the organisation.
    pub const REAUTH_REQUIRED: &str = "reauth_required";
    pub const UNAVAILABLE: &str = "unavailable";
    pub const DOCUMENT_CHANGED: &str = "document_changed";
    pub const BUSY: &str = "busy";
    pub const ENROLL_FAILED: &str = "enroll_failed";
    pub const NEEDS_ENROLLMENT: &str = "needs_enrollment";
    pub const ENROLL_DECLINED: &str = "enroll_declined";
    pub const NOT_ATTACHED: &str = "not_attached";
    /// The person said no too often in this process: the page no longer asks (`MAX_DECLINES`).
    pub const DECLINED_REPEATEDLY: &str = "declined_repeatedly";

    /// Every code this module answers.
    pub const ALL: [&str; 17] = [
        NOT_CONFIRMED, INSECURE_ORIGIN, RELAY_DISABLED, ORIGIN_MISMATCH, PROTOCOL_MISMATCH, UNREACHABLE,
        NOT_SIGNED_IN, AUTO_CONNECT_OFF, REAUTH_REQUIRED, UNAVAILABLE, DOCUMENT_CHANGED, BUSY, ENROLL_FAILED,
        NEEDS_ENROLLMENT, ENROLL_DECLINED, NOT_ATTACHED, DECLINED_REPEATEDLY,
    ];
}

/// The tracker's rules, as the base takes them (`AppFeature::server_trust`).
pub struct ServerWindows;

pub static PROVIDER: ServerWindows = ServerWindows;

// ---------------------------------------------------------------------------
// Process-wide state
// ---------------------------------------------------------------------------

/// How long the page's connect action must wait before it may lift a "no" or an ended connection of
/// one `(origin, account)` again, by how many strikes that pair has: each "no", and each ended
/// connection the action turned back on. Past the last, the last.
pub const RETRY_BACKOFF: [Duration; 3] = [Duration::from_secs(15), Duration::from_secs(30), Duration::from_secs(60)];
/// After this many "no"s to one `(origin, account)`, the page's connect action no longer asks for the
/// life of the process (`codes::DECLINED_REPEATEDLY`).
pub const MAX_DECLINES: u32 = 3;
/// A "yes" stands this long, so a registration that failed after it is retried without asking again.
pub const APPROVAL_TTL: Duration = Duration::from_secs(5 * 60);
/// How long an attach waits for a registration of its account in flight.
const ENROLL_WAIT: Duration = Duration::from_secs(6 * 60);

/// The person's answers to the first-registration question, per `(origin, account)`. A "no" stands until
/// the page's connect action lifts it ([`lift`]).
fn answers() -> &'static Mutex<HashMap<(String, String), (bool, Instant)>> {
    static ANSWERS: OnceLock<Mutex<HashMap<(String, String), (bool, Instant)>>> = OnceLock::new();
    ANSWERS.get_or_init(Default::default)
}

/// What the page's connect action has cost one `(origin, account)` in this process. Kept when a
/// connection ends ([`forget_answers`]): a page that disconnects and connects again is still paced.
#[derive(Debug, Clone, Copy, Default)]
struct Strikes {
    /// Every "no", and every ended connection the connect action turned back on.
    count: u32,
    /// The "no"s alone.
    declines: u32,
    /// The latest strike.
    last: Option<Instant>,
}

fn strikes() -> &'static Mutex<HashMap<(String, String), Strikes>> {
    static STRIKES: OnceLock<Mutex<HashMap<(String, String), Strikes>>> = OnceLock::new();
    STRIKES.get_or_init(Default::default)
}

fn strikes_of(origin: &str, account: &str) -> Strikes {
    strikes()
        .lock()
        .ok()
        .and_then(|map| map.get(&(origin.to_string(), account.to_string())).copied())
        .unwrap_or_default()
}

fn strike(origin: &str, account: &str, declined: bool, at: Instant) {
    if let Ok(mut map) = strikes().lock() {
        let entry = map.entry((origin.to_string(), account.to_string())).or_default();
        entry.count += 1;
        entry.declines += u32::from(declined);
        entry.last = Some(at);
    }
}

/// Whether the person said no to `(origin, account)` [`MAX_DECLINES`] times in this process.
fn declined_repeatedly(origin: &str, account: &str) -> bool {
    strikes_of(origin, account).declines >= MAX_DECLINES
}

fn note_answer(origin: &str, account: &str, approved: bool, at: Instant) {
    if let Ok(mut map) = answers().lock() {
        map.insert((origin.to_string(), account.to_string()), (approved, at));
    }
    if !approved {
        strike(origin, account, true, at);
    }
}

fn answer_of(origin: &str, account: &str) -> Option<(bool, Instant)> {
    answers().lock().ok()?.get(&(origin.to_string(), account.to_string())).copied()
}

fn declined(origin: &str, account: &str) -> bool {
    answer_of(origin, account).is_some_and(|(approved, _)| !approved)
}

fn recently_approved(origin: &str, account: &str, now: Instant) -> bool {
    answer_of(origin, account).is_some_and(|(approved, at)| approved && now.duration_since(at) < APPROVAL_TTL)
}

/// The page's connect action for `(origin, account)` at `now`: lifts the person's "no" and the
/// server's ended-connection opt-out, at most once per [`RETRY_BACKOFF`] step and never after
/// [`MAX_DECLINES`] "no"s. A lifted opt-out is a strike like a "no", so a page cannot alternate
/// disconnecting and connecting to put the question back without waiting. Answers whether anything
/// changed.
pub fn lift(ctx: &dyn RuntimeContext, origin: &str, account: &str, now: Instant) -> bool {
    let strikes = strikes_of(origin, account);
    if strikes.declines >= MAX_DECLINES {
        return false;
    }
    if let Some(last) = strikes.last {
        let step = (strikes.count.max(1) as usize - 1).min(RETRY_BACKOFF.len() - 1);
        if now.saturating_duration_since(last) < RETRY_BACKOFF[step] {
            return false;
        }
    }
    let mut changed = false;
    if declined(origin, account) {
        if let Ok(mut map) = answers().lock() {
            changed = map.remove(&(origin.to_string(), account.to_string())).is_some();
        }
    }
    if store::opt_out(ctx, origin).is_some() {
        match store::set_opt_out(ctx, origin, None) {
            Ok(()) => {
                strike(origin, account, false, now);
                changed = true;
            }
            Err(e) => eprintln!("[relay] {origin} 의 자동 연결 해제를 풀지 못했습니다: {e}"),
        }
    }
    changed
}

/// Forgets every "yes" about `origin`: after a connection ended, the next one is asked again. A "no"
/// stays until the connect action lifts it ([`lift`]), so ending a connection is no way around it.
fn forget_answers(origin: &str) {
    if let Ok(mut map) = answers().lock() {
        map.retain(|(o, _), (approved, _)| o != origin || !*approved);
    }
}

/// One registration in flight per server: the account it is for, and where its outcome lands.
struct Pending {
    account: String,
    done: watch::Receiver<Option<Result<(), &'static str>>>,
}

fn pending() -> &'static Mutex<HashMap<String, Pending>> {
    static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();
    PENDING.get_or_init(Default::default)
}

fn release(origin: &str) {
    if let Ok(mut map) = pending().lock() {
        map.remove(origin);
    }
}

fn leases() -> &'static OnceLock<Arc<lease::LeaseManager>> {
    static LEASES: OnceLock<Arc<lease::LeaseManager>> = OnceLock::new();
    &LEASES
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

/// What a checked `(server, account)` does next — the one decision about whether it attaches, may
/// register, or may not. An existing connection attaches whatever the opt-out says; only a new one is
/// held back by it, or by the person's "no".
pub fn next_step(ctx: &dyn RuntimeContext, origin: &str, account: &str) -> Result<ServerStep, &'static str> {
    if store::find(ctx, origin, account).is_some() {
        return Ok(ServerStep::Attach);
    }
    match store::opt_out(ctx, origin) {
        Some(store::OptOut::Revoked) => return Err(codes::REAUTH_REQUIRED),
        Some(store::OptOut::Disconnected) => return Err(codes::AUTO_CONNECT_OFF),
        None => {}
    }
    if declined_repeatedly(origin, account) {
        return Err(codes::DECLINED_REPEATEDLY);
    }
    if declined(origin, account) {
        return Err(codes::ENROLL_DECLINED);
    }
    Ok(ServerStep::Enroll)
}

/// The question put to the person before this computer is connected to an account.
pub fn enrollment_question(origin: &str, shown_as: &str) -> NativeConfirm {
    let (summary, detail) = match crate::shell::menu::ui_lang() {
        UiLang::Ko => (
            format!("이 컴퓨터를 {origin} 의 {shown_as} 에 연결할까요?"),
            format!(
                "서버\t{origin}\n계정\t{shown_as}\n연결하면 이 서버의 이 계정으로 이 컴퓨터에서 에이전트를 실행할 수 있게 됩니다. \
                 이 서버를 믿을 수 있을 때만 연결하세요."
            ),
        ),
        UiLang::En => (
            format!("Connect this computer to {shown_as} on {origin}?"),
            format!(
                "Server\t{origin}\nAccount\t{shown_as}\nOnce connected, this account on this server can run the agent on this \
                 computer. Connect only if you trust this server."
            ),
        ),
        UiLang::Ja => (
            format!("このコンピューターを {origin} の {shown_as} に接続しますか？"),
            format!(
                "サーバー\t{origin}\nアカウント\t{shown_as}\n接続すると、このサーバーのこのアカウントでこのコンピューターのエージェントを実行できるようになります。\
                 このサーバーを信頼できる場合にのみ接続してください。"
            ),
        ),
    };
    NativeConfirm { kind: NativeConfirmKind::ServerConnection, deployment_id: origin.to_string(), summary, detail }
}

/// Asks the person, in the app's own window. Blocking: run it off the runtime.
pub fn ask_to_enroll(ctx: &dyn RuntimeContext, origin: &str, account: &str, shown_as: &str) -> Result<(), &'static str> {
    if recently_approved(origin, account, Instant::now()) {
        return Ok(());
    }
    match ctx.ui().confirm(enrollment_question(origin, shown_as)) {
        NativeDecision::Approved => {
            note_answer(origin, account, true, Instant::now());
            Ok(())
        }
        NativeDecision::Denied => {
            note_answer(origin, account, false, Instant::now());
            Err(codes::ENROLL_DECLINED)
        }
        // Nobody could be asked, which is not a "no": it is asked again next time.
        NativeDecision::Unavailable => Err(codes::ENROLL_FAILED),
    }
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

/// A window that passed O3, O5 and O6 (the base did O1, O2 and O4).
struct Checked {
    account: String,
    shown_as: String,
}

fn runtime(app: &AppHandle) -> Result<SharedRuntime, &'static str> {
    app.try_state::<SharedRuntime>().map(|s| s.inner().clone()).ok_or(codes::UNAVAILABLE)
}

fn still_current(window: &ServerWindow<'_>) -> Result<(), &'static str> {
    if window_login::current_document(window.label).as_ref() != Some(window.document) {
        return Err(codes::DOCUMENT_CHANGED);
    }
    Ok(())
}

async fn check(window: ServerWindow<'_>) -> Result<Checked, &'static str> {
    still_current(&window)?;
    let origin = window.origin();
    let confirmed = crate::shell::servers::load(window.app)
        .await
        .map(|list| crate::shell::servers::is_confirmed_origin(&list, origin))
        .unwrap_or(false);
    if !confirmed {
        return Err(codes::NOT_CONFIRMED);
    }
    if window.app.try_state::<LocalTransportHandle>().is_none() {
        return Err(codes::UNAVAILABLE);
    }
    checks::manifest_ok(origin).await?;
    let token = window_login::window_token_record(window.label)
        .filter(|record| record.origin == origin)
        .map(|record| record.token)
        .ok_or(codes::NOT_SIGNED_IN)?;
    let account = checks::account_of(origin, &token).await?;
    // The login read above is the window's now; it must still be the document that asked.
    still_current(&window)?;
    Ok(Checked { shown_as: account.shown_as(), account: account.user_id })
}

/// Waits for a registration of `origin` in flight for `account`, if there is one.
async fn wait_for_pending(origin: &str, account: &str) -> Result<(), &'static str> {
    let receiver = pending()
        .lock()
        .ok()
        .and_then(|map| map.get(origin).filter(|p| p.account == account).map(|p| p.done.clone()));
    let Some(mut receiver) = receiver else {
        return Ok(());
    };
    let outcome = match tokio::time::timeout(ENROLL_WAIT, receiver.wait_for(|v| v.is_some())).await {
        Ok(Ok(value)) => *value,
        _ => None,
    };
    outcome.unwrap_or(Err(codes::ENROLL_FAILED))
}

// ---------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------

impl ServerTrust for ServerWindows {
    fn status<'a>(&'a self, window: ServerWindow<'a>) -> Answer<'a, ServerStep> {
        Box::pin(async move {
            let checked = check(window).await?;
            let ctx = runtime(window.app)?;
            next_step(ctx.as_ref(), window.origin(), &checked.account)
        })
    }

    fn attach<'a>(&'a self, window: ServerWindow<'a>) -> Answer<'a, ServerGrant> {
        Box::pin(async move {
            let checked = check(window).await?;
            let origin = window.origin();
            wait_for_pending(origin, &checked.account).await?;
            let ctx = runtime(window.app)?;
            let row = store::find(ctx.as_ref(), origin, &checked.account).ok_or(codes::NEEDS_ENROLLMENT)?;
            still_current(&window)?;
            Ok(ServerGrant { device_id: row.device_id, principal: row.account_user_id })
        })
    }

    fn enroll<'a>(&'a self, window: ServerWindow<'a>, request: serde_json::Value) -> Answer<'a, serde_json::Value> {
        Box::pin(async move {
            let request = EnrollRequest::parse(request)?;
            let device_key_id =
                enroll_window(window, request.pairing_id, request.browser_key_id, request.browser_public_key).await?;
            Ok(serde_json::json!({ "deviceKeyId": device_key_id }))
        })
    }

    fn retry<'a>(&'a self, window: ServerWindow<'a>) -> Answer<'a, bool> {
        // A connection ended here or by the server is turned back on by a person's click on the page;
        // the next registration still asks them in the app's own window (its "yes" was forgotten). The
        // pacing is per account, so the window's login is checked first.
        Box::pin(async move {
            let checked = check(window).await?;
            let ctx = runtime(window.app)?;
            Ok(lift(ctx.as_ref(), window.origin(), &checked.account, Instant::now()))
        })
    }

    fn holds(&self, origin: &str, principal: &str) -> bool {
        store::holds(origin, principal)
    }

    fn live(&self, origin: &str) -> bool {
        store::any_of(origin)
    }

    fn active(&self, origin: &str, principal: Option<&str>) -> bool {
        active_for(leases().get().map(Arc::as_ref), origin, principal)
    }

    fn tool_host(&self, app: &AppHandle, origin: &str) -> Option<Arc<dyn crate::runtime::toolhost::ToolHost>> {
        if !store::any_of(origin) {
            return None;
        }
        tools::host_for(runtime(app).ok()?, origin)
    }

    fn origin_removed(&self, app: &AppHandle, origin: &str) {
        let Ok(ctx) = runtime(app) else {
            return;
        };
        // A refusal is logged by `forget`; the server is told either way.
        let gone = end_locally(app, ctx.as_ref(), origin, None, store::OptOut::Disconnected).unwrap_or_else(|u| u.rows);
        revoke_in_background(ctx, gone);
    }
}

/// Whether new work on `origin` may start for `principal`: always on an origin with no connection; on
/// one with, only that account's own active lease — never another account's, and nothing for a caller
/// that names no account.
pub fn active_for(leases: Option<&lease::LeaseManager>, origin: &str, principal: Option<&str>) -> bool {
    if !store::any_of(origin) {
        return true;
    }
    let (Some(leases), Some(principal)) = (leases, principal) else {
        return false;
    };
    leases.account_state(origin, principal) == Some(lease::LeaseState::Active)
}

/// Ends `(origin, account)` — or all of `origin` — on this computer: rows, tokens, leases, the windows
/// attached as it, the tools, the cached answers. Answers the rows that went — with the store's refusal,
/// when it kept any of it (`disconnect::forget`); everything in memory ends either way.
fn end_locally(
    app: &AppHandle,
    ctx: &dyn RuntimeContext,
    origin: &str,
    account: Option<&str>,
    why: store::OptOut,
) -> Result<Vec<store::Enrolled>, store::Unremoved> {
    let forgotten = disconnect::forget(ctx, origin, account, why);
    let gone = match &forgotten {
        Ok(rows) => rows,
        Err(unremoved) => &unremoved.rows,
    };
    if let Some(leases) = leases().get() {
        leases.stop(origin, account);
    }
    // The account's trigger loop stops, and the jobs it was running are reported and ended (J).
    if let Ok(shared) = runtime(app) {
        crate::tracker::jobs::disconnect_account(&shared, origin, account, "device_disconnected");
    }
    if let Some(handle) = app.try_state::<LocalTransportHandle>() {
        for row in gone {
            crate::shell::agent_window::end_principal_on(handle.transport(), origin, &row.account_user_id);
        }
    }
    if !store::any_of(origin) {
        tools::forget(origin);
    }
    // The browsers approved as the account act through this connection: they end with it (R2).
    crate::tracker::pairing::connection_ended(app, ctx, origin, account);
    checks::forget_manifest(origin);
    forget_answers(origin);
    forgotten
}

/// A connection a pairing outside the app's windows just made (`tracker::pairing`): its lease starts,
/// and when it replaced the account's earlier device, the app windows attached under that device
/// attach again (their sealed answers name the device, so it cannot change under a session).
pub async fn connected(app: &AppHandle, row: store::Enrolled, replaced_device: Option<String>) {
    if replaced_device.is_some_and(|device| device != row.device_id) {
        if let Some(handle) = app.try_state::<LocalTransportHandle>() {
            crate::shell::agent_window::end_principal_on(handle.transport(), &row.origin, &row.account_user_id);
        }
    }
    if let Some(leases) = leases().get() {
        leases.start(row.clone()).await;
    }
    // The account's personal-trigger queue is this computer's to take from now (J), as for a
    // connection an app window made.
    if let Ok(ctx) = runtime(app) {
        crate::tracker::jobs::connect_account(&ctx, &row);
    }
}

/// Tells each server to end the registrations that went, best effort: the local end already happened.
fn revoke_in_background(ctx: SharedRuntime, rows: Vec<store::Enrolled>) {
    if rows.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(identity) = DeviceIdentity::load_or_create(ctx.secrets()) else {
            return;
        };
        for row in rows {
            match disconnect::revoke_device(ctx.as_ref(), &identity, &row.origin, &row.device_id, &row.org_id).await {
                Ok(true) => eprintln!("[relay] {} 의 기기 등록을 해제했습니다", row.origin),
                Ok(false) => eprintln!("[relay] {} 가 기기 등록 해제를 거부했습니다 — 서버 화면에서 해제하세요", row.origin),
                Err(e) => eprintln!("[relay] {} 에 기기 등록 해제를 알리지 못했습니다: {e}", row.origin),
            }
        }
    });
}

/// What a server window's page sends to connect its account (`agent_window_enroll`): the pairing its
/// server opened, and the browser key that pairing names. The page is a remote one, so every field is
/// checked and any other is refused.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnrollRequest {
    pairing_id: String,
    browser_key_id: String,
    browser_public_key: PublicJwk,
}

/// The longest id a page may name: a pairing id or a browser key id is far shorter.
const ENROLL_ID_LIMIT: usize = 256;

impl EnrollRequest {
    fn parse(request: serde_json::Value) -> Result<EnrollRequest, &'static str> {
        let request: EnrollRequest = serde_json::from_value(request).map_err(|_| codes::ENROLL_FAILED)?;
        let id_ok = |id: &str| !id.is_empty() && id.len() <= ENROLL_ID_LIMIT && id.chars().all(|c| c.is_ascii_graphic());
        if !id_ok(&request.pairing_id) || !id_ok(&request.browser_key_id) {
            return Err(codes::ENROLL_FAILED);
        }
        Ok(request)
    }
}

async fn enroll_window(
    window: ServerWindow<'_>,
    pairing_id: String,
    browser_key_id: String,
    browser_public_key: PublicJwk,
) -> Result<String, &'static str> {
    let checked = check(window).await?;
    let ctx = runtime(window.app)?;
    let origin = window.origin().to_string();
    // Already connected for this account: a second registration would replace the device the
    // account's other browsers use (the server revokes the old one on finalize).
    match next_step(ctx.as_ref(), &origin, &checked.account)? {
        ServerStep::Enroll => {}
        ServerStep::Attach => return Err(codes::BUSY),
    }

    // One at a time per server, claimed before anything is sent or asked.
    let (done_tx, done_rx) = watch::channel(None);
    {
        let mut map = pending().lock().map_err(|_| codes::UNAVAILABLE)?;
        if map.contains_key(&origin) {
            return Err(codes::BUSY);
        }
        map.insert(origin.clone(), Pending { account: checked.account.clone(), done: done_rx });
    }
    let fail = |code: &'static str| {
        release(&origin);
        Err(code)
    };

    // The person decides, in the app's own window, before anything is written or sent.
    let asked = {
        let (ctx, origin, account, shown_as) = (ctx.clone(), origin.clone(), checked.account.clone(), checked.shown_as.clone());
        tauri::async_runtime::spawn_blocking(move || ask_to_enroll(ctx.as_ref(), &origin, &account, &shown_as)).await
    };
    match asked {
        Ok(Ok(())) => {}
        Ok(Err(code)) => return fail(code),
        Err(_) => return fail(codes::ENROLL_FAILED),
    }
    // The answer can take minutes; it was about the window as it was.
    if still_current(&window).is_err() {
        return fail(codes::DOCUMENT_CHANGED);
    }
    // The row the connection hangs off. Picking the server on the picker is the user's choice.
    if let Err(e) = origins::ensure_origin(ctx.as_ref(), &origin, origins::TrustKind::Server, "") {
        eprintln!("[relay] 앱 창: {origin} 을 기록하지 못했습니다: {e}");
        return fail(codes::ENROLL_FAILED);
    }
    if let Err(e) = crate::commands_settings::refresh(window.app, ctx.as_ref()) {
        eprintln!("[relay] 서버 목록을 갱신하지 못했습니다: {}", e.message);
    }

    let port = window.app.try_state::<LocalTransportHandle>().map(|h| h.port());
    let proposal = match enroll::propose(ctx.as_ref(), &origin, &pairing_id, &browser_key_id, &browser_public_key, port).await {
        Ok(proposal) => proposal,
        Err(e) => {
            eprintln!("[relay] 앱 창 등록 제안 실패 ({origin}): {e}");
            return fail(codes::ENROLL_FAILED);
        }
    };
    let device_key_id = proposal.device_key_id.clone();

    // The page finalises now; the result is collected in the background and the attach that follows
    // waits for it (`wait_for_pending`).
    let account = checked.account;
    tauri::async_runtime::spawn(async move {
        let still_wanted = || store::opt_out(ctx.as_ref(), &proposal.origin).is_none();
        let outcome = enroll::collect(ctx.as_ref(), &proposal, Some(&account), still_wanted).await;
        let result = match outcome {
            Ok(row) => {
                eprintln!("[relay] 앱 창에서 {} 에 계정을 연결했습니다 ({})", row.origin, row.device_id);
                if let Some(leases) = leases().get() {
                    leases.start(row.clone()).await;
                }
                // The account's personal-trigger queue is this computer's to take from now (J).
                crate::tracker::jobs::connect_account(&ctx, &row);
                Ok(())
            }
            Err(e) => {
                eprintln!("[relay] 앱 창 등록 실패 ({}): {e}", proposal.origin);
                Err(codes::ENROLL_FAILED)
            }
        };
        release(&proposal.origin);
        let _ = done_tx.send(Some(result));
    });
    Ok(device_key_id)
}

// ---------------------------------------------------------------------------
// Startup, the lease's verdicts, and the page's 연결 해제
// ---------------------------------------------------------------------------

/// Loads the connections this computer holds and starts their leases. What `lib.rs` calls once the
/// runtime and the loopback are up. Without the device identity nothing starts: every connection is
/// signed with it.
pub fn start(app: &AppHandle, ctx: SharedRuntime, identity: Option<Arc<DeviceIdentity>>) {
    let rows = match store::load_all(ctx.as_ref()) {
        Ok(rows) => rows,
        Err(e) => {
            eprintln!("[relay] 서버 연결 기록을 읽지 못했습니다: {e}");
            Vec::new()
        }
    };
    let Some(identity) = identity else {
        return;
    };
    let manager = lease::LeaseManager::new(Arc::clone(&ctx), Arc::new(lease::HttpLeaseApi), identity);
    let handle = app.clone();
    manager.set_observer(Arc::new(move |origin: &str, account: &str, state| on_lease(&handle, origin, account, state)));
    if leases().set(Arc::clone(&manager)).is_err() {
        return;
    }
    for row in rows {
        let manager = Arc::clone(&manager);
        let ctx = Arc::clone(&ctx);
        tauri::async_runtime::spawn(async move {
            manager.start(row.clone()).await;
            // The account's personal-trigger queue (J). The worker polls only while the lease is
            // Active, so a lease still coming up costs one skipped pass.
            crate::tracker::jobs::connect_account(&ctx, &row);
        });
    }
}

/// What a lease's new state means for the account's connection.
fn on_lease(app: &AppHandle, origin: &str, account: &str, state: lease::LeaseState) {
    match state {
        lease::LeaseState::Revoked | lease::LeaseState::OrgAccessLost => {
            eprintln!("[relay] {origin} 가 이 컴퓨터의 연결을 끝냈습니다 ({state:?}) — 다시 인증 필요");
            if let Ok(ctx) = runtime(app) {
                // A refusal is logged by `forget`; memory ends either way.
                let _ = end_locally(app, ctx.as_ref(), origin, Some(account), store::OptOut::Revoked);
            }
            interrupt_running(app, origin);
        }
        lease::LeaseState::Expiring | lease::LeaseState::Expired => interrupt_running(app, origin),
        lease::LeaseState::Active | lease::LeaseState::ServerUnreachable => {}
    }
}

/// Stops the turns running on `origin`: the app is out of time to finish them safely.
fn interrupt_running(app: &AppHandle, origin: &str) {
    let Some(backend) = app.try_state::<Arc<crate::runtime::commands::RuntimeBackend>>().map(|b| Arc::clone(b.inner())) else {
        return;
    };
    let origin = origin.to_string();
    tauri::async_runtime::spawn(async move {
        let store = backend.sessions();
        for session in store.list(&origin).await {
            let _ = crate::runtime::sessions::interrupt(store, &origin, &session.id).await;
        }
    });
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disconnected {
    /// Whether the server agreed to end the registration (it also revoked the account's agent token).
    /// `false`: this computer forgot it, and the server still lists the device until removed there.
    pub revoked: bool,
}

/// The server window's origin and the account it acts for: the one it is attached as, else the one
/// its login is (the server confirms it, O6). Refused for any window that is not a server window.
pub(crate) async fn window_account(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    document: CommittedDocument,
) -> Result<(String, String), String> {
    let label = window.label().to_string();
    let document = document.pair();
    if !crate::shell::servers::is_server_window(&label) {
        return Err(codes::NOT_ATTACHED.to_string());
    }
    let origin = document.0.clone();
    let attached = app
        .try_state::<LocalTransportHandle>()
        .and_then(|h| h.transport().browsers.window_approval(&label))
        .filter(|w| w.epoch == document.1 && w.entry.deployment_id == origin)
        .map(|w| w.entry.principal);
    let account = match attached {
        Some(account) => account,
        None => {
            let token = window_login::window_token_record(&label)
                .filter(|r| r.origin == origin)
                .map(|r| r.token)
                .ok_or(codes::NOT_SIGNED_IN)?;
            checks::account_of(&origin, &token).await?.user_id
        }
    };
    Ok((origin, account))
}

/// "이 서버 연결 해제" from the server's own page: ends this computer's connection to the account the
/// window is attached as (or signed in as), on the server and here, and keeps the server's windows from
/// connecting on their own until a person asks again (`agent_window_retry`).
#[tauri::command]
pub async fn agent_window_disconnect(
    app: AppHandle,
    window: tauri::WebviewWindow,
    document: CommittedDocument,
) -> Result<Disconnected, String> {
    let (origin, account) = window_account(&app, &window, document).await?;
    let ctx = runtime(&app).map_err(str::to_string)?;
    let row = store::find(ctx.as_ref(), &origin, &account);
    let mut revoked = false;
    if let Some(row) = &row {
        if let Ok(identity) = DeviceIdentity::load_or_create(ctx.secrets()) {
            revoked = disconnect::revoke_device(ctx.as_ref(), &identity, &origin, &row.device_id, &row.org_id)
                .await
                .unwrap_or_else(|e| {
                    eprintln!("[relay] {origin} 에 기기 등록 해제를 알리지 못했습니다: {e}");
                    false
                });
        }
    }
    // The page is told when this computer could not make the end stick (the store refused): the
    // connection is over for now, and the person should know it may need ending again.
    end_locally(&app, ctx.as_ref(), &origin, Some(&account), store::OptOut::Disconnected)
        .map_err(|_| codes::UNAVAILABLE.to_string())?;
    eprintln!("[relay] 앱 창에서 {origin} 의 연결을 해제했습니다 (서버 해제 {revoked})");
    Ok(Disconnected { revoked })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;

    const A: &str = "https://next-step.example.com";

    /// What a page sends for a registration is read field by field: the three the server's pairing
    /// names, and nothing else (the page is a remote one).
    #[test]
    fn an_enroll_request_is_the_three_fields_and_nothing_else() {
        let jwk = serde_json::json!({ "kty": "EC", "crv": "P-256", "x": "eA", "y": "eQ" });
        let ok = serde_json::json!({ "pairingId": "pair_1", "browserKeyId": "bk_1", "browserPublicKey": jwk });
        let read = EnrollRequest::parse(ok.clone()).expect("the page's request");
        assert_eq!((read.pairing_id.as_str(), read.browser_key_id.as_str()), ("pair_1", "bk_1"));
        let with = |key: &str, value: serde_json::Value| {
            let mut request = ok.clone();
            request[key] = value;
            EnrollRequest::parse(request).err()
        };
        assert_eq!(with("extra", "x".into()), Some(codes::ENROLL_FAILED), "an unknown field");
        assert_eq!(with("pairingId", "".into()), Some(codes::ENROLL_FAILED), "an empty id");
        assert_eq!(with("browserKeyId", "a b".into()), Some(codes::ENROLL_FAILED), "a space");
        assert_eq!(with("pairingId", "p".repeat(ENROLL_ID_LIMIT + 1).into()), Some(codes::ENROLL_FAILED), "too long");
        assert_eq!(with("browserPublicKey", "k".into()), Some(codes::ENROLL_FAILED), "not a key");
        assert!(EnrollRequest::parse(serde_json::json!(["pair_1"])).is_err(), "not an object");
    }

    fn connect(ctx: &InMemoryRuntimeContext, origin: &str, account: &str) {
        ctx.register_deployment(origin);
        store::record(ctx, &store::Enrolled { origin: origin.into(), account_user_id: account.into(), device_id: "dev_1".into(), org_id: "org_1".into() }).unwrap();
    }

    /// An existing connection attaches whatever the opt-out says; only a new one is held back by it.
    #[test]
    fn the_next_step_follows_the_connection_and_the_opt_out() {
        let ctx = InMemoryRuntimeContext::new();
        assert_eq!(next_step(&ctx, A, "alice"), Ok(ServerStep::Enroll), "an origin never heard of");
        connect(&ctx, A, "alice");
        assert_eq!(next_step(&ctx, A, "alice"), Ok(ServerStep::Attach));
        assert_eq!(next_step(&ctx, A, "bob"), Ok(ServerStep::Enroll));
        store::set_opt_out(&ctx, A, Some(store::OptOut::Disconnected)).unwrap();
        assert_eq!(next_step(&ctx, A, "alice"), Ok(ServerStep::Attach), "not a new registration");
        assert_eq!(next_step(&ctx, A, "bob"), Err(codes::AUTO_CONNECT_OFF));
        store::set_opt_out(&ctx, A, Some(store::OptOut::Revoked)).unwrap();
        assert_eq!(next_step(&ctx, A, "bob"), Err(codes::REAUTH_REQUIRED));
        store::remove(&ctx, A, None).unwrap();
    }

    #[test]
    fn a_new_pair_needs_a_yes_and_the_question_names_the_server_and_the_account() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://ask-yes.example.com";
        ctx.ui_script().push_decision(NativeDecision::Approved);
        assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice · a@x.test"), Ok(()));
        let asked = ctx.ui_script().requests();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].kind, NativeConfirmKind::ServerConnection);
        assert_eq!(asked[0].deployment_id, origin);
        assert!(asked[0].summary.contains(origin) && asked[0].summary.contains("Alice · a@x.test"));
        // A registration that failed after the answer is retried without asking again.
        assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice"), Ok(()));
        assert_eq!(ctx.ui_script().requests().len(), 1);
        // Another account on the same server is its own question.
        ctx.ui_script().push_decision(NativeDecision::Approved);
        assert_eq!(ask_to_enroll(&ctx, origin, "bob", "Bob"), Ok(()));
        assert_eq!(ctx.ui_script().requests().len(), 2);
    }

    #[test]
    fn a_no_stores_nothing_and_nothing_asks_again_by_itself() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://ask-no.example.com";
        ctx.ui_script().push_decision(NativeDecision::Denied);
        assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice"), Err(codes::ENROLL_DECLINED));
        assert!(store::of_origin(&ctx, origin).unwrap().is_empty());
        for _ in 0..5 {
            assert_eq!(next_step(&ctx, origin, "alice"), Err(codes::ENROLL_DECLINED));
        }
        assert_eq!(ctx.ui_script().requests().len(), 1, "asked once");
        assert_eq!(next_step(&ctx, origin, "bob"), Ok(ServerStep::Enroll), "only that account");
    }

    /// The connect action lifts a "no" after 15 s, then 30 s, and after the third "no" never again in
    /// this process; another account on the same server is paced on its own.
    #[test]
    fn the_connect_action_asks_again_slower_each_time_and_stops_after_three_nos() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://ask-retry.example.com";
        let mut at = Instant::now();
        for (round, wait) in RETRY_BACKOFF.iter().take(MAX_DECLINES as usize - 1).enumerate() {
            ctx.ui_script().push_decision(NativeDecision::Denied);
            assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice"), Err(codes::ENROLL_DECLINED));
            at = Instant::now();
            assert!(!lift(&ctx, origin, "alice", at), "round {round}: a page cannot re-raise it at once");
            assert!(!lift(&ctx, origin, "alice", at + *wait - Duration::from_secs(1)), "round {round}: nor before {wait:?}");
            assert_eq!(next_step(&ctx, origin, "alice"), Err(codes::ENROLL_DECLINED));
            assert!(lift(&ctx, origin, "alice", at + *wait + Duration::from_secs(1)), "round {round}");
            assert_eq!(next_step(&ctx, origin, "alice"), Ok(ServerStep::Enroll));
        }
        ctx.ui_script().push_decision(NativeDecision::Denied);
        assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice"), Err(codes::ENROLL_DECLINED));
        assert_eq!(next_step(&ctx, origin, "alice"), Err(codes::DECLINED_REPEATEDLY));
        assert!(!lift(&ctx, origin, "alice", at + Duration::from_secs(3600)), "not after the third no");
        assert_eq!(next_step(&ctx, origin, "alice"), Err(codes::DECLINED_REPEATEDLY));
        assert_eq!(ctx.ui_script().requests().len(), MAX_DECLINES as usize);
        assert_eq!(next_step(&ctx, origin, "bob"), Ok(ServerStep::Enroll), "only that account");
    }

    /// A connection that ended (here or by the server) is turned back on by the connect action, and
    /// that counts like a "no" for the pacing: a page that disconnects and reconnects waits each time.
    #[test]
    fn lifting_an_ended_connection_starts_the_same_backoff() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://ask-optout.example.com";
        ctx.register_deployment(origin);
        let at = Instant::now();
        store::set_opt_out(&ctx, origin, Some(store::OptOut::Revoked)).unwrap();
        assert!(lift(&ctx, origin, "alice", at), "the first time at once");
        assert_eq!(next_step(&ctx, origin, "alice"), Ok(ServerStep::Enroll));

        store::set_opt_out(&ctx, origin, Some(store::OptOut::Disconnected)).unwrap();
        assert!(!lift(&ctx, origin, "alice", at + RETRY_BACKOFF[0] - Duration::from_secs(1)));
        assert_eq!(next_step(&ctx, origin, "alice"), Err(codes::AUTO_CONNECT_OFF));
        assert!(lift(&ctx, origin, "alice", at + RETRY_BACKOFF[0]));
        // The next "no" is the third strike: 60 s.
        ctx.ui_script().push_decision(NativeDecision::Denied);
        assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice"), Err(codes::ENROLL_DECLINED));
        let no = Instant::now();
        assert!(!lift(&ctx, origin, "alice", no + RETRY_BACKOFF[1] + Duration::from_secs(1)));
        assert!(lift(&ctx, origin, "alice", no + RETRY_BACKOFF[2] + Duration::from_secs(1)));
        store::remove(&ctx, origin, None).unwrap();
    }

    #[test]
    fn nobody_to_ask_is_not_a_no() {
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://ask-nobody.example.com";
        ctx.ui_script().push_decision(NativeDecision::Unavailable);
        assert_eq!(ask_to_enroll(&ctx, origin, "alice", "Alice"), Err(codes::ENROLL_FAILED));
        assert_eq!(next_step(&ctx, origin, "alice"), Ok(ServerStep::Enroll));
    }

    /// The page knows exactly these (`web/src/agent/relay/appWindow.ts`), with the base's own.
    #[test]
    fn the_reason_codes_are_the_ones_the_page_knows() {
        let mut unique = codes::ALL.to_vec();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), codes::ALL.len());
        let page = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/src/agent/relay/appWindow.ts");
        if let Ok(source) = std::fs::read_to_string(page) {
            for code in codes::ALL {
                assert!(source.contains(&format!("'{code}'")), "{code} is not in appWindow.ts");
            }
        }
    }
}
