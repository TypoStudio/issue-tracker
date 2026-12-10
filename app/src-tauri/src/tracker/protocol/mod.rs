//! The tracker's own protocol: the `tracker.*` commands, events and capability rows the base takes
//! through `AppFeature.protocol` (protocol/README.md §3.6, §4.4; the contract is `protocol/tracker/`).
//!
//! The commands come in groups — one file per group beside this one (git, templates, jobs, quick
//! chat, drafts, pairing, sharing…), each listed once in [`GROUPS`]. A group owns its table rows and
//! runs its own commands; this file only joins the groups into the one table the base reads and
//! hands each command to the group that declared it. Keeping each group in its own file is what
//! lets the stages that bring them back work side by side: they meet at one line of [`GROUPS`].
//!
//! Groups so far: `git` and `templates` (IST-122 L); `draft` (IST-122 D); `jobs` (jobs and
//! personal triggers) and `quick` (the quick chat's decisions and events, IST-122 J); `pairing` and
//! `share` (IST-122 R).
//!
//! Four places move together, as for the base: `protocol/tracker/fixtures/` ↔ these group files ↔
//! the web's types (`protocol/tracker/trackerProtocol.ts`, which the web vendors as
//! `web/src/agent/relay/trackerProtocol.ts`) ↔ `protocol/tracker/check-fixtures.mjs`.

pub mod draft;
pub mod git;
pub mod jobs;
pub mod pairing;
pub mod quick;
pub mod share;
pub mod templates;

use std::sync::{Arc, OnceLock};

use serde_json::Value;

use crate::capabilities::Support;
use crate::runtime::commands::BackendFuture;
use crate::runtime::context::RuntimeContext;
use crate::runtime::feature_protocol::{
    FeatureCommandSpec, FeatureConversationRequest, FeatureProtocol, FeatureRequest, ToolCallSeen,
};

/// One group of the tracker's commands: its table rows and the function that runs them.
pub struct Group {
    pub commands: &'static [FeatureCommandSpec],
    pub events: &'static [&'static str],
    /// The capability rows the group answers, each with the commands it stands for — the table the
    /// page's `TRACKER_FEATURE_ROWS` copies. Every command of the group is under exactly one row.
    pub rows: &'static [Row],
    pub run: fn(Arc<dyn RuntimeContext>, FeatureRequest) -> BackendFuture<'static, Result<Value, String>>,
}

/// One capability row (`features` key): how it is supported and which commands it stands for.
pub struct Row {
    pub name: &'static str,
    pub support: Support,
    pub commands: &'static [&'static str],
}

/// Every group, once. A stage that brings a group back adds its line here.
const GROUPS: &[&Group] = &[
    &git::GROUP,
    &templates::GROUP,
    &draft::GROUP,
    &jobs::GROUP,
    &quick::GROUP,
    &pairing::GROUP,
    &share::GROUP,
];

