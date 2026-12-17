//! Browsers outside the app's windows (IST-122 R2): the `<scheme>://pair` link that connects one —
//! a browser on this computer, signed in to a tracker server, that asked for "이 컴퓨터 연결" — and
//! what the approval is from then on (`approvals`). The v1 app's `auth/pairing.rs::handle_pair_link`.
//!
//! The link carries two values, the pairing id and the server, and nothing in it is trusted beyond
//! "somebody wants this pairing looked at" (design §6 step 2). The order below is the security
//! property, as in v1:
//!
//! 1. **The link parses and names a canonical origin**, https or this computer's own http.
//! 2. **The server is one the person chose on the picker**, or they accept it in a native window
//!    first — a page on a server cannot add its own server. Its manifest has the relay on, declares
//!    that origin and speaks this build's version (`tracker::server::checks`).
//! 3. **The pairing is fetched and checked** — that server's, not expired (no credential: the id is
//!    the authority, and what it buys is small).
//! 4. **This computer proposes its key** (creates nothing on the server), so the browser can show the
//!    code too.
//! 5. **The person compares the code** in a native window. No, or nobody to ask, ends it here; the
//!    browser's own confirmation and `finalize` — made with its login — are what create a device.
//! 6. **The result is collected** with a signature by the proposed key, checked to carry the browser
//!    key the code was derived from, and stored: the account's connection (`tracker::server::store`,
//!    its agent token in the per-account slot, its lease) and this browser's approval.
//!
//! A pairing is the account's registration: a browser that pairs as an account already connected
//! here replaces that account's device, and the account's other approvals follow it (`approvals`).
//!
//! The browser then asks `POST /v1/feature/pairings/complete` which key this computer holds (design
//! §2: the key the server listed must be the key this machine holds), opens a session with the key
//! that was approved, and registers its record agreement key (`tracker.browser.register-agreement`).

pub mod approvals;

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;
use tauri::{AppHandle, Manager};

use crate::crypto::device_identity::{key_fingerprint, DeviceIdentity};
use crate::crypto::keys::jwk_to_public;
use crate::runtime::context::RuntimeContext;
use crate::runtime::{origins, NativeConfirm, NativeConfirmKind, NativeDecision, SharedRuntime};
use crate::shell::menu::UiLang;
use crate::tracker::server::{checks, enroll, store};
use crate::transport::{FeatureRouteAnswer, FeatureRouteRequest, FeatureRoutes, LocalTransportHandle};

use approvals::{NewApproval, RecordScope};

/// The deep link's action: `<scheme>://pair?pairingId=…&deployment=…`.
pub const PAIR_ACTION: &str = "pair";

/// The feature route the browser confirms a pairing on.
pub const COMPLETE_ROUTE: &str = "pairings/complete";

/// How old a pairing may be when its link arrives. A browser opens the link the moment it starts the
/// pairing; one older than this is a link replayed from somewhere else.
pub const MAX_LINK_AGE_MS: u64 = 60_000;

/// How far the server's clock (which stamps `createdAt`) and this computer's (which stamps the link's
/// arrival) may disagree, either way. A `createdAt` further ahead than this is not skew but a server
/// keeping a link fresh forever, and is refused.
pub const MAX_CLOCK_SKEW_MS: u64 = 60_000;

/// How many `pair` links are taken per [`LINK_WINDOW_MS`], over every server together: each one can
/// put a native window in front of the person, and a page can open links in a loop.
pub const MAX_LINKS_PER_WINDOW: usize = 5;
pub const LINK_WINDOW_MS: u64 = 60_000;

/// The two values a `pair` link carries, and nothing else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairLink {
    pub pairing_id: String,
    /// The raw `deployment` parameter, before canonicalisation.
    pub deployment: String,
}

