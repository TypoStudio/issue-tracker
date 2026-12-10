//! What this computer signs for a tracker server (IST-122 T3) — ported from the v1 app's
//! `desktop/src-tauri/src/crypto/device_identity.rs` (`sign_enrollment`, `sas_code`,
//! `sign_pairing_poll`, `device_key_id`) and `auth/lease.rs` (`devauth_payload`,
//! `device_auth_header`). The base's identity key (`crypto::device_identity::DeviceIdentity`) signs;
//! the payloads are the tracker server's contract (`api/src/services/relayDeviceService.js`), so they
//! live here and not in the base.
//!
//! Four payloads, each under its own label so a signature made for one can never be presented as
//! another: the enrolment proposal (`SITKRELAY-ENROLL-v2`), the six-digit code both ends derive
//! (`SITKRELAY-SAS-v1`, kept because the enrolment signature covers it), the collection of a
//! proposal's result (`SITKRELAY-PAIRPOLL-v1`) and every later request as the device
//! (`SITKRELAY-DEVAUTH-v2`). `lp` is the base's length prefix (`crypto::wire::put_bytes`).

use ecdsa::signature::Signer;
use sha2::{Digest, Sha256};

use crate::crypto::device_identity::DeviceIdentity;
use crate::crypto::keys::{b64, public_sec1};
use crate::crypto::wire::{put_bytes, WireError};

/// `ENROLL_LABEL ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(confirmCode) ‖ lp(browserKeyId) ‖
/// lp(browserPub SEC1)`.
pub const ENROLL_LABEL: &[u8] = b"SITKRELAY-ENROLL-v2";
/// `SHA-256(SAS_LABEL ‖ lp(deploymentId) ‖ lp(pairingId) ‖ lp(browserPub SEC1) ‖ lp(devicePub SEC1))`.
pub const SAS_LABEL: &[u8] = b"SITKRELAY-SAS-v1";
/// `PAIRPOLL_LABEL ‖ lp(deploymentOrigin) ‖ lp(pairingId) ‖ lp(deviceKeyId) ‖ lp(tsMs) ‖
/// lp(method) ‖ lp(path)`.
pub const PAIRPOLL_LABEL: &[u8] = b"SITKRELAY-PAIRPOLL-v1";
/// `DEVAUTH_LABEL ‖ lp(deploymentOrigin) ‖ lp(deviceId) ‖ lp(tsMs) ‖ lp(method) ‖ lp(path) ‖
/// lp(sha256(body))`.
pub const DEVAUTH_LABEL: &[u8] = b"SITKRELAY-DEVAUTH-v2";

/// How many decimal digits the derived code has.
pub const SAS_DIGITS: u32 = 6;

fn sign(identity: &DeviceIdentity, payload: &[u8]) -> [u8; 64] {
    let signature: p256::ecdsa::Signature = Signer::sign(identity.signing_key(), payload);
    signature.to_bytes().into()
}

/// The enrolment payload. Public so a test builds the same bytes the server does.
pub fn enrollment_payload(
    deployment_origin: &str,
    pairing_id: &str,
    confirm_code: &str,
    browser_key_id: &str,
    browser_public: &p256::PublicKey,
) -> Result<Vec<u8>, WireError> {
    let mut out = ENROLL_LABEL.to_vec();
    put_bytes(&mut out, deployment_origin.as_bytes())?;
    put_bytes(&mut out, pairing_id.as_bytes())?;
    put_bytes(&mut out, confirm_code.as_bytes())?;
    put_bytes(&mut out, browser_key_id.as_bytes())?;
    put_bytes(&mut out, &public_sec1(browser_public))?;
    Ok(out)
}

/// Proves to the server that this computer holds the key it proposes, and saw this pairing, this
/// browser key id and this browser public key on this server.
pub fn sign_enrollment(
    identity: &DeviceIdentity,
    deployment_origin: &str,
    pairing_id: &str,
    confirm_code: &str,
    browser_key_id: &str,
    browser_public: &p256::PublicKey,
) -> Result<[u8; 64], WireError> {
    let payload = enrollment_payload(deployment_origin, pairing_id, confirm_code, browser_key_id, browser_public)?;
    Ok(sign(identity, &payload))
}

