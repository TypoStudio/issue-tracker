//! The relayed path, stepped by hand against a fake server (v1 `tests/remote_transport.rs`,
//! `tests/security_remote.rs`): the real command core, the real record keys and real sealed frames.

use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::ecdsa::SigningKey;
use rand_core::OsRng;

use super::*;
use crate::crypto::envelope::EnvelopeHeader;
use crate::crypto::frame::{seal_command, OuterEnvelope};
use crate::crypto::identity::CommandBinding;
use crate::crypto::keys::public_to_jwk;
use crate::crypto::session::Direction;
use crate::crypto::PROTOCOL_VERSION;
use crate::runtime::commands::{BackendFuture, BackendRequest, CommandBackend, RegistryScope, ScopeCheck};
use crate::runtime::test_ctx::InMemoryRuntimeContext;
use crate::tracker::pairing::approvals::NewApproval;

const ALICE: &str = "alice";
const BROWSER: &str = "brw_relaytest_browser_k";
const BOBS_BROWSER: &str = "brw_relaytest_bob_brows";
/// The page load every helper frame comes from.
const EPOCH: &str = "cmVsYXl0ZXN0ZXBvY2gwMQ";

/// Answers every command, counting the runs.
#[derive(Default)]
struct OkBackend {
    runs: std::sync::atomic::AtomicUsize,
}

impl CommandBackend for OkBackend {
    fn run<'a>(&'a self, _request: BackendRequest) -> BackendFuture<'a, Result<serde_json::Value, String>> {
        self.runs.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Box::pin(async move { Ok(serde_json::json!({ "ok": true })) })
    }
}

/// The server: hands out queued commands once, records every signed post.
#[derive(Default)]
struct FakeApi {
    commands: Mutex<Vec<RelayedCommand>>,
    posts: Mutex<Vec<DeviceCall>>,
    polls: Mutex<u32>,
    revoked: Mutex<bool>,
}

impl RemoteApi for FakeApi {
    fn poll_commands(&self, _call: DeviceCall, _after: Option<String>, _wait: u8, _limit: u32) -> ApiFuture<'_, CommandBatch> {
        Box::pin(async move {
            *self.polls.lock().unwrap() += 1;
            if *self.revoked.lock().unwrap() {
                return Err(RemoteApiError::Revoked);
            }
            Ok(CommandBatch { commands: std::mem::take(&mut *self.commands.lock().unwrap()), cursor: Some("c1".into()) })
        })
    }

    fn post(&self, call: DeviceCall) -> ApiFuture<'_, serde_json::Value> {
        Box::pin(async move {
            self.posts.lock().unwrap().push(call);
            Ok(serde_json::json!({}))
        })
    }
}

struct Harness {
    ctx: Arc<InMemoryRuntimeContext>,
    api: Arc<FakeApi>,
    relay: Arc<RelayLoop>,
    origin: String,
    device: String,
    browser: SigningKey,
    bobs_browser: SigningKey,
    backend: Arc<OkBackend>,
    gate_open: Arc<Mutex<bool>>,
}

