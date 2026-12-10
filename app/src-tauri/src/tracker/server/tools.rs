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
        let start = crate::runtime::conversations::load_start(self.ctx.as_ref(), caller.origin, caller.conversation_id.as_str()).ok()?;
        start.principal.filter(|account| store::holds(&self.origin, account))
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
    use crate::runtime::conversations::{save_start, StartMeta};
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
        let caller = |conversation: &ConversationId| -> Option<String> {
            let caller = ToolCaller { origin: A, conversation_id: conversation, turn_id: "", path: CallPath::Loop };
            host.account_of(&caller)
        };
        assert_eq!(caller(&alices).as_deref(), Some("alice@tools.test"));
        assert_eq!(caller(&bobs).as_deref(), Some("bob@tools.test"));
        assert_eq!(caller(&nobodys), None);
        store::remove(ctx.as_ref(), A, Some("bob@tools.test")).unwrap();
        assert_eq!(caller(&bobs), None, "a disconnected account has no tools");
        assert_eq!(caller(&alices).as_deref(), Some("alice@tools.test"));
        // Another origin's caller is not this host's.
        let other = ToolCaller { origin: "https://elsewhere.test", conversation_id: &alices, turn_id: "", path: CallPath::Loop };
        assert_eq!(host.account_of(&other), None);
        store::remove(ctx.as_ref(), A, None).unwrap();
    }
}
