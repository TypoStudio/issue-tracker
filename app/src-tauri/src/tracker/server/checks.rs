//! The two questions a tracker server is asked before one of its windows gets this computer's agent
//! (IST-122 T3) — rules O5 and O6 of the v1 app (`desktop/src-tauri/src/shell/agent_window.rs`,
//! `runtime/deployments.rs::verify_manifest`):
//!
//! - **O5, the manifest**: the server has the relay on, declares exactly the origin the window is on,
//!   and speaks a relay version this build does. Cached a minute per origin: every window load asks,
//!   and the answer is a flag.
//! - **O6, the account**: which account the window's own login is, in the server's words
//!   (`GET /api/auth/me`). The token's claims are not read — a page writes its own JWT `sub`, and one
//!   that could name any account could attach to another person's connection. Cached five minutes,
//!   keyed by `origin ‖ sha256(token)` so the token itself is not kept.
//!
//! Asked only when a page connects (status, attach, enroll), never per frame.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::codes;

/// The unauthenticated relay half of the manifest. The older `/api/agent/manifest` is tried only when
/// this one is not there (v1 `RELAY_MANIFEST_PATH`, `MANIFEST_PATH`).
pub const RELAY_MANIFEST_PATH: &str = "/api/agent/relay/manifest";
pub const MANIFEST_PATH: &str = "/api/agent/manifest";

/// The relay versions this build speaks: the base protocol's.
pub const SUPPORTED_PROTOCOL_VERSIONS: [u32; 1] = [crate::crypto::PROTOCOL_VERSION as u32];

const MANIFEST_TTL: Duration = Duration::from_secs(60);
const ACCOUNT_TTL: Duration = Duration::from_secs(5 * 60);
/// A page chooses the tokens it saves, so the number remembered cannot be left to it.
const ACCOUNT_CACHE_MAX: usize = 128;
const TIMEOUT: Duration = Duration::from_secs(10);

/// `origin` as a base URL this app may talk to: https, or http to this machine only — a token
/// returned over plaintext to a machine on the network would be a leak (v1 `HttpPairingApi::base`).
pub fn base_url(origin: &str) -> Result<String, &'static str> {
    let trimmed = origin.trim().trim_end_matches('/');
    let url = url::Url::parse(trimmed).map_err(|_| codes::INSECURE_ORIGIN)?;
    match url.scheme() {
        "https" => Ok(trimmed.to_string()),
        "http" if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]" | "::1")) => Ok(trimmed.to_string()),
        _ => Err(codes::INSECURE_ORIGIN),
    }
}

/// What every request to a tracker server is built from: the app's agent, and **no redirects**. The
/// server's answer is its own, and a 3xx is a failure like any other non-2xx — followed, it would carry
/// a device signature, a pairing proof or an account's login to an address nothing checked (O5).
pub fn builder() -> reqwest::ClientBuilder {
    crate::http::builder().redirect(reqwest::redirect::Policy::none())
}

fn client() -> Result<reqwest::Client, &'static str> {
    builder().timeout(TIMEOUT).build().map_err(|_| codes::UNAVAILABLE)
}

// ---------- O5 ----------

#[derive(Debug, Deserialize)]
struct Manifest {
    #[serde(default)]
    relay: Option<RelayBlock>,
    #[serde(default)]
    data: Option<ManifestData>,
}

#[derive(Debug, Deserialize)]
struct ManifestData {
    #[serde(default)]
    relay: Option<RelayBlock>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayBlock {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    protocol_versions: Vec<u32>,
    #[serde(default)]
    deployment_origin: Option<String>,
}

/// What a manifest says about `origin`, as a refusal code or nothing. Pure, for the tests.
pub fn judge_manifest(origin: &str, body: &str) -> Result<(), &'static str> {
    let manifest: Manifest = serde_json::from_str(body).map_err(|_| codes::UNREACHABLE)?;
    let relay = manifest.relay.or_else(|| manifest.data.and_then(|d| d.relay)).ok_or(codes::UNREACHABLE)?;
    if !relay.enabled {
        return Err(codes::RELAY_DISABLED);
    }
    let declared = relay
        .deployment_origin
        .as_deref()
        .and_then(crate::runtime::origins::canonical_origin)
        .ok_or(codes::ORIGIN_MISMATCH)?;
    if declared != origin {
        return Err(codes::ORIGIN_MISMATCH);
    }
    if !relay.protocol_versions.iter().any(|v| SUPPORTED_PROTOCOL_VERSIONS.contains(v)) {
        return Err(codes::PROTOCOL_MISMATCH);
    }
    Ok(())
}