/// Parses a `pair` link of the scheme `prefix` (`<scheme>://`). `None` for any other action, a
/// missing parameter, or a pairing id that is not `pair_` + 22 base64url characters.
pub fn parse_pair_link(prefix: &str, url: &str) -> Option<PairLink> {
    if prefix.is_empty() {
        return None;
    }
    let rest = url.strip_prefix(prefix)?;
    let (path, query) = match rest.split_once('?') {
        Some((path, query)) => (path, query.split('#').next().unwrap_or_default()),
        None => (rest.split('#').next().unwrap_or_default(), ""),
    };
    let action = path.trim_matches('/').split('/').next().unwrap_or_default();
    if !action.eq_ignore_ascii_case(PAIR_ACTION) {
        return None;
    }
    let mut pairing_id = None;
    let mut deployment = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "pairingId" => pairing_id = Some(value.into_owned()),
            "deployment" => deployment = Some(value.into_owned()),
            // Ignored rather than refused: the link is not a command.
            _ => {}
        }
    }
    let pairing_id = pairing_id?;
    let well_formed = pairing_id
        .strip_prefix("pair_")
        .is_some_and(|rest| rest.len() == 22 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    well_formed.then_some(PairLink { pairing_id, deployment: deployment? })
}

/// Why a pairing ended. Logged; the browser sees its own pairing time out or be declined.
#[derive(Debug)]
pub enum PairError {
    BadLink,
    InsecureOrigin,
    /// The person said no, or nobody could be asked (design §8: not satisfied remotely).
    Denied,
    /// Another pairing of this server is in progress.
    Busy,
    /// Too many links arrived lately, from every server together.
    RateLimited,
    /// The pairing is older than [`MAX_LINK_AGE_MS`] at the link's arrival.
    StaleLink,
    /// An app window already answers for the browser's key id on that server.
    KeyInUse,
    Unavailable(&'static str),
    Enroll(enroll::EnrollError),
    Local(String),
}

impl std::fmt::Display for PairError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PairError::BadLink => write!(f, "연결 링크를 읽을 수 없습니다"),
            PairError::InsecureOrigin => write!(f, "https 또는 이 컴퓨터의 주소가 아닙니다"),
            PairError::Denied => write!(f, "이 컴퓨터에서 승인하지 않았습니다"),
            PairError::Busy => write!(f, "이 서버의 다른 연결이 진행 중입니다"),
            PairError::RateLimited => write!(f, "연결 링크가 너무 자주 열렸습니다. 잠시 후 다시 시도하세요"),
            PairError::StaleLink => write!(f, "연결 링크가 오래되었습니다. 브라우저에서 다시 시작하세요"),
            PairError::KeyInUse => write!(f, "이 브라우저 키는 앱 창이 이미 쓰고 있습니다"),
            PairError::Unavailable(code) => write!(f, "연결할 수 없습니다 ({code})"),
            PairError::Enroll(e) => write!(f, "{e}"),
            PairError::Local(e) => write!(f, "{e}"),
        }
    }
}

impl From<enroll::EnrollError> for PairError {
    fn from(e: enroll::EnrollError) -> Self {
        PairError::Enroll(e)
    }
}

/// The servers a pairing is running for: one at a time per server.
fn in_progress() -> &'static Mutex<HashSet<String>> {
    static IN_PROGRESS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    IN_PROGRESS.get_or_init(Default::default)
}

/// The arrival times of the links taken within the last [`LINK_WINDOW_MS`].
fn recent_links() -> &'static Mutex<std::collections::VecDeque<u64>> {
    static RECENT: OnceLock<Mutex<std::collections::VecDeque<u64>>> = OnceLock::new();
    RECENT.get_or_init(Default::default)
}

/// Takes one link's place in the global window, or refuses it. Pure apart from the queue, for the tests.
fn admit_link(recent: &mut std::collections::VecDeque<u64>, now_ms: u64) -> bool {
    while recent.front().is_some_and(|at| now_ms.saturating_sub(*at) >= LINK_WINDOW_MS) {
        recent.pop_front();
    }
    if recent.len() >= MAX_LINKS_PER_WINDOW {
        return false;
    }
    recent.push_back(now_ms);
    true
}

/// Whether a pairing created at `created_at` (the server's clock) was fresh when its link arrived at
/// `arrived_ms` (this computer's): no more than [`MAX_CLOCK_SKEW_MS`] in the future, and no older than
/// [`MAX_LINK_AGE_MS`] with the same allowance for a server clock that runs behind. A view that does
/// not say when it was created, or says it unreadably, is not fresh.
pub fn link_fresh(created_at: Option<&str>, arrived_ms: u64) -> bool {
    created_at.and_then(enroll::parse_iso_ms).is_some_and(|created| {
        created <= arrived_ms.saturating_add(MAX_CLOCK_SKEW_MS)
            && arrived_ms <= created.saturating_add(MAX_LINK_AGE_MS + MAX_CLOCK_SKEW_MS)
    })
}

