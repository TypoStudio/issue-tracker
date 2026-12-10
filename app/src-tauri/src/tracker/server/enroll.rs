//! Connecting this computer to the account a server window is signed in as (IST-122 T3) — the v1
//! app's `auth/pairing.rs::{propose_for_window, collect_for_window}` (RLY-4-11), async.
//!
//! The page makes the two calls that carry the person's credential (`POST /api/agent/devices/enroll`
//! and `…/pairings/:id/finalize`); this app makes the two device-signed ones:
//!
//! 1. **propose** — reads the pairing the page started (`GET …/pairings/:id`, no credential: the
//!    128-bit id is the authority), checks it is the one the page described on the window's own server
//!    and not expired, and proposes this computer's key with a signature over the pairing and the
//!    page's key (`POST …/pairings/:id/proposals`). Answers the key id the page finalises with.
//! 2. **collect** — once the page has finalised, polls the result with a signature by the proposed key
//!    (`GET …/pairings/:id/result`, `Relay-Pairing`), and keeps it only if it is the window's own
//!    account and the connection was not ended meanwhile; otherwise the device just issued is revoked
//!    with this computer's own signature and nothing is stored.
//!
//! What is kept: the account's agent token in the base's per-account slot (`login-token/<account>`,
//! what `RuntimeContext::account_token` reads), and the `(server, account)` row (`store`).

use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::crypto::device_identity::DeviceIdentity;
use crate::crypto::keys::{jwk_to_public, PublicJwk};
use crate::runtime::context::RuntimeContext;
use crate::storage::secrets::{SecretScope, NAME_LOGIN_TOKEN};

use super::{checks, signing, store};

/// The scopes the server mints the agent token with: exactly these three, the same list as
/// `relayDeviceService.AGENT_TOKEN_SCOPES` in the api (CLAUDE.md "로그인" — change both together; a
/// test reads the api's list).
pub const AGENT_TOKEN_SCOPES: [&str; 3] = ["issues:read", "issues:write", "comments:write"];

/// What this computer calls itself when the person gave it no name.
const DEFAULT_DEVICE_NAME: &str = env!("BRAND_PRODUCT_NAME");
const POLL_INTERVAL: Duration = Duration::from_millis(1_000);
/// How long after the pairing's own expiry the result is still asked for: a confirmation can land on
/// the deadline, and the server answers 410 once the pairing is gone.
const POLL_GRACE_MS: u64 = 5_000;
const TIMEOUT: Duration = Duration::from_secs(15);

/// Why connecting failed. Logged; the page is told `enroll_failed` (or `enroll_declined`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnrollError {
    BadPairing,
    DeploymentMismatch,
    Expired,
    KeySubstituted,
    NotChosen,
    AlreadyCollected,
    AccountMismatch,
    Ended,
    NoLoopback,
    Server(u16),
    Transport(String),
    Local(String),
}

impl std::fmt::Display for EnrollError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EnrollError::BadPairing => write!(f, "등록 요청을 읽을 수 없습니다"),
            EnrollError::DeploymentMismatch => write!(f, "창의 서버와 등록 요청의 서버가 다릅니다"),
            EnrollError::Expired => write!(f, "등록 요청이 만료되었습니다"),
            EnrollError::KeySubstituted => write!(f, "창이 만든 키와 서버가 등록한 키가 다릅니다"),
            EnrollError::NotChosen => write!(f, "다른 기기가 승인되었습니다"),
            EnrollError::AlreadyCollected => write!(f, "이 등록의 자격 증명은 이미 발급되었고 도착하지 못했습니다"),
            EnrollError::AccountMismatch => write!(f, "등록된 계정이 창에 로그인한 계정과 달라 등록을 취소했습니다"),
            EnrollError::Ended => write!(f, "기다리는 사이에 연결이 해제되어 등록을 취소했습니다"),
            EnrollError::NoLoopback => write!(f, "루프백 서버가 열려 있지 않습니다"),
            EnrollError::Server(status) => write!(f, "서버가 거부했습니다 ({status})"),
            EnrollError::Transport(e) => write!(f, "서버에 연결할 수 없습니다: {e}"),
            EnrollError::Local(e) => write!(f, "{e}"),
        }
    }
}

