//! Record keys and per-recipient key envelopes (RLY-4-4, design §7.2 fourth paragraph, C4).
//!
//! > 통신용 세션 키와 보관 기록용 키는 분리한다. 서버에 보관하는 대화·첨부는 대화와 키 세대별 키로
//! > 암호화하고, 기록 열람을 승인한 각 브라우저의 검증된 키에만 키를 암호화하여 전달한다. …
//! > 앱은 키 전달·브라우저 승인 범위를 서명 등으로 인증하고 수신자가 검증한다.
//!
//! Three distinct things live here, and the reason they are separate is the reason the design asks
//! for record keys at all:
//!
//! 1. **The record key** — 32 random bytes per `(deployment, conversation, keyGeneration)`, made by
//!    the app and never derived from anything. Everything the app uploads for that conversation and
//!    generation is sealed under it. A session key would be the wrong tool: it lasts one handshake,
//!    both peers can recompute it from a transcript, and it dies when the socket does, whereas the
//!    server keeps records for as long as the user shares the conversation.
//!
//! 2. **The key envelope** — the record key wrapped for exactly one approved browser, with ECDH
//!    P-256 against a long-term **app agreement key** plus HKDF-SHA256 and AES-256-GCM, and the
//!    whole thing signed by the app's ECDSA identity key. The signature is what design §7.2's last
//!    clause asks for: the recipient checks who wrapped it, so a relay that invents an envelope
//!    gets nowhere even though it is the one delivering them.
//!
//! 3. **The generation** — revocation does not re-wrap anything. It stops producing envelopes for
//!    the revoked browser and moves the conversation to a new generation, so that everything written
//!    *after* the revocation is under a key the revoked browser never held. What it already
//!    downloaded is gone (design §7.2: "이미 내려받은 평문·과거 키는 원격으로 회수할 수 없다").
//!
//! ## Why the app needs a second long-term key
//!
//! The identity key is ECDSA and cannot do ECDH — the two are different algorithms over the same
//! curve, and using one key for both is the kind of cross-algorithm reuse that turns a signature
//! oracle into a decryption oracle. So there is a separate long-term P-256 **agreement** key under
//! `SecretScope::App` / `record-agreement`, in the same credential store and with the same rule:
//! no file fallback (design §7.2).
//!
//! ## Why the *browser* keeps a long-term agreement key, having just stopped keeping one
//!
//! RLY-4-1 결함 6 removed the browser's persisted *session* agreement key, because keeping it meant
//! a profile compromised later could recompute every past session key from the device's
//! in-the-clear ephemeral public keys. That argument is about traffic. It does not transfer to
//! records: a record at rest on the server must still be openable by this browser after a reload,
//! which is precisely what forward secrecy denies. So the browser holds one long-term,
//! non-extractable agreement key **for record keys only**, and the honest statement of the property
//! is: forward secrecy for the transport, none for at-rest record access, by design. The
//! distinction is written down in `docs/relay-crypto-decision.md` § 기록 키 (RLY-4-4).
//!
//! ## Nonces, and why no key ever sees one twice
//!
//! AES-GCM's one requirement is per key: a `(key, nonce)` pair must never seal two different
//! plaintexts. The v1 layout sealed every record of a conversation generation directly under the
//! record key with the nonce `u32(kind tag) ‖ u64(seq)`, and rested on "`seq` never repeats". That
//! invariant was false three ways: `seq` restarts with every execution generation while the record key
//! generation does not move; a re-share re-seals the snapshot at the `seq` it already used; and every
//! attachment's chunks counted `0, 1, …` under the same key. v2 (`SITKRELAY-REC-v2`) stops relying on
//! a counter at all — **nothing is sealed under the record key itself**. Each use gets a key of its own:
//!
//!  - **A record** (event or snapshot) is sealed under [`record_subkey`], an HKDF of the record key over
//!    `(deployment, conversation, keyGeneration, executionGeneration, kind, salt)`, where `salt` is 16
//!    fresh random bytes per seal and travels in the header. Two seals share a subkey only if they drew
//!    the same 128-bit salt, so the nonce `u32(kind tag) ‖ u64(seq)` under it is used once whatever
//!    `seq` does. The execution generation is in the transcript and in the associated data, so an event
//!    cannot be replayed into another execution generation at the same `seq` either.
//!  - **An attachment** is sealed under [`attachment_key`], an HKDF of the record key over
//!    `(deployment, conversation, keyGeneration, attachmentId, salt)`, where `salt` is 16 fresh random
//!    bytes per sealed object, carried in the object's header. Its chunks are numbered `0..n` under
//!    that key alone. Sealing one id twice — a re-share of the same file, or of a file that changed —
//!    draws a second salt and so a second key, so nothing rests on ids never repeating.
//!  - **Commands** use a pair of keys derived per sending browser *and per page load*
//!    ([`derive_command_keys`]), their own §2.1 envelope nonce `u32(1|2) ‖ u64(seq)`. The browser's key
//!    id and a 16-byte random **command epoch** it draws per page load are in the derivation (and the
//!    epoch in both directions' AAD), so the browser's `seq` counter only has to live as long as the
//!    page: a reload, a second tab or a share-off never resumes a counter under a key it already
//!    used. The app's answers go under the same pair with a counter persisted per key generation
//!    (`store::take_command_seq`), which never repeats a value under any pair derived from it.
//!
//! The kind tags (3 event, 4 snapshot, 5 attachment chunk; 1 and 2 are the session directions) are
//! kept as a reading aid — a captured nonce says which layer made it — not as what separates nonces.
//!
//! The envelope's nonce is **random**, not a counter. A wrap key is derived per
//! `(deployment, conversation, generation, browser, both agreement keys)` and exactly one record key
//! is ever sealed under it, so a counter would be a constant — and a constant nonce is an invariant
//! somebody has to keep true forever. Twelve random bytes need no invariant.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::aead::consts::U12;
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use p256::ecdsa::{SigningKey, VerifyingKey};
use p256::{PublicKey, SecretKey};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::crypto::keys::{b64, jwk_to_public, public_sec1, public_to_jwk, unb64, KeyError, PublicJwk};
use crate::crypto::session::{shared_secret, SessionKeys};
use crate::crypto::wire::{
    put_bytes, put_u32, put_u64, put_u8, WireError, KEY_INFO_BROWSER_TO_DEVICE, KEY_INFO_DEVICE_TO_BROWSER,
};
use crate::crypto::PROTOCOL_VERSION;
use crate::storage::secrets::{SecretError, SecretScope, SecretStore};

/// Associated data label of a sealed record, **v2**: the layout gained the execution generation and
/// the per-seal salt (see the module note). Mirrors `records.ts`.
pub const RECORD_AAD_LABEL: &[u8] = b"SITKRELAY-REC-v2";

/// HKDF info and salt label for wrapping a record key for one recipient browser (RLY-4-4). The
/// records are the tracker's, so their labels live here rather than in the base's wire module.
pub const RECORD_WRAP_LABEL: &[u8] = b"SITKRELAY-RECWRAP-v1";

/// Associated data and signing label for a per-recipient key envelope (RLY-4-4).
pub const RECORD_ENVELOPE_LABEL: &[u8] = b"SITKRELAY-RECENV-v1";

/// What a browser signs with its long-term identity key to claim a record-agreement public key
/// (RLY-4-4): `lp(deploymentId) ‖ lp(browserKeyId) ‖ lp(browserAgreePub SEC1)`. Without it the app
/// would be wrapping record keys for whatever public key the deployment server offered, which is
/// the auto-trust design §7.2 forbids.
pub const RECORD_AGREEMENT_LABEL: &[u8] = b"SITKRELAY-RECAGREE-v1";

/// HKDF salt and info label of a record's own key ([`record_subkey`]).
pub const RECORD_SUBKEY_LABEL: &[u8] = b"SITKRELAY-RECSUB-v1";

/// HKDF salt label of the command keys, **v3**: the transcript gained the sender's command epoch (v2
/// added the sending browser's key id).
pub const RECORD_COMMAND_LABEL: &[u8] = b"SITKRELAY-RECCMD-v3";

/// Random bytes of a browser's command epoch (base64url, 22 characters on the wire).
pub const COMMAND_EPOCH_LEN: usize = 16;

/// Associated data label of one attachment chunk.
pub const ATTACHMENT_AAD_LABEL: &[u8] = b"SITKRELAY-ATT-v1";