/// The six digits both ends derive from the pairing and both public keys. A server window hands its
/// key over IPC, so nobody compares them here; they are what the enrolment signature covers.
pub fn sas_code(
    deployment_id: &str,
    pairing_id: &str,
    browser_public: &p256::PublicKey,
    device_public: &p256::PublicKey,
) -> Result<String, WireError> {
    let mut payload = SAS_LABEL.to_vec();
    put_bytes(&mut payload, deployment_id.as_bytes())?;
    put_bytes(&mut payload, pairing_id.as_bytes())?;
    put_bytes(&mut payload, &public_sec1(browser_public))?;
    put_bytes(&mut payload, &public_sec1(device_public))?;
    let digest = Sha256::digest(&payload);
    let head = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]);
    Ok(format!("{:0width$}", head % 10u32.pow(SAS_DIGITS), width = SAS_DIGITS as usize))
}

/// The full name a proposal is filed under: `dk_` ‖ base64url(SHA-256(SEC1)).
pub fn device_key_id(public: &p256::PublicKey) -> String {
    format!("dk_{}", b64(&Sha256::digest(public_sec1(public))))
}

/// The collection payload.
pub fn pairpoll_payload(
    deployment_origin: &str,
    pairing_id: &str,
    device_key_id: &str,
    ts_ms: i64,
    method: &str,
    path: &str,
) -> Result<Vec<u8>, WireError> {
    let mut out = PAIRPOLL_LABEL.to_vec();
    put_bytes(&mut out, deployment_origin.as_bytes())?;
    put_bytes(&mut out, pairing_id.as_bytes())?;
    put_bytes(&mut out, device_key_id.as_bytes())?;
    put_bytes(&mut out, ts_ms.to_string().as_bytes())?;
    put_bytes(&mut out, method.as_bytes())?;
    put_bytes(&mut out, path.as_bytes())?;
    Ok(out)
}

/// `Relay-Pairing <deviceKeyId>.<tsMs>.<sig>` for one call about one pairing — fresh per request,
/// because the timestamp is inside the signature.
pub fn pairing_header(
    identity: &DeviceIdentity,
    deployment_origin: &str,
    pairing_id: &str,
    device_key_id: &str,
    ts_ms: i64,
    method: &str,
    path: &str,
) -> Result<String, WireError> {
    let payload = pairpoll_payload(deployment_origin, pairing_id, device_key_id, ts_ms, method, path)?;
    Ok(format!("Relay-Pairing {device_key_id}.{ts_ms}.{}", b64(&sign(identity, &payload))))
}

/// The device-request payload. `body` is the exact bytes sent; no body hashes the empty string.
pub fn devauth_payload(
    deployment_origin: &str,
    device_id: &str,
    ts_ms: i64,
    method: &str,
    path: &str,
    body: &[u8],
) -> Result<Vec<u8>, WireError> {
    let mut out = DEVAUTH_LABEL.to_vec();
    put_bytes(&mut out, deployment_origin.as_bytes())?;
    put_bytes(&mut out, device_id.as_bytes())?;
    put_bytes(&mut out, ts_ms.to_string().as_bytes())?;
    put_bytes(&mut out, method.as_bytes())?;
    put_bytes(&mut out, path.as_bytes())?;
    put_bytes(&mut out, Sha256::digest(body).as_slice())?;
    Ok(out)
}

