// RLY-4-6 — presigned S3 URLs for **already encrypted** relay attachments.
//
// The rest of the relay carries ciphertext in a database column. An attachment is megabytes, so it
// carries it in the object store instead, and everything else about the arrangement is the same
// sentence from the design: 첨부는 암호화 후 업로드하고, 크기·형식·경로 검사는 복호화하는 앱에서
// 다시 수행한다 (§7.1).
//
// What that sentence means for this file, precisely:
//
//   1. **The server never sees a byte of plaintext and never a file name.** The bytes are sealed with
//      the conversation's record key before they leave the machine that owns them, in 1 MiB chunks,
//      and the name, media type, size and digest are in a sealed manifest that is chunk 0. So there
//      is no `filename` parameter here, no `contentType`, and no column for either — see
//      `STORED_FIELDS`, which is the whitelist the metadata row is built from.
//   2. **The checks here are the ones a carrier can make**: is this your conversation, is the id
//      well-formed, is the ciphertext under the per-file ceiling, does it fit in your 100 MiB. The
//      checks that need the plaintext — the real 25 MiB limit, the media type, the path — are re-run
//      by the app after it decrypts, and refusing there is what actually protects the runner.
//   3. **A presign is not an upload.** The metadata row is written when the URL is issued, because
//      that is the only moment the server can decide a quota; an upload that never happens leaves a
//      row whose bytes the retention sweep and share-off both reclaim.
//
// Two callers, two credentials, one policy — the same split `relayController` already has:
//
//   browser half  `POST /api/agent/relay/conversations/:id/attachments/presign`, signed-in human,
//                 owner-only. Used by `web/src/agent/relay/remoteAttachments.ts` to upload a dropped
//                 file to a remote target and to download one for a local preview.
//   device half   `POST /api/agent/devices/:id/attachments/presign`, the device's own signature.
//                 Used by `relay/.../runtime/remote_attachments.rs` when a shared conversation
//                 references a stored attachment, and by the refusal path (`direction: "delete"`).
//
// Logging follows relayService's rule and for the same reason (§7.1): every line goes through a
// `log()` that copies a fixed whitelist and drops everything else. `relayAttachments.test.js` greps
// this file for that and for the absence of a name-shaped field.

const { t } = require("../i18n");
const { getRepos } = require("../repositories");
const fileService = require("./fileService");
const relayService = require("./relayService");
const { relayLimits } = require("../config/relay");

const relayRepo = () => getRepos().relayRepo;

// The guards this file shares with the relay queue. Imported rather than re-derived: "whose
// conversation is this" has exactly one answer and two copies of it would drift.
const {
  fail,
  requireOrg,
  requireId,
  requireInt,
  enforceRequestRate,
  assertStorageRoom,
  requireOwnedConversation,
} = relayService.internals;

/// Attachment ids are minted by the app (`att_` + 128 bits, base64url) and appear in an S3 key, so
// the prefix is required as well as the character class: without it any opaque id the caller chose
// would name an object under the conversation's prefix, and the prefix is what share-off deletes by.
const ATTACHMENT_ID_PATTERN = /^att_[A-Za-z0-9_-]{1,120}$/;

/// The three things a caller may ask for. `delete` is the app's refusal path (the object it just
// decrypted and rejected) and is not offered to a browser — a browser that could delete by id could
// delete an attachment the app is mid-download of.
const DIRECTIONS = ["put", "get", "delete"];

/// How long a presigned URL lives. Five minutes for a write, matching every other upload presign in
// `fileService`; an hour for a read, because a preview may be opened from a list the user is
// scrolling and re-presigning on every thumbnail would be a request per chip.
const PUT_EXPIRY_SECONDS = 300;
const GET_EXPIRY_SECONDS = 3600;

/// Everything the metadata row may carry. A whitelist, not a denylist: the failure mode worth
// preventing is a future caller passing `{ ..., filename }` and something spreading it into the
// row, and only a whitelist survives that.
const STORED_FIELDS = ["attachmentId", "sizeBytes", "createdAt"];