/// HKDF salt and info label of one attachment's key ([`attachment_key`]), **v2**: the transcript gained
/// the object's salt.
pub const ATTACHMENT_KEY_LABEL: &[u8] = b"SITKRELAY-ATTKEY-v2";

/// Random bytes of a sealed object's salt (raw in the object header, base64url in the transcript).
pub const ATTACHMENT_SALT_LEN: usize = 16;

/// Random bytes of a record's salt (base64url, 22 characters on the wire).
pub const RECORD_SALT_LEN: usize = 16;

/// The credential-store entry (`SecretScope::App`) of the app's record agreement key — beside the
/// device identity key, under its own name (v1 `storage::secrets::NAME_RECORD_AGREEMENT`).
pub const NAME_RECORD_AGREEMENT: &str = "record-agreement";

/// A record key is an AES-256 key: 32 bytes, nothing else.
pub const RECORD_KEY_LEN: usize = 32;

/// What a sealed record is. The value is in the associated data, in the record's key derivation, and
/// in the nonce tag.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecordKind {
    /// One runtime event. `seq` is its `inner.seq`.
    Event,
    /// A conversation snapshot. `seq` is the highest event `seq` it covers. Re-sealing one at the
    /// same `seq` is safe: every seal draws its own salt, and so its own key (module note).
    Snapshot,
    /// RLY-4-6 — one chunk of one encrypted attachment, nonce `u32(5) ‖ u64(chunkIndex)` under the
    /// attachment's own key. Never sealed through [`seal_record`]: it goes through
    /// [`seal_attachment_chunk`] and its [`AttachmentChunkHeader`]. The tag is allocated here, where
    /// the other tags are.
    Attachment,
}

impl RecordKind {
    /// The first four nonce bytes. 1 and 2 belong to the session directions
    /// (`crypto::session::Direction::tag`), so this layer starts at 3.
    pub fn nonce_tag(self) -> u32 {
        match self {
            RecordKind::Event => 3,
            RecordKind::Snapshot => 4,
            RecordKind::Attachment => 5,
        }
    }

    /// The spelling that goes into the associated data, and onto the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            RecordKind::Event => "event",
            RecordKind::Snapshot => "snapshot",
            RecordKind::Attachment => "attachment",
        }
    }
}

pub const NONCE_LEN: usize = 12;
pub const TAG_LEN: usize = 16;
pub const SIGNATURE_LEN: usize = 64;

/// A P-256 private scalar. Anything else under our credential-store name is a foreign value.
const SCALAR_LEN: usize = 32;

#[derive(Debug)]
pub enum RecordError {
    /// The credential store refused. Never becomes a plaintext write (design §7.2).
    Store(SecretError),
    /// An entry exists under `record-agreement` but is not a P-256 scalar. Reported rather than
    /// replaced: overwriting it would strand every envelope already delivered under the old key.
    MalformedAgreementKey,
    Key(KeyError),
    Wire(WireError),
    /// The AEAD refused: a wrong key, a changed field in the associated data, an edited ciphertext.
    Seal,
    Open,
    /// The envelope's signature is absent, the wrong length, or not this app's.
    Signature,
    /// The record key inside an envelope was not 32 bytes.
    KeyLength,
    /// A browser offered an agreement key without a signature its identity key would make.
    AgreementClaim,
}

impl std::fmt::Display for RecordError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RecordError::Store(e) => write!(f, "{e}"),
            RecordError::MalformedAgreementKey => {
                write!(f, "the stored record agreement key is not a P-256 scalar")
            }
            RecordError::Key(e) => write!(f, "{e}"),
            RecordError::Wire(e) => write!(f, "{e}"),
            RecordError::Seal => write!(f, "record sealing failed"),
            RecordError::Open => write!(f, "record opening failed"),
            RecordError::Signature => write!(f, "the key envelope signature did not verify"),
            RecordError::KeyLength => write!(f, "a wrapped record key is not 32 bytes"),
            RecordError::AgreementClaim => {
                write!(f, "the browser did not sign the agreement key it offered")
            }
        }
    }
}

impl std::error::Error for RecordError {}

impl From<SecretError> for RecordError {
    fn from(e: SecretError) -> Self {
        RecordError::Store(e)
    }
}

impl From<KeyError> for RecordError {
    fn from(e: KeyError) -> Self {
        RecordError::Key(e)
    }
}

impl From<WireError> for RecordError {
    fn from(e: WireError) -> Self {
        RecordError::Wire(e)
    }
}

// ---------------------------------------------------------------------------
// The record key
// ---------------------------------------------------------------------------

/// One conversation's key for one generation. `Clone` but not `Debug`: printing it into a log is
/// the one mistake this type exists to make impossible (design §7.1 — "중계 요청·이벤트의 HTTP
/// 본문과 URL·분석·오류 로그에 평문 업무 데이터나 키를 넣지 않는다").
#[derive(Clone, PartialEq, Eq)]
pub struct RecordKey([u8; RECORD_KEY_LEN]);

impl RecordKey {
    /// A fresh key from the OS CSPRNG. Not derived from the conversation id or the generation on
    /// purpose: a derived key would mean one compromised root opens every conversation, and the
    /// generation rotation below would be a relabelling rather than a new secret.
    pub fn generate() -> RecordKey {
        let mut raw = [0u8; RECORD_KEY_LEN];
        OsRng.fill_bytes(&mut raw);
        RecordKey(raw)
    }

    pub fn from_bytes(raw: &[u8]) -> Result<RecordKey, RecordError> {
        if raw.len() != RECORD_KEY_LEN {
            return Err(RecordError::KeyLength);
        }
        let mut out = [0u8; RECORD_KEY_LEN];
        out.copy_from_slice(raw);
        Ok(RecordKey(out))
    }

    /// The raw bytes, for sealing into `record_keys.key_blob` and for wrapping into an envelope.
    /// Deliberately the only way out.
    pub fn as_bytes(&self) -> &[u8; RECORD_KEY_LEN] {
        &self.0
    }
}

/// Everything a sealed record is bound to. Mirrors `envelope::EnvelopeHeader`'s job for the wire.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecordHeader {
    pub protocol_version: u8,
    /// Canonical origin of the deployment (D8). In the associated data, so a record uploaded to one
    /// server cannot be re-presented as another's even if the key leaked.
    pub deployment_id: String,
    pub conversation_id: String,
    /// The **record key** generation: which key the record is under.
    pub key_generation: u32,
    /// The **execution** generation (README §4.3) the event belongs to — `seq` counts within it.
    /// In the key derivation and the associated data, so the same `seq` of two execution generations
    /// is two different records under two different keys.
    pub execution_generation: u32,
    /// The sequence number this record is at. See [`RecordKind`] for what it counts.
    pub seq: u64,
    /// Bound so a snapshot cannot be served back as the event at that seq.
    pub kind: RecordKind,
    /// base64url of [`RECORD_SALT_LEN`] random bytes, fresh for every seal ([`new_salt`]). Picks the
    /// record's own key, which is what keeps a re-seal at the same coordinates from reusing a nonce.
    pub salt: String,
}

/// A fresh record salt: [`RECORD_SALT_LEN`] random bytes, base64url.
pub fn new_salt() -> String {
    let mut raw = [0u8; RECORD_SALT_LEN];
    OsRng.fill_bytes(&mut raw);
    b64(&raw)
}

impl RecordHeader {
    /// `"SITKRELAY-REC-v2" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId) ‖ u32(keyGeneration)
    /// ‖ u32(executionGeneration) ‖ u64(seq) ‖ lp(kind) ‖ lp(salt)`.
    pub fn aad(&self) -> Result<Vec<u8>, RecordError> {
        let mut out = Vec::new();
        out.extend_from_slice(RECORD_AAD_LABEL);
        put_u8(&mut out, self.protocol_version);
        put_bytes(&mut out, self.deployment_id.as_bytes())?;
        put_bytes(&mut out, self.conversation_id.as_bytes())?;
        put_u32(&mut out, self.key_generation);
        put_u32(&mut out, self.execution_generation);
        put_u64(&mut out, self.seq);
        put_bytes(&mut out, self.kind.as_str().as_bytes())?;
        put_bytes(&mut out, self.salt.as_bytes())?;
        Ok(out)
    }

    /// `u32(kind tag) ‖ u64(seq)`, under the record's own key ([`record_subkey`]).
    pub fn nonce(&self) -> [u8; NONCE_LEN] {
        let mut out = [0u8; NONCE_LEN];
        out[..4].copy_from_slice(&self.kind.nonce_tag().to_be_bytes());
        out[4..].copy_from_slice(&self.seq.to_be_bytes());
        out
    }
}