/// `GET /api/agent/devices/pairings/:id` — public values only.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingView {
    pub pairing_id: String,
    pub browser_key_id: String,
    pub browser_public_key: PublicJwk,
    pub expires_at: String,
    #[serde(default)]
    pub deployment_origin: Option<String>,
    #[serde(default)]
    pub org_id: Option<String>,
    #[serde(default)]
    pub device_name: Option<String>,
    /// The account the pairing belongs to, as the server names it without its address: a display
    /// name and a masked e-mail (`relayDeviceService.getPairing`). What the native window shows, and
    /// what [`collect`] holds the finalised account to.
    #[serde(default)]
    pub user_name: Option<String>,
    #[serde(default)]
    pub user_email: Option<String>,
    /// When the browser started the pairing.
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProposeRequest {
    device_public_key: PublicJwk,
    device_name: String,
    loopback_port: u16,
    protocol_versions: Vec<u32>,
    device_signature: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProposeResponse {
    #[serde(default)]
    device_key_id: Option<String>,
}

/// `GET …/pairings/:id/result`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingResult {
    pub status: String,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub org_id: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub browser_key_id: Option<String>,
    #[serde(default)]
    pub browser_public_key: Option<PublicJwk>,
    #[serde(default)]
    pub agent_token: Option<String>,
    #[serde(default)]
    pub user_name: Option<String>,
    /// The account's address in the clear — the authenticated half of the flow.
    #[serde(default)]
    pub user_email: Option<String>,
}

/// What a window's registration carries from the proposal to the collection.
#[derive(Debug, Clone)]
pub struct Proposal {
    pub origin: String,
    pub view: PairingView,
    /// What the page finalises with. Handed back over IPC, never through the server.
    pub device_key_id: String,
    confirm_code: String,
}

