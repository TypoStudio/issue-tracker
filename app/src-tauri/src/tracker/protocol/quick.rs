//! The `tracker.quick.*` group (IST-122 J): the v1 app's `quick.approve` and `quick.start-issue-work`
//! and the four `quick.*` events, renamed under the feature's label (plan §5.3).
//!
//! The quick chat itself is a base conversation the tracker claims by its `context.kind` (S1b): its
//! start, prompts, interrupts and stops are base commands that reach [`run_conversation`]. Only the
//! decisions are this group's commands — bound to the quick conversation, so the core holds them to
//! the page's visibility of it (IST-75) and to its lease. Both act beyond the conversation — an
//! apply with this app's credential, a job on this computer — so both need the conversation's
//! approval (S-01, `needs_elevation`): the question a page gets before it may approve a write tool.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{Group, Row};
use crate::capabilities::Support;
use crate::runtime::commands::BackendFuture;
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{
    check_fields, CommandClass, ConversationCall, FeatureCommandSpec, FeatureConversationRequest, FeatureRequest,
};
use crate::runtime::permissions::Elevation;
use crate::runtime::protocol::Decision;
use crate::tracker::quick::{self, PromptInput};

pub const APPROVE: &str = "tracker.quick.approve";
pub const START_ISSUE_WORK: &str = "tracker.quick.start-issue-work";

pub const QUICK_ROW: &str = "tracker.quickChat";

const DECISION: CommandClass = CommandClass { conversation_bound: true, starts_work: true, changes_state: false, needs_elevation: true };

pub const GROUP: Group = Group {
    commands: &[
        FeatureCommandSpec { type_name: APPROVE, class: DECISION, check: check_fields::<Approve> },
        FeatureCommandSpec { type_name: START_ISSUE_WORK, class: DECISION, check: check_fields::<StartIssueWork> },
    ],
    events: &[quick::EVENT_PROPOSAL, quick::EVENT_NAVIGATE, quick::EVENT_TOOL_RESULT, quick::EVENT_DECIDED],
    rows: &[Row { name: QUICK_ROW, support: Support::Direct, commands: &[APPROVE, START_ISSUE_WORK] }],
    run,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Approve {
    proposal_id: String,
    decision: Decision,
    /// The tab that pressed the button, echoed on `tracker.quick.decided` (RLY-5-2).
    browser_tab_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StartIssueWork {
    proposal_id: String,
    browser_tab_id: Option<String>,
}

fn fields<T: DeserializeOwned>(fields: &Map<String, Value>) -> Result<T, String> {
    serde_json::from_value(Value::Object(fields.clone())).map_err(|e| e.to_string())
}

fn unavailable() -> String {
    "이 빌드에는 빠른대화를 실행할 수단이 없습니다.".to_string()
}

fn run(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let work = crate::tracker::jobs::of(&ctx).ok_or_else(unavailable)?;
        let origin = request.deployment_id.as_str();
        let command = &request.command;
        let conversation = command.conversation_id.as_str();
        if !is_quick(ctx.as_ref(), origin, conversation) {
            return Err(crate::runtime::commands::coded_rejection(
                quick::CODE_NOT_QUICK,
                "빠른대화가 아닌 대화에는 보낼 수 없습니다.",
            ));
        }
        match command.type_name {
            APPROVE => {
                let f: Approve = fields(&command.fields)?;
                work.quick.approve(origin, conversation, &f.proposal_id, f.decision, f.browser_tab_id.as_deref()).await
            }
            START_ISSUE_WORK => {
                let f: StartIssueWork = fields(&command.fields)?;
                work.quick
                    .start_issue_work(
                        origin,
                        conversation,
                        &f.proposal_id,
                        command.command_id.as_str(),
                        f.browser_tab_id.as_deref(),
                        request.elevation >= Elevation::Bypass,
                        Some(request.native.clone()),
                    )
                    .await
            }
            other => Err(format!("{other} is not a tracker.quick command")),
        }
    })
}

/// Whether the conversation was started as a quick chat.
pub fn is_quick(ctx: &dyn RuntimeContext, origin: &str, conversation_id: &str) -> bool {
    crate::runtime::conversations::load_start(ctx, origin, conversation_id)
        .ok()
        .and_then(|start| start.context)
        .is_some_and(|context| context.kind == quick::QUICK_KIND)
}

/// A quick conversation's base command (S1b): its turns are the coordinator's.
pub fn run_conversation(ctx: Arc<dyn RuntimeContext>, request: FeatureConversationRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let work = crate::tracker::jobs::of(&ctx).ok_or_else(unavailable)?;
        let origin = request.deployment_id.as_str();
        let conversation = request.conversation_id.as_str();
        match request.call {
            // Nothing to launch: the model is reached when the first prompt arrives.
            ConversationCall::Start | ConversationCall::Resume => Ok(json!({ "state": "idle" })),
            ConversationCall::Prompt { text } => work.quick.prompt(
                origin,
                conversation,
                PromptInput {
                    command_id: request.command_id.clone(),
                    text,
                    browser_tab_id: None,
                    // v2's prompt names no tab: a `navigate_to` goes to the page that sent this one.
                    target_command_id: Some(request.command_id.clone()),
                    attachments: request.attachments.clone(),
                    unrestricted_allowed: request.elevation >= Elevation::Bypass,
                },
            ),
            ConversationCall::Interrupt => work.quick.interrupt(origin, conversation).await,
            ConversationCall::Stop => {
                work.quick.interrupt(origin, conversation).await?;
                Ok(json!({ "stopped": true }))
            }
        }
    })
}
