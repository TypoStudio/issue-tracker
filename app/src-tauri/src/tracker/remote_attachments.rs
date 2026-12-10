//! Encrypted attachments over the relay (IST-122 R4) — v1's `runtime/remote_attachments.rs`.
//!
//! Over the loopback a file rides in the frame (`attachment.put`, 256 KiB per command). Over the relay
//! that would push a 25 MiB file through a command queue whose envelope cap is 256 KiB, so the bytes go
//! to the object store and the command (`tracker.attachment.put-remote`) carries only their shape.
//!
//! One object per attachment:
//!
//! ```text
//! object := salt ‖ chunk(0) ‖ chunk(1) ‖ … ‖ chunk(n-1)
//! salt := 16 random bytes, fresh for every sealed object
//! chunk(i) := u32(len of ciphertext, big endian) ‖ ciphertext(i)
//! key := HKDF-SHA256(salt = SHA-256("SITKRELAY-ATTKEY-v2" ‖ u8(pv) ‖ lp(deploymentId)
//!        ‖ lp(conversationId) ‖ u32(keyGeneration) ‖ lp(attachmentId) ‖ lp(base64url(salt))),
//!        ikm = recordKey, info = "SITKRELAY-ATTKEY-v2")
//! ciphertext(i) := AES-256-GCM(key, nonce(i), aad(i), plaintext(i)) ‖ 16-byte tag
//! nonce(i) := u32(5) ‖ u64(i)
//! aad(i) := "SITKRELAY-ATT-v1" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId)
//!           ‖ u32(keyGeneration) ‖ lp(attachmentId) ‖ u32(i)
//! plaintext(0) := the manifest, JSON: {"name","mime","size","sha256","chunkCount"}
//! plaintext(i>0) := bytes [ (i-1)·1MiB, i·1MiB ) of the file
//! ```
//!
//! Every sealed object has its own key (`records::crypto::attachment_key`), so chunk `i` of two files —
//! the same nonce value — is never sealed twice under one key, even under the account's control key,
//! and neither is chunk `i` of one attachment id sealed twice (a re-share draws a new salt). The name is
//! inside the sealed manifest, so the server cannot store one; the salt and the length prefixes are the
//! only unauthenticated bytes (a wrong salt picks a key that opens nothing, a wrong length a slice that
//! does not open); the attachment id is in the associated data, so a relay cannot splice one file's
//! chunks into another's.
//!
//! **Browser → app** ([`accept_remote_upload`]): everything about the command is untrusted, so the app
//! downloads the object itself and re-runs every check of the loopback upload against the plaintext —
//! the declared ciphertext size and digest, the manifest's size and digest, the media type (sniffed,
//! not believed), and the 10 files / 25 MiB / 100 MiB ceilings by feeding the plaintext through
//! `attachments::put` itself. A refusal deletes the object.
//!
//! **App → browser** ([`share_attachment`]): the app seals a file of a shared conversation, uploads it
//! with a presign from its own device route and records `tracker.attachment.shared` — itself sealed and
//! queued, because the conversation is shared — with the ciphertext's digest, which the browser checks
//! the downloaded object against before it opens anything, and the object's salt.
//!
//! The key is the conversation's own record key, or — for a conversation the app has not keyed — the
//! account's control key, as the relayed commands are (`tracker::relay`). The chunk AAD binds the
//! conversation id either way.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::crypto::PROTOCOL_VERSION;
use crate::runtime::attachments::{self, Attachment, AttachmentError, MAX_CHUNK_BYTES, MAX_FILE_BYTES};
use crate::runtime::context::RuntimeContext;
use crate::runtime::protocol::reject;
use crate::tracker::records::crypto::{
    open_attachment_chunk, seal_attachment_chunk, AttachmentChunkHeader, RecordKey, ATTACHMENT_SALT_LEN,
};
use crate::tracker::records::store::{self as record_store, Owner};

/// One plaintext chunk of a file.
pub const CHUNK_BYTES: usize = 1024 * 1024;
/// The sealed manifest's ceiling.
pub const MAX_MANIFEST_BYTES: usize = 4096;
/// The manifest plus a 25 MiB file's chunks.
pub const MAX_CHUNKS: u32 = 1 + (MAX_FILE_BYTES as u32).div_ceil(CHUNK_BYTES as u32);
/// The largest object a 25 MiB file seals into.
pub const MAX_OBJECT_BYTES: u64 =
    ATTACHMENT_SALT_LEN as u64 + MAX_FILE_BYTES + 16 * (MAX_CHUNKS as u64) + MAX_MANIFEST_BYTES as u64 + 16;
const LEN_PREFIX: usize = 4;

/// Chunk 0: what the file is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub sha256: String,
    pub chunk_count: u32,
}

impl Manifest {
    fn chunks_for(size: u64) -> u32 {
        1 + (size as usize).div_ceil(CHUNK_BYTES) as u32
    }
}

#[derive(Debug)]
pub enum RemoteAttachmentError {
    Limit(String),
    ChecksumMismatch,
    NotFound,
    NotShared,
    Unreachable(String),
    Crypto(String),
    Runtime(String),
}