impl Harness {
    fn new(origin: &str) -> Harness {
        let ctx = Arc::new(InMemoryRuntimeContext::new());
        ctx.register_deployment(origin);
        let device = format!("dev_{}", origin.len());
        for (account, device) in [(ALICE, device.as_str()), ("bob", "dev_bob")] {
            store::record(ctx.as_ref(), &store::Enrolled { origin: origin.into(), account_user_id: account.into(), device_id: device.into(), org_id: "org_1".into() })
                .unwrap();
        }
        let browser = SigningKey::random(&mut OsRng);
        let bobs_browser = SigningKey::random(&mut OsRng);
        for (key_id, account, device, signer) in [(BROWSER, ALICE, device.as_str(), &browser), (BOBS_BROWSER, "bob", "dev_bob", &bobs_browser)] {
            approvals::approve(
                ctx.as_ref(),
                None,
                &NewApproval {
                    origin: origin.into(),
                    browser_key_id: key_id.into(),
                    account_user_id: account.into(),
                    device_id: device.into(),
                    pairing_id: "pair_relaytest".into(),
                    identity_public_jwk: public_to_jwk(&signer.verifying_key().into()),
                    scope: RecordScope::CurrentGeneration,
                },
            )
            .unwrap();
        }
        remote_access::set(ctx.as_ref(), origin, ALICE, true).unwrap();
        remote_access::set(ctx.as_ref(), origin, "bob", true).unwrap();
        // The scope the app runs with: the approvals' own accounts, conversations' recorded principals.
        let browsers = Arc::new(crate::transport::ApprovedBrowsers::with_stored(&approvals::STORED));
        let scope = Arc::new(RegistryScope::new(ctx.clone() as Arc<dyn RuntimeContext>, browsers));
        let backend = Arc::new(OkBackend::default());
        let core = Arc::new(CommandCore::new(ctx.clone() as Arc<dyn RuntimeContext>, scope as Arc<dyn ScopeCheck>, backend.clone() as Arc<dyn CommandBackend>));
        let api = Arc::new(FakeApi::default());
        let identity = Arc::new(DeviceIdentity::load_or_create(ctx.secrets()).unwrap());
        let gate_open = Arc::new(Mutex::new(true));
        let gate = {
            let open = Arc::clone(&gate_open);
            Arc::new(move |_: &str, _: &str| *open.lock().unwrap()) as Gate
        };
        let relay = RelayLoop::new(ctx.clone() as Arc<dyn RuntimeContext>, api.clone() as Arc<dyn RemoteApi>, core, identity, gate, RelayConfig::default());
        relay.register(store::connection_of(origin, ALICE).unwrap());
        relay.register(store::connection_of(origin, "bob").unwrap());
        Harness { ctx, api, relay, origin: origin.into(), device, browser, bobs_browser, backend, gate_open }
    }

    /// `(generation, command keys of BROWSER)` for one account's conversation.
    fn record_key(&self, account: &str, conversation: &str) -> (u32, crate::crypto::session::SessionKeys) {
        self.record_key_for(account, conversation, BROWSER)
    }

    fn record_key_for(&self, account: &str, conversation: &str, browser: &str) -> (u32, crate::crypto::session::SessionKeys) {
        let storage = self.ctx.storage().unwrap();
        let key = record_store::current_key(&storage, Owner { origin: &self.origin, account }, conversation, "t").unwrap();
        let keys = derive_command_keys(&key.key, &self.origin, conversation, key.key_generation, browser, EPOCH).unwrap();
        (key.key_generation, keys)
    }

    /// A `capabilities.get` on `-`, sealed and signed as the browser does it.
    fn frame(&self, command_id: &str, seq: u64, target: &str, keys: &crate::crypto::session::SessionKeys, generation: u32, signer: &SigningKey) -> RelayedCommand {
        self.frame_as(BROWSER, command_id, seq, target, keys, generation, signer)
    }

    #[allow(clippy::too_many_arguments)]
    fn frame_as(&self, sender: &str, command_id: &str, seq: u64, target: &str, keys: &crate::crypto::session::SessionKeys, generation: u32, signer: &SigningKey) -> RelayedCommand {
        self.frame_in(Some(EPOCH), sender, command_id, seq, target, keys, generation, signer)
    }

    /// [`Self::frame_as`] from the page load `epoch` (`None`: a frame that carries none).
    #[allow(clippy::too_many_arguments)]
    fn frame_in(&self, epoch: Option<&str>, sender: &str, command_id: &str, seq: u64, target: &str, keys: &crate::crypto::session::SessionKeys, generation: u32, signer: &SigningKey) -> RelayedCommand {
        let now = self.ctx.now_ms();
        let inner = serde_json::json!({
            "type": "capabilities.get",
            "commandId": command_id,
            "clientRequestId": "req_relaytest_request__",
            "conversationId": "-",
            "generation": 0,
            "issuedAtMs": now,
            "expectedRevision": null,
        });
        let header = EnvelopeHeader {
            protocol_version: PROTOCOL_VERSION,
            deployment_id: self.origin.clone(),
            key_generation: generation,
            sender_id: sender.into(),
            target_id: target.into(),
            conversation_id: "-".into(),
            seq,
            expires_at_ms: now + 30_000,
            direction: Direction::BrowserToDevice,
            epoch: epoch.map(str::to_string),
        };
        let binding = CommandBinding {
            deployment_id: self.origin.clone(),
            command_id: command_id.into(),
            client_request_id: "req_relaytest_request__".into(),
            conversation_id: "-".into(),
            target_device_id: target.into(),
            generation: 0,
            seq,
            expires_at_ms: header.expires_at_ms,
        };
        let frame = seal_command(&header, &binding, &keys.browser_to_device, signer, &serde_json::to_vec(&inner).unwrap()).unwrap();
        RelayedCommand { command_id: command_id.into(), envelope: serde_json::Value::String(serde_json::to_string(&frame).unwrap()) }
    }

