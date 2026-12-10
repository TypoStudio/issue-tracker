//! The cross-language vectors of `protocol/tracker/fixtures/{sas,records}/` (v1 `tests/record_keys.rs`):
//! written by this build with `RELAY_REGEN_FIXTURES=1`, compared with the files otherwise. The web reads
//! the same bytes (`web/src/agent/relay/tracker/records.test.ts`, `remoteDouble.ts`), so a drift on
//! either side fails one of the two tests with a name that says which side moved (CLAUDE.md desktop
//! rule 4).

use std::path::{Path, PathBuf};

use p256::SecretKey;

use super::crypto::{self as records, AppAgreementKey, RecordHeader, RecordKey, RecordKind, NAME_RECORD_AGREEMENT};
use crate::crypto::device_identity::{key_fingerprint, DeviceIdentity};
use crate::crypto::envelope::{self, EnvelopeHeader};
use crate::crypto::session::Direction;
use crate::crypto::keys::{b64, public_to_jwk, secret_to_jwk, PrivateJwk};
use crate::crypto::PROTOCOL_VERSION;
use crate::storage::secrets::{InMemorySecretStore, SecretScope, SecretStore, NAME_DEVICE_IDENTITY};

pub const DEPLOYMENT_A: &str = "https://issue.example-a.test";
pub const DEPLOYMENT_B: &str = "https://issue.example-b.test";
pub const BROWSER_KEY_ID: &str = "brw_19CAqY3_VUp3r-nz-R9mxA";
pub const DEVICE_ID: &str = "dev_5BsJZSPshSbKBs11uZRzuQ";

pub fn fixtures_dir(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../protocol/tracker/fixtures").join(name)
}

fn regen() -> bool {
    std::env::var("RELAY_REGEN_FIXTURES").as_deref() == Ok("1")
}

/// Compares one built fixture with the file on disk, or writes it when regenerating.
pub fn pin(dir: &Path, name: &str, built: serde_json::Value) {
    let path = dir.join(format!("{name}.json"));
    let text = format!("{}\n", serde_json::to_string_pretty(&built).expect("json"));
    if regen() {
        std::fs::create_dir_all(dir).expect("fixture dir");
        std::fs::write(&path, &text).expect("write fixture");
        return;
    }
    let on_disk = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path:?}: {e} — run with RELAY_REGEN_FIXTURES=1"));
    let on_disk: serde_json::Value = serde_json::from_str(&on_disk).expect("fixture is json");
    assert_eq!(on_disk, built, "{name} drifted from this build — the browser reads these bytes");
}

/// A device identity from a fixed scalar, so the fixtures are reproducible.
pub fn seeded_identity(fill: u8) -> (DeviceIdentity, PrivateJwk) {
    let secret = SecretKey::from_slice(&[fill; 32]).expect("valid scalar");
    let store = InMemorySecretStore::new();
    store.put(SecretScope::App, NAME_DEVICE_IDENTITY, &b64(&secret.to_bytes())).expect("seed");
    (DeviceIdentity::load_or_create(&store).expect("identity"), secret_to_jwk(&secret))
}