impl RemoteAttachmentError {
    pub fn code(&self) -> &'static str {
        match self {
            RemoteAttachmentError::Limit(_) => reject::ATTACHMENT_LIMIT,
            RemoteAttachmentError::ChecksumMismatch => reject::ATTACHMENT_CHECKSUM_MISMATCH,
            RemoteAttachmentError::NotFound | RemoteAttachmentError::NotShared => reject::ATTACHMENT_NOT_FOUND,
            RemoteAttachmentError::Unreachable(_) => reject::STORAGE_UNAVAILABLE,
            RemoteAttachmentError::Crypto(_) | RemoteAttachmentError::Runtime(_) => reject::RUNTIME,
        }
    }

    pub fn message(&self) -> String {
        match self {
            RemoteAttachmentError::Limit(m) => m.clone(),
            RemoteAttachmentError::ChecksumMismatch => "첨부 파일이 전송 중 손상되었습니다. 다시 첨부해 주세요.".to_string(),
            RemoteAttachmentError::NotFound => "첨부 파일을 찾을 수 없습니다.".to_string(),
            RemoteAttachmentError::NotShared => "이 대화는 공유 중이 아니라 첨부를 올릴 수 없습니다.".to_string(),
            RemoteAttachmentError::Unreachable(why) => format!("첨부 저장소에 연결할 수 없습니다: {why}"),
            RemoteAttachmentError::Crypto(why) => format!("첨부를 봉인하지 못했습니다: {why}"),
            RemoteAttachmentError::Runtime(why) => why.clone(),
        }
    }
}

impl std::fmt::Display for RemoteAttachmentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message())
    }
}

impl From<AttachmentError> for RemoteAttachmentError {
    fn from(e: AttachmentError) -> Self {
        match e {
            AttachmentError::Limit(m) => RemoteAttachmentError::Limit(m),
            AttachmentError::ChecksumMismatch => RemoteAttachmentError::ChecksumMismatch,
            AttachmentError::NotFound => RemoteAttachmentError::NotFound,
            other => RemoteAttachmentError::Runtime(other.message()),
        }
    }
}

type Fut<'a, T> = Pin<Box<dyn Future<Output = Result<T, RemoteAttachmentError>> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Put,
    Get,
    Delete,
}