    fn acks(&self) -> Vec<(String, serde_json::Value)> {
        self.api
            .posts
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.path.ends_with("/ack"))
            .map(|c| (c.path.clone(), serde_json::from_slice(&c.body).unwrap()))
            .collect()
    }
}

fn open_answer(keys: &crate::crypto::session::SessionKeys, sealed: &str) -> (OuterEnvelope, serde_json::Value) {
    let outer: OuterEnvelope = serde_json::from_str(sealed).unwrap();
    let ciphertext = URL_SAFE_NO_PAD.decode(&outer.ciphertext).unwrap();
    let plain = crate::crypto::envelope::open(&keys.device_to_browser, &outer.header(), &ciphertext).unwrap();
    (outer, serde_json::from_slice(&plain).unwrap())
}

#[tokio::test]
async fn a_relayed_command_runs_through_the_core_and_its_answer_is_sealed_under_the_record_key() {
    let h = Harness::new("https://relay-a.example.com");
    let (generation, keys) = h.record_key(ALICE, "-");
    let first = h.frame("cmd_relaytest_command_01", 0, &h.device, &keys, generation, &h.browser);
    let second = h.frame("cmd_relaytest_command_02", 1, &h.device, &keys, generation, &h.browser);
    h.api.commands.lock().unwrap().extend([first, second]);
    assert_eq!(h.relay.poll_once(&h.origin, ALICE).await, PassOutcome::Ran);

    let acks = h.acks();
    assert_eq!(acks.len(), 2);
    let mut seqs = Vec::new();
    for (path, body) in &acks {
        assert!(path.starts_with(&format!("/api/agent/devices/{}/commands/cmd_relaytest_command_0", h.device)));
        assert_eq!(body["state"], "completed");
        let (outer, answer) = open_answer(&keys, body["resultEnvelope"].as_str().unwrap());
        assert_eq!(outer.direction, Direction::DeviceToBrowser);
        assert_eq!(outer.key_generation, generation);
        assert_eq!(answer["type"], "command.completed");
        seqs.push(outer.seq);
    }
    // The answers' nonces come from the persisted counter: never the same seq twice under one key.
    assert_eq!(seqs, vec![0, 1]);
    // Every request was signed as the account's device.
    assert!(h.api.posts.lock().unwrap().iter().all(|c| c.authorization.starts_with(&format!("Relay-Device {}.", h.device))));
}

/// The refusals before anything is opened — each one acknowledged `rejected` with no sealed answer.
#[tokio::test]
async fn a_relayed_command_is_refused_unless_it_is_for_this_device_from_this_accounts_browser_under_a_held_key() {
    let h = Harness::new("https://relay-b.example.com");
    let (generation, keys) = h.record_key(ALICE, "-");
    let (_, bobs_keys) = h.record_key("bob", "-");
    let stranger = SigningKey::random(&mut OsRng);
    let mut routing = h.frame("cmd_relaytest_command_10", 0, &h.device, &keys, generation, &h.browser);
    routing.command_id = "cmd_relaytest_command_99".into();
    let cases = vec![
        routing,
        // Another device named in the frame.
        h.frame("cmd_relaytest_command_11", 1, "dev_bob", &keys, generation, &h.browser),
        // Signed by a key nobody approved.
        h.frame("cmd_relaytest_command_12", 2, &h.device, &keys, generation, &stranger),
        // Sealed under another account's record key.
        h.frame("cmd_relaytest_command_13", 3, &h.device, &bobs_keys, generation, &h.browser),
        // A generation this account does not hold.
        h.frame("cmd_relaytest_command_14", 4, &h.device, &keys, generation + 5, &h.browser),
    ];
    h.api.commands.lock().unwrap().extend(cases);
    h.relay.poll_once(&h.origin, ALICE).await;
    let acks = h.acks();
    assert_eq!(acks.len(), 5);
    for (path, body) in acks {
        assert_eq!(body["state"], "rejected", "{path}");
        assert!(body.get("resultEnvelope").is_none(), "{path}");
    }
}

