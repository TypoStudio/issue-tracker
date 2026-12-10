//! `tracker.draft.take` over the loopback, end to end (IST-122 D). Ported from the v1 app's
//! `desktop/src-tauri/tests/draft.rs`, under the feature's name.
//!
//! `tracker::draft`'s own tests cover the link and the store. This file covers the half they cannot:
//! **who may read a draft.** The text a third-party page handed over travels on the sealed control
//! conversation, and the app files it under the server window it opened for it. So:
//!
//! 1. that window's approved key gets the draft once, with the source origin marked as a claim, and the
//!    second ask is `draft_not_found`;
//! 2. a draft of another server, of another window on the same server, or not yet filed under a
//!    window is `draft_not_found` too — answered as a draft that is gone, its text never on the wire —
//!    and stays where it is for the window it belongs to.
//!
//! The commands reach the tracker's group through the real `CommandCore` and `RuntimeBackend`.

use std::sync::Arc;

use ari_base_lib::crypto::frame::Frame;
use ari_base_lib::crypto::session::SessionKeys;
use ari_base_lib::runtime::commands::{CommandBackend, CommandCore, RegistryScope, RuntimeBackend, ScopeCheck};
use ari_base_lib::runtime::context::RuntimeContext;
use ari_base_lib::runtime::test_ctx::InMemoryRuntimeContext;
use ari_base_lib::tracker::draft::{drafts, now_ms, Draft};
use ari_base_lib::transport::{ApprovedBrowsers, InMemoryHost, LocalTransportConfig, LocalTransportHandle, TransportHost};

mod common;
use common::{json_headers, open_sealed, send, FrameSpec, Reply, TestBrowser};

const DEPLOYMENT_A: &str = "https://issue.example-a.test";
const DEPLOYMENT_B: &str = "https://issue.example-b.test";
const BROWSER_KEY_ID: &str = "brw_19CAqY3_VUp3r-nz-R9mxA";
const PAIRING_ID: &str = "pair_eBDSuDrJ2V6vMAmsykyHJg";
const DEVICE_ID: &str = "dev_5BsJZSPshSbKBs11uZRzuQ";
const CLIENT_REQUEST_ID: &str = "req_8Tdjvus_SJ8G80rLWleiEA";
/// The control conversation — `tracker.draft.take` belongs to no conversation.
const CONTROL: &str = "-";
/// The window the session below is approved in.
const WINDOW: &str = "main";
const PAGE_TEXT: &str = "결제 화면에서 저장을 누르면 500 이 납니다";

struct Harness {
    handle: LocalTransportHandle,
    browser: TestBrowser,
    session_id: String,
    keys: SessionKeys,
    outbound_seq: std::cell::Cell<u64>,
    next_command: std::cell::Cell<u32>,
}

impl Harness {
    fn next_seq(&self) -> u64 {
        let seq = self.outbound_seq.get() + 1;
        self.outbound_seq.set(seq);
        seq
    }

    /// A fresh `cmd_` each call — a repeated one is a de-duplicated resend.
    fn command_id(&self) -> String {
        let n = self.next_command.get() + 1;
        self.next_command.set(n);
        format!("cmd_{n:0>22}")
    }

    /// Sends one `tracker.draft.take` and returns the terminal event the browser opens.
    async fn take(&self, draft_id: &str) -> serde_json::Value {
        let command_id = self.command_id();
        let inner = serde_json::json!({
            "type": "tracker.draft.take",
            "commandId": command_id,
            "clientRequestId": CLIENT_REQUEST_ID,
            "conversationId": CONTROL,
            "generation": 0,
            "issuedAtMs": 1,
            "expectedRevision": serde_json::Value::Null,
            "draftId": draft_id,
        });
        let mut spec = FrameSpec::new(
            DEPLOYMENT_A,
            BROWSER_KEY_ID,
            DEVICE_ID,
            CONTROL,
            &command_id,
            CLIENT_REQUEST_ID,
            self.next_seq(),
            self.handle.transport().host.now_ms(),
        );
        spec.generation = 0;
        let frame: Frame = common::seal(&spec, &self.keys, &self.browser.identity, &inner);
        let reply: Reply = send(
            self.handle.port(),
            "POST",
            "/v1/conversations/-/commands",
            &json_headers(DEPLOYMENT_A, Some(self.session_id.as_str())),
            Some(serde_json::to_vec(&frame).unwrap().as_slice()),
        )
        .await;
        open_sealed(&self.keys, &reply)
    }
}

