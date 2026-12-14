const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const s3Client = require("../config/s3");
// Presigned URLs are hit by the browser directly, so use the client signed against the public
// endpoint (see s3.js).
const presignClient = s3Client.presignClient || s3Client;
const crypto = require("crypto");
const path = require("path");
const { t } = require("../i18n");

// Sanitize the file name that goes into the S3 key: basename strips path traversal (../),
// then safe characters only and a length cap. Every file is prefixed by a uuid segment, so
// uniqueness is already guaranteed — only the display name needs sanitizing.
function safeName(name) {
  const base = path.basename(String(name || "file")).replace(/[^\w.\-]+/g, "_");
  return base.slice(0, 200) || "file";
}

// Image formats the app accepts and may serve inline, by file extension. SVG is deliberately absent:
// it is a document that can run script.
const IMAGE_TYPE_BY_EXT = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", jfif: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp",
};
const IMAGE_TYPES = new Set(Object.values(IMAGE_TYPE_BY_EXT));

// Formats accepted only as profile images (avatars, org logos). HEIC is what phones produce and ICO
// is a common logo format; neither runs script and neither is offered for editor images.
const AVATAR_ONLY_TYPE_BY_EXT = { heic: "image/heic", heif: "image/heif", ico: "image/x-icon" };

// The type to store when the client declares nothing usable, by extension.
const FILE_TYPE_BY_EXT = {
  pdf: "application/pdf",
  txt: "text/plain", log: "text/plain",
  md: "text/markdown", markdown: "text/markdown",
  csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json",
  yaml: "text/yaml", yml: "text/yaml",
  zip: "application/zip", gz: "application/gzip", tar: "application/x-tar",
  "7z": "application/x-7z-compressed", rar: "application/vnd.rar",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  hwp: "application/x-hwp", hwpx: "application/hwp+zip",
  heic: "image/heic", heif: "image/heif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav",
};
const OCTET_STREAM = "application/octet-stream";

// A well-formed media type a browser would not run: anything but HTML, XML (including SVG and every
// other +xml type), script, the multipart/message containers some browsers render as pages, and the
// "unknown" types, which Chrome sniffs — an HTML body stored as unknown/unknown runs as a page.
// A declared type is kept when it passes, because a deployed relay app repeats its own label on the
// PUT and would otherwise fail the signature.
const MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const ACTIVE_TYPE_RE = /^(?:text\/(?:x-)?(?:html|xml|xsl|javascript|ecmascript|jscript|vbscript)|application\/(?:x-)?(?:xml|javascript|ecmascript|xslt|shockwave-flash|mimearchive|unknown)|unknown\/.*|multipart\/.*|message\/.*|.*\+xml)$/;
function isInertType(type) {
  return MEDIA_TYPE_RE.test(type) && !ACTIVE_TYPE_RE.test(type);
}

// Extensions never accepted as an image upload, whatever type comes with them.
const ACTIVE_EXTENSIONS = new Set(["html", "htm", "xhtml", "xht", "shtml", "svg", "svgz", "xml", "xsl", "xslt", "js", "mjs", "mht", "mhtml"]);

function normalizeMediaType(value) {
  return String(value || "").toLowerCase().split(";")[0].trim();
}

function extensionOf(fileName) {
  const m = /\.([a-z0-9]+)$/i.exec(path.basename(String(fileName || "")));
  return m ? m[1].toLowerCase() : "";
}

// The media type an upload is stored with, decided by the server: an image extension fixes the type
// (or octet-stream, if that is what was declared); otherwise a declared type a browser cannot execute is kept, and anything else falls back to the
// extension's type or octet-stream.
function uploadContentType(fileName, declared) {
  const ext = extensionOf(fileName);
  const given = normalizeMediaType(declared);
  // The relay app labels extensions it does not know (.avif, .jfif) octet-stream and repeats that.
  if (IMAGE_TYPE_BY_EXT[ext]) return given === OCTET_STREAM ? OCTET_STREAM : IMAGE_TYPE_BY_EXT[ext];
  if (isInertType(given)) return given;
  return FILE_TYPE_BY_EXT[ext] || OCTET_STREAM;
}

