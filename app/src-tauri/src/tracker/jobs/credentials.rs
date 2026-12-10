//! The job token a supervised trigger job's conversation writes with (IST-122 J, design §2 of the
//! personal triggers).
//!
//! v1 baked the job's token into the session's MCP config. In v2 the conversation's tools go
//! through this app's tool host (`server::tools`), which asks here first: while the job is
//! supervised, the conversation's calls carry the token minted for that one job, so the server can
//! tell the agent's write from its owner's (and does not fire the next trigger on it, IST-48). Once
//! the job is over the entry goes and the conversation is its account's again.
//!
//! Keyed by `(origin, conversation)`: conversation ids are random, so one map serves every runtime
//! in the process (the tests run several).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

struct Held {
    job_id: String,
    token: String,
}

fn held() -> &'static Mutex<HashMap<(String, String), Held>> {
    static HELD: OnceLock<Mutex<HashMap<(String, String), Held>>> = OnceLock::new();
    HELD.get_or_init(Default::default)
}

/// The job `job_id` now runs in `conversation_id` with `token`.
pub fn set(origin: &str, conversation_id: &str, job_id: &str, token: &str) {
    if let Ok(mut map) = held().lock() {
        map.insert((origin.into(), conversation_id.into()), Held { job_id: job_id.into(), token: token.into() });
    }
}

/// The job token `conversation_id` writes with now, and the job's id.
pub fn of(origin: &str, conversation_id: &str) -> Option<(String, String)> {
    held()
        .lock()
        .ok()?
        .get(&(origin.to_string(), conversation_id.to_string()))
        .map(|h| (h.job_id.clone(), h.token.clone()))
}

/// The job `job_id` of `origin` is over: its conversation writes as its account again.
pub fn clear_job(origin: &str, job_id: &str) {
    if let Ok(mut map) = held().lock() {
        map.retain(|(o, _), h| !(o == origin && h.job_id == job_id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_token_is_its_conversations_until_the_job_is_over() {
        let origin = "https://a.credentials.test";
        set(origin, "conv_x", "job_1", "itk_job");
        assert_eq!(of(origin, "conv_x"), Some(("job_1".into(), "itk_job".into())));
        assert_eq!(of("https://b.credentials.test", "conv_x"), None, "another server's");
        clear_job(origin, "job_2");
        assert!(of(origin, "conv_x").is_some(), "another job's end");
        clear_job(origin, "job_1");
        assert_eq!(of(origin, "conv_x"), None);
    }
}
