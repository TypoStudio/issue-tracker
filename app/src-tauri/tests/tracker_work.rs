//! The tracker's jobs, triggers and quick chat over the loopback (IST-122 J): what a page reaches
//! through the real `CommandCore` and `RuntimeBackend` with the app's feature — the capability rows,
//! the control commands of `tracker.job.*` / `tracker.trigger.*`, and a quick conversation the
//! tracker claims (S1b) through the base's own `conversation.start`.
//!
//! The loops themselves are covered with fakes in `tracker_triggers.rs` and `tracker_quick.rs`; this
//! file is about the wire: what decodes, what is gated, and what a page of one origin can reach.

use std::sync::Arc;

use ari_base_lib::crypto::frame::Frame;
use ari_base_lib::crypto::session::SessionKeys;
use ari_base_lib::runtime::commands::{CommandBackend, CommandCore, RegistryScope, RuntimeBackend, ScopeCheck};
use ari_base_lib::runtime::context::RuntimeContext;
use ari_base_lib::runtime::test_ctx::InMemoryRuntimeContext;
use ari_base_lib::transport::{
    ApprovedBrowsers, InMemoryHost, LocalTransportConfig, LocalTransportHandle, PausedDeployments, TransportHost,
};

mod common;
use common::{json_headers, open_sealed, send, FrameSpec, Reply, TestBrowser};

const DEPLOYMENT_A: &str = "https://issue.example-a.test";
const BROWSER_KEY_ID: &str = "brw_19CAqY3_VUp3r-nz-R9mxA";
const PAIRING_ID: &str = "pair_eBDSuDrJ2V6vMAmsykyHJg";
const DEVICE_ID: &str = "dev_5BsJZSPshSbKBs11uZRzuQ";
const CLIENT_REQUEST_ID: &str = "req_8Tdjvus_SJ8G80rLWleiEA";
const CONTROL: &str = "-";
const QUICK: &str = "conv_qUiCkChAtInTheApp00000";

struct Harness {
    handle: LocalTransportHandle,
    ctx: Arc<InMemoryRuntimeContext>,
    backend: Arc<RuntimeBackend>,
    browser: TestBrowser,
    session_id: String,
    keys: SessionKeys,
    pauses: Arc<PausedDeployments>,
    outbound_seq: std::cell::Cell<u64>,
    next_command: std::cell::Cell<u32>,
}

impl Harness {
    fn next_seq(&self) -> u64 {
        let seq = self.outbound_seq.get() + 1;
        self.outbound_seq.set(seq);
        seq
    }

    fn command_id(&self) -> String {
        let n = self.next_command.get() + 1;
        self.next_command.set(n);
        format!("cmd_{n:0>22}")
    }

    /// One command on `conversation` (the control envelope `-` or a conversation), answered with the
    /// terminal event the page reads.
    async fn run_in(&self, conversation: &str, generation: u32, mut inner: serde_json::Value) -> serde_json::Value {
        let command_id = self.command_id();
        let object = inner.as_object_mut().expect("an inner object");
        object.insert("commandId".into(), serde_json::json!(command_id));
        object.insert("clientRequestId".into(), serde_json::json!(CLIENT_REQUEST_ID));
        object.insert("conversationId".into(), serde_json::json!(conversation));
        object.insert("generation".into(), serde_json::json!(generation));
        object.insert("issuedAtMs".into(), serde_json::json!(1));
        object.entry("expectedRevision").or_insert(serde_json::Value::Null);
        let mut spec = FrameSpec::new(
            DEPLOYMENT_A,
            BROWSER_KEY_ID,
            DEVICE_ID,
            conversation,
            &command_id,
            CLIENT_REQUEST_ID,
            self.next_seq(),
            self.handle.transport().host.now_ms(),
        );
        spec.generation = generation;
        let frame: Frame = common::seal(&spec, &self.keys, &self.browser.identity, &inner);
        let path = format!("/v1/conversations/{conversation}/commands");
        let reply: Reply = send(
            self.handle.port(),
            "POST",
            &path,
            &json_headers(DEPLOYMENT_A, Some(self.session_id.as_str())),
            Some(serde_json::to_vec(&frame).unwrap().as_slice()),
        )
        .await;
        open_sealed(&self.keys, &reply)
    }

    async fn run(&self, inner: serde_json::Value) -> serde_json::Value {
        self.run_in(CONTROL, 0, inner).await
    }
}

