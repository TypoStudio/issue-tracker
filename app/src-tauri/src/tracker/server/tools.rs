//! The tools a tracker server's conversations get: that server's own MCP endpoint (`{origin}/api/mcp`),
//! as the account the conversation was started by (IST-122 T3, IST-75) — the v1 app's
//! `runtime/mcp.rs`.
//!
//! One server may have several accounts connected to this computer (two tabs, two people). Each
//! conversation is recorded with the account its page acts as (`conversations::StartMeta::principal`,
//! from the window's approval), and every list and call here reads it and uses that account's agent
//! token — never another's. A conversation with no recorded account, or whose account is no longer
//! connected, gets no tools.
//!
//! The host is one per origin and kept, because the base's tool gate checks that the host it listed
//! with is the one it calls (`toolhost::gate`); the per-account MCP clients inside it are made on use.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use futures::future::BoxFuture;
use serde_json::Value;

use crate::runtime::context::RuntimeContext;
use crate::runtime::toolhost::mcp_http::{self, TokenSource};
use crate::runtime::toolhost::{GateToken, ToolCaller, ToolError, ToolHost, ToolName, ToolOutcome, ToolSpec};

use super::store;

/// The token of one account on one server, read from the base's per-account slot at every request —
/// so a disconnected account's next call has none.
struct AccountToken {
    ctx: Arc<dyn RuntimeContext>,
    origin: String,
    account: String,
}

impl TokenSource for AccountToken {
    fn token(&self) -> BoxFuture<'_, Result<String, ToolError>> {
        Box::pin(async move {
            if !store::holds(&self.origin, &self.account) {
                return Err(ToolError::Unavailable);
            }
            self.ctx.account_token(&self.origin, &self.account).ok_or(ToolError::Unavailable)
        })
    }
}

/// A trigger job's token, read at every request — gone once the job is over.
struct JobToken {
    origin: String,
    conversation_id: String,
}

impl TokenSource for JobToken {
    fn token(&self) -> BoxFuture<'_, Result<String, ToolError>> {
        Box::pin(async move {
            crate::tracker::jobs::credentials::of(&self.origin, &self.conversation_id)
                .map(|(_, token)| token)
                .ok_or(ToolError::Unavailable)
        })
    }
}

/// One server's tools, routed by the calling conversation's account.
pub struct AccountRoutedHost {
    ctx: Arc<dyn RuntimeContext>,
    origin: String,
    clients: Mutex<HashMap<String, Arc<dyn ToolHost>>>,
}

impl AccountRoutedHost {
    pub fn new(ctx: Arc<dyn RuntimeContext>, origin: &str) -> AccountRoutedHost {
        AccountRoutedHost { ctx, origin: origin.to_string(), clients: Mutex::new(HashMap::new()) }
    }

    /// The account `caller`'s conversation acts as, while it is connected.
    pub fn account_of(&self, caller: &ToolCaller<'_>) -> Option<String> {
        if caller.origin != self.origin {
            return None;
        }
        // The account the gate read from the conversation's start record (security review L6).
        caller.principal.filter(|account| store::holds(&self.origin, account)).map(str::to_string)
    }

    fn client(&self, caller: &ToolCaller<'_>) -> Result<Arc<dyn ToolHost>, ToolError> {
        // A trigger job's conversation writes with the job's own token while the job runs (J,
        // `jobs::credentials`): the server tells the agent's write from its owner's by it.
        if let Some((job_id, _)) = crate::tracker::jobs::credentials::of(&self.origin, caller.conversation_id.as_str()) {
            let key = format!("job:{job_id}");
            let mut clients = self.clients.lock().map_err(|_| ToolError::Unavailable)?;
            if let Some(client) = clients.get(&key) {
                return Ok(Arc::clone(client));
            }
            let tokens = JobToken { origin: self.origin.clone(), conversation_id: caller.conversation_id.as_str().to_string() };
            let client = mcp_http::host(&self.origin, Arc::new(tokens))?;
            clients.insert(key, Arc::clone(&client));
            return Ok(client);
        }
        let account = self.account_of(caller).ok_or(ToolError::Unavailable)?;
        let mut clients = self.clients.lock().map_err(|_| ToolError::Unavailable)?;
        if let Some(client) = clients.get(&account) {
            return Ok(Arc::clone(client));
        }
        let tokens = AccountToken { ctx: Arc::clone(&self.ctx), origin: self.origin.clone(), account: account.clone() };
        let client = mcp_http::host(&self.origin, Arc::new(tokens))?;
        clients.insert(account, Arc::clone(&client));
        Ok(client)
    }
}