/// `HKDF-SHA256(salt = SHA-256(label ‖ fields), ikm, info = label)`, 32 bytes.
fn expand(label: &[u8], transcript: &[u8], ikm: &[u8]) -> Result<[u8; 32], RecordError> {
    let salt: [u8; 32] = Sha256::digest(transcript).into();
    let hk = Hkdf::<Sha256>::new(Some(&salt), ikm);
    let mut out = [0u8; 32];
    hk.expand(label, &mut out).map_err(|_| RecordError::Seal)?;
    Ok(out)
}

/// The key one record is sealed under:
/// `HKDF-SHA256(salt = SHA-256("SITKRELAY-RECSUB-v1" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId)
/// ‖ u32(keyGeneration) ‖ u32(executionGeneration) ‖ lp(kind) ‖ lp(salt)), ikm = recordKey,
/// info = "SITKRELAY-RECSUB-v1")`.
pub fn record_subkey(key: &RecordKey, header: &RecordHeader) -> Result<[u8; 32], RecordError> {
    let mut transcript = Vec::new();
    transcript.extend_from_slice(RECORD_SUBKEY_LABEL);
    put_u8(&mut transcript, header.protocol_version);
    put_bytes(&mut transcript, header.deployment_id.as_bytes())?;
    put_bytes(&mut transcript, header.conversation_id.as_bytes())?;
    put_u32(&mut transcript, header.key_generation);
    put_u32(&mut transcript, header.execution_generation);
    put_bytes(&mut transcript, header.kind.as_str().as_bytes())?;
    put_bytes(&mut transcript, header.salt.as_bytes())?;
    expand(RECORD_SUBKEY_LABEL, &transcript, key.as_bytes())
}

/// The pair of AEAD keys a relayed **command** from one browser travels under, and the app's answers
/// to that browser, derived from the conversation's record key (RLY-4-4, for RLY-4-5).
///
/// The output is a [`SessionKeys`], so a relayed command frame goes through exactly the same
/// `crypto::frame::verify_and_open` as a loopback one — including the receiver-pins-the-direction
/// check that closed RLY-4-1 결함 1 — and the browser side goes through the same
/// `crypto/envelope.ts`. Nothing about the envelope layout, the direction values or
/// `protocolVersion` changes; only where the 32 bytes came from.
///
/// `salt = SHA-256("SITKRELAY-RECCMD-v3" ‖ lp(deploymentId) ‖ lp(conversationId) ‖ u32(keyGeneration)
/// ‖ lp(browserKeyId) ‖ lp(epoch))`, so:
///
///  - a command sealed for one conversation cannot be replayed into another, nor from one server's
///    relay into another's (D8);
///  - **every browser has its own pair**: two browsers of one account under one pair would reuse
///    `(key, nonce)` at their first command;
///  - **every page load has its own pair**: `epoch` is 16 random bytes the browser draws per page load
///    (base64url, the envelope's `epoch`), and its `seq` counts from 0 per epoch in memory. A counter
///    that survived a reload in storage was the alternative, and storage is shared by tabs, cleared by
///    the user and outlived by the identity key — each a way back to a used nonce;
///  - the keys **rotate with the generation**, so a revoked browser loses sending as well as reading.
pub fn derive_command_keys(
    record_key: &RecordKey,
    deployment_id: &str,
    conversation_id: &str,
    key_generation: u32,
    browser_key_id: &str,
    epoch: &str,
) -> Result<SessionKeys, RecordError> {
    let mut transcript = Vec::new();
    transcript.extend_from_slice(RECORD_COMMAND_LABEL);
    put_bytes(&mut transcript, deployment_id.as_bytes())?;
    put_bytes(&mut transcript, conversation_id.as_bytes())?;
    put_u32(&mut transcript, key_generation);
    put_bytes(&mut transcript, browser_key_id.as_bytes())?;
    put_bytes(&mut transcript, epoch.as_bytes())?;
    let salt: [u8; 32] = Sha256::digest(&transcript).into();

    let hk = Hkdf::<Sha256>::new(Some(&salt), record_key.as_bytes());
    let mut device_to_browser = [0u8; 32];
    let mut browser_to_device = [0u8; 32];
    hk.expand(KEY_INFO_DEVICE_TO_BROWSER, &mut device_to_browser)
        .map_err(|_| RecordError::Seal)?;
    hk.expand(KEY_INFO_BROWSER_TO_DEVICE, &mut browser_to_device)
        .map_err(|_| RecordError::Seal)?;
    Ok(SessionKeys {
        device_to_browser,
        browser_to_device,
    })
}

fn aead_seal(key: &[u8; 32], nonce: [u8; NONCE_LEN], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, RecordError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| RecordError::Seal)?;
    cipher
        .encrypt(&Nonce::<U12>::from(nonce), Payload { msg: plaintext, aad })
        .map_err(|_| RecordError::Seal)
}

fn aead_open(key: &[u8; 32], nonce: [u8; NONCE_LEN], aad: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, RecordError> {
    if ciphertext.len() < TAG_LEN {
        return Err(RecordError::Open);
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| RecordError::Open)?;
    cipher
        .decrypt(&Nonce::<U12>::from(nonce), Payload { msg: ciphertext, aad })
        .map_err(|_| RecordError::Open)
}

pub fn seal_record(
    key: &RecordKey,
    header: &RecordHeader,
    plaintext: &[u8],
) -> Result<Vec<u8>, RecordError> {
    aead_seal(&record_subkey(key, header)?, header.nonce(), &header.aad()?, plaintext)
}

pub fn open_record(
    key: &RecordKey,
    header: &RecordHeader,
    ciphertext: &[u8],
) -> Result<Vec<u8>, RecordError> {
    let subkey = record_subkey(key, header).map_err(|_| RecordError::Open)?;
    aead_open(&subkey, header.nonce(), &header.aad().map_err(|_| RecordError::Open)?, ciphertext)
}

// ---------------------------------------------------------------------------
// Attachment chunks (RLY-4-6)
// ---------------------------------------------------------------------------

/// Everything one sealed attachment chunk is bound to.
///
///  - **`attachment_id`** picks the attachment's own key ([`attachment_key`]) and is in the associated
///    data, so a chunk of one file cannot be spliced into another, and two files never share a
///    `(key, nonce)`.
///  - **`salt`** (base64url of the object's [`ATTACHMENT_SALT_LEN`] random bytes) is in the key's
///    derivation, so two seals of one attachment id never share a key either.
///  - **`chunk_index`** is in the associated data *and* in the nonce: the nonce keeps two chunks of one
///    file apart, the associated data keeps a reordering from opening.
///
/// Chunk 0 is the sealed **manifest** (`{name, mime, size, sha256, chunkCount}`) and chunks 1..n are
/// the file's bytes. That is why the name never reaches the server: it is plaintext inside chunk 0,
/// and chunk 0 is ciphertext by the time anything leaves the machine (design §7.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentChunkHeader {
    pub protocol_version: u8,
    pub deployment_id: String,
    pub conversation_id: String,
    pub key_generation: u32,
    pub attachment_id: String,
    pub salt: String,
    pub chunk_index: u32,
}

impl AttachmentChunkHeader {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        protocol_version: u8,
        deployment_id: &str,
        conversation_id: &str,
        key_generation: u32,
        attachment_id: &str,
        salt: &str,
        chunk_index: u32,
    ) -> AttachmentChunkHeader {
        AttachmentChunkHeader {
            protocol_version,
            deployment_id: deployment_id.to_string(),
            conversation_id: conversation_id.to_string(),
            key_generation,
            attachment_id: attachment_id.to_string(),
            salt: salt.to_string(),
            chunk_index,
        }
    }

    /// `"SITKRELAY-ATT-v1" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId) ‖ u32(keyGeneration)
    /// ‖ lp(attachmentId) ‖ u32(chunkIndex)`.
    pub fn aad(&self) -> Result<Vec<u8>, RecordError> {
        let mut out = Vec::new();
        out.extend_from_slice(ATTACHMENT_AAD_LABEL);
        put_u8(&mut out, self.protocol_version);
        put_bytes(&mut out, self.deployment_id.as_bytes())?;
        put_bytes(&mut out, self.conversation_id.as_bytes())?;
        put_u32(&mut out, self.key_generation);
        put_bytes(&mut out, self.attachment_id.as_bytes())?;
        put_u32(&mut out, self.chunk_index);
        Ok(out)
    }

    /// `u32(5) ‖ u64(chunkIndex)`, under the attachment's own key.
    pub fn nonce(&self) -> [u8; NONCE_LEN] {
        let mut out = [0u8; NONCE_LEN];
        out[..4].copy_from_slice(&RecordKind::Attachment.nonce_tag().to_be_bytes());
        out[4..].copy_from_slice(&u64::from(self.chunk_index).to_be_bytes());
        out
    }
}