fn id_ok(value: &str, prefix: &str) -> bool {
    value
        .strip_prefix(prefix)
        .and_then(|rest| rest.strip_prefix('_'))
        .is_some_and(|rest| rest.len() == 22 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
}

pub(crate) fn parse_iso_ms(text: &str) -> Option<u64> {
    let parsed = chrono::DateTime::parse_from_rfc3339(text.trim()).ok()?;
    u64::try_from(parsed.timestamp_millis()).ok()
}

fn client() -> Result<reqwest::Client, EnrollError> {
    checks::builder().timeout(TIMEOUT).build().map_err(|e| EnrollError::Transport(e.to_string()))
}

/// Unwraps the tracker's `{ success, data }` envelope.
async fn envelope<T: serde::de::DeserializeOwned>(response: reqwest::Response) -> Result<T, EnrollError> {
    let status = response.status().as_u16();
    if !response.status().is_success() {
        return Err(EnrollError::Server(status));
    }
    let body: serde_json::Value = response.json().await.map_err(|e| EnrollError::Transport(e.to_string()))?;
    serde_json::from_value(body.get("data").cloned().unwrap_or_default()).map_err(|e| EnrollError::Transport(e.to_string()))
}

fn base(origin: &str) -> Result<String, EnrollError> {
    checks::base_url(origin).map_err(|_| EnrollError::DeploymentMismatch)
}

/// The pairing the server describes is the one the page described, on the window's own server, and
/// still open. Pure, for the tests.
pub fn check_view(view: &PairingView, pairing_id: &str, origin: &str, now_ms: u64) -> Result<(), EnrollError> {
    if view.pairing_id != pairing_id {
        return Err(EnrollError::DeploymentMismatch);
    }
    if let Some(declared) = &view.deployment_origin {
        if crate::runtime::origins::canonical_origin(declared).as_deref() != Some(origin) {
            return Err(EnrollError::DeploymentMismatch);
        }
    }
    // An unparseable timestamp is expired: a malformed field must not be the way around the one-time rule.
    let expires = parse_iso_ms(&view.expires_at).ok_or(EnrollError::Expired)?;
    if expires <= now_ms {
        return Err(EnrollError::Expired);
    }
    Ok(())
}

/// Step 1: proposes this computer for the pairing the page enrolled.
pub async fn propose(
    ctx: &dyn RuntimeContext,
    origin: &str,
    pairing_id: &str,
    browser_key_id: &str,
    browser_public_key: &PublicJwk,
    loopback_port: Option<u16>,
) -> Result<Proposal, EnrollError> {
    let port = loopback_port.ok_or(EnrollError::NoLoopback)?;
    let view = fetch_view(ctx, origin, pairing_id).await?;
    // The page's key, not the server's word for it: both moved inside this process.
    let offered = jwk_to_public(browser_public_key).map_err(|_| EnrollError::KeySubstituted)?;
    let listed = jwk_to_public(&view.browser_public_key).map_err(|_| EnrollError::KeySubstituted)?;
    if view.browser_key_id != browser_key_id || offered != listed {
        return Err(EnrollError::KeySubstituted);
    }
    send_proposal(ctx, origin, view, port).await
}

/// Reads the pairing `pairing_id` names on `origin` (`GET …/pairings/:id`, no credential: the 128-bit
/// id is the authority) and checks it is that server's and still open ([`check_view`]).
pub async fn fetch_view(ctx: &dyn RuntimeContext, origin: &str, pairing_id: &str) -> Result<PairingView, EnrollError> {
    if !id_ok(pairing_id, "pair") {
        return Err(EnrollError::BadPairing);
    }
    let base = base(origin)?;
    // No credential and no `X-Org-Id`: the server resolves both from the pairing.
    let response = client()?
        .get(format!("{base}/api/agent/devices/pairings/{pairing_id}"))
        .send()
        .await
        .map_err(|e| EnrollError::Transport(e.to_string()))?;
    let view: PairingView = envelope(response).await?;
    check_view(&view, pairing_id, origin, ctx.now_ms())?;
    Ok(view)
}

/// The confirmation code the person compares for `view`: a function of the browser's key as the
/// server listed it and of this computer's — a substituted browser key shows a different number.
pub fn confirm_code_for(ctx: &dyn RuntimeContext, origin: &str, view: &PairingView) -> Result<String, EnrollError> {
    let listed = jwk_to_public(&view.browser_public_key).map_err(|_| EnrollError::KeySubstituted)?;
    let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| EnrollError::Local(e.to_string()))?;
    signing::sas_code(origin, &view.pairing_id, &listed, &identity.public_key()).map_err(|e| EnrollError::Local(e.to_string()))
}

/// Files this computer's proposal for `view` (`POST …/pairings/:id/proposals`): a signature over the
/// pairing, the code and the browser key as listed. Creates nothing on the server — the finalize the
/// browser's own login makes does.
pub async fn send_proposal(ctx: &dyn RuntimeContext, origin: &str, view: PairingView, port: u16) -> Result<Proposal, EnrollError> {
    let base = base(origin)?;
    let listed = jwk_to_public(&view.browser_public_key).map_err(|_| EnrollError::KeySubstituted)?;
    let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| EnrollError::Local(e.to_string()))?;
    let confirm_code = signing::sas_code(origin, &view.pairing_id, &listed, &identity.public_key())
        .map_err(|e| EnrollError::Local(e.to_string()))?;
    let signature = signing::sign_enrollment(&identity, origin, &view.pairing_id, &confirm_code, &view.browser_key_id, &listed)
        .map_err(|e| EnrollError::Local(e.to_string()))?;
    let request = ProposeRequest {
        device_public_key: identity.public_jwk(),
        device_name: device_name(ctx, &view),
        loopback_port: port,
        protocol_versions: checks::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
        device_signature: STANDARD.encode(signature),
    };
    let response = client()?
        .post(format!("{base}/api/agent/devices/pairings/{}/proposals", view.pairing_id))
        .json(&request)
        .send()
        .await
        .map_err(|e| EnrollError::Transport(e.to_string()))?;
    let proposed: ProposeResponse = envelope(response).await?;
    let device_key_id = proposed
        .device_key_id
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| signing::device_key_id(&identity.public_key()));
    Ok(Proposal { origin: origin.to_string(), view, device_key_id, confirm_code })
}