// The media type for an upload that must be an image (editor images, avatars). A known image
// extension fixes the type. A name without one — a pasted "blob", a dotted "shot 2026.01.01" — falls
// back to the declared type, which must be on the image list. Active-content names are refused.
function imageUploadContentType(fileName, declared, { avatar = false } = {}) {
  const ext = extensionOf(fileName);
  const given = normalizeMediaType(declared);
  const extra = avatar ? AVATAR_ONLY_TYPE_BY_EXT : {};
  let ct = IMAGE_TYPE_BY_EXT[ext] || extra[ext] || null;
  if (!ct && !ACTIVE_EXTENSIONS.has(ext) && (IMAGE_TYPES.has(given) || Object.values(extra).includes(given))) ct = given;
  if (!ct) {
    throw Object.assign(new Error(t("errors.file.image_only")), { statusCode: 400, errorCode: "UNSUPPORTED_IMAGE_TYPE" });
  }
  return ct;
}

const BUCKET = process.env.UPLOAD_BUCKET || (process.env.AWS_LAMBDA_FUNCTION_NAME ? "issue-tracker-upload-files" : "my-issue-tracker-upload");
const S3_REGION = process.env.S3_REGION || process.env.AWS_REGION || "us-east-1";
// Default upload limit when a project does not set its own = 3MB.
const DEFAULT_MAX_FILE_MB = 3;
// System cap on what a project may configure. 50MB by default; raise it with MAX_UPLOAD_MB.
const SYSTEM_MAX_UPLOAD_MB = Math.max(1, Math.floor(Number(process.env.MAX_UPLOAD_MB) || 50));
const MAX_FILE_SIZE = DEFAULT_MAX_FILE_MB * 1024 * 1024;
const MAX_FILES = 10;

function uuid() { return crypto.randomUUID(); }

// Presigned PUT that binds Content-Type. The presigner leaves content-type out of the signature
// unless told otherwise, and an unsigned header lets the uploader store any type under the key —
// so the PUT must send exactly `ContentType` or the store answers 403.
function presignPutUrl({ Bucket, Key, ContentType, ContentLength, expiresIn = 300 }) {
  const sized = Number.isSafeInteger(ContentLength);
  return getSignedUrl(presignClient, new PutObjectCommand({ Bucket, Key, ContentType, ...(sized ? { ContentLength } : {}) }), {
    expiresIn,
    signableHeaders: new Set(sized ? ["content-type", "content-length"] : ["content-type"]),
  });
}

// Per-project upload limit in bytes. Unset (0/legacy) falls back to the 3MB default.
// Clamped to SYSTEM_MAX_UPLOAD_MB — lowering the cap via env also restricts existing larger values.
function resolveMaxFileSize(project) {
  const mb = project && project.maxFileSizeMb > 0 ? project.maxFileSizeMb : DEFAULT_MAX_FILE_MB;
  return Math.min(mb, SYSTEM_MAX_UPLOAD_MB) * 1024 * 1024;
}

// Static public URL for editor images only. Bucket policy makes upload/editor-images/* public-read.
// presigned URLs (STS temporary credentials) expire in ~1 hour and break when stored in content, so use static URLs.
//
// A self-hosted bucket (Silo in docker compose, or S3 behind another endpoint) is not at
// bucket.s3.region.amazonaws.com, and the virtual-host form there points at AWS — an image pasted
// into an issue body would render as a broken link. When S3_PUBLIC_ENDPOINT is set, address the
// object the same path-style way the presigned URLs already do.
function editorImagePublicUrl(s3Key) {
  const encoded = s3Key.split("/").map(encodeURIComponent).join("/");
  const publicEndpoint = (process.env.S3_PUBLIC_ENDPOINT || "").replace(/\/+$/, "");
  if (publicEndpoint) return `${publicEndpoint}/${BUCKET}/${encoded}`;
  return `https://${BUCKET}.s3.${S3_REGION}.amazonaws.com/${encoded}`;
}