impl Direction {
    pub fn as_str(self) -> &'static str {
        match self {
            Direction::Put => "put",
            Direction::Get => "get",
            Direction::Delete => "delete",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PresignRequest {
    pub conversation_id: String,
    pub attachment_id: String,
    pub direction: Direction,
    pub size_bytes: u64,
    pub sha256_of_ciphertext: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Presign {
    pub url: String,
}

/// The device's presign route, as the account's device.
pub trait PresignApi: Send + Sync {
    fn presign(&self, request: PresignRequest) -> Fut<'_, Presign>;
}

/// The object store a presigned URL points into.
pub trait ObjectStore: Send + Sync {
    fn put<'a>(&'a self, url: &'a str, body: Vec<u8>) -> Fut<'a, ()>;
    fn get<'a>(&'a self, url: &'a str) -> Fut<'a, Vec<u8>>;
}

fn header(origin: &str, conversation_id: &str, key_generation: u32, attachment_id: &str, salt: &str, chunk_index: u32) -> AttachmentChunkHeader {
    AttachmentChunkHeader::new(PROTOCOL_VERSION, origin, conversation_id, key_generation, attachment_id, salt, chunk_index)
}

/// The base64url salt in an object's header, or `None` for an object too short to have one.
pub fn object_salt(object: &[u8]) -> Option<String> {
    object.get(..ATTACHMENT_SALT_LEN).map(|raw| URL_SAFE_NO_PAD.encode(raw))
}

/// base64url SHA-256, the digest form both sides compare.
pub fn digest(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(bytes))
}

/// Seals a file into one object under a fresh salt: the manifest (its size, digest and chunk count
/// recomputed from the bytes) and the data chunks.
pub fn seal_object(
    key: &RecordKey,
    origin: &str,
    conversation_id: &str,
    key_generation: u32,
    attachment_id: &str,
    manifest: &Manifest,
    plaintext: &[u8],
) -> Result<Vec<u8>, RemoteAttachmentError> {
    let mut salt = [0u8; ATTACHMENT_SALT_LEN];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut salt);
    seal_object_with_salt(key, origin, conversation_id, key_generation, attachment_id, salt, manifest, plaintext)
}

/// [`seal_object`] with the salt given — for the fixture, which has to be reproducible.
#[allow(clippy::too_many_arguments)]
pub(crate) fn seal_object_with_salt(
    key: &RecordKey,
    origin: &str,
    conversation_id: &str,
    key_generation: u32,
    attachment_id: &str,
    salt: [u8; ATTACHMENT_SALT_LEN],
    manifest: &Manifest,
    plaintext: &[u8],
) -> Result<Vec<u8>, RemoteAttachmentError> {
    let salt_text = URL_SAFE_NO_PAD.encode(salt);
    let mut manifest = manifest.clone();
    manifest.size = plaintext.len() as u64;
    manifest.sha256 = digest(plaintext);
    manifest.chunk_count = Manifest::chunks_for(manifest.size);
    let manifest_bytes = serde_json::to_vec(&manifest).map_err(|e| RemoteAttachmentError::Crypto(format!("manifest: {e}")))?;
    if manifest_bytes.len() > MAX_MANIFEST_BYTES {
        return Err(RemoteAttachmentError::Limit("첨부 정보가 너무 깁니다.".to_string()));
    }
    let mut out = Vec::with_capacity(plaintext.len() + 1024);
    out.extend_from_slice(&salt);
    let mut append = |index: u32, body: &[u8]| -> Result<(), RemoteAttachmentError> {
        let sealed = seal_attachment_chunk(key, &header(origin, conversation_id, key_generation, attachment_id, &salt_text, index), body)
            .map_err(|e| RemoteAttachmentError::Crypto(e.to_string()))?;
        out.extend_from_slice(&(sealed.len() as u32).to_be_bytes());
        out.extend_from_slice(&sealed);
        Ok(())
    };
    append(0, &manifest_bytes)?;
    for (n, part) in plaintext.chunks(CHUNK_BYTES).enumerate() {
        append(n as u32 + 1, part)?;
    }
    Ok(out)
}

fn split(object: &[u8], chunk_count: u32) -> Result<Vec<&[u8]>, RemoteAttachmentError> {
    let mut out = Vec::with_capacity(chunk_count as usize);
    let mut at = 0usize;
    while at < object.len() {
        if out.len() as u32 >= chunk_count || at + LEN_PREFIX > object.len() {
            return Err(RemoteAttachmentError::ChecksumMismatch);
        }
        let len = u32::from_be_bytes([object[at], object[at + 1], object[at + 2], object[at + 3]]) as usize;
        at += LEN_PREFIX;
        if len > object.len() - at || len > CHUNK_BYTES + MAX_MANIFEST_BYTES + 16 {
            return Err(RemoteAttachmentError::ChecksumMismatch);
        }
        out.push(&object[at..at + len]);
        at += len;
    }
    if out.len() as u32 != chunk_count {
        return Err(RemoteAttachmentError::ChecksumMismatch);
    }
    Ok(out)
}

/// Opens an object into its manifest and file bytes, every chunk authenticated and the manifest's
/// own size and digest checked against the bytes.
pub fn open_object(
    key: &RecordKey,
    origin: &str,
    conversation_id: &str,
    key_generation: u32,
    attachment_id: &str,
    chunk_count: u32,
    object: &[u8],
) -> Result<(Manifest, Vec<u8>), RemoteAttachmentError> {
    if chunk_count == 0 || chunk_count > MAX_CHUNKS {
        return Err(RemoteAttachmentError::Limit(format!("첨부 조각 수가 한도를 넘었습니다 (최대 {MAX_CHUNKS}).")));
    }
    let salt = object_salt(object).ok_or(RemoteAttachmentError::ChecksumMismatch)?;
    let chunks = split(&object[ATTACHMENT_SALT_LEN..], chunk_count)?;
    let open_at = |index: u32, body: &[u8]| -> Result<Vec<u8>, RemoteAttachmentError> {
        open_attachment_chunk(key, &header(origin, conversation_id, key_generation, attachment_id, &salt, index), body)
            .map_err(|_| RemoteAttachmentError::ChecksumMismatch)
    };
    let manifest_bytes = open_at(0, chunks[0])?;
    if manifest_bytes.len() > MAX_MANIFEST_BYTES {
        return Err(RemoteAttachmentError::Limit("첨부 정보가 너무 깁니다.".to_string()));
    }
    let manifest: Manifest = serde_json::from_slice(&manifest_bytes).map_err(|_| RemoteAttachmentError::ChecksumMismatch)?;
    if manifest.size > MAX_FILE_BYTES {
        return Err(RemoteAttachmentError::Limit(format!("첨부 파일이 너무 큽니다 (최대 {} MiB).", MAX_FILE_BYTES / (1024 * 1024))));
    }
    if manifest.chunk_count != chunk_count {
        return Err(RemoteAttachmentError::ChecksumMismatch);
    }
    let mut plaintext = Vec::with_capacity(manifest.size as usize);
    for (n, chunk) in chunks.iter().enumerate().skip(1) {
        plaintext.extend_from_slice(&open_at(n as u32, chunk)?);
        if plaintext.len() as u64 > manifest.size {
            return Err(RemoteAttachmentError::ChecksumMismatch);
        }
    }
    if plaintext.len() as u64 != manifest.size || digest(&plaintext) != manifest.sha256 {
        return Err(RemoteAttachmentError::ChecksumMismatch);
    }
    Ok((manifest, plaintext))
}

const IMAGE_MAGIC: [(&str, &[u8]); 4] = [
    ("image/png", b"\x89PNG\r\n\x1a\n"),
    ("image/jpeg", b"\xff\xd8\xff"),
    ("image/gif", b"GIF8"),
    ("image/webp", b"RIFF"),
];

/// The media type to store: an image type only when the bytes start the way that type does,
/// `application/octet-stream` otherwise — a declared type is not believed.
pub fn sniff_mime(declared: &str, bytes: &[u8]) -> String {
    let declared = declared.trim().to_ascii_lowercase();
    if !declared.starts_with("image/") {
        return declared;
    }
    for (mime, magic) in IMAGE_MAGIC {
        if bytes.starts_with(magic) && declared == mime {
            return declared;
        }
    }
    "application/octet-stream".to_string()
}

/// The command's fields (`tracker.attachment.put-remote`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PutRemote {
    pub attachment_id: String,
    pub chunk_count: u32,
    pub size_bytes: u64,
    pub sha256_of_ciphertext: String,
}

/// The key a conversation's attachments are sealed under: its own live key, or the account's control
/// key when the app has not keyed it.
fn sealing_key(ctx: &dyn RuntimeContext, owner: Owner<'_>, conversation_id: &str) -> Result<record_store::StoredRecordKey, RemoteAttachmentError> {
    let storage = ctx.storage().map_err(|e| RemoteAttachmentError::Runtime(e.to_string()))?;
    let crypto = |e: record_store::RecordStoreError| RemoteAttachmentError::Crypto(e.to_string());
    if let Some(own) = record_store::live_key(&storage, owner, conversation_id).map_err(crypto)? {
        return Ok(own);
    }
    if !record_store::all_generations(&storage, owner, conversation_id).map_err(crypto)?.is_empty() {
        // Keyed once, retired since: nothing to seal under but its own, and it has no live one.
        return Err(RemoteAttachmentError::NotShared);
    }
    record_store::live_key(&storage, owner, crate::runtime::protocol::CONTROL_CONVERSATION_ID)
        .map_err(crypto)?
        .ok_or(RemoteAttachmentError::NotShared)
}