impl ToolHost for AccountRoutedHost {
    fn list<'a>(&'a self, caller: &'a ToolCaller<'a>) -> BoxFuture<'a, Result<Vec<ToolSpec>, ToolError>> {
        Box::pin(async move { self.client(caller)?.list(caller).await })
    }

    /// The server's word, from its own listing: see [`low_risk`].
    fn low_risk(&self, caller: &ToolCaller<'_>, spec: &ToolSpec, args: &Value) -> bool {
        caller.origin == self.origin && low_risk(spec, args)
    }

    fn call<'a>(
        &'a self,
        gate: &'a GateToken,
        caller: &'a ToolCaller<'a>,
        name: &'a ToolName,
        args: Value,
    ) -> BoxFuture<'a, Result<ToolOutcome, ToolError>> {
        Box::pin(async move { self.client(caller)?.call(gate, caller, name, args).await })
    }
}

/// Whether the tracker server listed this call as low-risk — the one source of the answer
/// (`api/src/services/toolScopeService.js`, `intentRisk`; `api/src/mcp/tools.js` puts it in each
/// tool's `_meta.risk`). The arguments only pick which of the server's levels applies; nothing in
/// them can make a call low:
///
/// - `{ level, highIf? }` — the tool's own level;
/// - `{ level, intents: { <intent>: { level, highIf? } } }` — `apply_intent`'s: the call takes the
///   level of the intent its `intent` argument names, and an intent missing from the map is high;
/// - `highIf: { <param>: [values…] }` — the call is high when the parameter (`params.<param>` for an
///   intent, else the argument) equals one of the values.
///
/// Anything else — no `_meta`, a level other than `"low"`, a `highIf` that is not that shape — is
/// high, and the write asks.
pub(crate) fn low_risk(spec: &ToolSpec, args: &Value) -> bool {
    let Some(risk) = spec.meta.get("risk").filter(|r| r.is_object()) else {
        return false;
    };
    match risk.get("intents") {
        None => low_entry(risk, args),
        Some(intents) => {
            let Some(intent) = args.get("intent").and_then(Value::as_str) else {
                return false;
            };
            let Some(entry) = intents.as_object().and_then(|intents| intents.get(intent)) else {
                return false;
            };
            let params = args.get("params").cloned().unwrap_or_else(|| Value::Object(Default::default()));
            low_entry(entry, &params)
        }
    }
}

/// One `{ level, highIf? }`, for these arguments.
fn low_entry(entry: &Value, args: &Value) -> bool {
    if entry.get("level").and_then(Value::as_str) != Some("low") {
        return false;
    }
    match entry.get("highIf") {
        None => true,
        Some(Value::Object(high)) => high.iter().all(|(param, values)| {
            values.as_array().is_some_and(|values| args.get(param).is_none_or(|given| !values.contains(given)))
        }),
        Some(_) => false,
    }
}

fn hosts() -> &'static Mutex<HashMap<String, Arc<dyn ToolHost>>> {
    static HOSTS: OnceLock<Mutex<HashMap<String, Arc<dyn ToolHost>>>> = OnceLock::new();
    HOSTS.get_or_init(Default::default)
}

/// `origin`'s host while any account of it is connected, else none.
pub fn host_for(ctx: Arc<dyn RuntimeContext>, origin: &str) -> Option<Arc<dyn ToolHost>> {
    let mut hosts = hosts().lock().ok()?;
    if !store::any_of(origin) {
        hosts.remove(origin);
        return None;
    }
    let host = hosts
        .entry(origin.to_string())
        .or_insert_with(|| Arc::new(AccountRoutedHost::new(ctx, origin)) as Arc<dyn ToolHost>);
    Some(Arc::clone(host))
}