#[tokio::test]
async fn the_loop_asks_nothing_without_the_gate_and_stops_without_remote_access_or_its_connection() {
    let h = Harness::new("https://relay-c.example.com");
    *h.gate_open.lock().unwrap() = false;
    assert_eq!(h.relay.poll_once(&h.origin, ALICE).await, PassOutcome::Skipped);
    assert_eq!(*h.api.polls.lock().unwrap(), 0);
    *h.gate_open.lock().unwrap() = true;
    assert_eq!(h.relay.poll_once(&h.origin, ALICE).await, PassOutcome::Ran);
    *h.api.revoked.lock().unwrap() = true;
    assert_eq!(h.relay.poll_once(&h.origin, ALICE).await, PassOutcome::Stopped);
    *h.api.revoked.lock().unwrap() = false;
    remote_access::set(h.ctx.as_ref(), &h.origin, ALICE, false).unwrap();
    assert_eq!(h.relay.poll_once(&h.origin, ALICE).await, PassOutcome::Stopped);
    remote_access::set(h.ctx.as_ref(), &h.origin, ALICE, true).unwrap();
    store::remove(h.ctx.as_ref(), &h.origin, Some(ALICE)).unwrap();
    assert_eq!(h.relay.poll_once(&h.origin, ALICE).await, PassOutcome::Stopped);
}

/// Queued records go up in order through the account's device, and leave the queue on the server's 2xx.
#[tokio::test]
async fn the_outbox_drains_through_the_accounts_device() {
    let h = Harness::new("https://relay-d.example.com");
    for seq in 0..3 {
        outbox::enqueue(
            h.ctx.as_ref(),
            &h.origin,
            ALICE,
            &DeliveryEvent { conversation_id: "conv_x".into(), seq, generation: 0, kind: "event".into(), envelope: format!("e{seq}") },
        )
        .unwrap();
    }
    h.relay.poll_once(&h.origin, ALICE).await;
    let posts = h.api.posts.lock().unwrap();
    let events: Vec<&DeviceCall> = posts.iter().filter(|c| c.path == events_path(&h.device)).collect();
    assert_eq!(events.len(), 1);
    let sent: Vec<DeliveryEvent> = serde_json::from_slice(&events[0].body).unwrap();
    assert_eq!(sent.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![0, 1, 2]);
    assert!(outbox::pending(h.ctx.as_ref(), &h.origin, ALICE, 10).unwrap().is_empty());
}

/// The loop's first pass wraps the live keys of the account for its browsers that offered an
/// agreement key — and never another account's.
#[tokio::test]
async fn the_first_pass_publishes_the_accounts_keys_to_its_browsers() {
    let h = Harness::new("https://relay-e.example.com");
    let agreement = p256::SecretKey::random(&mut OsRng);
    let public = agreement.public_key();
    let payload = crate::tracker::records::crypto::agreement_claim_payload(&h.origin, BROWSER, &public).unwrap();
    let signature: p256::ecdsa::Signature = ecdsa::signature::Signer::sign(&h.browser, &payload);
    approvals::register_agreement_key(
        h.ctx.as_ref(),
        &h.origin,
        &approvals::AgreementKeyClaim {
            browser_key_id: BROWSER.into(),
            agreement_public_key: public_to_jwk(&public),
            signature: crate::crypto::keys::b64(&signature.to_bytes()),
        },
    )
    .unwrap();
    h.record_key(ALICE, "conv_alice");
    h.record_key("bob", "conv_bob");
    h.relay.poll_once(&h.origin, ALICE).await;
    let posts = h.api.posts.lock().unwrap();
    let published: Vec<&DeviceCall> = posts.iter().filter(|c| c.path == key_envelopes_path(&h.device)).collect();
    assert_eq!(published.len(), 1);
    // The server's batch shape: one item per envelope, its routing copy beside it.
    let body: serde_json::Value = serde_json::from_slice(&published[0].body).unwrap();
    for item in body.as_array().unwrap() {
        assert_eq!(item["browserKeyId"], BROWSER);
        assert_eq!(item["conversationId"], item["envelope"]["conversationId"]);
        assert_eq!(item["keyGeneration"], item["envelope"]["keyGeneration"]);
    }
    let mut conversations: Vec<String> =
        body.as_array().unwrap().iter().map(|e| e["conversationId"].as_str().unwrap().to_string()).collect();
    conversations.sort();
    assert_eq!(conversations, vec!["-".to_string(), "conv_alice".to_string()]);
    assert_eq!(h.relay.pending_key_envelopes(&h.origin, ALICE), 0);
}