async function generateUploadUrls(projectId, issueId, files, existingCount, maxFileSize = MAX_FILE_SIZE) {
  if (!files || !files.length) throw Object.assign(new Error(t("errors.file.info_required")), { statusCode: 400 });
  if (existingCount + files.length > MAX_FILES) throw Object.assign(new Error(t("errors.file.too_many", undefined, { max: MAX_FILES })), { statusCode: 400 });

  const results = [];
  for (const f of files) {
    if (f.fileSize > maxFileSize) throw Object.assign(new Error(t("errors.file.size_exceeded", undefined, { name: f.fileName, max: Math.floor(maxFileSize / (1024 * 1024)) })), { statusCode: 400 });

    const id = uuid();
    const s3Key = `upload/projects/${projectId}/issues/${issueId}/${id}/${safeName(f.fileName)}`;

    const contentType = uploadContentType(f.fileName, f.contentType);
    const uploadUrl = await presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: contentType });

    results.push({
      id,
      fileName: f.fileName,
      fileSize: f.fileSize,
      contentType,
      s3Key,
      uploadUrl,
    });
  }
  return results;
}

// Direct multipart upload: the client sends file bytes to the API (form-data),
// the server PUTs them straight to S3 (no presigned round-trip). Mirrors the key
// scheme + limits of generateUploadUrls. `files` are multer memory-storage objects
// ({ originalname, buffer, size, mimetype }).
async function uploadAttachmentsDirect(projectId, issueId, files, existingCount, maxFileSize = MAX_FILE_SIZE) {
  if (!files || !files.length) throw Object.assign(new Error(t("errors.file.info_required")), { statusCode: 400 });
  if (existingCount + files.length > MAX_FILES) throw Object.assign(new Error(t("errors.file.too_many", undefined, { max: MAX_FILES })), { statusCode: 400 });

  const results = [];
  for (const f of files) {
    if (f.size > maxFileSize) throw Object.assign(new Error(t("errors.file.size_exceeded", undefined, { name: f.originalname, max: Math.floor(maxFileSize / (1024 * 1024)) })), { statusCode: 400 });

    const id = uuid();
    const s3Key = `upload/projects/${projectId}/issues/${issueId}/${id}/${safeName(f.originalname)}`;
    const contentType = uploadContentType(f.originalname, f.mimetype);
    if (isInlineImageName(f.originalname)) assertImageBytes(f.buffer);
    await s3Client.send(new PutObjectCommand({
      Bucket: BUCKET,
      Key: s3Key,
      Body: f.buffer,
      ContentType: contentType,
    }));

    results.push({ id, fileName: f.originalname, fileSize: f.size, contentType, s3Key });
  }
  return results;
}

// Text-like files are often stored with no charset (or as octet-stream), so the
// browser/iframe mis-decodes non-ASCII (e.g. Korean) on preview. Serve them as
// UTF-8 text/plain so they render inline and correctly. A browser never sniffs text/plain into HTML,
// so this is safe whatever the bytes are.
const TEXT_EXT_RE = /\.(txt|md|markdown|log|csv|tsv|json|ya?ml)$/i;
function inlineTextContentType(fileName) {
  return TEXT_EXT_RE.test(fileName || "") ? "text/plain; charset=utf-8" : null;
}

// Optional public base (CloudFront/CDN, e.g. https://your-cdn.example.com) for serving
// attachments via a clean unsigned path (/upload/*) instead of a presigned S3 URL.
// Required for external office viewers (MS/Google), which can't fetch signed S3 URLs.
// When unset, downloads stay presigned (access-controlled). Trade-off: a clean public
// URL is readable by anyone who knows the (unguessable UUID) key.
const ATTACHMENT_PUBLIC_BASE = process.env.ATTACHMENT_PUBLIC_BASE || "";
function publicAttachmentUrl(s3Key) {
  if (!ATTACHMENT_PUBLIC_BASE) return null;
  const encoded = s3Key.split("/").map(encodeURIComponent).join("/");
  return `${ATTACHMENT_PUBLIC_BASE.replace(/\/+$/, "")}/${encoded}`;
}