/// What may appear in a log line. Same shape and same reasoning as relayService's `LOGGABLE`.
const LOGGABLE = [
  "orgId", "userId", "deviceId", "conversationId", "attachmentId",
  "direction", "sizeBytes", "count", "objects", "code",
];

function log(event, fields = {}) {
  const safe = {};
  for (const key of LOGGABLE) {
    if (fields[key] !== undefined) safe[key] = fields[key];
  }
  console.log(`[relay] ${event}`, safe);
}

// ── keys ───────────────────────────────────────────────────────────────────────────────────────

/// `upload/relay/<orgId>/<conversationId>/` — the prefix share-off deletes.
///
// One object per attachment, not one per chunk: the sealed chunks are concatenated into a single
// object, so the number of round trips does not grow with the file and the prefix delete does not
// have to know a chunk count. The chunk boundaries are recoverable from the manifest, which is why
// the manifest is chunk 0 rather than a separate object.
function conversationPrefix(orgId, conversationId) {
  return `upload/relay/${orgId}/${conversationId}/`;
}

function objectKey(orgId, conversationId, attachmentId) {
  return `${conversationPrefix(orgId, conversationId)}${attachmentId}`;
}

function requireAttachmentId(value) {
  const id = String(value == null ? "" : value);
  if (!ATTACHMENT_ID_PATTERN.test(id)) {
    throw fail(t("errors.relay.invalid_attachment_id"), 400, "RELAY_INVALID_ATTACHMENT_ID");
  }
  return id;
}

function requireDirection(value) {
  const direction = String(value == null ? "" : value);
  if (!DIRECTIONS.includes(direction)) {
    throw fail(t("errors.relay.invalid_direction"), 400, "RELAY_INVALID_DIRECTION");
  }
  return direction;
}

/// base64url of a SHA-256, as every digest in the contract is spelled. Optional on a `put` from the
// app (which hashes what it wrote) and required from a browser, because the app re-checks it after
// downloading and a missing value there would make the check vacuous.
function requireCiphertextDigest(value, { required }) {
  if (value == null || value === "") {
    if (!required) return null;
    throw fail(t("errors.relay.attachment_checksum_required"), 400, "RELAY_ATTACHMENT_CHECKSUM_REQUIRED");
  }
  const digest = String(value);
  if (!/^[A-Za-z0-9_-]{43}$/.test(digest)) {
    throw fail(t("errors.relay.invalid_metadata"), 400, "RELAY_INVALID_CHECKSUM");
  }
  return digest;
}

// ── the presign ────────────────────────────────────────────────────────────────────────────────

/// The per-file ceiling, in ciphertext bytes. See `config/relay.js::maxAttachmentBytes` for why it is
// not 25 MiB exactly.
function assertUnderFileCap(sizeBytes) {
  const max = relayLimits().maxAttachmentBytes;
  if (sizeBytes > max) {
    throw fail(
      t("errors.relay.attachment_too_large", undefined, { max }),
      413,
      "RELAY_ATTACHMENT_TOO_LARGE"
    );
  }
  return sizeBytes;
}