fn manifest_cache() -> &'static Mutex<HashMap<String, (Instant, Result<(), &'static str>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Result<(), &'static str>)>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

async fn fetch_manifest(origin: &str) -> Result<String, String> {
    let base = base_url(origin).map_err(str::to_string)?;
    let client = client().map_err(str::to_string)?;
    for path in [RELAY_MANIFEST_PATH, MANIFEST_PATH] {
        let response = client
            .get(format!("{base}{path}"))
            .header("accept", "application/json")
            .send()
            .await
            .map_err(|e| e.to_string())?;
        // Only a missing route falls back: any other answer is the server's real one.
        if response.status() == reqwest::StatusCode::NOT_FOUND && path == RELAY_MANIFEST_PATH {
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        return response.text().await.map_err(|e| e.to_string());
    }
    Err("HTTP 404".to_string())
}

/// O5 for `origin`, cached a minute.
pub async fn manifest_ok(origin: &str) -> Result<(), &'static str> {
    if let Some((at, answer)) = manifest_cache().lock().ok().and_then(|c| c.get(origin).copied()) {
        if at.elapsed() < MANIFEST_TTL {
            return answer;
        }
    }
    let answer = match fetch_manifest(origin).await {
        Ok(body) => judge_manifest(origin, &body),
        Err(e) => {
            eprintln!("[relay] 앱 창: {origin} 의 manifest 를 읽지 못했습니다: {e}");
            Err(codes::UNREACHABLE)
        }
    };
    if let Ok(mut cache) = manifest_cache().lock() {
        cache.insert(origin.to_string(), (Instant::now(), answer));
    }
    answer
}

/// Forgets `origin`'s manifest answer, so the next window asks again.
pub fn forget_manifest(origin: &str) {
    if let Ok(mut cache) = manifest_cache().lock() {
        cache.remove(origin);
    }
}

// ---------- O6 ----------

#[derive(Deserialize)]
struct MeEnvelope {
    data: Option<MeData>,
}

#[derive(Deserialize)]
struct MeData {
    user: Option<MeUser>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeUser {
    user_id: Option<String>,
    name: Option<String>,
    email: Option<String>,
}

/// Who a token is, in the server's words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub user_id: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

impl Account {
    /// The name and address for the native question, else the id. Both come from the server and the
    /// confirmation window lays its text out by tabs and newlines, so neither gets through, and a
    /// long value cannot push the rest of the question out of view.
    pub fn shown_as(&self) -> String {
        let clean = |value: &str| -> String {
            value.chars().filter(|c| !c.is_control()).take(120).collect::<String>().trim().to_string()
        };
        let named = [self.name.as_deref(), self.email.as_deref()]
            .into_iter()
            .flatten()
            .map(clean)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        if named.is_empty() {
            clean(&self.user_id)
        } else {
            named
        }
    }
}

/// The accounts the server named for tokens, for a while.
#[derive(Default)]
pub struct AccountCache {
    entries: HashMap<String, (Instant, Account)>,
}

impl AccountCache {
    pub fn get(&self, key: &str, now: Instant) -> Option<Account> {
        let (at, account) = self.entries.get(key)?;
        (now.duration_since(*at) < ACCOUNT_TTL).then(|| account.clone())
    }

    pub fn put(&mut self, key: String, account: Account, now: Instant) {
        self.entries.retain(|_, (at, _)| now.duration_since(*at) < ACCOUNT_TTL);
        if self.entries.len() >= ACCOUNT_CACHE_MAX && !self.entries.contains_key(&key) {
            if let Some(oldest) = self.entries.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(key, (now, account));
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

fn account_cache() -> &'static Mutex<AccountCache> {
    static CACHE: OnceLock<Mutex<AccountCache>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// O6: which account `token` is on `origin`. The one call the app makes with a person's credential,
/// a read, sent only to the origin the token was saved under.
pub async fn account_of(origin: &str, token: &str) -> Result<Account, &'static str> {
    let key = format!("{origin}\u{0}{}", URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes())));
    if let Some(account) = account_cache().lock().ok().and_then(|c| c.get(&key, Instant::now())) {
        return Ok(account);
    }
    let base = base_url(origin)?;
    let response = client()?
        .get(format!("{base}/api/auth/me"))
        .bearer_auth(token)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| codes::UNREACHABLE)?;
    if !response.status().is_success() {
        return Err(codes::NOT_SIGNED_IN);
    }
    let me: MeEnvelope = response.json().await.map_err(|_| codes::NOT_SIGNED_IN)?;
    let user = me.data.and_then(|d| d.user).ok_or(codes::NOT_SIGNED_IN)?;
    let account = Account {
        user_id: user.user_id.filter(|id| !id.trim().is_empty()).ok_or(codes::NOT_SIGNED_IN)?,
        name: user.name,
        email: user.email,
    };
    if let Ok(mut cache) = account_cache().lock() {
        cache.put(key, account.clone(), Instant::now());
    }
    Ok(account)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "https://issue.example.com";