// RLY-4-6 — a presigned PUT for an **already encrypted** relay attachment.
//
// Separate from `generateUploadUrls` because none of that function's arguments exist here: there is
// no file name to sanitise (it is inside the sealed manifest), no content type to declare (the bytes
// are ciphertext), and no per-project size limit to apply (the relay has its own, in
// `config/relay.js`). The key is built by `relayAttachmentService`, which is also what enforces the
// `upload/relay/<orgId>/<conversationId>/` shape that share-off deletes by.
//
// Bound to application/octet-stream like every other presigned PUT: the object sits under upload/,
// which a deployment may serve from the app's own origin, so an unbound type would let the PUT
// store text/html there. Both clients (browser `uploadSealed`, app `remote_attachments`) send
// exactly this type.
async function generateRelayAttachmentUploadUrl(s3Key) {
  return presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: OCTET_STREAM });
}

// What a download URL asks the store to answer with. Decided from the file name, never from the
// stored type, because an object uploaded before Content-Type was signed can carry any type. Only
// images, PDFs, text and audio/video are shown inline; everything else is an octet-stream download.
function downloadResponseHeaders(fileName) {
  const ext = extensionOf(fileName);
  if (IMAGE_TYPE_BY_EXT[ext]) return { ResponseContentType: IMAGE_TYPE_BY_EXT[ext] };
  if (ext === "pdf") return { ResponseContentType: "application/pdf" };
  // Audio and video play in the browser's media element and cannot run script.
  if (/^(?:video|audio)\//.test(FILE_TYPE_BY_EXT[ext] || "")) return { ResponseContentType: FILE_TYPE_BY_EXT[ext] };
  const textType = inlineTextContentType(fileName);
  if (textType) return { ResponseContentType: textType };
  return { ResponseContentType: OCTET_STREAM, ResponseContentDisposition: "attachment" };
}

async function generateDownloadUrl(s3Key, fileName) {
  const command = new GetObjectCommand({ Bucket: BUCKET, Key: s3Key, ...downloadResponseHeaders(fileName) });
  return getSignedUrl(presignClient, command, { expiresIn: 3600 });
}

// IST-89-1: a presigned PUT for a file arriving from an `.itk` import. The caller builds the key, so
// the import can derive the same key again at commit instead of remembering it between requests.
// The caller chooses the type (the signature binds it) and sizes the expiry to the upload, because a
// URL still valid after the commit could replace a committed file.
function generateImportUploadUrl(s3Key, contentType, expiresIn, size) {
  return presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: contentType, ContentLength: size, expiresIn });
}

// Size of one object, or null when it does not exist. Listing rather than HeadObject because this
// is the call the Silo and Standalone storage paths already exercise (countByPrefix).
async function statObject(s3Key) {
  const res = await s3Client.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: s3Key, MaxKeys: 1 }));
  const hit = (res.Contents || [])[0];
  return hit && hit.Key === s3Key ? { size: hit.Size } : null;
}

// Deletes one object per request. `.itk` cleanup uses this rather than DeleteObjects so it behaves the
// same on S3, Silo and the Standalone store, whose bulk delete requires what the SDK does not send.
async function deleteKeysOneByOne(s3Keys) {
  for (const Key of s3Keys) await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key }));
}

// With `until`, stops at that time and returns false so a long deletion can continue in another call.
async function deletePrefixOneByOne(prefix, { until } = {}) {
  let ContinuationToken;
  do {
    const list = await s3Client.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken }));
    for (const o of list.Contents || []) {
      if (until && Date.now() > until) return false;
      await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: o.Key }));
    }
    ContinuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return true;
}

// Does this key sit in the storage folder of this issue (or this comment on it)? Every file an
// issue legitimately owns was keyed by the presign step under its id. The project segment is not
// pinned because a moved issue keeps its old keys.
function isIssueFileKey(s3Key, issueId, commentId) {
  if (typeof s3Key !== "string" || !issueId) return false;
  const parts = s3Key.split("/");
  if (parts.some(p => !p || p === "." || p === "..")) return false;
  if (parts[0] !== "upload" || parts[1] !== "projects" || parts[3] !== "issues" || parts[4] !== issueId) return false;
  if (commentId === undefined) return parts.length >= 7;
  return parts[5] === "comments" && parts[6] === commentId && parts.length >= 9;
}