/// A conversation the app has not keyed travels under the account's control key, derived over its
/// own id; once it has keys of its own, the control-derived ones no longer open it.
#[tokio::test]
async fn an_unkeyed_conversation_travels_under_the_control_key_derived_over_its_id() {
    let h = Harness::new("https://relay-f.example.com");
    let (generation, _) = h.record_key(ALICE, "-");
    let control = {
        let storage = h.ctx.storage().unwrap();
        record_store::live_key(&storage, Owner { origin: &h.origin, account: ALICE }, "-").unwrap().unwrap().key
    };
    let derived = derive_command_keys(&control, &h.origin, "conv_relaytest_unkeyed_x", generation, BROWSER, EPOCH).unwrap();
    let mut frame = h.frame("cmd_relaytest_command_20", 0, &h.device, &derived, generation, &h.browser);
    // Re-seal for the conversation (the helper seals for `-`).
    frame = reseal_for(&h, frame, "conv_relaytest_unkeyed_x", &derived, generation);
    h.api.commands.lock().unwrap().push(frame);
    h.relay.poll_once(&h.origin, ALICE).await;
    let acks = h.acks();
    assert_eq!(acks.len(), 1);
    // The conversation does not exist, so the core answers with a refusal — sealed, which proves the
    // frame opened under the derived key.
    let (_, answer) = open_answer(&derived, acks[0].1["resultEnvelope"].as_str().unwrap());
    assert_eq!(answer["conversationId"], "conv_relaytest_unkeyed_x");

    // Keyed now: the control-derived keys are refused.
    h.record_key(ALICE, "conv_relaytest_unkeyed_x");
    let late = reseal_for(&h, h.frame("cmd_relaytest_command_21", 1, &h.device, &derived, generation, &h.browser), "conv_relaytest_unkeyed_x", &derived, generation);
    h.api.commands.lock().unwrap().push(late);
    h.relay.poll_once(&h.origin, ALICE).await;
    let acks = h.acks();
    assert_eq!(acks[1].1["state"], "rejected");
    assert!(acks[1].1.get("resultEnvelope").is_none());
}

/// The helper's frame, sealed again for `conversation` (a `conversation.prompt`, so the inner names it).
fn reseal_for(h: &Harness, frame: RelayedCommand, conversation: &str, keys: &crate::crypto::session::SessionKeys, generation: u32) -> RelayedCommand {
    reseal_as(h, BROWSER, &h.device, &h.browser, frame, conversation, keys, generation)
}

#[allow(clippy::too_many_arguments)]
fn reseal_as(
    h: &Harness,
    sender: &str,
    device: &str,
    signer: &SigningKey,
    frame: RelayedCommand,
    conversation: &str,
    keys: &crate::crypto::session::SessionKeys,
    generation: u32,
) -> RelayedCommand {
    let command_id = frame.command_id.clone();
    let parsed: Frame = frame_of(&frame.envelope).unwrap();
    let now = h.ctx.now_ms();
    let inner = serde_json::json!({
        "type": "conversation.prompt",
        "commandId": command_id,
        "clientRequestId": "req_relaytest_request__",
        "conversationId": conversation,
        "generation": 0,
        "issuedAtMs": now,
        "expectedRevision": 0,
        "text": "hello",
    });
    let header = EnvelopeHeader {
        protocol_version: PROTOCOL_VERSION,
        deployment_id: h.origin.clone(),
        key_generation: generation,
        sender_id: sender.into(),
        target_id: device.into(),
        conversation_id: conversation.into(),
        seq: parsed.envelope.seq,
        expires_at_ms: now + 30_000,
        direction: Direction::BrowserToDevice,
        epoch: Some(EPOCH.into()),
    };
    let binding = CommandBinding {
        deployment_id: h.origin.clone(),
        command_id: command_id.clone(),
        client_request_id: "req_relaytest_request__".into(),
        conversation_id: conversation.into(),
        target_device_id: device.into(),
        generation: 0,
        seq: parsed.envelope.seq,
        expires_at_ms: header.expires_at_ms,
    };
    let sealed = seal_command(&header, &binding, &keys.browser_to_device, signer, &serde_json::to_vec(&inner).unwrap()).unwrap();
    RelayedCommand { command_id, envelope: serde_json::Value::String(serde_json::to_string(&sealed).unwrap()) }
}

