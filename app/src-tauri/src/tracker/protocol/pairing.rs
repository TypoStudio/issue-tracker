//! The `tracker.browser.*` group (IST-122 R2): v1's `browser.register-agreement` under the feature's
//! label, with v1's fields and answer (plan §5.3), the row a page reads to know this app pairs
//! browsers outside its windows (`<scheme>://pair`, `POST /v1/feature/pairings/complete`), and the row
//! of the road a paired browser takes through the server (`tracker.relay`, R3).
//!
//! `register-agreement` hands over the long-term ECDH key a browser wants its record keys wrapped to.
//! Everything load-bearing is a refusal:
//!
//!  - the **subject** is the approved key the transport saw sign the frame
//!    (`FeatureRequest::browser_key_id`), never a field of the payload — otherwise one approved browser
//!    could register a key for another and read its records;
//!  - the **claim** is verified against the identity key this app approved under a compared code
//!    (`approvals::register_agreement_key`). An app window's key is no stored approval and is
//!    refused: its key lives for one document, and record keys are wrapped for keys that last.
//!
//! The answer is an acknowledgement, not a grant: which generations follow is what the person chose
//! when the browser was approved, and the app queues those envelopes for the server here.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{Group, Row};
use crate::capabilities::Support;
use crate::crypto::keys::PublicJwk;
use crate::runtime::commands::BackendFuture;
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{check_fields, CommandClass, FeatureCommandSpec, FeatureRequest};

pub const REGISTER_AGREEMENT: &str = "tracker.browser.register-agreement";

/// Pairing a browser outside the app's windows: the `<scheme>://pair` link, the complete route and
/// the agreement key.
pub const PAIRING_ROW: &str = "tracker.pairing";

/// The server-relayed path (`tracker::relay`): a paired browser drives this computer through its
/// server. Stands for no protocol command — it is a road, and the commands on it are the same ones.
pub const RELAY_ROW: &str = "tracker.relay";

/// A control command that changes no conversation.
const CONTROL: CommandClass = CommandClass { conversation_bound: false, starts_work: false, changes_state: false, needs_elevation: false };

pub const GROUP: Group = Group {
    commands: &[FeatureCommandSpec { type_name: REGISTER_AGREEMENT, class: CONTROL, check: check_fields::<Register> }],
    events: &[],
    rows: &[
        Row { name: PAIRING_ROW, support: Support::Direct, commands: &[REGISTER_AGREEMENT] },
        Row { name: RELAY_ROW, support: Support::Direct, commands: &[] },
    ],
    run,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Register {
    agree_public_jwk: PublicJwk,
    /// base64url of the 64-byte `r ‖ s` the browser's identity key made over the claim payload.
    claim: String,
}

fn run(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let f: Register = serde_json::from_value(Value::Object(request.command.fields.clone())).map_err(|e| e.to_string())?;
        register(ctx.as_ref(), &request, f)
    })
}

#[cfg(feature = "servers")]
fn register(ctx: &dyn RuntimeContext, request: &FeatureRequest, f: Register) -> Result<Value, String> {
    use crate::runtime::commands::coded_rejection;
    use crate::runtime::protocol::reject;
    use crate::tracker::pairing::approvals::{self, AgreementKeyClaim, ApprovalError};

    let claim = AgreementKeyClaim { browser_key_id: request.browser_key_id.clone(), agreement_public_key: f.agree_public_jwk, signature: f.claim };
    approvals::register_agreement_key(ctx, &request.deployment_id, &claim).map_err(|e| match e {
        // Two next steps for the browser, so two answers: re-sign, or pair again.
        ApprovalError::Record(_) => coded_rejection(reject::SCOPE, "합의 키 서명이 이 브라우저의 신원 키와 맞지 않습니다."),
        ApprovalError::UnknownBrowser => coded_rejection(reject::SCOPE, "이 브라우저는 이 컴퓨터에 연결(페어링)되어 있지 않습니다."),
        other => other.to_string(),
    })?;
    approvals::grant(ctx, &request.deployment_id, &request.browser_key_id);
    Ok(json!({ "registered": true }))
}

#[cfg(not(feature = "servers"))]
fn register(_ctx: &dyn RuntimeContext, _request: &FeatureRequest, _f: Register) -> Result<Value, String> {
    Err(crate::runtime::commands::coded_rejection(
        crate::runtime::protocol::reject::SCOPE,
        "이 앱은 창 밖의 브라우저를 연결하지 않습니다.",
    ))
}