// A file an `.itk` import brought in lives under the import, which no issue id is part of:
// upload/projects/<project>/imports/<importId>/<fileId>/<name>, or for a project import
// .../imports/<importId>/c<seq>/<fileId>/<name>. Returns the import id and, for the latter, the chunk.
function importOfKey(s3Key) {
  if (typeof s3Key !== "string") return null;
  const parts = s3Key.split("/");
  if (parts.some(p => !p || p === "." || p === "..")) return null;
  if (parts[0] !== "upload" || parts[1] !== "projects" || parts[3] !== "imports") return null;
  if (parts.length === 7) return { importId: parts[4], seq: null };
  const chunk = parts.length === 8 ? /^c([1-9]\d{0,6})$/.exec(parts[5]) : null;
  return chunk ? { importId: parts[4], seq: Number(chunk[1]) } : null;
}

// Whether a stored key is this issue's own file: in its folder, or under the import that created it,
// which only the import's record can say. Nothing on the issue itself is trusted for that, since
// issue records can carry whatever was once written to them. `lookup` lets a caller checking many
// keys avoid reading the same record repeatedly.
async function isIssueFile(s3Key, { projectId, issueId, commentId, lookup }) {
  if (isIssueFileKey(s3Key, issueId, commentId)) return true;
  const ref = importOfKey(s3Key);
  if (!ref || !issueId) return false;
  const repo = () => require("../repositories").getRepos().itkImportRepo;
  const orgOf = () => require("./issueManagerService").getProjectOrgId(projectId);
  const read = lookup || (async (id) => repo().get(await orgOf(), id));
  const row = await read(ref.importId);
  if (row?.status !== "committed") return false;
  if (ref.seq === null) return row.kind !== "project" && Array.isArray(row.issueIds) && row.issueIds.includes(issueId);
  if (row.kind !== "project") return false;
  const chunk = await repo().getChunk(await orgOf(), ref.importId, ref.seq);
  return !!chunk && chunk.issueIds.includes(issueId);
}

async function filterIssueFiles(s3Keys, context) {
  const keep = await Promise.all(s3Keys.map(k => isIssueFile(k, context).catch(() => false)));
  return s3Keys.filter((_, i) => keep[i]);
}

// The same check for a doc's folder. The space segment is free because a moved doc keeps its keys.
function isDocFileKey(s3Key, orgId, docId, commentId) {
  if (typeof s3Key !== "string" || !orgId || !docId) return false;
  const parts = s3Key.split("/");
  if (parts.some(p => !p || p === "." || p === "..")) return false;
  // upload/wiki/ is the old name of this folder; documents from before the rename still point at it.
  if (parts[0] !== "upload" || (parts[1] !== "docs" && parts[1] !== "wiki") || parts[2] !== orgId || parts[4] !== docId) return false;
  if (commentId === undefined) return parts.length >= 7;
  return parts[5] === "comments" && parts[6] === commentId && parts.length >= 9;
}

// True for the names served as an inline image — the ones whose bytes are checked at attach. By
// name, because the name is what decides the download's type.
function isInlineImageName(fileName) {
  return !!IMAGE_TYPE_BY_EXT[extensionOf(fileName)];
}

function isEditorImageKey(s3Key) {
  if (typeof s3Key !== "string") return false;
  const parts = s3Key.split("/");
  return parts.length === 4 && parts[0] === "upload" && parts[1] === "editor-images"
    && parts.every(p => p && p !== "." && p !== "..");
}