/// A frame the server delivers twice runs once: the second ack carries the recorded answer, sealed
/// again, and the backend is not asked a second time.
#[tokio::test]
async fn a_relayed_duplicate_frame_is_answered_with_the_recorded_answer_only() {
    let h = Harness::new("https://relay-g.example.com");
    let (generation, keys) = h.record_key(ALICE, "-");
    let frame = h.frame("cmd_relaytest_command_30", 0, &h.device, &keys, generation, &h.browser);
    h.api.commands.lock().unwrap().push(frame.clone());
    h.relay.poll_once(&h.origin, ALICE).await;
    h.api.commands.lock().unwrap().push(frame);
    h.relay.poll_once(&h.origin, ALICE).await;

    assert_eq!(h.backend.runs.load(std::sync::atomic::Ordering::SeqCst), 1, "the duplicate did not run again");
    let acks = h.acks();
    assert_eq!(acks.len(), 2);
    let (first_outer, first) = open_answer(&keys, acks[0].1["resultEnvelope"].as_str().unwrap());
    let (second_outer, second) = open_answer(&keys, acks[1].1["resultEnvelope"].as_str().unwrap());
    assert_eq!(acks[1].1["state"], "completed");
    assert_eq!(second["type"], "command.completed");
    assert_eq!(second["commandId"], first["commandId"]);
    assert_eq!(second["result"], first["result"]);
    // Sealed again under a fresh counter value, never the first answer's nonce.
    assert_ne!(first_outer.seq, second_outer.seq);
}

/// Bob's approved browser, through Bob's own device, cannot drive a conversation that runs as Alice:
/// the frame opens (it is Bob's to send), and the core refuses it with `scope`.
#[tokio::test]
async fn bobs_browser_commanding_alices_conversation_over_the_relay_is_refused_scope() {
    use crate::runtime::conversations::{save_start, StartMeta};
    use crate::runtime::turns::{self, ConversationRow};
    let h = Harness::new("https://relay-h.example.com");
    let conversation = "conv_relaytest_alices_c";
    turns::create(
        h.ctx.as_ref(),
        &ConversationRow { deployment_id: h.origin.clone(), conversation_id: conversation.into(), run_path: "resident".into(), revision: 0, generation: 0 },
    )
    .unwrap();
    save_start(h.ctx.as_ref(), &h.origin, conversation, &StartMeta { principal: Some(ALICE.into()), ..StartMeta::default() }).unwrap();

    let (generation, _) = h.record_key_for("bob", "-", BOBS_BROWSER);
    let control = {
        let storage = h.ctx.storage().unwrap();
        record_store::live_key(&storage, Owner { origin: &h.origin, account: "bob" }, "-").unwrap().unwrap().key
    };
    let keys = derive_command_keys(&control, &h.origin, conversation, generation, BOBS_BROWSER, EPOCH).unwrap();
    let frame = h.frame_as(BOBS_BROWSER, "cmd_relaytest_command_40", 0, "dev_bob", &keys, generation, &h.bobs_browser);
    let frame = reseal_as(&h, BOBS_BROWSER, "dev_bob", &h.bobs_browser, frame, conversation, &keys, generation);
    h.api.commands.lock().unwrap().push(frame);
    h.relay.poll_once(&h.origin, "bob").await;

    let acks = h.acks();
    assert_eq!(acks.len(), 1);
    assert!(acks[0].0.starts_with("/api/agent/devices/dev_bob/"));
    assert_eq!(acks[0].1["state"], "rejected");
    let (_, answer) = open_answer(&keys, acks[0].1["resultEnvelope"].as_str().unwrap());
    assert_eq!(answer["type"], "command.rejected");
    assert_eq!(answer["code"], crate::runtime::protocol::reject::SCOPE);
    assert_eq!(h.backend.runs.load(std::sync::atomic::Ordering::SeqCst), 0);
}