/// Handles one `pair` link: runs the pairing in the background and logs how it ended.
pub fn handle_link(app: &AppHandle, prefix: &str, url: &str) {
    let Some(link) = parse_pair_link(prefix, url) else {
        eprintln!("[relay] 연결 링크를 읽을 수 없습니다");
        return;
    };
    let arrived_ms = u64::try_from(chrono::Utc::now().timestamp_millis()).unwrap_or_default();
    let admitted = recent_links().lock().is_ok_and(|mut recent| admit_link(&mut recent, arrived_ms));
    if !admitted {
        eprintln!("[relay] 브라우저 연결 실패: {}", PairError::RateLimited);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match pair(&app, link, arrived_ms).await {
            Ok(paired) => eprintln!("[relay] {} 의 브라우저를 연결했습니다 ({})", paired.origin, paired.device_id),
            Err(e) => eprintln!("[relay] 브라우저 연결 실패: {e}"),
        }
    });
}

/// What a finished pairing made.
#[derive(Debug, Clone)]
pub struct Paired {
    pub origin: String,
    pub account_user_id: String,
    pub device_id: String,
    pub browser_key_id: String,
}

async fn pair(app: &AppHandle, link: PairLink, arrived_ms: u64) -> Result<Paired, PairError> {
    let origin = origins::canonical_origin(&link.deployment).ok_or(PairError::BadLink)?;
    checks::base_url(&origin).map_err(|_| PairError::InsecureOrigin)?;
    let ctx: SharedRuntime = app.try_state::<SharedRuntime>().map(|s| s.inner().clone()).ok_or(PairError::Unavailable("runtime"))?;
    let port = app.try_state::<LocalTransportHandle>().map(|h| h.port()).ok_or(PairError::Unavailable("loopback"))?;
    {
        let mut running = in_progress().lock().map_err(|_| PairError::Unavailable("lock"))?;
        if !running.insert(origin.clone()) {
            return Err(PairError::Busy);
        }
    }
    let outcome = pair_claimed(app, &ctx, &origin, &link.pairing_id, port, arrived_ms).await;
    if let Ok(mut running) = in_progress().lock() {
        running.remove(&origin);
    }
    outcome
}

/// Whether an app window answers for `browser_key_id` on `origin`: a pairing must not store an
/// approval the transport would resolve to the window's account instead.
fn window_holds(app: &AppHandle, origin: &str, browser_key_id: &str) -> bool {
    app.try_state::<LocalTransportHandle>().is_some_and(|h| h.transport().browsers.window_holds(origin, browser_key_id))
}

