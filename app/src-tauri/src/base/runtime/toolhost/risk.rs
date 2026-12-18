//! The risk an MCP server gives each of its tools (`_meta.risk` in its listing), read for the
//! tool gate's low-risk rule (`gate::LOW_RISK_MODES`): a host that trusts its server's listing
//! answers `ToolHost::low_risk` with it.

use serde_json::Value;

use super::ToolSpec;

/// Whether an MCP server listed this call as low-risk, in the tool's `_meta.risk` — the server's
/// own word, read from its listing. The arguments only pick which of the server's levels applies;
/// nothing in them can make a call low:
///
/// - `{ level, highIf? }` — the tool's own level;
/// - `{ level, intents: { <intent>: { level, highIf? } } }` — `apply_intent`'s: the call takes the
///   level of the intent its `intent` argument names, and an intent missing from the map is high;
/// - `highIf: { <param>: [values…] }` — the call is high when the parameter (`params.<param>` for an
///   intent, else the argument) equals one of the values.
///
/// Anything else — no `_meta`, a level other than `"low"`, a `highIf` that is not that shape — is
/// high, and the write asks.
pub fn low_risk(spec: &ToolSpec, args: &Value) -> bool {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn spec(meta: Value) -> ToolSpec {
        ToolSpec::admit("t", "", &json!({ "type": "object", "additionalProperties": false }), true).unwrap().with_meta(meta)
    }

    /// Low only when the listing says so; `highIf` and an intent map pick the level per call.
    #[test]
    fn a_call_is_low_only_when_the_listing_says_so() {
        assert!(low_risk(&spec(json!({ "risk": { "level": "low" } })), &json!({})));
        assert!(!low_risk(&spec(json!({ "risk": { "level": "high" } })), &json!({})));
        assert!(!low_risk(&spec(json!({})), &json!({})), "no _meta.risk is high");
        let guarded = spec(json!({ "risk": { "level": "low", "highIf": { "mode": ["apply"] } } }));
        assert!(low_risk(&guarded, &json!({ "mode": "keep" })));
        assert!(!low_risk(&guarded, &json!({ "mode": "apply" })));
        let intents = spec(json!({ "risk": { "level": "high", "intents": { "a": { "level": "low" } } } }));
        assert!(low_risk(&intents, &json!({ "intent": "a" })));
        assert!(!low_risk(&intents, &json!({ "intent": "b" })), "an intent missing from the map is high");
        assert!(!low_risk(&intents, &json!({})));
    }
}