/// Downloads and checks a browser's upload, stores it, or refuses it and deletes the object.
pub async fn accept_remote_upload(
    ctx: &dyn RuntimeContext,
    presign: &dyn PresignApi,
    objects: &dyn ObjectStore,
    owner: Owner<'_>,
    conversation_id: &str,
    command: &PutRemote,
) -> Result<Attachment, RemoteAttachmentError> {
    if crate::runtime::ids::AttachmentId::parse(&command.attachment_id).is_err() {
        return Err(RemoteAttachmentError::Runtime("첨부 ID 형식이 올바르지 않습니다.".to_string()));
    }
    if command.chunk_count < 2 || command.chunk_count > MAX_CHUNKS {
        return Err(RemoteAttachmentError::Limit(format!("첨부 조각 수가 올바르지 않습니다 (2~{MAX_CHUNKS}).")));
    }
    if command.size_bytes == 0 || command.size_bytes > MAX_OBJECT_BYTES {
        return Err(RemoteAttachmentError::Limit("첨부 암호문이 너무 큽니다.".to_string()));
    }
    let result = download_and_store(ctx, presign, objects, owner, conversation_id, command).await;
    if result.is_err() {
        let delete = PresignRequest {
            conversation_id: conversation_id.to_string(),
            attachment_id: command.attachment_id.clone(),
            direction: Direction::Delete,
            size_bytes: 0,
            sha256_of_ciphertext: None,
        };
        if let Err(e) = presign.presign(delete).await {
            eprintln!("[relay] 거부한 원격 첨부 객체를 지우지 못했습니다: {e}");
        }
    }
    result
}

async fn download_and_store(
    ctx: &dyn RuntimeContext,
    presign: &dyn PresignApi,
    objects: &dyn ObjectStore,
    owner: Owner<'_>,
    conversation_id: &str,
    command: &PutRemote,
) -> Result<Attachment, RemoteAttachmentError> {
    let attachment_id = command.attachment_id.as_str();
    let slot = presign
        .presign(PresignRequest {
            conversation_id: conversation_id.to_string(),
            attachment_id: attachment_id.to_string(),
            direction: Direction::Get,
            size_bytes: 0,
            sha256_of_ciphertext: None,
        })
        .await?;
    let object = objects.get(&slot.url).await?;
    if object.len() as u64 != command.size_bytes || digest(&object) != command.sha256_of_ciphertext {
        return Err(RemoteAttachmentError::ChecksumMismatch);
    }
    let key = sealing_key(ctx, owner, conversation_id)?;
    let (manifest, plaintext) =
        open_object(&key.key, owner.origin, conversation_id, key.key_generation, attachment_id, command.chunk_count, &object)?;
    let mime = sniff_mime(&manifest.mime, &plaintext);
    // Through the loopback upload's own function, so its every limit applies.
    let parts: Vec<&[u8]> = if plaintext.is_empty() { vec![&[][..]] } else { plaintext.chunks(MAX_CHUNK_BYTES).collect() };
    let chunk_count = parts.len() as u32;
    for (index, part) in parts.iter().enumerate() {
        attachments::put(
            ctx,
            owner.origin,
            conversation_id,
            attachments::PutChunk {
                attachment_id,
                filename: &manifest.name,
                mime_type: &mime,
                byte_length: manifest.size,
                sha256: &manifest.sha256,
                chunk_index: index as u32,
                chunk_count,
                data: &URL_SAFE_NO_PAD.encode(part),
            },
        )
        .await?;
    }
    Ok(attachments::get(ctx, owner.origin, attachment_id)?)
}

/// What [`share_attachment`] did, and what `tracker.attachment.shared` carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedAttachment {
    pub attachment_id: String,
    pub chunk_count: u32,
    pub size_bytes: u64,
    /// base64url SHA-256 over the uploaded object.
    pub sha256_of_ciphertext: String,
    /// base64url of the object's salt, which its header carries too.
    pub salt: String,
}