async fn pair_claimed(
    app: &AppHandle,
    ctx: &SharedRuntime,
    origin: &str,
    pairing_id: &str,
    port: u16,
    arrived_ms: u64,
) -> Result<Paired, PairError> {
    // 2. A server the person chose, with the relay on.
    if !crate::shell::servers::is_confirmed_now(app, origin) {
        ask(ctx, new_server_question(origin)).await?;
    }
    checks::manifest_ok(origin).await.map_err(PairError::Unavailable)?;

    // 3–4. The pairing, and this computer's proposal, so the browser can show the code as well.
    let view = enroll::fetch_view(ctx.as_ref(), origin, pairing_id).await?;
    if !link_fresh(view.created_at.as_deref(), arrived_ms) {
        return Err(PairError::StaleLink);
    }
    if window_holds(app, origin, &view.browser_key_id) {
        return Err(PairError::KeyInUse);
    }
    let code = enroll::confirm_code_for(ctx.as_ref(), origin, &view)?;
    let browser_public = jwk_to_public(&view.browser_public_key).map_err(|_| PairError::Enroll(enroll::EnrollError::KeySubstituted))?;
    let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| PairError::Local(e.to_string()))?;
    let others: Vec<String> = approvals::list(ctx.as_ref(), origin, None)
        .map_err(|e| PairError::Local(e.to_string()))?
        .into_iter()
        .filter(|b| b.revoked_at.is_none() && b.browser_key_id != view.browser_key_id)
        .map(|b| b.browser_key_id)
        .collect();
    let proposal = enroll::send_proposal(ctx.as_ref(), origin, view.clone(), port).await?;

    // 5. The person compares the code (design §8: decided here, never remotely).
    ask(
        ctx,
        pairing_question(origin, &view, &code, &key_fingerprint(&browser_public), &key_fingerprint(&identity.public_key()), &others),
    )
    .await?;
    // A browser joining others may be given the history; nobody answering gives less.
    let scope = if others.is_empty() {
        RecordScope::CurrentGeneration
    } else if ask(ctx, past_records_question(origin, &view.browser_key_id)).await.is_ok() {
        RecordScope::AllGenerations
    } else {
        RecordScope::CurrentGeneration
    };
    if let Err(e) = enroll::report_confirmed(ctx.as_ref(), &proposal).await {
        eprintln!("[relay] 확인을 서버에 알리지 못했습니다(브라우저에서 한 번 더 눌러야 합니다): {e}");
    }

    // 6. The result, for whichever account the browser finalised as.
    if let Err(e) = origins::ensure_origin(ctx.as_ref(), origin, origins::TrustKind::Server, "") {
        return Err(PairError::Local(e.to_string()));
    }
    let before: Vec<store::Enrolled> = store::connections().into_iter().filter(|c| c.origin == origin).collect();
    let row = enroll::collect(ctx.as_ref(), &proposal, None, || true).await?;
    let replaced_device = before.into_iter().find(|c| c.account_user_id == row.account_user_id).map(|c| c.device_id);
    // Again, now that the person's answers are in, and under the window table's lock: a window may have
    // claimed the key id meanwhile, and then the registration just received goes back.
    let handle = app.try_state::<LocalTransportHandle>();
    let approved = approvals::approve(
        ctx.as_ref(),
        handle.as_ref().map(|h| h.transport().browsers.as_ref()),
        &NewApproval {
            origin: origin.to_string(),
            browser_key_id: view.browser_key_id.clone(),
            account_user_id: row.account_user_id.clone(),
            device_id: row.device_id.clone(),
            pairing_id: view.pairing_id.clone(),
            identity_public_jwk: view.browser_public_key.clone(),
            scope,
        },
    );
    match approved {
        Ok(()) => {}
        Err(approvals::ApprovalError::KeyInUse) => {
            let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| PairError::Local(e.to_string()))?;
            if let Err(e) = crate::tracker::server::disconnect::revoke_device(ctx.as_ref(), &identity, origin, &row.device_id, &row.org_id).await {
                eprintln!("[relay] 받은 기기 등록을 회수하지 못했습니다: {e}");
            }
            return Err(PairError::KeyInUse);
        }
        Err(e) => return Err(PairError::Local(e.to_string())),
    }
    crate::tracker::server::connected(app, row.clone(), replaced_device).await;
    // A new device for the account: its relay, if 원격 접근 is on, polls as that device now.
    crate::tracker::relay::resume(ctx.as_ref(), origin, &row.account_user_id);
    if let Err(e) = crate::commands_settings::refresh(app, ctx.as_ref()) {
        eprintln!("[relay] 서버 목록을 갱신하지 못했습니다: {}", e.message);
    }
    Ok(Paired { origin: origin.to_string(), account_user_id: row.account_user_id, device_id: row.device_id, browser_key_id: view.browser_key_id })
}

/// Puts one question in front of the person, off the async runtime (the dialog blocks).
async fn ask(ctx: &SharedRuntime, question: NativeConfirm) -> Result<(), PairError> {
    let ctx = ctx.clone();
    match tauri::async_runtime::spawn_blocking(move || ctx.ui().confirm(question)).await {
        Ok(NativeDecision::Approved) => Ok(()),
        _ => Err(PairError::Denied),
    }
}

fn lang() -> UiLang {
    crate::shell::menu::ui_lang()
}

fn new_server_question(origin: &str) -> NativeConfirm {
    let (summary, detail) = match lang() {
        UiLang::Ko => (
            format!("{origin} 에 이 컴퓨터를 연결할까요?"),
            format!("서버\t{origin}\n이 앱의 서버 목록에 없는 서버입니다. 주소가 맞고 믿을 수 있는 서버일 때만 연결하세요."),
        ),
        UiLang::En => (
            format!("Connect this computer to {origin}?"),
            format!("Server\t{origin}\nThis server is not in the app's server list. Connect only if the address is right and you trust it."),
        ),
        UiLang::Ja => (
            format!("{origin} にこのコンピューターを接続しますか？"),
            format!("サーバー\t{origin}\nこのアプリのサーバー一覧にないサーバーです。アドレスが正しく、信頼できるサーバーの場合にのみ接続してください。"),
        ),
    };
    NativeConfirm { kind: NativeConfirmKind::ServerConnection, deployment_id: origin.to_string(), summary, detail }
}

