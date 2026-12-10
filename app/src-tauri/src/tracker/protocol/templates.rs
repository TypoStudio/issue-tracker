//! The `tracker.templates.*` group (IST-122 L): the v1 app's `templates.get/put/list`, renamed under
//! the feature's label with their v1 fields and answers (plan §5.3). Control commands: a template is
//! the origin's, not a conversation's, so `put` moves no conversation's revision.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{Group, Row};
use crate::capabilities::Support;
use crate::runtime::commands::BackendFuture;
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{check_fields, CommandClass, FeatureCommandSpec, FeatureRequest};
use crate::tracker::templates;

pub const GET: &str = "tracker.templates.get";
pub const PUT: &str = "tracker.templates.put";
pub const LIST: &str = "tracker.templates.list";

pub const TEMPLATES_ROW: &str = "tracker.templates";

const CONTROL: CommandClass = CommandClass { conversation_bound: false, starts_work: false, changes_state: false, needs_elevation: false };

pub const GROUP: Group = Group {
    commands: &[
        FeatureCommandSpec { type_name: GET, class: CONTROL, check: check_fields::<Get> },
        FeatureCommandSpec { type_name: PUT, class: CONTROL, check: check_fields::<Put> },
        FeatureCommandSpec { type_name: LIST, class: CONTROL, check: check_fields::<List> },
    ],
    events: &[],
    rows: &[Row { name: TEMPLATES_ROW, support: Support::Direct, commands: &[GET, PUT, LIST] }],
    run,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Get {
    /// `execute` or `tpl_execute`.
    template_id: String,
    /// "Give me the shipped text", whatever this origin saved — a settings screen's "load the default".
    fallback_to_default: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Put {
    template_id: String,
    /// v1's field, still sent by the web (`'user'`). Templates are per origin whatever it says.
    #[allow(dead_code)]
    scope: String,
    body: String,
    /// v1's field; unused for the same reason.
    #[allow(dead_code)]
    project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {}

fn fields<T: DeserializeOwned>(fields: &Map<String, Value>) -> Result<T, String> {
    serde_json::from_value(Value::Object(fields.clone())).map_err(|e| e.to_string())
}

fn run(ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        let ctx = ctx.as_ref();
        let origin = request.deployment_id.as_str();
        let command = &request.command;
        match command.type_name {
            GET => {
                let f: Get = fields(&command.fields)?;
                let kind = templates::kind_of(&f.template_id);
                let body = if f.fallback_to_default.unwrap_or(false) {
                    templates::default_text(kind)?.to_string()
                } else {
                    templates::read(ctx, origin, kind)?
                };
                Ok(json!({ "templateId": f.template_id, "body": body }))
            }
            PUT => {
                let f: Put = fields(&command.fields)?;
                templates::write(ctx, origin, templates::kind_of(&f.template_id), &f.body)?;
                Ok(json!({ "templateId": f.template_id, "saved": true }))
            }
            LIST => {
                let _: List = fields(&command.fields)?;
                // `hasCustom` lets a settings screen offer "revert to the shipped text" only when
                // there is something to revert.
                let rows: Vec<Value> = templates::list(ctx, origin)?
                    .into_iter()
                    .map(|(kind, has_custom)| json!({ "templateId": format!("tpl_{kind}"), "kind": kind, "hasCustom": has_custom }))
                    .collect();
                Ok(json!({ "templates": rows }))
            }
            other => Err(format!("{other} is not a tracker.templates command")),
        }
    })
}
