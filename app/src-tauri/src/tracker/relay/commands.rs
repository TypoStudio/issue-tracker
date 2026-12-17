//! What a server window may ask about its account's browsers and 원격 접근 (IST-122 R3) — the v1 app's
//! settings rows for one server (원격 접근 on/off, the approved browsers and 회수), moved to the server's
//! own page in the app's window, as T3 moved 연결 해제 there.
//!
//! Each answers only to a server window's committed document, for its own origin, and for the account
//! the window acts as (`server::window_account`). Turning 원격 접근 **on** is decided by the person at
//! this computer in a native window (design §8: not satisfied remotely); turning it off, and taking a
//! browser's approval back, only ever remove access and are not asked about.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::runtime::{NativeConfirm, NativeConfirmKind, NativeDecision, SharedRuntime};
use crate::shell::menu::UiLang;
use crate::shell::window_login::CommittedDocument;
use crate::tracker::pairing::approvals::{self, BrowserApproval};
use crate::tracker::server::{store, window_account};
use crate::transport::LocalTransportHandle;

use super::remote_access;

/// The account's state as the page shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteState {
    /// Whether this computer holds a connection for the window's account.
    pub connected: bool,
    pub remote_access: bool,
    /// The browsers `<scheme>://pair` approved as the account, revoked ones included.
    pub browsers: Vec<BrowserApproval>,
}

fn runtime(app: &AppHandle) -> Result<SharedRuntime, String> {
    app.try_state::<SharedRuntime>().map(|s| s.inner().clone()).ok_or_else(|| "unavailable".to_string())
}

fn state_of(ctx: &SharedRuntime, origin: &str, account: &str) -> Result<RemoteState, String> {
    Ok(RemoteState {
        connected: store::connection_of(origin, account).is_some(),
        remote_access: remote_access::enabled(ctx.as_ref(), origin, account),
        browsers: approvals::list(ctx.as_ref(), origin, Some(account)).map_err(|e| e.to_string())?,
    })
}

/// The window account's 원격 접근 and browsers.
#[tauri::command]
pub async fn agent_window_remote_state(
    app: AppHandle,
    window: tauri::WebviewWindow,
    document: CommittedDocument,
) -> Result<RemoteState, String> {
    let (origin, account) = window_account(&app, &window, document).await?;
    state_of(&runtime(&app)?, &origin, &account)
}

/// Turns 원격 접근 on (after the person says yes here) or off for the window's account.
#[tauri::command]
pub async fn agent_window_remote_access(
    app: AppHandle,
    window: tauri::WebviewWindow,
    document: CommittedDocument,
    enabled: bool,
) -> Result<RemoteState, String> {
    let (origin, account) = window_account(&app, &window, document).await?;
    let ctx = runtime(&app)?;
    if enabled {
        if store::connection_of(&origin, &account).is_none() {
            return Err(crate::tracker::server::codes::NOT_ATTACHED.to_string());
        }
        if !remote_access::enabled(ctx.as_ref(), &origin, &account) {
            let question = remote_access_question(&origin, &account);
            let asked = {
                let ctx = ctx.clone();
                tauri::async_runtime::spawn_blocking(move || ctx.ui().confirm(question)).await
            };
            if !matches!(asked, Ok(NativeDecision::Approved)) {
                return Err(crate::tracker::server::codes::ENROLL_DECLINED.to_string());
            }
            remote_access::set(ctx.as_ref(), &origin, &account, true)?;
            super::resume(ctx.as_ref(), &origin, &account);
            eprintln!("[relay] {origin} 의 원격 접근을 켰습니다");
        }
    } else {
        remote_access::set(ctx.as_ref(), &origin, &account, false)?;
        super::halt(&origin, Some(&account));
        eprintln!("[relay] {origin} 의 원격 접근을 껐습니다");
    }
    state_of(&ctx, &origin, &account)
}

/// Takes one browser's approval back: refused at once, its sessions closed, the account's keyed
/// conversations moved to a new generation for the browsers that remain, and the server told.
#[tauri::command]
pub async fn agent_window_revoke_browser(
    app: AppHandle,
    window: tauri::WebviewWindow,
    document: CommittedDocument,
    browser_key_id: String,
) -> Result<RemoteState, String> {
    let (origin, account) = window_account(&app, &window, document).await?;
    let ctx = runtime(&app)?;
    // Only the window's own account's browsers.
    let mine = approvals::list(ctx.as_ref(), &origin, Some(&account))
        .map_err(|e| e.to_string())?
        .iter()
        .any(|b| b.browser_key_id == browser_key_id);
    if !mine {
        return Err(approvals::ApprovalError::UnknownBrowser.to_string());
    }
    approvals::revoke(ctx.as_ref(), approvals::sink(), &origin, &browser_key_id).map_err(|e| e.to_string())?;
    if let Some(handle) = app.try_state::<LocalTransportHandle>() {
        handle.transport().sessions.revoke_browser(&origin, &browser_key_id);
    }
    eprintln!("[relay] {origin} 의 브라우저 승인을 회수했습니다");
    // The server's copy of the approval too, or a re-pairing of this computer carries it over.
    if let Err(e) = super::report_browser_revoked(&origin, &account, &browser_key_id).await {
        eprintln!("[relay] {origin} 에 브라우저 회수를 알리지 못했습니다: {e}");
    }
    state_of(&ctx, &origin, &account)
}

fn remote_access_question(origin: &str, account: &str) -> NativeConfirm {
    let (summary, detail) = match crate::shell::menu::ui_lang() {
        UiLang::Ko => (
            "다른 컴퓨터에서 서버를 거쳐 이 컴퓨터를 쓰도록 허용할까요?".to_string(),
            format!(
                "서버\t{origin}\n계정\t{account}\n\
                 켜면 이 계정으로 이 컴퓨터에 연결(페어링)한 브라우저가 서버를 거쳐 이 컴퓨터의 에이전트에 명령을 보낼 수 있습니다. \
                 명령과 공유한 대화는 종단 간 암호화되어 서버는 내용을 읽을 수 없습니다."
            ),
        ),
        UiLang::En => (
            "Allow browsers to use this computer through the server?".to_string(),
            format!(
                "Server\t{origin}\nAccount\t{account}\n\
                 When on, browsers paired with this computer as this account can send commands to its agent through the server. \
                 Commands and shared conversations are end-to-end encrypted; the server cannot read them."
            ),
        ),
        UiLang::Ja => (
            "ほかのコンピューターからサーバー経由でこのコンピューターを使えるようにしますか？".to_string(),
            format!(
                "サーバー\t{origin}\nアカウント\t{account}\n\
                 オンにすると、このアカウントでこのコンピューターに接続（ペアリング）したブラウザーが、サーバー経由でこのコンピューターのエージェントにコマンドを送信できます。\
                 コマンドと共有した会話はエンドツーエンドで暗号化され、サーバーは内容を読めません。"
            ),
        ),
    };
    NativeConfirm { kind: NativeConfirmKind::ServerConnection, deployment_id: origin.to_string(), summary, detail }
}
