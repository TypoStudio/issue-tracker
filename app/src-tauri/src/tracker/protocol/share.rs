//! The `tracker.conversation.share` and `tracker.attachment.*` group (IST-122 R4): v1's
//! `conversation.share`, `attachment.put-remote` and `attachment.shared` under the feature's label, with
//! v1's fields and answers (plan §5.3).
//!
//! Both commands belong to a conversation, so the core has already held them to it: the sender sees the
//! conversation (its account, IST-75), the revision and the generation. The account a conversation is
//! shared and uploaded as is the one it runs as — a conversation of the app's own windows has none and
//! is refused.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use super::{Group, Row};
use crate::capabilities::Support;
use crate::runtime::commands::{coded_rejection, BackendFuture};
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{check_fields, CommandClass, FeatureCommandSpec, FeatureRequest};
use crate::runtime::protocol::reject;

pub const SHARE: &str = "tracker.conversation.share";
pub const PUT_REMOTE: &str = "tracker.attachment.put-remote";
pub const ATTACHMENT_SHARED: &str = "tracker.attachment.shared";

pub const SHARE_ROW: &str = "tracker.share";
pub const REMOTE_ATTACHMENTS_ROW: &str = "tracker.remoteAttachments";

/// Sharing changes what goes to the server, not the conversation's state; turning it off must work
/// whatever the lease says.
const SHARE_CLASS: CommandClass = CommandClass { conversation_bound: true, starts_work: false, changes_state: false, needs_elevation: false };
/// A remote upload is fetched with the account's device credential: new work, gated on the lease.
const PUT_REMOTE_CLASS: CommandClass = CommandClass { conversation_bound: true, starts_work: true, changes_state: false, needs_elevation: false };

pub const GROUP: Group = Group {
    commands: &[
        FeatureCommandSpec { type_name: SHARE, class: SHARE_CLASS, check: check_fields::<Share> },
        FeatureCommandSpec { type_name: PUT_REMOTE, class: PUT_REMOTE_CLASS, check: check_fields::<PutRemoteFields> },
    ],
    events: &[ATTACHMENT_SHARED],
    rows: &[
        Row { name: SHARE_ROW, support: Support::Direct, commands: &[SHARE] },
        Row { name: REMOTE_ATTACHMENTS_ROW, support: Support::Direct, commands: &[PUT_REMOTE] },
    ],
    run,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Share {
    enabled: bool,
}

/// The fields of `put-remote`, as the check reads them (the run reads them as
/// `remote_attachments::PutRemote`).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
struct PutRemoteFields {
    attachment_id: String,
    chunk_count: u32,
    size_bytes: u64,
    sha256_of_ciphertext: String,
}

fn run(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move { run_one(ctx, request).await })
}

#[cfg(feature = "servers")]
async fn run_one(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> Result<Value, String> {
    use crate::tracker::records::store::Owner;
    use crate::tracker::{remote_attachments, share};

    let origin = request.deployment_id.clone();
    let conversation = request.command.conversation_id.as_str().to_string();
    let fields = Value::Object(request.command.fields.clone());
    let Some(account) = share::account_of(ctx.as_ref(), &origin, &conversation) else {
        return Err(coded_rejection(reject::SCOPE, "이 대화는 서버 계정의 대화가 아니라 서버로 공유할 수 없습니다."));
    };
    match request.command.type_name {
        SHARE => {
            let f: Share = serde_json::from_value(fields).map_err(|e| e.to_string())?;
            let result = if f.enabled {
                share::enable(&ctx, &origin, &conversation, &account)?
            } else {
                share::disable(ctx.as_ref(), &share::HttpShareApi, &origin, &conversation, &account).await?
            };
            serde_json::to_value(result).map_err(|e| e.to_string())
        }
        PUT_REMOTE => {
            let f: remote_attachments::PutRemote = serde_json::from_value(fields).map_err(|e| e.to_string())?;
            let presign = remote_attachments::RelayPresign { origin: origin.clone(), account: account.clone() };
            let objects = remote_attachments::HttpObjectStore { origin: origin.clone() };
            let stored = remote_attachments::accept_remote_upload(
                ctx.as_ref(),
                &presign,
                &objects,
                Owner { origin: &origin, account: &account },
                &conversation,
                &f,
            )
            .await
            .map_err(|e| coded_rejection(e.code(), &e.message()))?;
            Ok(stored.to_json())
        }
        other => Err(format!("{other} has no handler in the share group")),
    }
}

#[cfg(not(feature = "servers"))]
async fn run_one(_ctx: Arc<dyn RuntimeContext>, _request: FeatureRequest) -> Result<Value, String> {
    Err(coded_rejection(reject::SCOPE, "이 앱은 대화를 서버로 공유하지 않습니다."))
}