fn pairing_question(
    origin: &str,
    view: &enroll::PairingView,
    code: &str,
    browser_fingerprint: &str,
    device_fingerprint: &str,
    others: &[String],
) -> NativeConfirm {
    let browser_key = &view.browser_key_id;
    let org = view.org_id.as_deref().unwrap_or("-");
    let account = account_line(view);
    let (summary, detail) = match lang() {
        UiLang::Ko => {
            let already = if others.is_empty() { String::new() } else { format!("이미 승인된 브라우저\t{}\n", others.join(", ")) };
            (
                format!("브라우저 연결 확인 코드 {code}"),
                format!(
                    "브라우저 화면의 코드와 아래 코드가 같은지, 아래 계정이 연결하려는 계정이 맞는지 확인하세요. 다르면 거부하세요 — 서버가 다른 브라우저의 키를 넣으려 한 것입니다.\n\n\
                     확인 코드\t{code}\n계정\t{account}\n서버\t{origin}\n조직\t{org}\n브라우저 키\t{browser_key}\n브라우저 키 지문\t{browser_fingerprint}\n\
                     이 컴퓨터 키 지문\t{device_fingerprint}\n{already}\n\
                     허용하면 이 브라우저가 위 계정으로 이 컴퓨터의 에이전트에 명령을 보낼 수 있습니다."
                ),
            )
        }
        UiLang::En => {
            let already = if others.is_empty() { String::new() } else { format!("Browsers already approved\t{}\n", others.join(", ")) };
            (
                format!("Browser connection code {code}"),
                format!(
                    "Check that the browser shows the same code and that the account below is the one you mean to connect. If either differs, deny — the server tried to put in another browser's key.\n\n\
                     Code\t{code}\nAccount\t{account}\nServer\t{origin}\nOrganisation\t{org}\nBrowser key\t{browser_key}\nBrowser key fingerprint\t{browser_fingerprint}\n\
                     This computer's key fingerprint\t{device_fingerprint}\n{already}\n\
                     If you allow it, this browser can send commands to the agent on this computer as the account above."
                ),
            )
        }
        UiLang::Ja => {
            let already = if others.is_empty() { String::new() } else { format!("承認済みのブラウザー\t{}\n", others.join(", ")) };
            (
                format!("ブラウザー接続の確認コード {code}"),
                format!(
                    "ブラウザー画面のコードと下のコードが同じか、下のアカウントが接続しようとしているアカウントか確認してください。異なる場合は拒否してください — サーバーが別のブラウザーのキーを登録しようとしています。\n\n\
                     確認コード\t{code}\nアカウント\t{account}\nサーバー\t{origin}\n組織\t{org}\nブラウザーキー\t{browser_key}\nブラウザーキーのフィンガープリント\t{browser_fingerprint}\n\
                     このコンピューターのキーのフィンガープリント\t{device_fingerprint}\n{already}\n\
                     許可すると、このブラウザーは上のアカウントでこのコンピューターのエージェントにコマンドを送信できます。"
                ),
            )
        }
    };
    NativeConfirm { kind: NativeConfirmKind::ServerConnection, deployment_id: origin.to_string(), summary, detail }
}

/// `name (masked address)`, as the server named the pairing's account; `-` for a part it left out.
fn account_line(view: &enroll::PairingView) -> String {
    let part = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).unwrap_or("-").to_string();
    format!("{} ({})", part(&view.user_name), part(&view.user_email))
}