/// Seals a stored file of a shared conversation, uploads it, and records `tracker.attachment.shared`.
pub async fn share_attachment(
    ctx: &Arc<dyn RuntimeContext>,
    presign: &dyn PresignApi,
    objects: &dyn ObjectStore,
    owner: Owner<'_>,
    conversation_id: &str,
    attachment_id: &str,
) -> Result<SharedAttachment, RemoteAttachmentError> {
    if crate::tracker::share::shared_as(ctx.as_ref(), owner.origin, conversation_id).as_deref() != Some(owner.account) {
        return Err(RemoteAttachmentError::NotShared);
    }
    let row = attachments::get(ctx.as_ref(), owner.origin, attachment_id)?;
    if row.conversation_id != conversation_id || !row.complete() {
        return Err(RemoteAttachmentError::NotFound);
    }
    let plaintext = tokio::fs::read(row.path())
        .await
        .map_err(|e| RemoteAttachmentError::Runtime(format!("첨부 파일을 읽지 못했습니다: {e}")))?;
    if plaintext.len() as u64 > MAX_FILE_BYTES {
        return Err(RemoteAttachmentError::Limit(format!("첨부 파일이 너무 큽니다 (최대 {} MiB).", MAX_FILE_BYTES / (1024 * 1024))));
    }
    let key = sealing_key(ctx.as_ref(), owner, conversation_id)?;
    let manifest = Manifest { name: row.name.clone(), mime: row.mime.clone(), size: 0, sha256: String::new(), chunk_count: 0 };
    let object = seal_object(&key.key, owner.origin, conversation_id, key.key_generation, attachment_id, &manifest, &plaintext)?;
    if object.len() as u64 > MAX_OBJECT_BYTES {
        return Err(RemoteAttachmentError::Limit("첨부 암호문이 너무 큽니다.".to_string()));
    }
    let size_bytes = object.len() as u64;
    let sha256_of_ciphertext = digest(&object);
    let salt = object_salt(&object).ok_or_else(|| RemoteAttachmentError::Crypto("no salt".into()))?;
    let slot = presign
        .presign(PresignRequest {
            conversation_id: conversation_id.to_string(),
            attachment_id: attachment_id.to_string(),
            direction: Direction::Put,
            size_bytes,
            sha256_of_ciphertext: Some(sha256_of_ciphertext.clone()),
        })
        .await?;
    let chunk_count = Manifest::chunks_for(plaintext.len() as u64);
    objects.put(&slot.url, object).await?;
    let mut fields = serde_json::Map::new();
    fields.insert("attachmentId".into(), attachment_id.into());
    fields.insert("chunkCount".into(), chunk_count.into());
    fields.insert("sizeBytes".into(), size_bytes.into());
    fields.insert("sha256OfCiphertext".into(), sha256_of_ciphertext.clone().into());
    fields.insert("salt".into(), salt.clone().into());
    crate::runtime::outbox::EventLog::new(Arc::clone(ctx))
        .record_feature(&crate::tracker::protocol::PROTOCOL, owner.origin, conversation_id, crate::tracker::protocol::share::ATTACHMENT_SHARED, fields)
        .map_err(|e| RemoteAttachmentError::Runtime(e.to_string()))?;
    Ok(SharedAttachment { attachment_id: attachment_id.to_string(), chunk_count, size_bytes, sha256_of_ciphertext, salt })
}

// ---------------------------------------------------------------------------
// The real calls
// ---------------------------------------------------------------------------

/// Whether a presigned URL the server handed over is one this app fetches: https, or — for a server
/// on this computer — http to this computer. The URL is the server's word, and the app would otherwise
/// issue requests to any address on its network for it. The host is vetted further once resolved
/// ([`address_allowed`]).
pub fn object_url_ok(origin: &str, url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else { return false };
    match parsed.scheme() {
        "https" => true,
        "http" => is_loopback_host(&parsed) && loopback_server(origin),
        _ => false,
    }
}

fn is_loopback_host(u: &url::Url) -> bool {
    matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]" | "::1"))
}

/// A server on this computer (`http://localhost…`), the one case where the object store may be too.
fn loopback_server(origin: &str) -> bool {
    url::Url::parse(origin).is_ok_and(|o| o.scheme() == "http" && is_loopback_host(&o))
}

/// Whether an address is on the public internet: not loopback, private (RFC 1918, unique local),
/// link-local, site-local, shared (CGNAT), documentation, benchmarking, multicast, broadcast or
/// unspecified — nor an IPv6 address that embeds an IPv4 one a gateway would reach on our behalf
/// (NAT64 `64:ff9b::/96`, 6to4 `2002::/16`, Teredo `2001::/32`), whose IPv4 half this check never sees.
pub fn is_public(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || a == 0
                || a >= 240
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0 && v4.octets()[2] == 0)
                || (a == 198 && (18..20).contains(&b)))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let [first, second, ..] = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || (first & 0xffc0) == 0xfec0
                || (first == 0x2001 && (second == 0x0db8 || second == 0))
                || first == 0x2002
                || v6.segments()[..6] == [0x64, 0xff9b, 0, 0, 0, 0])
        }
    }
}

/// Whether the app connects to `ip` for an object URL whose host is `host`: the server's own host is
/// the server (it is already talked to); anything else must be a public address, except a loopback
/// address for a server on this computer. Pure, for the tests.
pub fn address_allowed(origin: &str, host: &str, ip: std::net::IpAddr) -> bool {
    let origin_host = url::Url::parse(origin).ok().and_then(|o| o.host_str().map(str::to_ascii_lowercase));
    if origin_host.as_deref() == Some(host.to_ascii_lowercase().as_str()) {
        return true;
    }
    if ip.is_loopback() {
        return loopback_server(origin);
    }
    is_public(ip)
}

const OBJECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

/// Presigned GET/PUT, no redirects, to a vetted address the request is pinned to.
pub struct HttpObjectStore {
    pub origin: String,
}