// Bytes needed to tell the image formats apart — covers an AVIF ftyp box's compatible brands.
const IMAGE_SNIFF_BYTES = 32;
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The image format the leading bytes really are, or null. Any format on the list is accepted
// whatever the extension says: a PNG named .jpg is mislabelled, not dangerous, and browsers show it.
function sniffImageType(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  const ascii = buf.toString("latin1", 0, Math.min(buf.length, IMAGE_SNIFF_BYTES));
  if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return "image/gif";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "image/webp";
  if (ascii.startsWith("BM") && buf.length >= 10 && buf.readUInt32LE(6) === 0) return "image/bmp";
  if (ascii.slice(4, 8) === "ftyp") {
    const brands = [ascii.slice(8, 12)];
    for (let i = 16; i + 4 <= ascii.length; i += 4) brands.push(ascii.slice(i, i + 4));
    if (brands.includes("avif") || brands.includes("avis")) return "image/avif";
    if (brands.some(b => HEIF_BRANDS.has(b))) return "image/heic";
  }
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return "image/x-icon";
  return null;
}

function notAnImage() {
  return Object.assign(new Error(t("errors.file.image_content_mismatch")), { statusCode: 400, errorCode: "IMAGE_CONTENT_MISMATCH" });
}

function assertImageBytes(buf) {
  if (!sniffImageType(buf)) throw notAnImage();
}

// Run at the step that attaches an uploaded image to a record: a ranged GET of the first bytes, one
// small request per newly attached object. A presigned PUT never shows the bytes to the server, so
// this is the first look at them; the signed Content-Type is what keeps them from running.
// Deletes with DeleteObject rather than deleteFiles — the Standalone store refuses the batch form without a
// checksum, as MinIO did (Silo, which replaced it in docker compose, accepts it).
async function assertStoredImage(s3Key) {
  let head;
  try {
    const res = await s3Client.send(new GetObjectCommand({ Bucket: BUCKET, Key: s3Key, Range: `bytes=0-${IMAGE_SNIFF_BYTES - 1}` }));
    head = Buffer.from(await res.Body.transformToByteArray());
  } catch (err) {
    // An empty object has no byte 0, which the store reports as a bad range.
    if (err?.name === "NoSuchKey" || err?.name === "NotFound") throw notAnImage();
    if (err?.name !== "InvalidRange") throw err;
    head = Buffer.alloc(0);
  }
  if (sniffImageType(head)) return;
  await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: s3Key }))
    .catch(err => console.error("mismatched upload delete failed:", err?.message || err));
  throw notAnImage();
}

// Private server-side state an import needs between requests. Never presigned.
async function putPrivateJson(s3Key, value) {
  await s3Client.send(new PutObjectCommand({ Bucket: BUCKET, Key: s3Key, Body: JSON.stringify(value), ContentType: "application/json" }));
}

async function getPrivateJson(s3Key) {
  const res = await s3Client.send(new GetObjectCommand({ Bucket: BUCKET, Key: s3Key }));
  return JSON.parse(Buffer.from(await res.Body.transformToByteArray()).toString("utf8"));
}

async function deleteFiles(s3Keys) {
  if (!s3Keys.length) return;
  await s3Client.send(new DeleteObjectsCommand({
    Bucket: BUCKET,
    Delete: { Objects: s3Keys.map(Key => ({ Key })) },
  }));
}

// Count S3 objects under a key prefix (paginated). Used by project purge preview.
// Works on both S3 and Silo (ListObjectsV2).
async function countByPrefix(prefix) {
  if (!prefix) return 0;
  let count = 0;
  let ContinuationToken;
  do {
    const res = await s3Client.send(new ListObjectsV2Command({
      Bucket: BUCKET, Prefix: prefix, ContinuationToken,
    }));
    count += res.KeyCount || (res.Contents ? res.Contents.length : 0);
    ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return count;
}

// Delete all S3 objects under a key prefix (paginated, 1000/batch via DeleteObjects).
// Returns the number of deleted objects. Works on both S3 and Silo.
async function deleteByPrefix(prefix) {
  if (!prefix) return 0;
  let deleted = 0;
  let ContinuationToken;
  do {
    const list = await s3Client.send(new ListObjectsV2Command({
      Bucket: BUCKET, Prefix: prefix, ContinuationToken,
    }));
    const objects = (list.Contents || []).map(o => ({ Key: o.Key }));
    if (objects.length) {
      // The Standalone store refuses the bulk call without the checksum the SDK does not send, as MinIO did.
      try {
        await s3Client.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: objects, Quiet: true } }));
      } catch (err) {
        if (err?.name !== "MissingContentMD5") throw err;
        await deleteKeysOneByOne(objects.map(o => o.Key));
      }
      deleted += objects.length;
    }
    ContinuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return deleted;
}