fn past_records_question(origin: &str, browser_key_id: &str) -> NativeConfirm {
    let (summary, detail) = match lang() {
        UiLang::Ko => (
            "이 브라우저에 과거 기록도 열어 줄까요?".to_string(),
            format!(
                "예를 누르면 공유 중인 대화의 모든 키 세대를 이 브라우저에 전달합니다. 아니오를 누르면 현재 세대만 전달합니다.\n\n\
                 서버\t{origin}\n브라우저 키\t{browser_key_id}\n\n확실하지 않으면 아니오를 누르세요."
            ),
        ),
        UiLang::En => (
            "Open past records to this browser too?".to_string(),
            format!(
                "Yes hands this browser every key generation of the shared conversations. No hands it the current generation only.\n\n\
                 Server\t{origin}\nBrowser key\t{browser_key_id}\n\nIf unsure, choose No."
            ),
        ),
        UiLang::Ja => (
            "このブラウザーに過去の記録も公開しますか？".to_string(),
            format!(
                "「はい」を選ぶと、共有中の会話のすべてのキー世代をこのブラウザーに渡します。「いいえ」を選ぶと、現在の世代のみを渡します。\n\n\
                 サーバー\t{origin}\nブラウザーキー\t{browser_key_id}\n\nわからない場合は「いいえ」を選んでください。"
            ),
        ),
    };
    NativeConfirm { kind: NativeConfirmKind::ServerConnection, deployment_id: origin.to_string(), summary, detail }
}

// ---------------------------------------------------------------------------
// POST /v1/feature/pairings/complete
// ---------------------------------------------------------------------------

/// The feature's loopback routes (`transport::FeatureRoutes`).
pub struct Routes;


#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompleteRequest {
    pairing_id: String,
    browser_key_id: String,
}

impl FeatureRoutes for Routes {
    fn knows(&self, path: &str) -> bool {
        path == COMPLETE_ROUTE
    }

    /// The browser confirms, out of band, which machine it just paired with: the server listed a
    /// device key, and only this computer can say whether it holds the matching private key (design
    /// §2). No session yet; what stands in for one is the pairing itself — the id has to name an
    /// approval this app recorded, for this browser key, on the server the request came from.
    fn handle(&self, request: FeatureRouteRequest<'_>) -> FeatureRouteAnswer {
        let refuse = |status: u16, reason: &'static str, echo: bool| FeatureRouteAnswer { status, body: None, reason, echo };
        let Ok(body) = serde_json::from_slice::<CompleteRequest>(request.body) else {
            return refuse(400, "malformed-body", true);
        };
        // Unknown, another key's and another server's are one answer: the caller cannot prove it owns
        // a registration here.
        let Some(approved) = approvals::find_by_pairing(request.origin, &body.pairing_id, &body.browser_key_id) else {
            return refuse(404, "unknown-pairing", true);
        };
        let Some(device_public_jwk) = request.device_public_jwk else {
            return refuse(503, "device-identity-unavailable", true);
        };
        FeatureRouteAnswer {
            status: 200,
            body: Some(serde_json::json!({
                "deviceId": approved.device_id,
                "devicePublicJwk": device_public_jwk,
                "protocolVersions": checks::SUPPORTED_PROTOCOL_VERSIONS,
            })),
            reason: "",
            echo: true,
        }
    }
}

pub static ROUTES: Routes = Routes;

/// Ends the approvals of `(origin, account)` — or of every account of `origin` — and their sessions,
/// when the connection they act through ended (`tracker::server`).
pub fn connection_ended(app: &AppHandle, ctx: &dyn RuntimeContext, origin: &str, account: Option<&str>) {
    crate::tracker::relay::halt(origin, account);
    let revoked = approvals::revoke_account(ctx, origin, account);
    if let Some(handle) = app.try_state::<LocalTransportHandle>() {
        for key in &revoked {
            handle.transport().sessions.revoke_browser(origin, key);
        }
    }
    if !revoked.is_empty() {
        eprintln!("[relay] {origin} 의 연결이 끝나 브라우저 {}개의 승인을 회수했습니다", revoked.len());
    }
}