impl HttpObjectStore {
    /// A client for `url`: its scheme checked, its host resolved once, every address vetted
    /// ([`address_allowed`]), and the connection pinned to the vetted address — a second lookup by the
    /// HTTP stack cannot land somewhere else.
    async fn client_for(&self, url: &str) -> Result<reqwest::Client, RemoteAttachmentError> {
        let refuse = || RemoteAttachmentError::Unreachable("presign 응답의 주소를 쓸 수 없습니다".into());
        if !object_url_ok(&self.origin, url) {
            return Err(refuse());
        }
        let parsed = url::Url::parse(url).map_err(|_| refuse())?;
        let host = parsed.host_str().ok_or_else(refuse)?.trim_start_matches('[').trim_end_matches(']').to_string();
        let port = parsed.port_or_known_default().ok_or_else(refuse)?;
        let addresses: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| RemoteAttachmentError::Unreachable(e.to_string()))?
            .collect();
        if addresses.is_empty() || !addresses.iter().all(|a| address_allowed(&self.origin, &host, a.ip())) {
            return Err(refuse());
        }
        // No proxy: a proxy would make its own lookup and connection, and the vetted address would be
        // the proxy's rather than the object store's.
        crate::tracker::server::checks::builder()
            .no_proxy()
            .timeout(OBJECT_TIMEOUT)
            .resolve(&host, addresses[0])
            .build()
            .map_err(|e| RemoteAttachmentError::Unreachable(e.to_string()))
    }
}

/// Reads a response body up to `cap` bytes, refusing past it without buffering the rest.
async fn read_capped(mut response: reqwest::Response, cap: u64) -> Result<Vec<u8>, RemoteAttachmentError> {
    let too_big = || RemoteAttachmentError::Limit("첨부 암호문이 너무 큽니다.".to_string());
    if response.content_length().is_some_and(|n| n > cap) {
        return Err(too_big());
    }
    let mut out = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| RemoteAttachmentError::Unreachable(e.to_string()))? {
        if out.len() as u64 + chunk.len() as u64 > cap {
            return Err(too_big());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

impl ObjectStore for HttpObjectStore {
    fn put<'a>(&'a self, url: &'a str, body: Vec<u8>) -> Fut<'a, ()> {
        Box::pin(async move {
            let response = self
                .client_for(url)
                .await?
                .put(url)
                .header("content-type", "application/octet-stream")
                .body(body)
                .send()
                .await
                .map_err(|e| RemoteAttachmentError::Unreachable(e.to_string()))?;
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(RemoteAttachmentError::Unreachable(format!("HTTP {status}")));
            }
            Ok(())
        })
    }

    fn get<'a>(&'a self, url: &'a str) -> Fut<'a, Vec<u8>> {
        Box::pin(async move {
            let response = self.client_for(url).await?.get(url).send().await.map_err(|e| RemoteAttachmentError::Unreachable(e.to_string()))?;
            let status = response.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(RemoteAttachmentError::Unreachable(format!("HTTP {status}")));
            }
            read_capped(response, MAX_OBJECT_BYTES).await
        })
    }
}

/// `POST /api/agent/devices/:id/attachments/presign`, signed as the account's device through the
/// running relay (`tracker::relay::RelayLoop::device_post`).
pub struct RelayPresign {
    pub origin: String,
    pub account: String,
}

