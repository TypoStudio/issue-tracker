//! The `tracker.draft.*` group (IST-122 D): v1's `draft.take` under the feature's label, with v1's
//! field and answer (plan §5.3), and the rows of the two ways a third-party page hands this app some
//! text — the `<scheme>://draft` link (`tracker.drafts`) and the site widget in an external window
//! (`tracker.widget`, Tauri commands only: `tracker::widget`).
//!
//! `take` answers the draft a link left ([`crate::tracker::draft`]) only to the window it was opened
//! in — the request's own app window (`FeatureRequest::window`), on the server whose link made it —
//! and only over this computer's loopback. Anything else is `draft_not_found`, exactly as a draft that
//! is gone: a page must not learn that another window or another server holds one.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{Group, Row};
use crate::capabilities::Support;
use crate::runtime::commands::{coded_rejection, BackendFuture};
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{check_fields, CommandClass, FeatureCommandSpec, FeatureRequest};
use crate::tracker::draft;

pub const TAKE: &str = "tracker.draft.take";

pub const DRAFTS_ROW: &str = "tracker.drafts";
/// The site widget in an external window (`widget_open_agent`, `widget_take_pending`): Tauri
/// commands, so the row stands for no protocol command.
pub const WIDGET_ROW: &str = "tracker.widget";

/// The `command.rejected.code`s of this group, v1's string.
pub mod reject {
    /// No such draft for this window: taken already, older than ten minutes, another server's or
    /// another window's.
    pub const DRAFT_NOT_FOUND: &str = "draft_not_found";
}

/// A read that hands something over once: control, no new work.
const CONTROL: CommandClass = CommandClass { conversation_bound: false, starts_work: false, changes_state: false, needs_elevation: false };

pub const GROUP: Group = Group {
    commands: &[FeatureCommandSpec { type_name: TAKE, class: CONTROL, check: check_fields::<Take> }],
    events: &[],
    rows: &[
        Row { name: DRAFTS_ROW, support: Support::Direct, commands: &[TAKE] },
        Row { name: WIDGET_ROW, support: Support::Direct, commands: &[] },
    ],
    run,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Take {
    draft_id: String,
}

fn run(_ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let f: Take = serde_json::from_value(Value::Object(request.command.fields.clone())).map_err(|e| e.to_string())?;
        let not_found = || coded_rejection(reject::DRAFT_NOT_FOUND, "초안이 없습니다. 이미 가져갔거나 10분이 지났습니다.");
        // A relayed frame is not this computer's window, and an id of the wrong shape is no draft.
        if !request.local || !draft::is_draft_id(&f.draft_id) {
            return Err(not_found());
        }
        let taken = draft::drafts()
            .take_at(&request.deployment_id, request.window.as_deref(), &f.draft_id, draft::now_ms())
            .ok_or_else(not_found)?;
        Ok(json!({
            "issueCode": taken.issue_code,
            "text": taken.text,
            // What the page claimed it was: shown as a claim, decides nothing.
            "sourceOrigin": taken.source_origin,
            "createdAtMs": taken.created_at_ms,
        }))
    })
}