/// Reads the stored approvals at startup. Their sessions open only while their account's connection
/// stands (`approvals::current`).
pub fn start(ctx: &dyn RuntimeContext) {
    match approvals::load_all(ctx) {
        Ok(0) => {}
        Ok(n) => eprintln!("[relay] 승인된 브라우저 {n}개를 읽었습니다"),
        Err(e) => eprintln!("[relay] 승인된 브라우저를 읽지 못했습니다: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PREFIX: &str = "ari-test://";

    #[test]
    fn a_pair_link_carries_a_pairing_and_a_server_and_nothing_else() {
        let link = parse_pair_link(PREFIX, "ari-test://pair?pairingId=pair_eBDSuDrJ2V6vMAmsykyHJg&deployment=https%3A%2F%2Fa.test%2F&x=1")
            .expect("parses");
        assert_eq!(link.pairing_id, "pair_eBDSuDrJ2V6vMAmsykyHJg");
        assert_eq!(link.deployment, "https://a.test/");
        assert!(parse_pair_link(PREFIX, "ari-test:///pair/?pairingId=pair_eBDSuDrJ2V6vMAmsykyHJg&deployment=https://a.test").is_some());
        for bad in [
            "ari-test://open?pairingId=pair_eBDSuDrJ2V6vMAmsykyHJg&deployment=https://a.test",
            "ari-test://pair?pairingId=pair_short&deployment=https://a.test",
            "ari-test://pair?pairingId=pair_eBDSuDrJ2V6vMAmsykyHJg",
            "other://pair?pairingId=pair_eBDSuDrJ2V6vMAmsykyHJg&deployment=https://a.test",
        ] {
            assert!(parse_pair_link(PREFIX, bad).is_none(), "{bad}");
        }
        assert!(parse_pair_link("", "ari-test://pair?pairingId=pair_eBDSuDrJ2V6vMAmsykyHJg&deployment=https://a.test").is_none());
    }

    #[test]
    fn pair_links_are_rate_limited_over_every_server_and_must_be_fresh() {
        let mut recent = std::collections::VecDeque::new();
        for n in 0..MAX_LINKS_PER_WINDOW as u64 {
            assert!(admit_link(&mut recent, 1_000 + n));
        }
        assert!(!admit_link(&mut recent, 2_000), "the sixth link within the window");
        assert!(admit_link(&mut recent, 1_000 + LINK_WINDOW_MS), "the window moved on");

        let created = "2026-12-01T00:00:00Z";
        let at = enroll::parse_iso_ms(created).unwrap();
        assert!(link_fresh(Some(created), at + 5_000));
        // A server clock a little behind or ahead of this computer's is tolerated…
        assert!(link_fresh(Some(created), at + MAX_LINK_AGE_MS + MAX_CLOCK_SKEW_MS));
        assert!(link_fresh(Some(created), at - MAX_CLOCK_SKEW_MS));
        // …and no more than that: older, or further in the future, is refused.
        assert!(!link_fresh(Some(created), at + MAX_LINK_AGE_MS + MAX_CLOCK_SKEW_MS + 1));
        assert!(!link_fresh(Some(created), at - MAX_CLOCK_SKEW_MS - 1));
        assert!(!link_fresh(None, at));
        assert!(!link_fresh(Some("soon"), at));
    }

    #[test]
    fn complete_answers_only_the_pairing_this_app_recorded_on_that_server() {
        use crate::runtime::test_ctx::InMemoryRuntimeContext;
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://pairing-complete.example.com";
        ctx.register_deployment(origin);
        store::record(&ctx, &store::Enrolled { origin: origin.into(), account_user_id: "alice".into(), device_id: "dev_c".into(), org_id: "org".into() })
            .unwrap();
        let identity = p256::ecdsa::SigningKey::random(&mut rand_core::OsRng);
        approvals::approve(
            &ctx,
            None,
            &NewApproval {
                origin: origin.into(),
                browser_key_id: "brw_complete".into(),
                account_user_id: "alice".into(),
                device_id: "dev_c".into(),
                pairing_id: "pair_complete".into(),
                identity_public_jwk: crate::crypto::keys::public_to_jwk(&identity.verifying_key().into()),
                scope: RecordScope::CurrentGeneration,
            },
        )
        .unwrap();
        let device = crate::crypto::keys::public_to_jwk(&p256::SecretKey::random(&mut rand_core::OsRng).public_key());
        let ask = |origin: &str, pairing: &str, key: &str| {
            let body = serde_json::to_vec(&serde_json::json!({ "pairingId": pairing, "browserKeyId": key })).unwrap();
            ROUTES.handle(FeatureRouteRequest { path: COMPLETE_ROUTE, origin, session: None, body: &body, device_public_jwk: Some(device.clone()) })
        };
        let ok = ask(origin, "pair_complete", "brw_complete");
        assert_eq!(ok.status, 200);
        assert_eq!(ok.body.unwrap()["deviceId"], "dev_c");
        assert_eq!(ask(origin, "pair_other", "brw_complete").status, 404);
        assert_eq!(ask(origin, "pair_complete", "brw_other").status, 404);
        assert_eq!(ask("https://another.example.com", "pair_complete", "brw_complete").status, 404);
        assert!(ROUTES.knows(COMPLETE_ROUTE) && !ROUTES.knows("pairings"));
    }
}