/// The key one sealed object's chunks are under:
/// `HKDF-SHA256(salt = SHA-256("SITKRELAY-ATTKEY-v2" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId)
/// ‖ u32(keyGeneration) ‖ lp(attachmentId) ‖ lp(salt)), ikm = recordKey, info = "SITKRELAY-ATTKEY-v2")`.
pub fn attachment_key(key: &RecordKey, header: &AttachmentChunkHeader) -> Result<[u8; 32], RecordError> {
    let mut transcript = Vec::new();
    transcript.extend_from_slice(ATTACHMENT_KEY_LABEL);
    put_u8(&mut transcript, header.protocol_version);
    put_bytes(&mut transcript, header.deployment_id.as_bytes())?;
    put_bytes(&mut transcript, header.conversation_id.as_bytes())?;
    put_u32(&mut transcript, header.key_generation);
    put_bytes(&mut transcript, header.attachment_id.as_bytes())?;
    put_bytes(&mut transcript, header.salt.as_bytes())?;
    expand(ATTACHMENT_KEY_LABEL, &transcript, key.as_bytes())
}

pub fn seal_attachment_chunk(
    key: &RecordKey,
    header: &AttachmentChunkHeader,
    plaintext: &[u8],
) -> Result<Vec<u8>, RecordError> {
    aead_seal(&attachment_key(key, header)?, header.nonce(), &header.aad()?, plaintext)
}

pub fn open_attachment_chunk(
    key: &RecordKey,
    header: &AttachmentChunkHeader,
    ciphertext: &[u8],
) -> Result<Vec<u8>, RecordError> {
    let subkey = attachment_key(key, header).map_err(|_| RecordError::Open)?;
    aead_open(&subkey, header.nonce(), &header.aad().map_err(|_| RecordError::Open)?, ciphertext)
}

// ---------------------------------------------------------------------------
// The app's long-term agreement key
// ---------------------------------------------------------------------------

/// The P-256 ECDH key the app wraps record keys with. One per install, like the identity key, and
/// in the same credential store under its own name.
pub struct AppAgreementKey {
    secret: SecretKey,
}

impl AppAgreementKey {
    /// Reads the key, generating one on first use. Written before it is used, so a store that
    /// refuses the write leaves nothing behind for a later run to half-find.
    pub fn load_or_create(store: &dyn SecretStore) -> Result<AppAgreementKey, RecordError> {
        if let Some(encoded) = store.get(SecretScope::App, NAME_RECORD_AGREEMENT)? {
            let raw = unb64(&encoded).map_err(|_| RecordError::MalformedAgreementKey)?;
            if raw.len() != SCALAR_LEN {
                return Err(RecordError::MalformedAgreementKey);
            }
            let secret =
                SecretKey::from_slice(&raw).map_err(|_| RecordError::MalformedAgreementKey)?;
            return Ok(AppAgreementKey { secret });
        }

        let secret = SecretKey::random(&mut OsRng);
        store.put(
            SecretScope::App,
            NAME_RECORD_AGREEMENT,
            &b64(&secret.to_bytes()),
        )?;
        Ok(AppAgreementKey { secret })
    }

    pub fn public(&self) -> PublicKey {
        self.secret.public_key()
    }

    pub fn public_jwk(&self) -> PublicJwk {
        public_to_jwk(&self.secret.public_key())
    }

    fn secret(&self) -> &SecretKey {
        &self.secret
    }
}

// ---------------------------------------------------------------------------
// The browser's claim to an agreement key
// ---------------------------------------------------------------------------

/// `"SITKRELAY-RECAGREE-v1" ‖ lp(deploymentId) ‖ lp(browserKeyId) ‖ lp(browserAgreePub SEC1)`.
pub fn agreement_claim_payload(
    deployment_id: &str,
    browser_key_id: &str,
    browser_agreement_public: &PublicKey,
) -> Result<Vec<u8>, RecordError> {
    let mut out = Vec::new();
    out.extend_from_slice(RECORD_AGREEMENT_LABEL);
    put_bytes(&mut out, deployment_id.as_bytes())?;
    put_bytes(&mut out, browser_key_id.as_bytes())?;
    put_bytes(&mut out, &public_sec1(browser_agreement_public))?;
    Ok(out)
}

/// Checks that the browser whose identity key this app approved is the one that offered this
/// agreement key.
///
/// The agreement key reaches the app through the deployment server, so it arrives from a party the
/// design explicitly does not trust with keys ("서버가 보내 준 공개 키만으로 새 상대를 자동 신뢰하지
/// 않는다"). The browser's own signature over it closes that: the identity key was approved
/// out of band during pairing, under a SAS the user compared, so a key it signed for is a key the
/// approved browser chose.
pub fn verify_agreement_claim(
    browser_identity: &VerifyingKey,
    deployment_id: &str,
    browser_key_id: &str,
    browser_agreement_public: &PublicKey,
    signature: &[u8],
) -> Result<(), RecordError> {
    if signature.len() != SIGNATURE_LEN {
        return Err(RecordError::AgreementClaim);
    }
    let payload = agreement_claim_payload(deployment_id, browser_key_id, browser_agreement_public)?;
    let parsed = p256::ecdsa::Signature::from_slice(signature)
        .map_err(|_| RecordError::AgreementClaim)?;
    ecdsa::signature::Verifier::verify(browser_identity, &payload, &parsed)
        .map_err(|_| RecordError::AgreementClaim)
}

// ---------------------------------------------------------------------------
// The key envelope
// ---------------------------------------------------------------------------

/// One record key, wrapped for one browser and signed by the app.
///
/// `deploymentId` is **not** on the wire: it is bound into the associated data and the signature,
/// and each end supplies its own (the app knows which server it is posting to; the browser knows
/// its own origin). A field the receiver takes from the sender is a field the sender chooses, and
/// D8's whole point is that the deployment is not the relay's to choose.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyEnvelope {
    pub protocol_version: u8,
    pub conversation_id: String,
    pub key_generation: u32,
    /// Which browser this envelope is for. Carried so the server can hand each browser its own, and
    /// re-checked by the recipient against the key id it holds.
    pub browser_key_id: String,
    pub app_agreement_public_key: PublicJwk,
    pub browser_agreement_public_key: PublicJwk,
    /// base64url, 12 bytes.
    pub nonce: String,
    /// base64url of `wrapped record key ‖ 16-byte tag`, i.e. 48 bytes.
    pub ciphertext: String,
    /// base64url of the app identity key's 64-byte `r ‖ s` over [`envelope_signing_payload`].
    pub signature: String,
}

/// What both the AEAD and the signature bind. The two agreement public keys are in here so that a
/// relay cannot re-point an envelope at a different recipient key and have the wrap key still be
/// the one that was derived.
fn envelope_aad(
    deployment_id: &str,
    conversation_id: &str,
    key_generation: u32,
    browser_key_id: &str,
    app_agreement_public: &PublicKey,
    browser_agreement_public: &PublicKey,
) -> Result<Vec<u8>, RecordError> {
    let mut out = Vec::new();
    out.extend_from_slice(RECORD_ENVELOPE_LABEL);
    put_u8(&mut out, PROTOCOL_VERSION);
    put_bytes(&mut out, deployment_id.as_bytes())?;
    put_bytes(&mut out, conversation_id.as_bytes())?;
    put_u32(&mut out, key_generation);
    put_bytes(&mut out, browser_key_id.as_bytes())?;
    put_bytes(&mut out, &public_sec1(app_agreement_public))?;
    put_bytes(&mut out, &public_sec1(browser_agreement_public))?;
    Ok(out)
}