async function generateCommentUploadUrls(projectId, issueId, commentId, files, maxFileSize = MAX_FILE_SIZE) {
  if (!files || !files.length) throw Object.assign(new Error(t("errors.file.info_required")), { statusCode: 400 });
  if (files.length > MAX_FILES) throw Object.assign(new Error(t("errors.file.too_many", undefined, { max: MAX_FILES })), { statusCode: 400 });
  const results = [];
  for (const f of files) {
    if (f.fileSize > maxFileSize) throw Object.assign(new Error(t("errors.file.size_exceeded", undefined, { name: f.fileName, max: Math.floor(maxFileSize / (1024 * 1024)) })), { statusCode: 400 });
    const id = uuid();
    const s3Key = `upload/projects/${projectId}/issues/${issueId}/comments/${commentId}/${id}/${safeName(f.fileName)}`;
    const contentType = uploadContentType(f.fileName, f.contentType);
    const uploadUrl = await presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: contentType });
    results.push({ id, fileName: f.fileName, fileSize: f.fileSize, contentType, s3Key, uploadUrl });
  }
  return results;
}

// Doc attachments — same limits/flow as issue attachments, doc key scheme.
// Keys nest under the doc so deleteByPrefix(docFilePrefix) cleans doc + comment files.
function docFilePrefix(orgId, spaceId, docId) {
  return `upload/docs/${orgId}/${spaceId}/${docId}/`;
}

async function generateDocUploadUrls(orgId, spaceId, docId, files, existingCount, maxFileSize = MAX_FILE_SIZE) {
  if (!files || !files.length) throw Object.assign(new Error(t("errors.file.info_required")), { statusCode: 400 });
  if (existingCount + files.length > MAX_FILES) throw Object.assign(new Error(t("errors.file.too_many", undefined, { max: MAX_FILES })), { statusCode: 400 });
  const results = [];
  for (const f of files) {
    if (f.fileSize > maxFileSize) throw Object.assign(new Error(t("errors.file.size_exceeded", undefined, { name: f.fileName, max: Math.floor(maxFileSize / (1024 * 1024)) })), { statusCode: 400 });
    const id = uuid();
    const s3Key = `${docFilePrefix(orgId, spaceId, docId)}${id}/${safeName(f.fileName)}`;
    const contentType = uploadContentType(f.fileName, f.contentType);
    const uploadUrl = await presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: contentType });
    results.push({ id, fileName: f.fileName, fileSize: f.fileSize, contentType, s3Key, uploadUrl });
  }
  return results;
}

async function generateDocCommentUploadUrls(orgId, spaceId, docId, commentId, files, maxFileSize = MAX_FILE_SIZE) {
  if (!files || !files.length) throw Object.assign(new Error(t("errors.file.info_required")), { statusCode: 400 });
  if (files.length > MAX_FILES) throw Object.assign(new Error(t("errors.file.too_many", undefined, { max: MAX_FILES })), { statusCode: 400 });
  const results = [];
  for (const f of files) {
    if (f.fileSize > maxFileSize) throw Object.assign(new Error(t("errors.file.size_exceeded", undefined, { name: f.fileName, max: Math.floor(maxFileSize / (1024 * 1024)) })), { statusCode: 400 });
    const id = uuid();
    const s3Key = `${docFilePrefix(orgId, spaceId, docId)}comments/${commentId}/${id}/${safeName(f.fileName)}`;
    const contentType = uploadContentType(f.fileName, f.contentType);
    const uploadUrl = await presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: contentType });
    results.push({ id, fileName: f.fileName, fileSize: f.fileSize, contentType, s3Key, uploadUrl });
  }
  return results;
}