impl PresignApi for RelayPresign {
    fn presign(&self, request: PresignRequest) -> Fut<'_, Presign> {
        Box::pin(async move {
            let relay = crate::tracker::relay::relay().ok_or_else(|| RemoteAttachmentError::Unreachable("relay not running".into()))?;
            let connection = crate::tracker::server::store::connection_of(&self.origin, &self.account).ok_or(RemoteAttachmentError::NotFound)?;
            let mut body = serde_json::Map::new();
            body.insert("conversationId".into(), request.conversation_id.clone().into());
            body.insert("attachmentId".into(), request.attachment_id.clone().into());
            body.insert("direction".into(), request.direction.as_str().into());
            if request.direction == Direction::Put {
                body.insert("sizeBytes".into(), request.size_bytes.into());
                if let Some(digest) = &request.sha256_of_ciphertext {
                    body.insert("sha256OfCiphertext".into(), digest.clone().into());
                }
            }
            let body = serde_json::to_vec(&serde_json::Value::Object(body)).map_err(|e| RemoteAttachmentError::Runtime(e.to_string()))?;
            let data = relay
                .device_post(&self.origin, &self.account, crate::tracker::relay::attachments_presign_path(&connection.device_id), body)
                .await
                .map_err(|e| match e {
                    crate::tracker::relay::RemoteApiError::Revoked => RemoteAttachmentError::NotFound,
                    crate::tracker::relay::RemoteApiError::Refused(413) => RemoteAttachmentError::Limit("HTTP 413".into()),
                    other => RemoteAttachmentError::Unreachable(other.to_string()),
                })?;
            if request.direction == Direction::Delete {
                return Ok(Presign { url: String::new() });
            }
            let url = data
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| RemoteAttachmentError::Unreachable("presign 응답에 URL 이 없습니다".into()))?;
            Ok(Presign { url: url.to_string() })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tracker::records::fixtures::{fixtures_dir, hex, pin, DEPLOYMENT_A};

    const ATTACHMENT_ID: &str = "att_oLu9IDck7nxUjxSfg4LWRQ";

    fn manifest() -> Manifest {
        Manifest { name: "login-error.png".into(), mime: "image/png".into(), size: 0, sha256: String::new(), chunk_count: 0 }
    }

    #[test]
    fn an_object_opens_with_its_key_and_refuses_any_edit() {
        let key = RecordKey::from_bytes(&[0x66; 32]).unwrap();
        let body = vec![7u8; CHUNK_BYTES + 10];
        let object = seal_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, &manifest(), &body).unwrap();
        let (m, plain) = open_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, 3, &object).unwrap();
        assert_eq!(plain, body);
        assert_eq!(m.chunk_count, 3);
        // Another attachment id, conversation or generation does not open.
        assert!(open_object(&key, DEPLOYMENT_A, "conv_1", 0, "att_other_attachment_id", 3, &object).is_err());
        assert!(open_object(&key, DEPLOYMENT_A, "conv_2", 0, ATTACHMENT_ID, 3, &object).is_err());
        assert!(open_object(&key, DEPLOYMENT_A, "conv_1", 1, ATTACHMENT_ID, 3, &object).is_err());
        let mut flipped = object.clone();
        let last = flipped.len() - 1;
        flipped[last] ^= 1;
        assert!(open_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, 3, &flipped).is_err());
        assert!(open_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, 2, &object).is_err());
        // Another salt in the header picks another key.
        let mut resalted = object.clone();
        resalted[0] ^= 1;
        assert!(open_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, 3, &resalted).is_err());
    }

    /// The same file under the same attachment id, sealed twice (a re-share): two salts, two keys.
    #[test]
    fn a_re_seal_of_one_attachment_id_draws_another_salt_and_key() {
        use crate::tracker::records::crypto::attachment_key;
        let key = RecordKey::from_bytes(&[0x66; 32]).unwrap();
        let body = b"same bytes".to_vec();
        let first = seal_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, &manifest(), &body).unwrap();
        let again = seal_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, &manifest(), &body).unwrap();
        let (a, b) = (object_salt(&first).unwrap(), object_salt(&again).unwrap());
        assert_ne!(a, b);
        let at = |salt: &str| AttachmentChunkHeader::new(PROTOCOL_VERSION, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, salt, 0);
        assert_ne!(attachment_key(&key, &at(&a)).unwrap(), attachment_key(&key, &at(&b)).unwrap());
        assert_ne!(first[ATTACHMENT_SALT_LEN..], again[ATTACHMENT_SALT_LEN..]);
        assert_eq!(open_object(&key, DEPLOYMENT_A, "conv_1", 0, ATTACHMENT_ID, 2, &again).unwrap().1, body);
    }

    #[test]
    fn a_declared_image_type_is_believed_only_with_its_bytes() {
        assert_eq!(sniff_mime("image/png", b"\x89PNG\r\n\x1a\nrest"), "image/png");
        assert_eq!(sniff_mime("image/png", b"<svg"), "application/octet-stream");
        assert_eq!(sniff_mime("text/plain", b"hi"), "text/plain");
    }

    #[test]
    fn an_object_address_is_the_servers_own_or_public() {
        let ip = |s: &str| s.parse::<std::net::IpAddr>().unwrap();
        let server = "https://tracker.example.com";
        assert!(address_allowed(server, "bucket.s3.example.com", ip("52.95.110.1")));
        assert!(address_allowed(server, "bucket.s3.example.com", ip("2600:1f18::1")));
        for private in [
            "10.0.0.5",
            "192.168.1.10",
            "172.16.0.1",
            "169.254.169.254",
            "127.0.0.1",
            "100.64.0.1",
            "::1",
            "fd00::1",
            "fe80::1",
            "fec0::1",
            "::ffff:10.0.0.1",
            "0.0.0.0",
            // IPv4 behind an IPv6 prefix a gateway translates: NAT64, 6to4, Teredo.
            "64:ff9b::a9fe:a9fe",
            "2002:a9fe:a9fe::1",
            "2001:0:4136:e378:8000:63bf:3fff:fdd2",
        ] {
            assert!(!address_allowed(server, "bucket.s3.example.com", ip(private)), "{private}");
        }
        // The server's own host is the server, wherever it is.
        assert!(address_allowed("https://tracker.corp.example", "tracker.corp.example", ip("10.0.0.5")));
        // Loopback only for a server on this computer.
        assert!(address_allowed("http://localhost:4000", "127.0.0.1", ip("127.0.0.1")));
        assert!(!address_allowed("http://localhost:4000", "minio.lan", ip("192.168.1.10")));
    }

    #[test]
    fn an_object_url_is_https_or_this_computers_own_for_a_local_server() {
        assert!(object_url_ok("https://a.test", "https://bucket.s3.example.com/x?sig"));
        assert!(!object_url_ok("https://a.test", "http://bucket.example.com/x"));
        assert!(!object_url_ok("https://a.test", "http://127.0.0.1:9000/x"));
        assert!(object_url_ok("http://localhost:4000", "http://127.0.0.1:9000/x"));
        assert!(!object_url_ok("http://localhost:4000", "http://10.0.0.5/x"));
        assert!(!object_url_ok("https://a.test", "file:///etc/passwd"));
    }

    struct FakeStore {
        object: std::sync::Mutex<Option<Vec<u8>>>,
        presigns: std::sync::Mutex<Vec<Direction>>,
    }

    impl PresignApi for FakeStore {
        fn presign(&self, request: PresignRequest) -> Fut<'_, Presign> {
            self.presigns.lock().unwrap().push(request.direction);
            Box::pin(async { Ok(Presign { url: "https://objects.test/x".into() }) })
        }
    }

    impl ObjectStore for FakeStore {
        fn put<'a>(&'a self, _url: &'a str, body: Vec<u8>) -> Fut<'a, ()> {
            *self.object.lock().unwrap() = Some(body);
            Box::pin(async { Ok(()) })
        }
        fn get<'a>(&'a self, _url: &'a str) -> Fut<'a, Vec<u8>> {
            let object = self.object.lock().unwrap().clone();
            Box::pin(async move { object.ok_or(RemoteAttachmentError::NotFound) })
        }
    }

    /// A browser's upload is stored only after the app re-checks it, under the conversation's key — or,
    /// for a conversation not keyed yet, the account's control key; a forged digest is refused and the
    /// object deleted.
    #[tokio::test]
    async fn a_remote_upload_is_rechecked_stored_or_refused_and_deleted() {
        use crate::runtime::test_ctx::InMemoryRuntimeContext;
        let ctx = InMemoryRuntimeContext::new();
        let origin = "https://attach-a.example.com";
        ctx.register_deployment(origin);
        let owner = Owner { origin, account: "alice" };
        let conversation = "conv_attachtest_conversa";
        let control = {
            let storage = ctx.storage().unwrap();
            record_store::current_key(&storage, owner, crate::runtime::protocol::CONTROL_CONVERSATION_ID, "t").unwrap()
        };
        let body = b"hello from another computer".to_vec();
        let attachment = "att_oLu9IDck7nxUjxSfg4LWRQ";
        let object = seal_object(&control.key, origin, conversation, control.key_generation, attachment, &Manifest { mime: "text/plain".into(), name: "note.txt".into(), ..manifest() }, &body).unwrap();
        let store = FakeStore { object: std::sync::Mutex::new(Some(object.clone())), presigns: std::sync::Mutex::new(Vec::new()) };
        let command = PutRemote { attachment_id: attachment.into(), chunk_count: 2, size_bytes: object.len() as u64, sha256_of_ciphertext: digest(&object) };
        let stored = accept_remote_upload(&ctx, &store, &store, owner, conversation, &command).await.unwrap();
        assert_eq!(stored.name, "note.txt");
        assert_eq!(*store.presigns.lock().unwrap(), vec![Direction::Get]);

        let forged = PutRemote { attachment_id: "att_forgedattachmentid0".into(), sha256_of_ciphertext: digest(b"other"), ..command.clone() };
        let refused = accept_remote_upload(&ctx, &store, &store, owner, conversation, &forged).await;
        assert!(matches!(refused, Err(RemoteAttachmentError::ChecksumMismatch)));
        assert_eq!(store.presigns.lock().unwrap().last(), Some(&Direction::Delete));
    }

    /// `records/attachment-chunks.json`, read by the web (`remoteAttachments.test.ts`).
    #[test]
    fn the_attachment_fixture_matches_what_this_build_produces() {
        let key = RecordKey::from_bytes(&[0x66; 32]).expect("32 bytes");
        let generation = 3u32;
        let body = b"the quick brown fox jumps over the lazy dog, twice over\n".repeat(3);
        // A fixed salt so the file is reproducible; the app draws a fresh one for every object.
        let object =
            seal_object_with_salt(&key, DEPLOYMENT_A, "conv_1", generation, ATTACHMENT_ID, [0x77; ATTACHMENT_SALT_LEN], &manifest(), &body)
                .expect("seal");
        let (manifest, plaintext) = open_object(&key, DEPLOYMENT_A, "conv_1", generation, ATTACHMENT_ID, 2, &object).expect("open");
        assert_eq!(plaintext, body);
        let salt = object_salt(&object).expect("salt");
        let at = ATTACHMENT_SALT_LEN;
        let manifest_len = u32::from_be_bytes([object[at], object[at + 1], object[at + 2], object[at + 3]]) as usize;
        let manifest_ct = &object[at + 4..at + 4 + manifest_len];
        let data_at = at + 4 + manifest_len;
        let data_len = u32::from_be_bytes([object[data_at], object[data_at + 1], object[data_at + 2], object[data_at + 3]]) as usize;
        let data_ct = &object[data_at + 4..data_at + 4 + data_len];
        let header_at = |index: u32| AttachmentChunkHeader::new(PROTOCOL_VERSION, DEPLOYMENT_A, "conv_1", generation, ATTACHMENT_ID, &salt, index);
        pin(
            &fixtures_dir("records"),
            "attachment-chunks",
            serde_json::json!({
                "label": "a manifest and one data chunk, sealed under the attachment's own key derived from one record key",
                "deploymentId": DEPLOYMENT_A,
                "conversationId": "conv_1",
                "keyGeneration": generation,
                "attachmentId": ATTACHMENT_ID,
                "salt": salt,
                "recordKey": URL_SAFE_NO_PAD.encode(key.as_bytes()),
                "attachmentKeyHex": hex(&crate::tracker::records::crypto::attachment_key(&key, &header_at(0)).expect("key")),
                "chunkCount": 2,
                "object": URL_SAFE_NO_PAD.encode(&object),
                "sha256OfCiphertext": digest(&object),
                "plaintext": String::from_utf8_lossy(&body),
                "manifest": manifest,
                "chunks": [
                    {
                        "chunkIndex": 0,
                        "plaintext": String::from_utf8_lossy(&serde_json::to_vec(&manifest).expect("manifest")),
                        "aadHex": hex(&header_at(0).aad().expect("aad")),
                        "nonceHex": hex(&header_at(0).nonce()),
                        "ciphertext": URL_SAFE_NO_PAD.encode(manifest_ct),
                    },
                    {
                        "chunkIndex": 1,
                        "plaintext": String::from_utf8_lossy(&body),
                        "aadHex": hex(&header_at(1).aad().expect("aad")),
                        "nonceHex": hex(&header_at(1).nonce()),
                        "ciphertext": URL_SAFE_NO_PAD.encode(data_ct),
                    },
                ],
            }),
        );
        assert_ne!(header_at(0).nonce(), header_at(1).nonce());
        assert_eq!(&header_at(0).nonce()[..4], &5u32.to_be_bytes());
    }
}