/// The associated data followed by `lp(nonce) ‖ lp(ciphertext)`.
///
/// The signature covers the ciphertext rather than the record key, for the same reason
/// `identity::signing_payload` covers the ciphertext of a command: the recipient checks it *before*
/// unwrapping, so a forged envelope is refused without the wrap key ever being derived.
fn envelope_signing_payload(aad: &[u8], nonce: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, RecordError> {
    let mut out = Vec::from(aad);
    put_bytes(&mut out, nonce)?;
    put_bytes(&mut out, ciphertext)?;
    Ok(out)
}

/// HKDF over the ECDH secret, salted with everything the envelope is for.
///
/// The salt is the same shape as the handshake's (`session::HandshakeContext::salt`): a SHA-256 of a
/// length-prefixed transcript. One wrap key per `(deployment, conversation, generation, browser,
/// both agreement keys)`, so the same two long-term keys never produce the same AES key twice for
/// two different record keys.
fn wrap_key(
    ikm: &[u8; 32],
    deployment_id: &str,
    conversation_id: &str,
    key_generation: u32,
    browser_key_id: &str,
    app_agreement_public: &PublicKey,
    browser_agreement_public: &PublicKey,
) -> Result<[u8; 32], RecordError> {
    let mut transcript = Vec::new();
    transcript.extend_from_slice(RECORD_WRAP_LABEL);
    put_bytes(&mut transcript, deployment_id.as_bytes())?;
    put_bytes(&mut transcript, conversation_id.as_bytes())?;
    put_u32(&mut transcript, key_generation);
    put_bytes(&mut transcript, browser_key_id.as_bytes())?;
    put_bytes(&mut transcript, &public_sec1(app_agreement_public))?;
    put_bytes(&mut transcript, &public_sec1(browser_agreement_public))?;
    let salt: [u8; 32] = Sha256::digest(&transcript).into();

    let hk = Hkdf::<Sha256>::new(Some(&salt), ikm);
    let mut out = [0u8; 32];
    hk.expand(RECORD_WRAP_LABEL, &mut out)
        .map_err(|_| RecordError::Seal)?;
    Ok(out)
}

/// Wraps one record key for one approved browser and signs the result.
///
/// The caller has already checked two things this function cannot: that the browser is approved,
/// and that `browser_agreement_public` is one the browser signed for
/// ([`verify_agreement_claim`]). Wrapping for an unverified key would hand the record key to
/// whoever the server nominated.
pub fn wrap_record_key(
    agreement: &AppAgreementKey,
    identity: &SigningKey,
    deployment_id: &str,
    conversation_id: &str,
    key_generation: u32,
    browser_key_id: &str,
    browser_agreement_public: &PublicKey,
    record_key: &RecordKey,
) -> Result<KeyEnvelope, RecordError> {
    let mut nonce = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    wrap_with_nonce(
        agreement,
        identity,
        deployment_id,
        conversation_id,
        key_generation,
        browser_key_id,
        browser_agreement_public,
        record_key,
        nonce,
    )
}

/// [`wrap_record_key`] with the nonce supplied, so a fixture is byte-identical between runs.
///
/// `test-support` only, and it is not a loosening: the wrap key is derived per `(deployment,
/// conversation, generation, browser, both agreement keys)` and exactly one record key is ever sealed
/// under it, so even a constant nonce would be safe here. Production still draws a fresh one, because
/// "exactly one" is an invariant somebody has to keep true forever and twelve random bytes need no
/// invariant — see the module note.
#[cfg(any(test, feature = "test-support"))]
#[allow(clippy::too_many_arguments)]
pub fn wrap_record_key_with_nonce(
    agreement: &AppAgreementKey,
    identity: &SigningKey,
    deployment_id: &str,
    conversation_id: &str,
    key_generation: u32,
    browser_key_id: &str,
    browser_agreement_public: &PublicKey,
    record_key: &RecordKey,
    nonce: [u8; NONCE_LEN],
) -> Result<KeyEnvelope, RecordError> {
    wrap_with_nonce(
        agreement,
        identity,
        deployment_id,
        conversation_id,
        key_generation,
        browser_key_id,
        browser_agreement_public,
        record_key,
        nonce,
    )
}

#[allow(clippy::too_many_arguments)]
fn wrap_with_nonce(
    agreement: &AppAgreementKey,
    identity: &SigningKey,
    deployment_id: &str,
    conversation_id: &str,
    key_generation: u32,
    browser_key_id: &str,
    browser_agreement_public: &PublicKey,
    record_key: &RecordKey,
    nonce: [u8; NONCE_LEN],
) -> Result<KeyEnvelope, RecordError> {
    let app_public = agreement.public();
    let aad = envelope_aad(
        deployment_id,
        conversation_id,
        key_generation,
        browser_key_id,
        &app_public,
        browser_agreement_public,
    )?;

    let ikm = shared_secret(agreement.secret(), browser_agreement_public);
    let key = wrap_key(
        &ikm,
        deployment_id,
        conversation_id,
        key_generation,
        browser_key_id,
        &app_public,
        browser_agreement_public,
    )?;

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| RecordError::Seal)?;
    let ciphertext = cipher
        .encrypt(
            &Nonce::<U12>::from(nonce),
            Payload {
                msg: record_key.as_bytes(),
                aad: &aad,
            },
        )
        .map_err(|_| RecordError::Seal)?;

    let payload = envelope_signing_payload(&aad, &nonce, &ciphertext)?;
    let signature: p256::ecdsa::Signature = ecdsa::signature::Signer::sign(identity, &payload);
    let signature: [u8; SIGNATURE_LEN] = signature.to_bytes().into();

    Ok(KeyEnvelope {
        protocol_version: PROTOCOL_VERSION,
        conversation_id: conversation_id.to_string(),
        key_generation,
        browser_key_id: browser_key_id.to_string(),
        app_agreement_public_key: public_to_jwk(&app_public),
        browser_agreement_public_key: public_to_jwk(browser_agreement_public),
        nonce: b64(&nonce),
        ciphertext: b64(&ciphertext),
        signature: b64(&signature),
    })
}