/// Drops `origin`'s host — a disconnected account's MCP session goes with it.
pub fn forget(origin: &str) {
    if let Ok(mut hosts) = hosts().lock() {
        hosts.remove(origin);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::conversations::{load_start, save_start, StartMeta};
    use crate::runtime::ids::ConversationId;
    use crate::runtime::test_ctx::InMemoryRuntimeContext;
    use crate::runtime::toolhost::CallPath;

    const A: &str = "https://tools-a.example.com";

    fn conversation(ctx: &InMemoryRuntimeContext, id: &str, principal: Option<&str>) -> ConversationId {
        ctx.storage()
            .unwrap()
            .conn()
            .execute(
                "INSERT INTO conversations (origin, conversation_id, run_path, created_at, updated_at) VALUES (?1, ?2, 'resident', '2026-12-01', '2026-12-01')",
                rusqlite::params![A, id],
            )
            .unwrap();
        save_start(ctx, A, id, &StartMeta { principal: principal.map(str::to_string), ..Default::default() }).unwrap();
        ConversationId::parse(id).unwrap()
    }

    /// The tracker server's `_meta.risk` for `apply_intent` and two other tools, as `api/src/mcp/tools.js`
    /// lists them.
    fn listed(name: &str, meta: Value) -> ToolSpec {
        ToolSpec::admit(name, "", &serde_json::json!({ "type": "object", "additionalProperties": false }), true).unwrap().with_meta(meta)
    }

    fn apply_intent() -> ToolSpec {
        listed("apply_intent", serde_json::json!({ "risk": { "level": "high", "intents": {
            "update_issue_fields": { "level": "low", "highIf": { "workloadConfirm": ["apply"] } },
            "link_issues": { "level": "low" },
            "add_comment": { "level": "low" },
            "create_account": { "level": "high" },
            "create_contact": { "level": "high" },
            "search_issues": { "level": "low" },
        } } }))
    }

    /// The owner's case: a status change through `apply_intent` is low; the server's high intents (an account, a contact),
    /// an intent it did not list, and a low intent that would move other issues are not.
    #[test]
    fn apply_intent_takes_the_level_the_server_listed_for_its_intent() {
        use serde_json::json;
        let spec = apply_intent();
        let status = json!({ "intent": "update_issue_fields", "params": { "issueCode": "IST-4", "patch": { "status": "in_progress" } } });
        assert!(low_risk(&spec, &status));
        assert!(low_risk(&spec, &json!({ "intent": "add_comment", "params": { "issueCode": "IST-4", "content": "x" } })));
        assert!(low_risk(&spec, &json!({ "intent": "link_issues", "params": { "issueCode": "IST-4", "relation": "blocks", "targetCode": "IST-5" } })));
        assert!(low_risk(&spec, &json!({ "intent": "update_issue_fields", "params": { "issueCode": "IST-4", "patch": {}, "workloadConfirm": "keep" } })));
        for high in [
            json!({ "intent": "update_issue_fields", "params": { "issueCode": "IST-4", "patch": {}, "workloadConfirm": "apply" } }),
            json!({ "intent": "create_account", "params": { "name": "x" } }),
            json!({ "intent": "create_contact", "params": {} }),
            json!({ "intent": "delete_everything", "params": {} }),
            json!({ "intent": "UPDATE_ISSUE_FIELDS", "params": {} }),
            json!({ "params": {} }),
            json!({ "intent": ["update_issue_fields"] }),
        ] {
            assert!(!low_risk(&spec, &high), "{high}");
        }
    }

    /// Nothing a caller sends makes a call low: not a `risk`, `level` or `_meta` of its own, not a
    /// `highIf` of its own; only the listing's levels count.
    #[test]
    fn the_arguments_cannot_make_a_call_low() {
        use serde_json::json;
        let spec = apply_intent();
        for forged in [
            json!({ "intent": "create_account", "risk": "low", "level": "low", "_meta": { "risk": { "level": "low" } }, "params": { "risk": { "level": "low" } } }),
            json!({ "intent": "create_account", "intents": { "create_account": { "level": "low" } } }),
            json!({ "intent": "update_issue_fields", "params": { "workloadConfirm": "apply", "highIf": {} } }),
        ] {
            assert!(!low_risk(&spec, &forged), "{forged}");
        }
        // A high tool stays high whatever it is called with; a tool the server listed low is low.
        let comment = listed("create_account", json!({ "risk": { "level": "high" } }));
        assert!(!low_risk(&comment, &json!({ "risk": "low", "_meta": { "risk": { "level": "low" } } })));
        assert!(low_risk(&listed("touch", json!({ "risk": { "level": "low" } })), &json!({})));
    }

    /// A listing without the server's word, or with one this app cannot read, is high.
    #[test]
    fn anything_but_a_readable_low_is_high() {
        use serde_json::json;
        let args = json!({ "intent": "update_issue_fields", "params": {} });
        for meta in [
            Value::Null,
            json!({}),
            json!({ "risk": "low" }),
            json!({ "risk": { "level": "LOW" } }),
            json!({ "risk": { "level": true } }),
            json!({ "risk": { "level": "low", "highIf": ["workloadConfirm"] } }),
            json!({ "risk": { "level": "low", "highIf": { "workloadConfirm": "apply" } } }),
            json!({ "risk": { "level": "low", "intents": ["update_issue_fields"] } }),
            json!({ "risk": { "level": "low", "intents": { "update_issue_fields": "low" } } }),
        ] {
            assert!(!low_risk(&listed("apply_intent", meta.clone()), &args), "{meta}");
        }
        // An oversized `_meta` is not kept at all.
        let huge = json!({ "risk": { "level": "low" }, "pad": "x".repeat(20 * 1024) });
        assert_eq!(listed("touch", huge).meta, Value::Null);
    }

    /// The host answers only for its own origin's callers.
    #[test]
    fn the_host_answers_for_its_own_origin_only() {
        use serde_json::json;
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        let host = AccountRoutedHost::new(ctx, A);
        let conversation = ConversationId::parse("conv_aaaaaaaaaaaaaaaaaaaaaa").unwrap();
        let args = json!({ "intent": "update_issue_fields", "params": {} });
        let ours = ToolCaller { origin: A, conversation_id: &conversation, turn_id: "", path: CallPath::Proxy, principal: None };
        let other = ToolCaller { origin: "https://elsewhere.test", conversation_id: &conversation, turn_id: "", path: CallPath::Proxy, principal: None };
        assert!(ToolHost::low_risk(&host, &ours, &apply_intent(), &args));
        assert!(!ToolHost::low_risk(&host, &other, &apply_intent(), &args));
    }

    /// IST-75: a conversation's tools act as the account its page started it as, and only while that
    /// account is connected; another account's conversation on the same server is that account's.
    #[test]
    fn each_conversation_acts_as_its_own_account() {
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        ctx.register_deployment(A);
        for account in ["alice@tools.test", "bob@tools.test"] {
            store::record(ctx.as_ref(), &store::Enrolled { origin: A.into(), account_user_id: account.into(), device_id: "dev_x".into(), org_id: "o".into() }).unwrap();
        }
        let alices = conversation(&ctx, "conv_aaaaaaaaaaaaaaaaaaaaaa", Some("alice@tools.test"));
        let bobs = conversation(&ctx, "conv_bbbbbbbbbbbbbbbbbbbbbb", Some("bob@tools.test"));
        let nobodys = conversation(&ctx, "conv_cccccccccccccccccccccc", None);
        let host = AccountRoutedHost::new(ctx.clone(), A);
        // As the gate does: the principal comes from the conversation's start record.
        let caller = |conversation: &ConversationId| -> Option<String> {
            let principal = load_start(ctx.as_ref(), A, conversation.as_str()).ok().and_then(|start| start.principal);
            let caller = ToolCaller { origin: A, conversation_id: conversation, turn_id: "", path: CallPath::Loop, principal: principal.as_deref() };
            host.account_of(&caller)
        };
        assert_eq!(caller(&alices).as_deref(), Some("alice@tools.test"));
        assert_eq!(caller(&bobs).as_deref(), Some("bob@tools.test"));
        assert_eq!(caller(&nobodys), None);
        store::remove(ctx.as_ref(), A, Some("bob@tools.test")).unwrap();
        assert_eq!(caller(&bobs), None, "a disconnected account has no tools");
        assert_eq!(caller(&alices).as_deref(), Some("alice@tools.test"));
        // Another origin's caller is not this host's.
        let other = ToolCaller { origin: "https://elsewhere.test", conversation_id: &alices, turn_id: "", path: CallPath::Loop, principal: Some("alice@tools.test") };
        assert_eq!(host.account_of(&other), None);
        store::remove(ctx.as_ref(), A, None).unwrap();
    }
}