/// `Relay-Device <deviceId>.<tsMs>.<sig>`: the credential of every request this computer makes as a
/// registered device. No token — the signature over these six fields is the credential.
pub fn device_auth_header(
    identity: &DeviceIdentity,
    deployment_origin: &str,
    device_id: &str,
    ts_ms: i64,
    method: &str,
    path: &str,
    body: &[u8],
) -> Result<String, WireError> {
    let payload = devauth_payload(deployment_origin, device_id, ts_ms, method, path, body)?;
    Ok(format!("Relay-Device {device_id}.{ts_ms}.{}", b64(&sign(identity, &payload))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::keys::{jwk_to_public, public_to_jwk, PrivateJwk};
    use crate::storage::secrets::{InMemorySecretStore, SecretScope};

    fn identity() -> DeviceIdentity {
        DeviceIdentity::load_or_create(&InMemorySecretStore::new()).expect("identity")
    }

    fn browser() -> p256::PublicKey {
        p256::SecretKey::random(&mut rand_core::OsRng).public_key()
    }

    /// The vectors in `protocol/tracker/fixtures/devauth/` (moved from the v1 app, which the api's
    /// `relayLease.test.js` verifies): the payload bytes and the whole header, byte for byte — the
    /// signature is RFC 6979, so the same key and payload give the same bytes.
    #[test]
    fn the_device_header_is_the_one_the_shared_vectors_hold() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../protocol/tracker/fixtures/devauth");
        let mut seen = 0;
        for entry in std::fs::read_dir(&dir).expect("the devauth vectors") {
            let path = entry.expect("entry").path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            let s = |k: &str| v[k].as_str().unwrap_or_else(|| panic!("{k} in {}", path.display())).to_string();
            let ts = v["tsMs"].as_i64().unwrap();
            let payload = devauth_payload(&s("deploymentOrigin"), &s("deviceId"), ts, &s("method"), &s("path"), s("body").as_bytes()).unwrap();
            assert_eq!(hex(&payload), s("payloadHex"), "{}", path.display());

            let private: PrivateJwk = serde_json::from_value(v["privateJwk"].clone()).unwrap();
            let store = InMemorySecretStore::new();
            let scalar = crate::crypto::keys::jwk_to_secret(&private).expect("the vector's scalar");
            crate::storage::secrets::SecretStore::put(&store, SecretScope::App, "device-identity", &b64(&scalar.to_bytes()))
                .unwrap();
            let identity = DeviceIdentity::load_or_create(&store).expect("the vector's key");
            assert_eq!(public_to_jwk(&identity.public_key()), serde_json::from_value(v["publicJwk"].clone()).unwrap());
            let header = device_auth_header(&identity, &s("deploymentOrigin"), &s("deviceId"), ts, &s("method"), &s("path"), s("body").as_bytes()).unwrap();
            assert_eq!(header, s("authorization"), "{}", path.display());
            seen += 1;
        }
        assert!(seen >= 3, "{seen} vectors");
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn the_enrollment_signature_binds_every_field() {
        use ecdsa::signature::Verifier;
        let identity = identity();
        let key = identity.verifying_key();
        let b = browser();
        let sig = sign_enrollment(&identity, "https://a.test", "pair_1", "428913", "brw_1", &b).unwrap();
        let verify = |origin: &str, pairing: &str, code: &str, brw: &str, pk: &p256::PublicKey| {
            let payload = enrollment_payload(origin, pairing, code, brw, pk).unwrap();
            key.verify(&payload, &p256::ecdsa::Signature::from_slice(&sig).unwrap()).is_ok()
        };
        assert!(verify("https://a.test", "pair_1", "428913", "brw_1", &b));
        assert!(!verify("https://b.test", "pair_1", "428913", "brw_1", &b));
        assert!(!verify("https://a.test", "pair_2", "428913", "brw_1", &b));
        assert!(!verify("https://a.test", "pair_1", "428914", "brw_1", &b));
        assert!(!verify("https://a.test", "pair_1", "428913", "brw_2", &b));
        assert!(!verify("https://a.test", "pair_1", "428913", "brw_1", &browser()), "the key is bound");
    }

    #[test]
    fn the_code_is_six_digits_and_depends_on_both_keys() {
        let (device, b) = (identity().public_key(), browser());
        let code = sas_code("https://a.test", "pair_1", &b, &device).unwrap();
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(code, sas_code("https://a.test", "pair_1", &b, &device).unwrap());
        assert_ne!(code, sas_code("https://a.test", "pair_1", &browser(), &device).unwrap());
    }

    #[test]
    fn the_labels_keep_the_signatures_apart() {
        let labels = [ENROLL_LABEL, SAS_LABEL, PAIRPOLL_LABEL, DEVAUTH_LABEL];
        for (i, a) in labels.iter().enumerate() {
            for b in &labels[i + 1..] {
                assert_ne!(a, b);
            }
        }
        let key = identity().public_key();
        let id = device_key_id(&key);
        assert!(id.starts_with("dk_") && id.len() == 46, "{id}");
        assert_eq!(jwk_to_public(&public_to_jwk(&key)).map(|k| device_key_id(&k)).ok(), Some(id));
    }
}