/// Only the live generation opens a command; a retired one for a short grace after its rotation.
#[tokio::test]
async fn a_retired_generation_opens_nothing_after_its_grace() {
    let h = Harness::new("https://relay-i.example.com");
    let (old, old_keys) = h.record_key(ALICE, "-");
    {
        let storage = h.ctx.storage().unwrap();
        let now = crate::tracker::records::now_iso(h.ctx.now_ms());
        record_store::rotate(&storage, Owner { origin: &h.origin, account: ALICE }, "-", &now, record_store::RetireReason::Ordinary).unwrap();
    }
    h.api.commands.lock().unwrap().push(h.frame("cmd_relaytest_command_50", 0, &h.device, &old_keys, old, &h.browser));
    h.relay.poll_once(&h.origin, ALICE).await;
    assert_eq!(h.acks()[0].1["state"], "completed", "within the grace");

    h.ctx.advance_ms(RETIRED_GRACE.as_millis() as u64 + 1_000);
    h.api.commands.lock().unwrap().push(h.frame("cmd_relaytest_command_51", 1, &h.device, &old_keys, old, &h.browser));
    h.relay.poll_once(&h.origin, ALICE).await;
    let acks = h.acks();
    assert_eq!(acks[1].1["state"], "rejected");
    assert!(acks[1].1.get("resultEnvelope").is_none());
    // The live one still opens.
    let (live, live_keys) = h.record_key(ALICE, "-");
    assert_eq!(live, old + 1);
    h.api.commands.lock().unwrap().push(h.frame("cmd_relaytest_command_52", 0, &h.device, &live_keys, live, &h.browser));
    h.relay.poll_once(&h.origin, ALICE).await;
    assert_eq!(h.acks()[2].1["state"], "completed");
}

/// A generation a revocation retired gets no grace: the browser that kept its key is the one revoked.
#[tokio::test]
async fn a_generation_retired_by_a_revocation_opens_nothing_at_once() {
    let h = Harness::new("https://relay-n.example.com");
    let (old, old_keys) = h.record_key(ALICE, "-");
    {
        let storage = h.ctx.storage().unwrap();
        let now = crate::tracker::records::now_iso(h.ctx.now_ms());
        record_store::rotate(&storage, Owner { origin: &h.origin, account: ALICE }, "-", &now, record_store::RetireReason::Revocation).unwrap();
    }
    h.api.commands.lock().unwrap().push(h.frame("cmd_relaytest_command_90", 0, &h.device, &old_keys, old, &h.browser));
    h.relay.poll_once(&h.origin, ALICE).await;
    let acks = h.acks();
    assert_eq!(acks[0].1["state"], "rejected", "no grace after a revocation");
    assert!(acks[0].1.get("resultEnvelope").is_none());
}

/// Two browsers of one account, each at its own `seq` 0: two different key pairs, and a frame sealed
/// under one browser's keys but sent as the other is refused.
#[tokio::test]
async fn two_browsers_of_one_account_command_under_their_own_keys() {
    let h = Harness::new("https://relay-j.example.com");
    let (generation, mine) = h.record_key(ALICE, "-");
    let (_, theirs) = h.record_key_for(ALICE, "-", "brw_relaytest_second_br");
    assert_ne!(mine.browser_to_device, theirs.browser_to_device);
    h.api.commands.lock().unwrap().push(h.frame("cmd_relaytest_command_60", 0, &h.device, &theirs, generation, &h.browser));
    h.relay.poll_once(&h.origin, ALICE).await;
    assert_eq!(h.acks()[0].1["state"], "rejected", "sealed under another browser's keys");
}