/// A listener with a session open, the real runtime backend and the tracker's work installed over it.
async fn boot() -> Harness {
    let ctx = Arc::new(InMemoryRuntimeContext::new());
    ctx.register_deployment(DEPLOYMENT_A);
    let shared: Arc<dyn RuntimeContext> = ctx.clone();
    let backend = Arc::new(RuntimeBackend::new(Arc::clone(&shared)));
    // What `lib.rs` does through `tracker::start_work`, with no Standalone server to sign for.
    ari_base_lib::tracker::jobs::build(&shared, Arc::clone(&backend), None);
    let browser = TestBrowser::new();
    let browsers = Arc::new(ApprovedBrowsers::new());
    common::approve_windows(&browsers, &[("main", browser.approval(DEPLOYMENT_A, BROWSER_KEY_ID, PAIRING_ID, DEVICE_ID))]);
    let scope = Arc::new(RegistryScope::new(Arc::clone(&shared), Arc::clone(&browsers)));
    let pauses = Arc::new(PausedDeployments::new());
    let core = Arc::new(
        CommandCore::new(shared, scope as Arc<dyn ScopeCheck>, Arc::clone(&backend) as Arc<dyn CommandBackend>)
            .with_pause_gate(Arc::clone(&pauses)),
    );
    let host: Arc<InMemoryHost> = Arc::new(InMemoryHost::new());
    let handle = ari_base_lib::transport::start(
        LocalTransportConfig { port: 0, bind_v6: false, long_poll_ms: 400, ..LocalTransportConfig::default() },
        host as Arc<dyn TransportHost>,
        browsers,
    )
    .expect("start the loopback transport");
    common::install_device_identity(&handle);
    assert!(handle.attach_core(core));
    let (session_id, keys) = common::open_session(handle.port(), &browser, DEPLOYMENT_A, BROWSER_KEY_ID, PAIRING_ID).await;
    Harness {
        handle,
        ctx,
        backend,
        browser,
        session_id,
        keys,
        pauses,
        outbound_seq: std::cell::Cell::new(0),
        next_command: std::cell::Cell::new(0),
    }
}

fn result_of(event: &serde_json::Value) -> &serde_json::Value {
    assert_eq!(event["type"], "command.completed", "{event}");
    &event["result"]
}

fn rejection(event: &serde_json::Value, code: &str) {
    assert_eq!(event["type"], "command.rejected", "{event}");
    assert_eq!(event["code"], code, "{event}");
}

/// The page sends a `tracker.*` command only when the row and the name are both in the answer.
#[tokio::test]
async fn the_capability_answer_names_the_j_rows_and_commands() {
    let harness = boot().await;
    let event = harness.run(serde_json::json!({ "type": "capabilities.get" })).await;
    let result = result_of(&event);
    for row in ["tracker.jobs", "tracker.triggers", "tracker.quickChat"] {
        assert_eq!(result["features"][row], "direct", "{row}: {event}");
    }
    let commands: Vec<&str> = result["commands"].as_array().expect("commands").iter().map(|c| c.as_str().unwrap()).collect();
    for name in [
        "tracker.job.dispatch",
        "tracker.job.cancel",
        "tracker.job.list",
        "tracker.job.get",
        "tracker.job.log",
        "tracker.trigger.list",
        "tracker.trigger.poll-now",
        "tracker.quick.approve",
        "tracker.quick.start-issue-work",
    ] {
        assert!(commands.contains(&name), "{name}: {commands:?}");
    }
}

/// The reads answer for this page's jobs only; an id nobody here dispatched is `job_not_found`; with
/// no trigger loop for this account the state says nobody could be asked.
#[tokio::test]
async fn the_job_and_trigger_reads_answer_this_pages_own() {
    let harness = boot().await;
    let listed = harness.run(serde_json::json!({ "type": "tracker.job.list" })).await;
    assert_eq!(result_of(&listed)["jobs"], serde_json::json!([]));
    let missing = harness.run(serde_json::json!({ "type": "tracker.job.get", "jobId": "nope" })).await;
    rejection(&missing, "job_not_found");
    let cancel = harness.run(serde_json::json!({ "type": "tracker.job.cancel", "jobId": "nope", "reason": "user" })).await;
    rejection(&cancel, "job_not_found");
    let state = harness.run(serde_json::json!({ "type": "tracker.trigger.list" })).await;
    assert_eq!(result_of(&state)["workerActive"], false, "{state}");
    let poke = harness.run(serde_json::json!({ "type": "tracker.trigger.poll-now" })).await;
    assert_eq!(result_of(&poke)["accepted"], false);
}