pub fn seeded_agreement(fill: u8) -> (AppAgreementKey, PrivateJwk) {
    let secret = SecretKey::from_slice(&[fill; 32]).expect("valid scalar");
    let store = InMemorySecretStore::new();
    store.put(SecretScope::App, NAME_RECORD_AGREEMENT, &b64(&secret.to_bytes())).expect("seed");
    (AppAgreementKey::load_or_create(&store).expect("agreement"), secret_to_jwk(&secret))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `sas/` — the confirmation code, computed here and recomputed by the browser. The substituted
/// browser key is the case that matters: two different numbers, and the person refuses.
#[test]
fn the_sas_fixtures_match_what_this_build_produces() {
    let dir = fixtures_dir("sas");
    let (identity, device_private) = seeded_identity(0x11);
    let device_public = identity.public_key();
    let cases: [(&str, &str, &str, u8); 3] = [
        ("sas-baseline", DEPLOYMENT_A, "pair_eBDSuDrJ2V6vMAmsykyHJg", 0x22),
        ("sas-substituted-browser-key", DEPLOYMENT_A, "pair_eBDSuDrJ2V6vMAmsykyHJg", 0x33),
        ("sas-other-deployment", DEPLOYMENT_B, "pair_eBDSuDrJ2V6vMAmsykyHJg", 0x22),
    ];
    let mut codes = Vec::new();
    for (name, deployment, pairing, browser_fill) in cases {
        let browser_secret = SecretKey::from_slice(&[browser_fill; 32]).expect("valid scalar");
        let browser_public = browser_secret.public_key();
        let code = crate::tracker::server::signing::sas_code(deployment, pairing, &browser_public, &device_public).expect("code");
        codes.push(code.clone());
        pin(
            &dir,
            name,
            serde_json::json!({
                "label": format!("SAS for {deployment} / {pairing}"),
                "deploymentId": deployment,
                "pairingId": pairing,
                "browserPrivateJwk": secret_to_jwk(&browser_secret),
                "browserPublicJwk": public_to_jwk(&browser_public),
                "devicePrivateJwk": device_private,
                "devicePublicJwk": identity.public_jwk(),
                "confirmCode": code,
                "browserFingerprint": key_fingerprint(&browser_public),
                "deviceFingerprint": key_fingerprint(&device_public),
            }),
        );
    }
    assert_ne!(codes[0], codes[1], "a substituted browser key must not produce the same code");
    assert_ne!(codes[0], codes[2], "another deployment must not share a code (D8)");
}

/// `records/` — one key envelope and the records it opens, with the command keys one browser's relayed
/// commands travel under.
#[test]
fn the_record_fixtures_match_what_this_build_produces() {
    let dir = fixtures_dir("records");
    let (identity, device_private) = seeded_identity(0x11);
    let (agreement, agreement_private) = seeded_agreement(0x44);
    let browser_identity = SecretKey::from_slice(&[0x22; 32]).expect("scalar");
    let browser_agreement = SecretKey::from_slice(&[0x55; 32]).expect("scalar");
    let record_key = RecordKey::from_bytes(&[0x66; 32]).expect("32 bytes");
    let generation = 3u32;

    let envelope = records::wrap_record_key_with_nonce(
        &agreement,
        identity.signing_key(),
        DEPLOYMENT_A,
        "conv_1",
        generation,
        BROWSER_KEY_ID,
        &browser_agreement.public_key(),
        &record_key,
        [0x77; 12],
    )
    .expect("wrap");
    let reopened = records::unwrap_record_key(&browser_agreement, &identity.verifying_key(), DEPLOYMENT_A, BROWSER_KEY_ID, &envelope).expect("unwrap");
    assert_eq!(reopened.as_bytes(), record_key.as_bytes());
    // The same key wrapped for the control envelope `-`, which a relayed control command travels
    // under (the web's relay double serves it for `-`). In the app `-` has a key of its own; one key
    // keeps the double's sealed records to one fixture.
    let control_envelope = records::wrap_record_key_with_nonce(
        &agreement,
        identity.signing_key(),
        DEPLOYMENT_A,
        "-",
        generation,
        BROWSER_KEY_ID,
        &browser_agreement.public_key(),
        &record_key,
        [0x78; 12],
    )
    .expect("wrap");

    pin(
        &dir,
        "key-envelope",
        serde_json::json!({
            "label": "one record key wrapped for one approved browser and signed by the app",
            "deploymentId": DEPLOYMENT_A,
            "browserKeyId": BROWSER_KEY_ID,
            "recordKey": b64(record_key.as_bytes()),
            "appIdentityPrivateJwk": device_private,
            "appIdentityPublicJwk": identity.public_jwk(),
            "appAgreementPrivateJwk": agreement_private,
            "browserIdentityPublicJwk": public_to_jwk(&browser_identity.public_key()),
            "browserAgreementPrivateJwk": secret_to_jwk(&browser_agreement),
            "browserAgreementPublicJwk": public_to_jwk(&browser_agreement.public_key()),
            "envelope": envelope,
            "controlEnvelope": control_envelope,
        }),
    );

    // Fixed salts so the file is reproducible; the app draws a fresh one for every seal.
    let event_header = RecordHeader {
        protocol_version: PROTOCOL_VERSION,
        deployment_id: DEPLOYMENT_A.into(),
        conversation_id: "conv_1".into(),
        key_generation: generation,
        execution_generation: 2,
        seq: 7,
        kind: RecordKind::Event,
        salt: b64(&[0x88; records::RECORD_SALT_LEN]),
    };
    let snapshot_header =
        RecordHeader { kind: RecordKind::Snapshot, salt: b64(&[0x99; records::RECORD_SALT_LEN]), ..event_header.clone() };
    let event_plain = br#"{"kind":"turn.ended","turnId":"turn_1"}"#;
    let snapshot_plain = br#"{"kind":"conversation.snapshot","revision":4}"#;
    // The page load's command epoch, fixed here; the browser draws 16 random bytes per load.
    let command_epoch = b64(&[0xaa; records::COMMAND_EPOCH_LEN]);
    let command_keys =
        records::derive_command_keys(&record_key, DEPLOYMENT_A, "conv_1", generation, BROWSER_KEY_ID, &command_epoch).expect("derive");
    // One answer the app seals to that load: the epoch is in its AAD as well as in its keys.
    let answer_header = EnvelopeHeader {
        protocol_version: PROTOCOL_VERSION,
        deployment_id: DEPLOYMENT_A.into(),
        key_generation: generation,
        sender_id: DEVICE_ID.into(),
        target_id: BROWSER_KEY_ID.into(),
        conversation_id: "conv_1".into(),
        seq: 0,
        expires_at_ms: 1_789_000_060_000,
        direction: Direction::DeviceToBrowser,
        epoch: Some(command_epoch.clone()),
    };
    let answer_plain = br#"{"type":"command.completed","conversationId":"conv_1"}"#;
    let answer_ct = envelope::seal(&command_keys.device_to_browser, &answer_header, answer_plain).expect("seal answer");
    pin(
        &dir,
        "sealed-records",
        serde_json::json!({
            "label": "an event and a snapshot at one seq, each sealed under its own key derived from one record key",
            "deploymentId": DEPLOYMENT_A,
            "browserKeyId": BROWSER_KEY_ID,
            "recordKey": b64(record_key.as_bytes()),
            "event": {
                "header": event_header,
                "plaintext": String::from_utf8_lossy(event_plain),
                "aadHex": hex(&event_header.aad().expect("aad")),
                "subkeyHex": hex(&records::record_subkey(&record_key, &event_header).expect("subkey")),
                "nonceHex": hex(&event_header.nonce()),
                "ciphertext": b64(&records::seal_record(&record_key, &event_header, event_plain).expect("seal")),
            },
            "snapshot": {
                "header": snapshot_header,
                "plaintext": String::from_utf8_lossy(snapshot_plain),
                "aadHex": hex(&snapshot_header.aad().expect("aad")),
                "subkeyHex": hex(&records::record_subkey(&record_key, &snapshot_header).expect("subkey")),
                "nonceHex": hex(&snapshot_header.nonce()),
                "ciphertext": b64(&records::seal_record(&record_key, &snapshot_header, snapshot_plain).expect("seal")),
            },
            "commandEpoch": command_epoch,
            "commandKeys": {
                "deviceToBrowser": b64(&command_keys.device_to_browser),
                "browserToDevice": b64(&command_keys.browser_to_device),
            },
            "commandAnswer": {
                "header": answer_header,
                "plaintext": String::from_utf8_lossy(answer_plain),
                "aadHex": hex(&answer_header.aad().expect("aad")),
                "ciphertext": b64(&answer_ct),
            },
        }),
    );
    assert_ne!(event_header.nonce(), snapshot_header.nonce());
    assert_ne!(
        records::record_subkey(&record_key, &event_header).expect("subkey"),
        records::record_subkey(&record_key, &snapshot_header).expect("subkey")
    );
}