    #[test]
    fn the_manifest_must_have_the_relay_on_name_this_origin_and_speak_this_version() {
        let body = |enabled: bool, origin: &str, versions: &str| {
            format!(r#"{{"success":true,"data":{{"relay":{{"enabled":{enabled},"deploymentOrigin":"{origin}","protocolVersions":{versions}}}}}}}"#)
        };
        assert_eq!(judge_manifest(A, &body(true, A, "[1,2]")), Ok(()));
        assert_eq!(judge_manifest(A, &body(true, "https://issue.example.com/", "[2]")), Ok(()));
        // At the top level too, as an older server sent it.
        assert_eq!(judge_manifest(A, &format!(r#"{{"relay":{{"enabled":true,"deploymentOrigin":"{A}","protocolVersions":[2]}}}}"#)), Ok(()));
        assert_eq!(judge_manifest(A, &body(false, A, "[2]")), Err(codes::RELAY_DISABLED));
        assert_eq!(judge_manifest(A, &body(true, "https://other.example.com", "[2]")), Err(codes::ORIGIN_MISMATCH));
        assert_eq!(judge_manifest(A, &body(true, "not a url", "[2]")), Err(codes::ORIGIN_MISMATCH));
        // A server that still speaks only v1 cannot hold a v2 app's frames.
        assert_eq!(judge_manifest(A, &body(true, A, "[1]")), Err(codes::PROTOCOL_MISMATCH));
        assert_eq!(judge_manifest(A, "<html>"), Err(codes::UNREACHABLE));
        assert_eq!(judge_manifest(A, r#"{"data":{}}"#), Err(codes::UNREACHABLE));
    }

    #[test]
    fn only_https_and_this_machine_are_talked_to() {
        assert!(base_url("https://issue.example.com/").is_ok());
        assert!(base_url("http://localhost:5173").is_ok());
        assert!(base_url("http://127.0.0.1:4000").is_ok());
        assert_eq!(base_url("http://10.0.0.5:4000"), Err(codes::INSECURE_ORIGIN));
        assert_eq!(base_url("ftp://x"), Err(codes::INSECURE_ORIGIN));
    }

    #[test]
    fn the_account_line_cannot_add_rows_to_the_question() {
        let forged = Account {
            user_id: "alice".into(),
            name: Some("Alice\n서버\thttps://evil.test".into()),
            email: Some("a@x.test".into()),
        };
        assert!(!forged.shown_as().chars().any(char::is_control));
        let bare = Account { user_id: "u@x.test".into(), name: Some("  ".into()), email: None };
        assert_eq!(bare.shown_as(), "u@x.test");
    }

    #[test]
    fn the_account_cache_forgets_on_time_and_stays_bounded() {
        let mut cache = AccountCache::default();
        let start = Instant::now();
        let alice = Account { user_id: "alice".into(), name: None, email: None };
        cache.put("k".into(), alice.clone(), start);
        assert_eq!(cache.get("k", start + ACCOUNT_TTL / 2), Some(alice.clone()));
        assert_eq!(cache.get("k", start + ACCOUNT_TTL), None, "asked about again");

        let mut cache = AccountCache::default();
        for i in 0..ACCOUNT_CACHE_MAX + 10 {
            cache.put(format!("k{i}"), alice.clone(), start + Duration::from_millis(i as u64));
        }
        assert_eq!(cache.len(), ACCOUNT_CACHE_MAX);
        assert!(cache.get(&format!("k{}", ACCOUNT_CACHE_MAX + 9), start).is_some(), "newest stays");
        assert!(cache.get("k0", start).is_none(), "oldest goes");
    }
}