/// A dispatch names its folder by `workspaceId` only, resolved on this side: an id this origin does
/// not have is refused before anything is queued, and a paused origin takes no new job.
#[tokio::test]
async fn a_dispatch_is_refused_for_a_foreign_workspace_and_while_paused() {
    let harness = boot().await;
    let dispatch = serde_json::json!({
        "type": "tracker.job.dispatch",
        "jobKind": "execute",
        "workspaceId": "wks_AnotherOriginsFolder000",
        "runnerId": "r_claude",
        "prompt": "고쳐 줘",
        "issueCode": "DEV-1",
    });
    rejection(&harness.run(dispatch.clone()).await, "workspace_not_found");
    harness.pauses.set(DEPLOYMENT_A, true);
    rejection(&harness.run(dispatch).await, "paused");
    let listed = harness.run(serde_json::json!({ "type": "tracker.job.list" })).await;
    assert_eq!(result_of(&listed)["jobs"], serde_json::json!([]), "nothing was queued");
}

/// A quick chat is a base conversation the tracker claims by its context: the start records it and
/// launches no runner; the tracker's decisions are bound to it, and a decision for a conversation
/// that is not a quick chat is refused.
#[tokio::test]
async fn a_quick_conversation_starts_through_the_base_and_launches_nothing() {
    let harness = boot().await;
    let started = harness
        .run_in(
            QUICK,
            1,
            serde_json::json!({
                "type": "conversation.start",
                "runnerId": "r_claude",
                "model": "",
                "mode": "",
                "title": "빠른 검색",
                "context": { "kind": "quick", "id": "org_a", "meta": { "orgId": "org_a" } },
            }),
        )
        .await;
    assert_eq!(result_of(&started)["state"], "idle", "{started}");
    assert!(harness.backend.session_for(DEPLOYMENT_A, QUICK).is_none(), "no runner was launched");
    let row = ari_base_lib::runtime::turns::read(harness.ctx.as_ref(), DEPLOYMENT_A, QUICK).unwrap().expect("the row");
    assert_eq!(row.run_path, ari_base_lib::runtime::oneshot::RUN_PATH_ONESHOT, "answered turn by turn, never by a session");

    // A decision for a proposal the coordinator never held: `quick_proposal_not_found`, after the
    // S-01 question this computer answered yes to.
    harness.ctx.ui_script().push_decision(ari_base_lib::runtime::NativeDecision::Approved);
    let approve = harness
        .run_in(
            QUICK,
            1,
            serde_json::json!({ "type": "tracker.quick.approve", "proposalId": "prp_Qa8zWx4Ya0Bc2De6Fg9HiJ", "decision": "allow" }),
        )
        .await;
    rejection(&approve, "quick_proposal_not_found");
    assert_eq!(harness.ctx.ui_script().requests().len(), 1, "asked once for the conversation (S-01)");
}

// ---------------------------------------------------------------------------
// J security review: `tracker.job.dispatch`
// ---------------------------------------------------------------------------

/// A workspace of this origin with `root` as its folder, through the picker the app would put up.
async fn workspace_at(harness: &Harness, root: &std::path::Path) -> String {
    let workspace = ari_base_lib::runtime::workspaces::ensure(harness.ctx.as_ref(), DEPLOYMENT_A, "org_a/DEV").await.expect("ensure");
    harness.ctx.ui_script().push_folder(Some(root.to_path_buf()));
    ari_base_lib::runtime::workspaces::register_root(harness.ctx.as_ref(), DEPLOYMENT_A, &workspace.workspace_id)
        .await
        .expect("register the root");
    workspace.workspace_id
}

/// A CLI runner of `runner_type` on a script that reads its prompt and answers `answer`.
#[cfg(unix)]
async fn fake_cli(harness: &Harness, id: &str, runner_type: &str, answer: &str) {
    use std::os::unix::fs::PermissionsExt;
    let script = harness.ctx.dir().join(format!("{id}.sh"));
    std::fs::write(&script, format!("#!/bin/sh\ncat >/dev/null\necho '{answer}'\n")).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let runner = ari_base_lib::runtime::runners::Runner::Cli(ari_base_lib::runtime::runners::CliRunner {
        id: id.into(),
        r#type: runner_type.into(),
        name: id.into(),
        binary: script.display().to_string(),
        args_template: vec!["-p".into()],
        stdin_mode: "stdin".into(),
        models: vec![],
        cwd_required: false,
        env: Default::default(),
        native_session: None,
        default_mode: None,
        default_effort: None,
        account: None,
        account_dir: None,
    });
    let mut all = ari_base_lib::runtime::runners::load(harness.ctx.as_ref()).await.unwrap_or_default();
    all.push(runner);
    ari_base_lib::runtime::runners::save(harness.ctx.as_ref(), &all).await.expect("runners saved");
}