/// One presign, once the caller's right to the conversation has been established.
///
/// `conv` is the binding row — the only thing the server knows about a conversation — and it supplies
/// the owner whose quota the bytes count against. Callers must not pass their own idea of the owner:
/// a device authenticated as itself still gets its conversation's owner from the binding, so a device
/// cannot charge somebody else's ceiling.
async function presign({ orgId, conv, deviceId, attachmentId, direction, sizeBytes, sha256OfCiphertext, digestRequired }) {
  const id = requireAttachmentId(attachmentId);
  const dir = requireDirection(direction);
  const key = objectKey(orgId, conv.conversationId, id);

  if (dir === "get") {
    // Only something already presigned for a `put` can be read: the row is the record that the id
    // belongs to this conversation, and without it a caller could presign a GET for any string.
    const row = await relayRepo().getConversationAttachment(orgId, conv.conversationId, id);
    if (!row) throw fail(t("errors.relay.attachment_not_found"), 404, "RELAY_ATTACHMENT_NOT_FOUND");
    // `generateDownloadUrl`'s name argument drives inline-vs-attachment content types for issue
    // files. There is no name here and the bytes are ciphertext, so it is passed the object key —
    // which has no extension, and therefore lands on the octet-stream-ish default.
    const url = await fileService.generateDownloadUrl(key, id);
    log("attachment.presigned", {
      orgId, userId: conv.ownerUserId, conversationId: conv.conversationId,
      attachmentId: id, direction: dir, sizeBytes: row.sizeBytes,
    });
    return {
      attachmentId: id,
      direction: dir,
      method: "GET",
      url,
      sizeBytes: row.sizeBytes,
      expiresInSeconds: GET_EXPIRY_SECONDS,
    };
  }

  if (dir === "delete") {
    const row = await relayRepo().deleteConversationAttachment(orgId, conv.conversationId, id);
    // Idempotent: an app that retries its refusal after a lost reply must not be told the second
    // attempt failed. The object is deleted either way, because the row and the object can disagree
    // (a presigned PUT that landed after the row was dropped).
    await fileService.deleteFiles([key]).catch((e) => {
      console.error("[relay] 첨부 객체 삭제 실패:", e && e.message ? e.message : e);
    });
    log("attachment.deleted", {
      orgId, userId: conv.ownerUserId, conversationId: conv.conversationId,
      attachmentId: id, direction: dir, sizeBytes: row ? row.sizeBytes : 0,
    });
    return { attachmentId: id, direction: dir, deleted: true, sizeBytes: row ? row.sizeBytes : 0 };
  }

  // put
  const size = requireInt(sizeBytes, "RELAY_INVALID_ATTACHMENT_SIZE");
  if (size === 0) {
    throw fail(t("errors.relay.invalid_metadata"), 400, "RELAY_INVALID_ATTACHMENT_SIZE");
  }
  assertUnderFileCap(size);
  const digest = requireCiphertextDigest(sha256OfCiphertext, { required: !!digestRequired });

  // The 100 MiB ceiling, charged to the conversation's owner. A re-presign of the same id is a retry
  // and its delta is the size difference, so the check is against what this call would *add*.
  const existing = await relayRepo().getConversationAttachment(orgId, conv.conversationId, id);
  const delta = size - (existing ? existing.sizeBytes : 0);
  if (delta > 0) await assertStorageRoom(orgId, conv.ownerUserId, delta);

  const { attachment } = await relayRepo().putConversationAttachment(orgId, conv.conversationId, {
    // Built from the whitelist, so a caller's extra fields cannot become stored fields.
    ...pick({ attachmentId: id, sizeBytes: size, createdAt: new Date().toISOString() }),
    ownerUserId: conv.ownerUserId,
    deviceId: deviceId || conv.deviceId || null,
    retentionMs: relayLimits().retentionDays * 24 * 60 * 60 * 1000,
  });

  const url = await fileService.generateRelayAttachmentUploadUrl(key);
  log("attachment.presigned", {
    orgId, userId: conv.ownerUserId, conversationId: conv.conversationId,
    attachmentId: id, direction: dir, sizeBytes: size,
  });
  return {
    attachmentId: id,
    direction: dir,
    method: "PUT",
    url,
    sizeBytes: attachment.sizeBytes,
    // Echoed so the uploader can bind the digest it computed into its own `attachment.put-remote`
    // without a second hash pass. The server stores it nowhere — it is the app that verifies it.
    sha256OfCiphertext: digest,
    expiresInSeconds: PUT_EXPIRY_SECONDS,
  };
}

function pick(fields) {
  const out = {};
  for (const key of STORED_FIELDS) {
    if (fields[key] !== undefined) out[key] = fields[key];
  }
  return out;
}

// ── the two entry points ───────────────────────────────────────────────────────────────────────