// Server-side variant of generateEditorImageUrl: writes the bytes straight to S3.
//
// The presigned form exists for a browser, which cannot use the server's credentials. Code running
// on the server has them, and asking it to presign a URL and then HTTP PUT to that URL means
// reaching the bucket through its *public* address — which inside a container is not reachable at
// all when that address is localhost.
async function uploadEditorImageDirect(fileName, contentType, body) {
  const ct = imageUploadContentType(fileName, contentType);
  assertImageBytes(body);
  const id = uuid();
  const s3Key = `upload/editor-images/${id}/${safeName(fileName)}`;
  await s3Client.send(new PutObjectCommand({ Bucket: BUCKET, Key: s3Key, Body: body, ContentType: ct }));
  return { s3Key, viewUrl: editorImagePublicUrl(s3Key) };
}

// Proof that this user, in this org, was handed this key by the presign step. A key is a public URL
// path that anyone viewing the image can read, so naming one proves nothing; without this proof a
// claim could put another org's image on a record and have it deleted along with that record.
// Valid for an hour: the editor uploads at save time, but a confirm dialog can sit in between.
const EDITOR_IMAGE_CLAIM_TTL_SECONDS = 3600;

function editorImageClaimSignature(s3Key, userId, orgId, expiresAt) {
  return crypto.createHmac("sha256", process.env.JWT_SECRET)
    .update(["editor-image-claim", s3Key, userId || "", orgId || "", expiresAt].join("\n"))
    .digest("hex");
}

function signEditorImageClaim(s3Key, userId, orgId) {
  const expiresAt = Math.floor(Date.now() / 1000) + EDITOR_IMAGE_CLAIM_TTL_SECONDS;
  return `${expiresAt}.${editorImageClaimSignature(s3Key, userId, orgId, expiresAt)}`;
}

function verifyEditorImageClaim(claim, s3Key, userId, orgId) {
  const [expiresAt, signature] = String(claim || "").split(".");
  if (!/^\d+$/.test(expiresAt || "") || Number(expiresAt) < Date.now() / 1000) return false;
  const expected = Buffer.from(editorImageClaimSignature(s3Key, userId, orgId, expiresAt));
  const given = Buffer.from(String(signature || ""));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function generateEditorImageUrl(fileName, contentType, { userId, orgId } = {}) {
  // Images only. The type is signed into the URL, so the object can only ever be stored as this
  // image type, even though its bytes are not seen until the record that uses it is saved
  // (assertStoredImage) and can change again until the URL expires.
  const ct = imageUploadContentType(fileName, contentType);
  const id = uuid();
  const s3Key = `upload/editor-images/${id}/${safeName(fileName)}`;
  const uploadUrl = await presignPutUrl({ Bucket: BUCKET, Key: s3Key, ContentType: ct });
  const viewUrl = editorImagePublicUrl(s3Key);
  return { uploadUrl, viewUrl, s3Key, contentType: ct, claim: signEditorImageClaim(s3Key, userId, orgId) };
}

module.exports = { putPrivateJson, getPrivateJson, generateImportUploadUrl, statObject, deleteKeysOneByOne, deletePrefixOneByOne, safeName, isIssueFile, filterIssueFiles, generateUploadUrls, generateRelayAttachmentUploadUrl, uploadAttachmentsDirect, uploadEditorImageDirect, generateCommentUploadUrls, docFilePrefix, generateDocUploadUrls, generateDocCommentUploadUrls, generateDownloadUrl, publicAttachmentUrl, isIssueFileKey, isDocFileKey, isEditorImageKey, isInlineImageName, verifyEditorImageClaim, uploadContentType, imageUploadContentType, presignPutUrl, assertStoredImage, deleteFiles, deleteByPrefix, countByPrefix, generateEditorImageUrl, editorImagePublicUrl, resolveMaxFileSize, BUCKET, S3_REGION, MAX_FILES, MAX_FILE_SIZE, DEFAULT_MAX_FILE_MB, SYSTEM_MAX_UPLOAD_MB };