async fn job_done(harness: &Harness, job_id: &str) -> serde_json::Value {
    for _ in 0..400 {
        let event = harness.run(serde_json::json!({ "type": "tracker.job.get", "jobId": job_id })).await;
        let job = result_of(&event).clone();
        if !matches!(job["status"].as_str(), Some("queued" | "running")) {
            return job;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("the job did not finish");
}

/// v1 ran `claude -p` for a dispatch. A session CLI (here a `claude`-type runner) has no restricted
/// one-shot form, so it runs in its preset form after this computer's yes — and reaches the launch.
#[cfg(unix)]
#[tokio::test]
async fn a_dispatch_on_a_claude_like_runner_runs_after_a_yes() {
    let harness = boot().await;
    let dir = tempfile::tempdir().unwrap();
    let workspace_id = workspace_at(&harness, dir.path()).await;
    fake_cli(&harness, "r_claude_like", "claude", "구현했습니다").await;

    harness.ctx.ui_script().push_decision(ari_base_lib::runtime::NativeDecision::Approved);
    let event = harness
        .run(serde_json::json!({
            "type": "tracker.job.dispatch",
            "jobKind": "execute",
            "workspaceId": workspace_id,
            "runnerId": "r_claude_like",
            "prompt": "로그인 만료를\n\u{1b}[31m 고쳐 줘",
            "issueCode": "DEV-1",
        }))
        .await;
    let job_id = result_of(&event)["jobId"].as_str().expect("a job").to_string();
    let job = job_done(&harness, &job_id).await;
    assert_eq!(job["status"], "succeeded", "{job}");
    assert!(job["output"].as_str().unwrap_or_default().contains("구현했습니다"), "{job}");

    // The question named the runner, the folder, the account and the prompt — on one line, without
    // its control characters.
    let asked = harness.ctx.ui_script().requests();
    assert_eq!(asked.len(), 1);
    let detail = &asked[0].detail;
    for needle in ["r_claude_like", "계정\tlocal", "로그인 만료를 [31m 고쳐 줘"] {
        assert!(detail.contains(needle), "{needle}: {detail}");
    }
    let folder = std::fs::canonicalize(dir.path()).unwrap();
    assert!(detail.contains(&folder.display().to_string()), "{detail}");
    assert!(!detail.contains('\u{1b}'), "{detail}");
}

/// A page cannot loop the dispatch question: a no quiets the origin, so the next dispatches are
/// refused without a window; and the excerpt is at most 200 characters.
#[cfg(unix)]
#[tokio::test]
async fn a_refused_dispatch_question_is_not_asked_again_at_once() {
    let harness = boot().await;
    let dir = tempfile::tempdir().unwrap();
    let workspace_id = workspace_at(&harness, dir.path()).await;
    fake_cli(&harness, "r_custom", "custom", "ok").await;
    let dispatch = |n: u32| {
        serde_json::json!({
            "type": "tracker.job.dispatch",
            "jobKind": "execute",
            "workspaceId": workspace_id,
            "runnerId": "r_custom",
            "prompt": "가".repeat(500),
            "issueCode": format!("DEV-{n}"),
        })
    };
    harness.ctx.ui_script().push_decision(ari_base_lib::runtime::NativeDecision::Denied);
    rejection(&harness.run(dispatch(1)).await, "native_denied");
    for n in 2..6 {
        rejection(&harness.run(dispatch(n)).await, "native_denied");
    }
    let asked = harness.ctx.ui_script().requests();
    assert_eq!(asked.len(), 1, "one window, then the cooldown");
    assert!(asked[0].detail.contains(&"가".repeat(200)) && !asked[0].detail.contains(&"가".repeat(201)), "{}", asked[0].detail);
    let listed = harness.run(serde_json::json!({ "type": "tracker.job.list" })).await;
    assert_eq!(result_of(&listed)["jobs"], serde_json::json!([]), "nothing was queued");
}

/// `previousSessionId` goes on the runner's command line: only a plain id, and only the session of a
/// job this page can see.
#[tokio::test]
async fn a_previous_session_must_be_a_visible_jobs() {
    let harness = boot().await;
    for previous in ["--dangerously-skip-permissions", "c1f0a9e2-5b7d-4e1a-9c3f-2d8e6b4a1f07"] {
        let event = harness
            .run(serde_json::json!({
                "type": "tracker.job.dispatch",
                "jobKind": "execute",
                "workspaceId": "wks_AnotherOriginsFolder000",
                "runnerId": "r_claude",
                "prompt": "이어서",
                "issueCode": "DEV-1",
                "previousSessionId": previous,
            }))
            .await;
        rejection(&event, "job_not_found");
    }
    assert!(harness.ctx.ui_script().requests().is_empty(), "refused before anything is asked");
}