/// Opens an envelope with the recipient's agreement secret, after checking the app's signature.
///
/// The Rust half of what `web/src/agent/relay/crypto/records.ts` does in a browser. It is here so
/// that the fixtures under `protocol/tracker/fixtures/records/` are produced and checked by the same
/// code, and so `tests/security_remote.rs` (RLY-4-8) can assert a revoked browser's failure without
/// standing up a browser.
///
/// Order: version, recipient, signature, then the AEAD — the same "verify before decrypt" order
/// `frame::verify_and_open` uses, and for the same reason.
pub fn unwrap_record_key(
    recipient_secret: &SecretKey,
    app_identity: &VerifyingKey,
    deployment_id: &str,
    browser_key_id: &str,
    envelope: &KeyEnvelope,
) -> Result<RecordKey, RecordError> {
    if envelope.protocol_version != PROTOCOL_VERSION {
        return Err(RecordError::Open);
    }
    if envelope.browser_key_id != browser_key_id {
        return Err(RecordError::Open);
    }

    let app_public = jwk_to_public(&envelope.app_agreement_public_key)?;
    let browser_public = jwk_to_public(&envelope.browser_agreement_public_key)?;
    // The recipient's own key is the one that must be named, not merely a key that happens to be on
    // the curve: an envelope addressed to another browser's agreement key must not be attempted.
    if public_sec1(&browser_public) != public_sec1(&recipient_secret.public_key()) {
        return Err(RecordError::Open);
    }

    let aad = envelope_aad(
        deployment_id,
        &envelope.conversation_id,
        envelope.key_generation,
        browser_key_id,
        &app_public,
        &browser_public,
    )?;
    let nonce = unb64(&envelope.nonce)?;
    let ciphertext = unb64(&envelope.ciphertext)?;
    if nonce.len() != NONCE_LEN {
        return Err(RecordError::Open);
    }

    let raw_signature = unb64(&envelope.signature)?;
    if raw_signature.len() != SIGNATURE_LEN {
        return Err(RecordError::Signature);
    }
    let payload = envelope_signing_payload(&aad, &nonce, &ciphertext)?;
    let parsed =
        p256::ecdsa::Signature::from_slice(&raw_signature).map_err(|_| RecordError::Signature)?;
    ecdsa::signature::Verifier::verify(app_identity, &payload, &parsed)
        .map_err(|_| RecordError::Signature)?;

    let ikm = shared_secret(recipient_secret, &app_public);
    let key = wrap_key(
        &ikm,
        deployment_id,
        &envelope.conversation_id,
        envelope.key_generation,
        browser_key_id,
        &app_public,
        &browser_public,
    )?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| RecordError::Open)?;
    let opened = cipher
        .decrypt(
            &Nonce::<U12>::from(<[u8; NONCE_LEN]>::try_from(&nonce[..]).expect("checked length")),
            Payload {
                msg: &ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| RecordError::Open)?;
    RecordKey::from_bytes(&opened)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::envelope::{self, EnvelopeHeader};
    use crate::crypto::session::Direction;
    use crate::storage::secrets::{InMemorySecretStore, RefusingSecretStore};

    const DEPLOYMENT_A: &str = "https://issue.example-a.test";
    const DEPLOYMENT_B: &str = "https://issue.example-b.test";
    const BROWSER: &str = "brw_19CAqY3_VUp3r-nz-R9mxA";
    const EPOCH: &str = "ZXBvY2hlcG9jaGVwb2NoZQ";

    const SALT: &str = "c2FsdHNhbHRzYWx0c2FsdA";

    fn header(seq: u64) -> RecordHeader {
        RecordHeader {
            protocol_version: PROTOCOL_VERSION,
            deployment_id: DEPLOYMENT_A.into(),
            conversation_id: "conv_1".into(),
            key_generation: 0,
            execution_generation: 0,
            seq,
            kind: RecordKind::Event,
            salt: SALT.into(),
        }
    }

    fn identity() -> SigningKey {
        SigningKey::from(&SecretKey::random(&mut OsRng))
    }

    // ── The record key and its sealing ─────────────────────────────────────────────────────────

    #[test]
    fn two_record_keys_are_different_and_neither_is_derived_from_the_conversation() {
        let a = RecordKey::generate();
        let b = RecordKey::generate();
        assert_ne!(a.as_bytes(), b.as_bytes());
        assert_eq!(a.as_bytes().len(), RECORD_KEY_LEN);
    }

    #[test]
    fn a_record_round_trips_and_every_bound_field_is_load_bearing() {
        let key = RecordKey::generate();
        let sealed = seal_record(&key, &header(7), b"turn output").expect("seal");
        assert_eq!(
            open_record(&key, &header(7), &sealed).expect("open"),
            b"turn output"
        );

        // Each field of the header, moved one at a time.
        for changed in [
            RecordHeader {
                conversation_id: "conv_2".into(),
                ..header(7)
            },
            RecordHeader {
                deployment_id: DEPLOYMENT_B.into(),
                ..header(7)
            },
            RecordHeader {
                key_generation: 1,
                ..header(7)
            },
            RecordHeader {
                kind: RecordKind::Snapshot,
                ..header(7)
            },
            RecordHeader {
                execution_generation: 1,
                ..header(7)
            },
            RecordHeader {
                salt: new_salt(),
                ..header(7)
            },
            header(8),
        ] {
            assert!(
                matches!(open_record(&key, &changed, &sealed), Err(RecordError::Open)),
                "a record opened under a changed header: {changed:?}"
            );
        }

        // Another generation's key is another key.
        assert!(matches!(
            open_record(&RecordKey::generate(), &header(7), &sealed),
            Err(RecordError::Open)
        ));
        // A truncated blob is refused rather than panicking.
        assert!(matches!(
            open_record(&key, &header(7), &sealed[..4]),
            Err(RecordError::Open)
        ));
    }

    #[test]
    fn every_kind_has_its_own_nonce_tag_and_none_is_a_session_direction() {
        let event = header(7).nonce();
        let snapshot = RecordHeader {
            kind: RecordKind::Snapshot,
            ..header(7)
        }
        .nonce();
        let attachment = AttachmentChunkHeader::new(
            PROTOCOL_VERSION, DEPLOYMENT_A, "conv_1", 0, "att_1", SALT, 7,
        )
        .nonce();
        assert_eq!(&event[..4], &3u32.to_be_bytes());
        assert_eq!(&snapshot[..4], &4u32.to_be_bytes());
        assert_eq!(&attachment[..4], &5u32.to_be_bytes());
        // The same seq, three kinds, three nonces. The AAD alone would not have bought this.
        assert_ne!(event, snapshot);
        assert_ne!(event, attachment);
        assert_ne!(snapshot, attachment);

        let record = event;
        for direction in [Direction::DeviceToBrowser, Direction::BrowserToDevice] {
            let session = EnvelopeHeader {
                protocol_version: PROTOCOL_VERSION,
                deployment_id: DEPLOYMENT_A.into(),
                key_generation: 0,
                sender_id: "dev_1".into(),
                target_id: BROWSER.into(),
                conversation_id: "conv_1".into(),
                seq: 7,
                expires_at_ms: 0,
                direction,
                epoch: None,
            };
            assert_ne!(session.nonce(), record, "{direction:?} collided with a record nonce");
            assert_ne!(
                session.nonce(),
                attachment,
                "{direction:?} collided with an attachment chunk nonce"
            );
        }
    }

    #[test]
    fn a_record_sealed_with_a_record_key_does_not_open_as_a_session_envelope() {
        // The point of separating the two key kinds: the same 32 bytes used as a session key do not
        // open a record, because the associated data and the nonce come from different layouts.
        let key = RecordKey::generate();
        let sealed = seal_record(&key, &header(7), b"turn output").expect("seal");

        let session = EnvelopeHeader {
            protocol_version: PROTOCOL_VERSION,
            deployment_id: DEPLOYMENT_A.into(),
            key_generation: 0,
            sender_id: "dev_1".into(),
            target_id: BROWSER.into(),
            conversation_id: "conv_1".into(),
            seq: 7,
            expires_at_ms: 0,
            direction: Direction::DeviceToBrowser,
            epoch: None,
        };
        assert!(envelope::open(key.as_bytes(), &session, &sealed).is_err());
    }

    // ── The derived command keys (for RLY-4-5's relayed path) ──────────────────────────────────

    #[test]
    fn the_command_keys_are_not_the_record_key_and_not_each_other() {
        let record = RecordKey::generate();
        let keys = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, EPOCH).expect("derive");

        assert_ne!(&keys.device_to_browser, record.as_bytes());
        assert_ne!(&keys.browser_to_device, record.as_bytes());
        assert_ne!(keys.device_to_browser, keys.browser_to_device);
        // Deterministic: both ends derive the same pair from the same record key.
        assert_eq!(
            keys,
            derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, EPOCH).expect("again")
        );
    }

    #[test]
    fn command_keys_are_bound_to_the_server_the_conversation_the_generation_and_the_browser() {
        let record = RecordKey::generate();
        let base = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, EPOCH).expect("derive");
        for other in [
            derive_command_keys(&record, DEPLOYMENT_B, "conv_1", 0, BROWSER, EPOCH),
            derive_command_keys(&record, DEPLOYMENT_A, "conv_2", 0, BROWSER, EPOCH),
            // The rotation property: a new generation is a new record key *and* a new command key,
            // so a revoked browser loses sending as well as reading.
            derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 1, BROWSER, EPOCH),
            derive_command_keys(&RecordKey::generate(), DEPLOYMENT_A, "conv_1", 0, BROWSER, EPOCH),
            derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, "brw_another_browser_k", EPOCH),
            derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, "YW5vdGhlcnBhZ2Vsb2FkMQ"),
        ] {
            assert_ne!(base, other.expect("derive"));
        }
    }

    /// Two browsers of one account, each counting its own `seq` from 0, never seal under one key.
    #[test]
    fn two_browsers_at_the_same_seq_seal_under_different_keys() {
        let record = RecordKey::generate();
        let first = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, EPOCH).expect("derive");
        let second = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, "brw_second_browser_key_", EPOCH).expect("derive");
        assert_ne!(first.browser_to_device, second.browser_to_device);
        assert_ne!(first.device_to_browser, second.device_to_browser);
        let at_zero = |sender: &str| EnvelopeHeader {
            protocol_version: PROTOCOL_VERSION,
            deployment_id: DEPLOYMENT_A.into(),
            key_generation: 0,
            sender_id: sender.into(),
            target_id: "dev_1".into(),
            conversation_id: "conv_1".into(),
            seq: 0,
            expires_at_ms: 0,
            direction: Direction::BrowserToDevice,
            epoch: None,
        };
        // Same nonce value, different keys: the second browser's frame does not open under the first's.
        let sealed = envelope::seal(&second.browser_to_device, &at_zero("brw_second_browser_key_"), b"x").expect("seal");
        assert_eq!(at_zero(BROWSER).nonce(), at_zero("brw_second_browser_key_").nonce());
        assert!(envelope::open(&first.browser_to_device, &at_zero("brw_second_browser_key_"), &sealed).is_err());
    }

    /// One browser loaded twice (a reload, a second tab), both at `seq` 0 of a fresh in-memory counter:
    /// each load drew its own epoch, so the two first commands are under different keys and the
    /// first load's frame does not open under the second's.
    #[test]
    fn two_page_loads_of_one_browser_at_the_same_seq_seal_under_different_keys() {
        let record = RecordKey::generate();
        let (first_load, second_load) = (b64(&[0x01; COMMAND_EPOCH_LEN]), b64(&[0x02; COMMAND_EPOCH_LEN]));
        let first = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, &first_load).expect("derive");
        let second = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, &second_load).expect("derive");
        assert_ne!(first.browser_to_device, second.browser_to_device);
        assert_ne!(first.device_to_browser, second.device_to_browser);
        let at_zero = |epoch: &str| EnvelopeHeader {
            protocol_version: PROTOCOL_VERSION,
            deployment_id: DEPLOYMENT_A.into(),
            key_generation: 0,
            sender_id: BROWSER.into(),
            target_id: "dev_1".into(),
            conversation_id: "conv_1".into(),
            seq: 0,
            expires_at_ms: 0,
            direction: Direction::BrowserToDevice,
            epoch: Some(epoch.into()),
        };
        assert_eq!(at_zero(&first_load).nonce(), at_zero(&second_load).nonce());
        let sealed = envelope::seal(&first.browser_to_device, &at_zero(&first_load), b"x").expect("seal");
        assert!(envelope::open(&second.browser_to_device, &at_zero(&second_load), &sealed).is_err());
        // The epoch is in the AAD too: relabelled with the other load's epoch, even the right key refuses.
        assert!(envelope::open(&first.browser_to_device, &at_zero(&second_load), &sealed).is_err());
        assert_eq!(envelope::open(&first.browser_to_device, &at_zero(&first_load), &sealed).expect("open"), b"x");
    }

    /// Records: an event at the same `seq` after an execution generation bump, and a snapshot re-sealed
    /// at the same `seq`, are under different keys — the nonce value repeats, the key never does.
    #[test]
    fn a_seq_reused_across_execution_generations_or_re_seals_is_under_another_key() {
        let key = RecordKey::generate();
        let before = header(1);
        let after_bump = RecordHeader { execution_generation: 1, salt: new_salt(), ..header(1) };
        assert_eq!(before.nonce(), after_bump.nonce());
        assert_ne!(record_subkey(&key, &before).unwrap(), record_subkey(&key, &after_bump).unwrap());
        // Even with an equal salt the execution generation alone separates them.
        assert_ne!(
            record_subkey(&key, &before).unwrap(),
            record_subkey(&key, &RecordHeader { execution_generation: 1, ..header(1) }).unwrap()
        );
        let snapshot = |salt: String| RecordHeader { kind: RecordKind::Snapshot, salt, ..header(4) };
        let (first, second) = (snapshot(new_salt()), snapshot(new_salt()));
        assert_ne!(first.salt, second.salt);
        assert_ne!(record_subkey(&key, &first).unwrap(), record_subkey(&key, &second).unwrap());
        // And no record is sealed under the record key itself.
        assert_ne!(&record_subkey(&key, &before).unwrap(), key.as_bytes());
    }

    /// Two attachments of one conversation and generation: chunk `i` of each is under its own key.
    #[test]
    fn two_attachments_seal_their_chunks_under_different_keys() {
        let key = RecordKey::generate();
        let a = AttachmentChunkHeader::new(PROTOCOL_VERSION, DEPLOYMENT_A, "conv_1", 0, "att_first_attachment_id", SALT, 1);
        let b = AttachmentChunkHeader::new(PROTOCOL_VERSION, DEPLOYMENT_A, "conv_1", 0, "att_other_attachment_id", SALT, 1);
        assert_eq!(a.nonce(), b.nonce());
        assert_ne!(attachment_key(&key, &a).unwrap(), attachment_key(&key, &b).unwrap());
        // And another conversation keyed by the same (control) record key gets another key too.
        let c = AttachmentChunkHeader { conversation_id: "conv_2".into(), ..a.clone() };
        assert_ne!(attachment_key(&key, &a).unwrap(), attachment_key(&key, &c).unwrap());
        let sealed = seal_attachment_chunk(&key, &a, b"chunk").unwrap();
        assert_eq!(open_attachment_chunk(&key, &a, &sealed).unwrap(), b"chunk");
        assert!(open_attachment_chunk(&key, &b, &sealed).is_err());
    }

    /// One attachment id sealed twice (a re-share): two salts, two keys, and neither seal opens as
    /// the other.
    #[test]
    fn a_re_seal_of_one_attachment_id_is_under_another_key() {
        let key = RecordKey::generate();
        let first = AttachmentChunkHeader::new(PROTOCOL_VERSION, DEPLOYMENT_A, "conv_1", 0, "att_first_attachment_id", &new_salt(), 1);
        let again = AttachmentChunkHeader { salt: new_salt(), ..first.clone() };
        assert_ne!(first.salt, again.salt);
        assert_eq!(first.nonce(), again.nonce());
        assert_ne!(attachment_key(&key, &first).unwrap(), attachment_key(&key, &again).unwrap());
        let sealed = seal_attachment_chunk(&key, &first, b"chunk").unwrap();
        assert!(open_attachment_chunk(&key, &again, &sealed).is_err());
    }

    #[test]
    fn a_command_sealed_with_a_command_key_is_not_openable_with_the_record_key() {
        // The whole point of deriving instead of adding a third nonce tag: the two layers are
        // different keys, so neither side's counter can land on the other's nonce.
        let record = RecordKey::generate();
        let keys = derive_command_keys(&record, DEPLOYMENT_A, "conv_1", 0, BROWSER, EPOCH).expect("derive");
        let session = EnvelopeHeader {
            protocol_version: PROTOCOL_VERSION,
            deployment_id: DEPLOYMENT_A.into(),
            key_generation: 0,
            sender_id: BROWSER.into(),
            target_id: "dev_1".into(),
            conversation_id: "conv_1".into(),
            seq: 7,
            expires_at_ms: 0,
            direction: Direction::BrowserToDevice,
            epoch: None,
        };

        let sealed = envelope::seal(&keys.browser_to_device, &session, b"command").expect("seal");
        assert_eq!(
            envelope::open(&keys.browser_to_device, &session, &sealed).expect("open"),
            b"command"
        );
        assert!(envelope::open(record.as_bytes(), &session, &sealed).is_err());
        // And the record key's own records do not open with a command key.
        let as_record = seal_record(&record, &header(7), b"event").expect("seal");
        assert!(open_record(
            &RecordKey::from_bytes(&keys.browser_to_device).expect("32 bytes"),
            &header(7),
            &as_record
        )
        .is_err());
    }

    // ── The app agreement key ──────────────────────────────────────────────────────────────────

    #[test]
    fn the_agreement_key_is_kept_in_the_credential_store_and_reused() {
        let store = InMemorySecretStore::new();
        let first = AppAgreementKey::load_or_create(&store).expect("create");
        let second = AppAgreementKey::load_or_create(&store).expect("reload");
        assert_eq!(first.public_jwk(), second.public_jwk());
        assert!(store
            .get(SecretScope::App, NAME_RECORD_AGREEMENT)
            .unwrap()
            .is_some());
    }

    #[test]
    fn the_agreement_key_is_not_the_identity_key() {
        use crate::crypto::device_identity::DeviceIdentity;
        let store = InMemorySecretStore::new();
        let identity = DeviceIdentity::load_or_create(&store).expect("identity");
        let agreement = AppAgreementKey::load_or_create(&store).expect("agreement");
        assert_ne!(
            identity.public_jwk(),
            agreement.public_jwk(),
            "ECDSA and ECDH must not share one key"
        );
    }

    #[test]
    fn without_a_protected_store_there_is_no_agreement_key() {
        assert!(matches!(
            AppAgreementKey::load_or_create(&RefusingSecretStore),
            Err(RecordError::Store(_))
        ));
    }

    #[test]
    fn a_foreign_agreement_entry_is_reported_rather_than_replaced() {
        let store = InMemorySecretStore::new();
        store
            .put(SecretScope::App, NAME_RECORD_AGREEMENT, "not-a-key")
            .unwrap();
        assert!(matches!(
            AppAgreementKey::load_or_create(&store),
            Err(RecordError::MalformedAgreementKey)
        ));
    }

    // ── The browser's agreement claim ──────────────────────────────────────────────────────────

    #[test]
    fn an_agreement_key_is_only_accepted_with_the_browsers_own_signature() {
        let browser_identity = identity();
        let browser_agreement = SecretKey::random(&mut OsRng);
        let public = browser_agreement.public_key();
        let payload = agreement_claim_payload(DEPLOYMENT_A, BROWSER, &public).expect("payload");
        let signature: p256::ecdsa::Signature =
            ecdsa::signature::Signer::sign(&browser_identity, &payload);
        let signature: [u8; SIGNATURE_LEN] = signature.to_bytes().into();

        verify_agreement_claim(
            browser_identity.verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &public,
            &signature,
        )
        .expect("the approved browser signed this key");

        // A relay that swaps the key keeps the signature, and that is what fails.
        let swapped = SecretKey::random(&mut OsRng).public_key();
        assert!(matches!(
            verify_agreement_claim(
                browser_identity.verifying_key(),
                DEPLOYMENT_A,
                BROWSER,
                &swapped,
                &signature
            ),
            Err(RecordError::AgreementClaim)
        ));
        // As does lifting it onto another deployment or another browser key id.
        assert!(verify_agreement_claim(
            browser_identity.verifying_key(),
            DEPLOYMENT_B,
            BROWSER,
            &public,
            &signature
        )
        .is_err());
        assert!(verify_agreement_claim(
            browser_identity.verifying_key(),
            DEPLOYMENT_A,
            "brw_other_____________",
            &public,
            &signature
        )
        .is_err());
        // And another browser's identity key does not vouch for it.
        assert!(verify_agreement_claim(
            identity().verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &public,
            &signature
        )
        .is_err());
        // A short signature is refused before any curve work.
        assert!(verify_agreement_claim(
            browser_identity.verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &public,
            &signature[..32]
        )
        .is_err());
    }

    // ── The envelope ───────────────────────────────────────────────────────────────────────────

    #[test]
    fn an_envelope_round_trips_for_the_browser_it_was_wrapped_for() {
        let store = InMemorySecretStore::new();
        let agreement = AppAgreementKey::load_or_create(&store).expect("agreement");
        let app_identity = identity();
        let browser_secret = SecretKey::random(&mut OsRng);
        let record_key = RecordKey::generate();

        let envelope = wrap_record_key(
            &agreement,
            &app_identity,
            DEPLOYMENT_A,
            "conv_1",
            3,
            BROWSER,
            &browser_secret.public_key(),
            &record_key,
        )
        .expect("wrap");

        assert_eq!(envelope.protocol_version, PROTOCOL_VERSION);
        assert_eq!(envelope.key_generation, 3);
        assert_eq!(envelope.browser_key_id, BROWSER);
        assert_eq!(unb64(&envelope.nonce).expect("nonce").len(), NONCE_LEN);
        assert_eq!(
            unb64(&envelope.ciphertext).expect("ct").len(),
            RECORD_KEY_LEN + TAG_LEN
        );
        // The key is not in the envelope in the clear.
        assert!(!unb64(&envelope.ciphertext)
            .expect("ct")
            .windows(RECORD_KEY_LEN)
            .any(|w| w == record_key.as_bytes()));

        let opened = unwrap_record_key(
            &browser_secret,
            app_identity.verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &envelope,
        )
        .expect("unwrap");
        assert_eq!(opened.as_bytes(), record_key.as_bytes());
    }

    #[test]
    fn two_wraps_of_one_key_differ_and_both_open() {
        let store = InMemorySecretStore::new();
        let agreement = AppAgreementKey::load_or_create(&store).expect("agreement");
        let app_identity = identity();
        let browser_secret = SecretKey::random(&mut OsRng);
        let record_key = RecordKey::generate();

        let wrap = || {
            wrap_record_key(
                &agreement,
                &app_identity,
                DEPLOYMENT_A,
                "conv_1",
                0,
                BROWSER,
                &browser_secret.public_key(),
                &record_key,
            )
            .expect("wrap")
        };
        let a = wrap();
        let b = wrap();
        // Random nonce, so a re-issue is not a byte-identical envelope — and, more to the point,
        // the same nonce is never used twice under the one wrap key.
        assert_ne!(a.nonce, b.nonce);
        assert_ne!(a.ciphertext, b.ciphertext);
        for envelope in [&a, &b] {
            assert_eq!(
                unwrap_record_key(
                    &browser_secret,
                    app_identity.verifying_key(),
                    DEPLOYMENT_A,
                    BROWSER,
                    envelope
                )
                .expect("unwrap")
                .as_bytes(),
                record_key.as_bytes()
            );
        }
    }

    #[test]
    fn a_tampered_envelope_is_refused_field_by_field() {
        let store = InMemorySecretStore::new();
        let agreement = AppAgreementKey::load_or_create(&store).expect("agreement");
        let app_identity = identity();
        let browser_secret = SecretKey::random(&mut OsRng);
        let good = wrap_record_key(
            &agreement,
            &app_identity,
            DEPLOYMENT_A,
            "conv_1",
            3,
            BROWSER,
            &browser_secret.public_key(),
            &RecordKey::generate(),
        )
        .expect("wrap");

        let open = |envelope: &KeyEnvelope, deployment: &str, browser: &str| {
            unwrap_record_key(
                &browser_secret,
                app_identity.verifying_key(),
                deployment,
                browser,
                envelope,
            )
        };
        assert!(open(&good, DEPLOYMENT_A, BROWSER).is_ok());

        // The signature covers the routing fields, so each of these fails at the signature rather
        // than at the AEAD — the envelope is refused before the wrap key is derived.
        for (name, mutate) in [
            (
                "conversation",
                Box::new(|e: &mut KeyEnvelope| e.conversation_id = "conv_2".into())
                    as Box<dyn Fn(&mut KeyEnvelope)>,
            ),
            (
                "generation",
                Box::new(|e: &mut KeyEnvelope| e.key_generation = 4),
            ),
            (
                "ciphertext",
                Box::new(|e: &mut KeyEnvelope| {
                    let mut raw = unb64(&e.ciphertext).expect("ct");
                    raw[0] ^= 1;
                    e.ciphertext = b64(&raw);
                }),
            ),
            (
                "nonce",
                Box::new(|e: &mut KeyEnvelope| {
                    let mut raw = unb64(&e.nonce).expect("nonce");
                    raw[0] ^= 1;
                    e.nonce = b64(&raw);
                }),
            ),
            (
                "signature",
                Box::new(|e: &mut KeyEnvelope| {
                    let mut raw = unb64(&e.signature).expect("sig");
                    raw[0] ^= 1;
                    e.signature = b64(&raw);
                }),
            ),
            (
                "protocol version",
                Box::new(|e: &mut KeyEnvelope| e.protocol_version = PROTOCOL_VERSION + 1),
            ),
        ] {
            let mut broken = good.clone();
            mutate(&mut broken);
            assert!(
                open(&broken, DEPLOYMENT_A, BROWSER).is_err(),
                "a changed {name} was accepted"
            );
        }

        // Another deployment's path for the same envelope (D8), and another recipient's name.
        assert!(open(&good, DEPLOYMENT_B, BROWSER).is_err());
        assert!(open(&good, DEPLOYMENT_A, "brw_other_____________").is_err());

        // Another app's identity key does not vouch for it, and another browser's secret does not
        // open it even with the right signature.
        assert!(unwrap_record_key(
            &browser_secret,
            identity().verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &good
        )
        .is_err());
        assert!(unwrap_record_key(
            &SecretKey::random(&mut OsRng),
            app_identity.verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &good
        )
        .is_err());
    }

    #[test]
    fn an_envelope_for_another_generation_does_not_open_the_previous_ones_records() {
        // What revocation rests on: the generation is in the wrap transcript and in the record's
        // associated data, so an envelope the app issues for generation 1 carries a key that opens
        // nothing written under generation 0.
        let store = InMemorySecretStore::new();
        let agreement = AppAgreementKey::load_or_create(&store).expect("agreement");
        let app_identity = identity();
        let browser_secret = SecretKey::random(&mut OsRng);

        let gen0 = RecordKey::generate();
        let gen1 = RecordKey::generate();
        let sealed_under_gen0 = seal_record(&gen0, &header(7), b"before").expect("seal");

        let envelope = wrap_record_key(
            &agreement,
            &app_identity,
            DEPLOYMENT_A,
            "conv_1",
            1,
            BROWSER,
            &browser_secret.public_key(),
            &gen1,
        )
        .expect("wrap");
        let delivered = unwrap_record_key(
            &browser_secret,
            app_identity.verifying_key(),
            DEPLOYMENT_A,
            BROWSER,
            &envelope,
        )
        .expect("unwrap");

        assert!(matches!(
            open_record(&delivered, &header(7), &sealed_under_gen0),
            Err(RecordError::Open)
        ));
    }
}