/// 원격 접근 is sealed: a row written into the file by anything but `set` turns nothing on.
#[test]
fn a_remote_access_row_written_into_the_file_turns_nothing_on() {
    let ctx = InMemoryRuntimeContext::new();
    let origin = "https://relay-k.example.com";
    ctx.register_deployment(origin);
    ctx.storage()
        .unwrap()
        .conn()
        .execute(
            "INSERT INTO tracker_remote_access (origin, account_user_id, enabled_at) VALUES (?1, 'alice', '2026-12-01T00:00:00Z')",
            rusqlite::params![origin],
        )
        .unwrap();
    assert!(!remote_access::enabled(&ctx, origin, "alice"));
    remote_access::set(&ctx, origin, "alice", true).unwrap();
    assert!(remote_access::enabled(&ctx, origin, "alice"));
    // Moved to another account in place, it opens for nobody.
    ctx.storage().unwrap().conn().execute("UPDATE tracker_remote_access SET account_user_id = 'bob'", []).unwrap();
    assert!(!remote_access::enabled(&ctx, origin, "bob"));
}

/// Two page loads of one browser, each counting from `seq` 0 under its own epoch: both open, each under
/// its own keys, and each answer is sealed for its own load. A frame with no epoch, or sealed under one
/// load's keys while naming another's epoch, opens nothing.
#[tokio::test]
async fn each_page_load_commands_under_its_own_epoch_and_a_frame_without_one_is_refused() {
    let h = Harness::new("https://relay-l.example.com");
    let (generation, first_load) = h.record_key(ALICE, "-");
    let second_epoch = "c2Vjb25kcGFnZWxvYWQwMQ";
    let second_load = {
        let storage = h.ctx.storage().unwrap();
        let key = record_store::live_key(&storage, Owner { origin: &h.origin, account: ALICE }, "-").unwrap().unwrap();
        derive_command_keys(&key.key, &h.origin, "-", generation, BROWSER, second_epoch).unwrap()
    };
    assert_ne!(first_load.browser_to_device, second_load.browser_to_device);
    h.api.commands.lock().unwrap().extend([
        h.frame("cmd_relaytest_command_70", 0, &h.device, &first_load, generation, &h.browser),
        h.frame_in(Some(second_epoch), BROWSER, "cmd_relaytest_command_71", 0, &h.device, &second_load, generation, &h.browser),
        h.frame_in(None, BROWSER, "cmd_relaytest_command_72", 1, &h.device, &first_load, generation, &h.browser),
        h.frame_in(Some(second_epoch), BROWSER, "cmd_relaytest_command_73", 1, &h.device, &first_load, generation, &h.browser),
    ]);
    h.relay.poll_once(&h.origin, ALICE).await;
    let acks = h.acks();
    assert_eq!(acks.len(), 4);
    assert_eq!(acks[0].1["state"], "completed");
    assert_eq!(acks[1].1["state"], "completed");
    let (first_outer, _) = open_answer(&first_load, acks[0].1["resultEnvelope"].as_str().unwrap());
    let (second_outer, _) = open_answer(&second_load, acks[1].1["resultEnvelope"].as_str().unwrap());
    assert_eq!(first_outer.epoch.as_deref(), Some(EPOCH));
    assert_eq!(second_outer.epoch.as_deref(), Some(second_epoch));
    for (path, body) in &acks[2..] {
        assert_eq!(body["state"], "rejected", "{path}");
        assert!(body.get("resultEnvelope").is_none(), "{path}");
    }
}

/// Within one page load the seq moves forward: a new command at a seq already used is refused, while
/// the server re-delivering a handled command is still answered from its record.
#[tokio::test]
async fn a_new_command_at_a_used_seq_of_one_page_load_is_refused() {
    let h = Harness::new("https://relay-m.example.com");
    let (generation, keys) = h.record_key(ALICE, "-");
    let first = h.frame("cmd_relaytest_command_80", 3, &h.device, &keys, generation, &h.browser);
    h.api.commands.lock().unwrap().extend([
        first.clone(),
        h.frame("cmd_relaytest_command_81", 3, &h.device, &keys, generation, &h.browser),
        h.frame("cmd_relaytest_command_82", 2, &h.device, &keys, generation, &h.browser),
        first,
        h.frame("cmd_relaytest_command_83", 4, &h.device, &keys, generation, &h.browser),
    ]);
    h.relay.poll_once(&h.origin, ALICE).await;
    let states: Vec<_> = h.acks().iter().map(|(_, body)| body["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states, ["completed", "rejected", "rejected", "completed", "completed"]);
    assert_eq!(h.backend.runs.load(std::sync::atomic::Ordering::SeqCst), 2, "the redelivery did not run again");
}