/// The browser's presign. Owner-only, and the conversation has to be one the owner already shares —
/// `requireOwnedConversation` is the binding check, and a conversation with no binding is one nothing
/// has been written under, i.e. one that is not shared. 404 either way (design §7.4: another
/// account's ciphertext, metadata and key envelopes are refused, not described).
async function presignForBrowser({ orgId, userId, conversationId, attachmentId, direction, sizeBytes, sha256OfCiphertext }) {
  requireOrg(orgId);
  await enforceRequestRate(userId);
  const dir = requireDirection(direction);
  if (dir === "delete") {
    // The app owns the refusal path. A browser that could delete by id could delete an attachment
    // the app is mid-download of, and it has no way to know that it is.
    throw fail(t("errors.relay.invalid_direction"), 400, "RELAY_INVALID_DIRECTION");
  }
  const conv = await requireOwnedConversation(orgId, userId, conversationId);
  return presign({
    orgId,
    conv,
    deviceId: conv.deviceId,
    attachmentId,
    direction: dir,
    sizeBytes,
    sha256OfCiphertext,
    // A browser's ciphertext is verified by the app after it downloads it, so the digest has to be
    // fixed before any byte is uploaded. Without it the app would have nothing to compare against.
    digestRequired: true,
  });
}

/// The app's presign, authenticated by the device's own signature (`relayDeviceAuth` + `requireSelf`).
///
/// The conversation still has to be bound, still has to belong to this device's owner, and — unlike
/// the browser path — has to be bound to *this* device when it is bound at all: an app may only touch
/// the attachments of conversations it is the target of.
async function presignForDevice({ orgId, device, conversationId, attachmentId, direction, sizeBytes, sha256OfCiphertext }) {
  requireOrg(orgId);
  await enforceRequestRate(device.ownerUserId);
  const convId = requireId(conversationId, "RELAY_INVALID_CONVERSATION_ID");
  const conv = await relayRepo().getConversation(orgId, convId);
  if (!conv || conv.ownerUserId !== device.ownerUserId) {
    throw fail(t("errors.relay.conversation_not_found"), 404, "CONVERSATION_NOT_FOUND");
  }
  if (conv.deviceId && conv.deviceId !== device.deviceId) {
    throw fail(t("errors.relay.conversation_not_found"), 404, "CONVERSATION_NOT_FOUND");
  }
  return presign({
    orgId,
    conv,
    deviceId: device.deviceId,
    attachmentId,
    direction,
    sizeBytes,
    sha256OfCiphertext,
    // The app hashes what it sealed and re-hashes what it downloads, so the digest is its own
    // business on this path. Accepted when offered, not demanded.
    digestRequired: false,
  });
}

// ── share off ──────────────────────────────────────────────────────────────────────────────────

/// Every object under the conversation's prefix, gone (design §7: 공유 해제 후에는 … 서버 복사본
/// 삭제를 요청하며).
///
/// By prefix rather than by the rows, on purpose: a presigned PUT that landed after its row expired,
/// or a row lost to a partial failure, would otherwise leave ciphertext in the bucket that nothing
/// remembers and nothing would ever delete. The prefix is the only complete statement of what this
/// conversation put there.
///
/// Never throws. Share-off has already deleted the rows by the time this runs, and a bucket that is
/// briefly unavailable must not turn "your copy is deleted" into an error the user cannot act on —
/// it is logged, and the next share-off (or the org delete) sweeps the same prefix again.
async function purgeConversation(orgId, conversationId) {
  const prefix = conversationPrefix(orgId, conversationId);
  try {
    const objects = await fileService.deleteByPrefix(prefix);
    if (objects) log("attachment.purged", { orgId, conversationId, objects });
    return objects;
  } catch (e) {
    console.error("[relay] 첨부 접두 삭제 실패:", e && e.message ? e.message : e);
    return 0;
  }
}

module.exports = {
  ATTACHMENT_ID_PATTERN,
  DIRECTIONS,
  STORED_FIELDS,
  LOGGABLE,
  PUT_EXPIRY_SECONDS,
  GET_EXPIRY_SECONDS,
  conversationPrefix,
  objectKey,
  presignForBrowser,
  presignForDevice,
  purgeConversation,
};