/// The groups' rows joined into the one table the base reads. Built once, from [`GROUPS`].
static COMMANDS: OnceLock<Vec<FeatureCommandSpec>> = OnceLock::new();
static EVENTS: OnceLock<Vec<&'static str>> = OnceLock::new();
static CAPABILITIES: OnceLock<Vec<(&'static str, Support)>> = OnceLock::new();

/// The tracker's protocol, as `tracker::FEATURE.protocol`.
pub struct TrackerProtocol;

pub const PROTOCOL: TrackerProtocol = TrackerProtocol;

impl FeatureProtocol for TrackerProtocol {
    fn commands(&self) -> &[FeatureCommandSpec] {
        COMMANDS.get_or_init(|| GROUPS.iter().flat_map(|g| g.commands.iter().copied()).collect())
    }

    fn events(&self) -> &[&'static str] {
        EVENTS.get_or_init(|| GROUPS.iter().flat_map(|g| g.events.iter().copied()).collect())
    }

    fn capabilities(&self) -> &[(&'static str, Support)] {
        CAPABILITIES.get_or_init(|| GROUPS.iter().flat_map(|g| g.rows.iter().map(|r| (r.name, r.support))).collect())
    }

    fn run(&self, ctx: Arc<dyn RuntimeContext>, request: FeatureRequest) -> BackendFuture<'static, Result<Value, String>> {
        let type_name = request.command.type_name;
        match GROUPS.iter().find(|g| g.commands.iter().any(|spec| spec.type_name == type_name)) {
            Some(group) => (group.run)(ctx, request),
            // Unreachable: the core runs only what decode found in `commands`, which is the groups'.
            None => Box::pin(async move { Err(format!("{type_name} has no group to run it")) }),
        }
    }

    /// The quick chat (S1b): `conversation.start{context:{kind:'quick'}}` is the tracker's.
    fn claims_context_kind(&self, kind: &str) -> bool {
        kind == crate::tracker::quick::QUICK_KIND
    }

    fn run_conversation(&self, ctx: Arc<dyn RuntimeContext>, request: FeatureConversationRequest) -> BackendFuture<'static, Result<Value, String>> {
        quick::run_conversation(ctx, request)
    }

    /// Dispatched jobs and trigger jobs running now, every runtime together (S8).
    fn running_work(&self) -> usize {
        crate::tracker::jobs::all().iter().map(|work| work.running()).sum()
    }

    fn stop_all_work(&self) -> BackendFuture<'static, usize> {
        Box::pin(async move {
            let mut stopped = 0;
            for work in crate::tracker::jobs::all() {
                stopped += work.stop_all().await;
            }
            stopped
        })
    }

    /// IST-53: a conversation's files go onto the issue its runner just created.
    fn after_tool_call(&self, ctx: Arc<dyn RuntimeContext>, call: ToolCallSeen) {
        let Some(work) = crate::tracker::jobs::of(&ctx) else {
            return;
        };
        crate::tracker::chat_attachments::after_tool_call(ctx, call, work.quick.credential());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::feature_protocol::IncomingCommand;
    use std::path::PathBuf;

    /// Every fixture in `protocol/tracker/fixtures/` is a message of this table — a command decodes
    /// as the tracker's and travels back unchanged, an event is a declared one — and every name in
    /// the table has its fixture.
    #[test]
    fn every_tracker_fixture_is_in_the_table_and_every_name_has_one() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../protocol/tracker/fixtures");
        let mut seen: Vec<String> = Vec::new();
        for entry in std::fs::read_dir(&dir).expect("protocol/tracker/fixtures") {
            let path = entry.expect("entry").path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("readable")).expect("JSON");
            let inner = doc["inner"].clone();
            let type_name = inner["type"].as_str().expect("type").to_string();
            if doc["outer"]["direction"] == "browser-to-device" {
                let decoded = IncomingCommand::decode(inner.clone(), Some(&PROTOCOL))
                    .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
                let IncomingCommand::Feature(command) = decoded else { panic!("{} is a base command", path.display()) };
                assert_eq!(command.to_value(), inner, "{}", path.display());
            } else {
                assert!(PROTOCOL.events().contains(&type_name.as_str()), "{}", path.display());
            }
            seen.push(type_name);
        }
        seen.sort();
        let mut names: Vec<String> = PROTOCOL.commands().iter().map(|s| s.type_name.to_string()).collect();
        names.extend(PROTOCOL.events().iter().map(|e| e.to_string()));
        names.sort();
        assert_eq!(seen, names);
    }

    /// Every command fixture is refused with one field its group does not name added: each group's
    /// check holds its fields as the base's `deny_unknown_fields` does.
    #[test]
    fn every_tracker_command_fixture_refuses_an_unknown_field() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../protocol/tracker/fixtures");
        let checked = crate::runtime::feature_protocol::fixture_checks::an_unknown_field_is_refused(&PROTOCOL, &dir);
        assert_eq!(checked, PROTOCOL.commands().len());
    }

    /// The page's copy of the table (`protocol/tracker/trackerProtocol.ts`, which the web vendors)
    /// names the same commands in the same order, and maps each capability row to the same commands
    /// as the groups' [`Row`]s do.
    #[test]
    fn the_pages_types_name_this_table() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../protocol/tracker/trackerProtocol.ts");
        let ts = std::fs::read_to_string(path).expect("trackerProtocol.ts");
        let block = |start: &str, end: &str| -> String {
            let from = ts.find(start).unwrap_or_else(|| panic!("{start}")) + start.len();
            ts[from..from + ts[from..].find(end).unwrap_or_else(|| panic!("{end}"))].to_string()
        };
        let quoted = |text: &str| -> Vec<String> { text.split('\'').skip(1).step_by(2).map(str::to_string).collect() };
        let names: Vec<String> = PROTOCOL.commands().iter().map(|s| s.type_name.to_string()).collect();
        assert_eq!(quoted(&block("export const TRACKER_COMMAND_TYPES = [", "] as const")), names);
        // `'row': [ 'command', … ]`: a quoted name followed by `:` opens a row, the others are its
        // commands.
        let rows = block("export const TRACKER_FEATURE_ROWS = {", "} as const");
        let pieces: Vec<&str> = rows.split('\'').collect();
        let mut theirs: Vec<(String, Vec<String>)> = Vec::new();
        for (i, name) in pieces.iter().enumerate().skip(1).step_by(2) {
            if pieces.get(i + 1).is_some_and(|after| after.trim_start().starts_with(':')) {
                theirs.push((name.to_string(), Vec::new()));
            } else if let Some((_, commands)) = theirs.last_mut() {
                commands.push(name.to_string());
            }
        }
        let mut ours: Vec<(String, Vec<String>)> = GROUPS
            .iter()
            .flat_map(|g| g.rows.iter())
            .map(|r| (r.name.to_string(), r.commands.iter().map(|c| c.to_string()).collect()))
            .collect();
        theirs.sort();
        ours.sort();
        assert_eq!(theirs, ours);
    }

    /// Every command of a group is under exactly one of its rows, and every row names only the
    /// group's own commands.
    #[test]
    fn every_command_is_under_one_row_of_its_group() {
        for group in GROUPS {
            for spec in group.commands {
                let under = group.rows.iter().filter(|r| r.commands.contains(&spec.type_name)).count();
                assert_eq!(under, 1, "{} is under {under} rows", spec.type_name);
            }
            for row in group.rows {
                for name in row.commands {
                    assert!(group.commands.iter().any(|spec| spec.type_name == *name), "{}: {name}", row.name);
                }
            }
        }
    }

    /// The joined table is every group's rows, once each.
    #[test]
    fn the_table_is_the_groups_rows() {
        let commands: usize = GROUPS.iter().map(|g| g.commands.len()).sum();
        let events: usize = GROUPS.iter().map(|g| g.events.len()).sum();
        let rows: usize = GROUPS.iter().map(|g| g.rows.len()).sum();
        assert_eq!(PROTOCOL.commands().len(), commands);
        assert_eq!(PROTOCOL.events().len(), events);
        assert_eq!(PROTOCOL.capabilities().len(), rows);
    }
}