fn device_name(ctx: &dyn RuntimeContext, view: &PairingView) -> String {
    let own = crate::commands_settings::read_device_name(ctx);
    if !own.trim().is_empty() {
        return own.trim().to_string();
    }
    view.device_name
        .clone()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| DEFAULT_DEVICE_NAME.to_string())
}

/// Polls until the person decides on the page, or until the pairing is gone.
async fn wait_for_result(ctx: &dyn RuntimeContext, identity: &DeviceIdentity, proposal: &Proposal) -> Result<PairingResult, EnrollError> {
    let view = &proposal.view;
    let deadline = parse_iso_ms(&view.expires_at).map(|ms| ms + POLL_GRACE_MS).ok_or(EnrollError::Expired)?;
    let base = base(&proposal.origin)?;
    let path = format!("/api/agent/devices/pairings/{}/result", view.pairing_id);
    loop {
        let header = signing::pairing_header(
            identity,
            &proposal.origin,
            &view.pairing_id,
            &proposal.device_key_id,
            i64::try_from(ctx.now_ms()).unwrap_or(i64::MAX),
            "GET",
            &path,
        )
        .map_err(|e| EnrollError::Local(e.to_string()))?;
        let response = client()?
            .get(format!("{base}{path}"))
            .header(reqwest::header::AUTHORIZATION, header)
            .send()
            .await
            .map_err(|e| EnrollError::Transport(e.to_string()))?;
        let result: PairingResult = envelope(response).await?;
        match result.status.as_str() {
            "approved" => return Ok(result),
            "declined" => return Err(EnrollError::NotChosen),
            "collected" => return Err(EnrollError::AlreadyCollected),
            // `pending`, and anything a later server invents: keep asking until the pairing is gone.
            _ => {}
        }
        if ctx.now_ms() >= deadline {
            return Err(EnrollError::Expired);
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

/// Tells the server the person on this computer compared the code and said yes (`POST
/// …/pairings/:id/confirm`, `Relay-Pairing`), so the browser can finalise without asking for the same
/// comparison twice. Best effort: a server without the route costs the browser one more click.
pub async fn report_confirmed(ctx: &dyn RuntimeContext, proposal: &Proposal) -> Result<(), EnrollError> {
    let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| EnrollError::Local(e.to_string()))?;
    let base = base(&proposal.origin)?;
    let path = format!("/api/agent/devices/pairings/{}/confirm", proposal.view.pairing_id);
    let header = signing::pairing_header(
        &identity,
        &proposal.origin,
        &proposal.view.pairing_id,
        &proposal.device_key_id,
        i64::try_from(ctx.now_ms()).unwrap_or(i64::MAX),
        "POST",
        &path,
    )
    .map_err(|e| EnrollError::Local(e.to_string()))?;
    let response = client()?
        .post(format!("{base}{path}"))
        .header(reqwest::header::AUTHORIZATION, header)
        .json(&serde_json::json!({}))
        .send()
        .await
        .map_err(|e| EnrollError::Transport(e.to_string()))?;
    envelope::<serde_json::Value>(response).await.map(drop)
}

/// If the server names the browser key on the way back, it has to be the one the page made.
fn ensure_same_key(identity: &DeviceIdentity, proposal: &Proposal, approved: &PairingResult) -> Result<(), EnrollError> {
    let view = &proposal.view;
    if approved.browser_key_id.as_ref().is_some_and(|echoed| echoed != &view.browser_key_id) {
        return Err(EnrollError::KeySubstituted);
    }
    if let Some(echoed) = &approved.browser_public_key {
        let public = jwk_to_public(echoed).map_err(|_| EnrollError::KeySubstituted)?;
        let code = signing::sas_code(&proposal.origin, &view.pairing_id, &public, &identity.public_key())
            .map_err(|e| EnrollError::Local(e.to_string()))?;
        if code != proposal.confirm_code {
            return Err(EnrollError::KeySubstituted);
        }
    }
    Ok(())
}

/// The server's `maskEmail` (`api/src/services/privacyMask.js`): the first two characters of the local
/// part survive (one, for a local part of two or fewer), the domain survives; an address with no `@`
/// is masked as a name.
pub fn mask_email(value: &str) -> String {
    let s = value.trim();
    if s.is_empty() {
        return String::new();
    }
    let Some(at) = s.rfind('@').filter(|at| *at > 0) else {
        let chars: Vec<char> = s.chars().collect();
        return match chars.len() {
            1 => "*".to_string(),
            2 => format!("{}*", chars[0]),
            n => format!("{}{}{}", chars[0], "*".repeat(n - 2), chars[n - 1]),
        };
    };
    let (local, domain) = s.split_at(at);
    let chars: Vec<char> = local.chars().collect();
    if chars.len() <= 2 {
        return format!("{}*{domain}", chars[0]);
    }
    format!("{}{}{}{domain}", chars[0], chars[1], "*".repeat(chars.len() - 2))
}

/// Whether the account the server finalised is the one the view named: the same display name and the
/// same masked address. Pure, for the tests.
pub fn shown_account_matches(view: &PairingView, approved: &PairingResult) -> bool {
    let blank = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    let finalised_email = blank(&approved.user_email).map(|email| mask_email(&email));
    blank(&view.user_name) == blank(&approved.user_name) && blank(&view.user_email) == finalised_email
}

/// Step 2: collects what the page's finalize registered, and keeps it — only if it is `expected`'s
/// (the window's account, as the server named it for the window's own login), it is the account the
/// pairing view named ([`shown_account_matches`]) and `still_wanted()` says the connection was not
/// ended meanwhile. Anything else revokes the device just issued.
pub async fn collect(
    ctx: &dyn RuntimeContext,
    proposal: &Proposal,
    expected: Option<&str>,
    still_wanted: impl Fn() -> bool,
) -> Result<store::Enrolled, EnrollError> {
    let identity = DeviceIdentity::load_or_create(ctx.secrets()).map_err(|e| EnrollError::Local(e.to_string()))?;
    let approved = wait_for_result(ctx, &identity, proposal).await?;
    ensure_same_key(&identity, proposal, &approved)?;
    let device_id = approved.device_id.clone().filter(|d| !d.is_empty()).ok_or(EnrollError::Server(500))?;
    let account = approved.user_id.clone().unwrap_or_default();
    let org_id = approved.org_id.clone().or_else(|| proposal.view.org_id.clone()).unwrap_or_default();

    let ended = !still_wanted();
    // The account the person was shown is the account that gets the device, or nobody does.
    let unshown = !shown_account_matches(&proposal.view, &approved);
    if account.is_empty() || expected.is_some_and(|expected| account != expected) || unshown || ended {
        let gone = super::disconnect::revoke_device(ctx, &identity, &proposal.origin, &device_id, &org_id).await;
        if let Err(e) = gone {
            eprintln!("[relay] 받은 기기 등록을 회수하지 못했습니다: {e}");
        }
        return Err(if ended { EnrollError::Ended } else { EnrollError::AccountMismatch });
    }

    // A server that sent no token still registers; the agent just has no server tools until it does.
    if let Some(token) = approved.agent_token.as_deref().filter(|t| !t.trim().is_empty()) {
        ctx.secrets()
            .put(SecretScope::Deployment(&proposal.origin), &format!("{NAME_LOGIN_TOKEN}/{account}"), token)
            .map_err(|e| EnrollError::Local(e.to_string()))?;
    }
    let row = store::Enrolled { origin: proposal.origin.clone(), account_user_id: account, device_id, org_id };
    store::record(ctx, &row).map_err(EnrollError::Local)?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::keys::public_to_jwk;

    const A: &str = "https://enroll-a.example.com";
    const PAIRING: &str = "pair_eBDSuDrJ2V6vMAmsykyHJg";

    fn view(expires: &str, origin: Option<&str>) -> PairingView {
        PairingView {
            pairing_id: PAIRING.into(),
            browser_key_id: "brw_x".into(),
            browser_public_key: public_to_jwk(&p256::SecretKey::random(&mut rand_core::OsRng).public_key()),
            expires_at: expires.into(),
            deployment_origin: origin.map(str::to_string),
            org_id: None,
            device_name: None,
            user_name: Some("Alice Kim".into()),
            user_email: Some("al***@example.com".into()),
            created_at: None,
        }
    }

    #[test]
    fn the_finalised_account_must_be_the_one_the_view_named() {
        assert_eq!(mask_email("alice@example.com"), "al***@example.com");
        assert_eq!(mask_email("al@example.com"), "a*@example.com");
        assert_eq!(mask_email("홍길동"), "홍*동");
        let shown = view("2026-12-01T00:05:00Z", Some(A));
        let result = |name: &str, email: &str| PairingResult {
            status: "approved".into(),
            user_name: Some(name.into()),
            user_email: Some(email.into()),
            ..PairingResult::default()
        };
        assert!(shown_account_matches(&shown, &result("Alice Kim", "alice@example.com")));
        assert!(!shown_account_matches(&shown, &result("Alice Kim", "alex@example.com")));
        assert!(!shown_account_matches(&shown, &result("Mallory", "alice@example.com")));
        assert!(!shown_account_matches(&shown, &PairingResult::default()));
    }

    #[test]
    fn a_pairing_is_taken_only_for_the_windows_server_and_while_it_is_open() {
        let now = parse_iso_ms("2026-12-01T00:00:00Z").unwrap();
        let open = "2026-12-01T00:05:00Z";
        assert_eq!(check_view(&view(open, Some(A)), PAIRING, A, now), Ok(()));
        assert_eq!(check_view(&view(open, Some("https://enroll-a.example.com/")), PAIRING, A, now), Ok(()));
        assert_eq!(check_view(&view(open, None), PAIRING, A, now), Ok(()), "an older server names none");
        assert_eq!(check_view(&view(open, Some("https://other.test")), PAIRING, A, now), Err(EnrollError::DeploymentMismatch));
        assert_eq!(check_view(&view(open, Some(A)), "pair_other_________________", A, now), Err(EnrollError::DeploymentMismatch));
        assert_eq!(check_view(&view("2026-11-30T23:59:59Z", Some(A)), PAIRING, A, now), Err(EnrollError::Expired));
        assert_eq!(check_view(&view("soon", Some(A)), PAIRING, A, now), Err(EnrollError::Expired));
    }

    #[test]
    fn ids_are_the_servers_shape() {
        assert!(id_ok(PAIRING, "pair"));
        assert!(!id_ok("pair_short", "pair"));
        assert!(!id_ok("brw_eBDSuDrJ2V6vMAmsykyHJg", "pair"));
        assert!(!id_ok("pair_eBDSuDrJ2V6vMAmsykyH/g", "pair"));
    }

    /// CLAUDE.md "로그인": the agent token's scopes are exactly three, and the api and the app say the
    /// same three (`relayDeviceService.AGENT_TOKEN_SCOPES`).
    #[test]
    fn the_agent_token_scopes_are_the_apis() {
        let api = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../api/src/services/relayDeviceService.js");
        let Ok(source) = std::fs::read_to_string(&api) else {
            // A checkout without the api (the app alone) has nothing to compare with.
            return;
        };
        let start = source.find("AGENT_TOKEN_SCOPES =").expect("the api's list");
        let line = &source[start..source[start..].find(';').map(|e| start + e).unwrap_or(source.len())];
        let mut theirs: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
        let mut ours = AGENT_TOKEN_SCOPES.to_vec();
        theirs.sort_unstable();
        ours.sort_unstable();
        assert_eq!(theirs, ours, "{line}");
    }
}