/// A listener with a session open on `DEPLOYMENT_A` from the window [`WINDOW`], and the real runtime
/// backend attached.
async fn boot() -> Harness {
    let ctx = Arc::new(InMemoryRuntimeContext::new());
    ctx.register_deployment(DEPLOYMENT_A);
    ctx.register_deployment(DEPLOYMENT_B);

    let backend = Arc::new(RuntimeBackend::new(ctx.clone() as Arc<dyn RuntimeContext>));
    let browser = TestBrowser::new();
    let browsers = Arc::new(ApprovedBrowsers::new());
    common::approve_windows(&browsers, &[(WINDOW, browser.approval(DEPLOYMENT_A, BROWSER_KEY_ID, PAIRING_ID, DEVICE_ID))]);
    let scope = Arc::new(RegistryScope::new(ctx.clone() as Arc<dyn RuntimeContext>, Arc::clone(&browsers)));
    let core = Arc::new(CommandCore::new(
        ctx.clone() as Arc<dyn RuntimeContext>,
        scope as Arc<dyn ScopeCheck>,
        backend as Arc<dyn CommandBackend>,
    ));
    let host: Arc<InMemoryHost> = Arc::new(InMemoryHost::new());
    let handle = ari_base_lib::transport::start(
        LocalTransportConfig { port: 0, bind_v6: false, long_poll_ms: 400, ..LocalTransportConfig::default() },
        host as Arc<dyn TransportHost>,
        browsers,
    )
    .expect("start the loopback transport");
    common::install_device_identity(&handle);
    assert!(handle.attach_core(core));

    let (session_id, keys) =
        common::open_session(handle.port(), &browser, DEPLOYMENT_A, BROWSER_KEY_ID, PAIRING_ID).await;
    Harness {
        handle,
        browser,
        session_id,
        keys,
        outbound_seq: std::cell::Cell::new(0),
        next_command: std::cell::Cell::new(0),
    }
}

/// A draft as the deep link leaves it: filed under `origin`, opened in `window` (none: not yet).
fn store(origin: &str, window: Option<&str>) -> String {
    let id = drafts().put_at(
        Draft {
            origin: origin.to_string(),
            issue_code: "DEV-1284".into(),
            text: PAGE_TEXT.into(),
            source_origin: Some("https://admin.customer.test".into()),
            // The wall clock: the store's time-to-live runs on it.
            created_at_ms: now_ms(),
            window: None,
        },
        now_ms(),
    );
    if let Some(window) = window {
        drafts().bind(&id, window);
    }
    id
}

fn not_found(event: &serde_json::Value) {
    assert_eq!(event["type"], "command.rejected", "{event}");
    assert_eq!(event["code"], "draft_not_found", "{event}");
    assert!(!serde_json::to_string(event).unwrap().contains("결제"), "the text must not travel: {event}");
}

#[tokio::test]
async fn the_window_the_draft_was_opened_in_takes_it_once() {
    let harness = boot().await;
    let draft_id = store(DEPLOYMENT_A, Some(WINDOW));

    let event = harness.take(&draft_id).await;
    assert_eq!(event["type"], "command.completed", "{event}");
    let result = &event["result"];
    assert_eq!(result["issueCode"], "DEV-1284");
    assert_eq!(result["text"], PAGE_TEXT);
    assert_eq!(result["sourceOrigin"], "https://admin.customer.test");
    assert!(result["createdAtMs"].is_number(), "{event}");

    // Taken means gone — a second tab with the same link gets nothing.
    not_found(&harness.take(&draft_id).await);
}

#[tokio::test]
async fn another_servers_or_another_windows_draft_is_not_found_and_not_consumed() {
    let harness = boot().await;
    let other_server = store(DEPLOYMENT_B, Some(WINDOW));
    let other_window = store(DEPLOYMENT_A, Some("server-2"));
    let not_yet_filed = store(DEPLOYMENT_A, None);

    for id in [&other_server, &other_window, &not_yet_filed] {
        not_found(&harness.take(id).await);
    }
    // Still there for the ones they belong to.
    assert!(drafts().take_at(DEPLOYMENT_B, Some(WINDOW), &other_server, now_ms()).is_some());
    assert!(drafts().take_at(DEPLOYMENT_A, Some("server-2"), &other_window, now_ms()).is_some());
    drafts().bind(&not_yet_filed, WINDOW);
    assert_eq!(harness.take(&not_yet_filed).await["type"], "command.completed");
}

#[tokio::test]
async fn an_id_that_is_no_draft_is_not_found() {
    let harness = boot().await;
    for id in ["dft_short", "cmd_AAAAAAAAAAAAAAAAAAAAAA", "dft_AAAAAAAAAAAAAAAAAAAAAA"] {
        not_found(&harness.take(id).await);
    }
}
