//! Ending this computer's connection to a tracker server account (IST-122 T3) — the v1 app's
//! `auth/disconnect.rs` (이 서버 연결 해제) and `auth/lifecycle.rs::account_revoked` (the server ended
//! it).
//!
//! The server half is one device-signed request, `DELETE /api/agent/devices/:id` — there is no person's
//! credential here, and the account's `itk_` token is refused on that route by design. The local half
//! is unconditional: the account's token, its row, its lease, and the windows attached as it go, and
//! the server's windows stop connecting on their own until a person asks again from the page.

use std::time::Duration;

use crate::crypto::device_identity::DeviceIdentity;
use crate::runtime::context::RuntimeContext;
use crate::storage::secrets::{SecretScope, NAME_LOGIN_TOKEN};

use super::{checks, signing, store};

const TIMEOUT: Duration = Duration::from_secs(10);

/// The path the revocation is sent to, and so the path its signature covers.
pub fn revoke_path(device_id: &str) -> String {
    format!("/api/agent/devices/{device_id}")
}

/// Asks `origin` to end the registration of `device_id`. `Ok(true)` when it did (410 is a device it
/// had already ended, which is the state wanted); `Ok(false)` when it refused.
pub async fn revoke_device(
    ctx: &dyn RuntimeContext,
    identity: &DeviceIdentity,
    origin: &str,
    device_id: &str,
    org_id: &str,
) -> Result<bool, String> {
    let base = checks::base_url(origin).map_err(str::to_string)?;
    let path = revoke_path(device_id);
    let ts_ms = i64::try_from(ctx.now_ms()).unwrap_or(i64::MAX);
    let authorization =
        signing::device_auth_header(identity, origin, device_id, ts_ms, "DELETE", &path, &[]).map_err(|e| e.to_string())?;
    let response = checks::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?
        .delete(format!("{base}{path}"))
        .header("Authorization", authorization)
        // A lookup hint, not part of the credential: a device id is unique only under its org.
        .header("X-Org-Id", org_id)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    Ok(response.status().is_success() || response.status().as_u16() == 410)
}

/// Forgets `(origin, account)` on this computer — or every account of `origin` when `account` is
/// `None` — and answers the rows that went: the rows, then the agent tokens. Sets the server's opt-out
/// to `why`. When the store refuses any of it, the rows are still gone from this process and kept from
/// the next start (`store::remove`, `store::set_opt_out`), and the refusal comes back with them.
pub fn forget(
    ctx: &dyn RuntimeContext,
    origin: &str,
    account: Option<&str>,
    why: store::OptOut,
) -> Result<Vec<store::Enrolled>, store::Unremoved> {
    let (gone, mut errors) = match store::remove(ctx, origin, account) {
        Ok(rows) => (rows, Vec::new()),
        Err(unremoved) => (unremoved.rows, vec![unremoved.error]),
    };
    for row in &gone {
        let name = format!("{NAME_LOGIN_TOKEN}/{}", row.account_user_id);
        if let Err(e) = ctx.secrets().delete(SecretScope::Deployment(origin), &name) {
            errors.push(format!("account credential not deleted: {e}"));
        }
    }
    if let Err(e) = store::set_opt_out(ctx, origin, Some(why)) {
        errors.push(format!("opt-out held in memory only: {e}"));
    }
    if errors.is_empty() {
        return Ok(gone);
    }
    let error = errors.join("; ");
    eprintln!("[relay] {origin} 의 연결을 이 컴퓨터에서 완전히 지우지 못했습니다: {error}");
    Err(store::Unremoved { rows: gone, error })
}
