// What a request may set on an issue. Everything else on the record — comments, activities,
// attachment metadata, the code on create, timestamps, keys, ids — is written by the server, so a
// body that names those fields is ignored rather than trusted. Service-level callers (seed, import,
// CRM escalation, intents) build their own objects and do not go through this.
"use strict";

const fileSvc = require("./fileService");
const { t } = require("../i18n");

const ISSUE_FIELDS = [
  "title", "description", "resolutionNote", "resolution", "type", "priority", "status", "progress", "category",
  "estimatePoints", "workMinutes", "startDate", "endDate",
  "assigneeId", "assigneeIds", "watcherIds", "reporterId", "tags", "releaseId", "parentId",
  "accountId", "contactId", "crm", "customFields",
];

// POST /manage/issues. editorImageKeys is not stored as sent — see resolveEditorImageKeys.
const CREATE_FIELDS = new Set([...ISSUE_FIELDS, "projectId", "workloadConfirm", "editorImageKeys", "editorImageClaims"]);
// PATCH /manage/issues/:projectId/:issueId. projectId requests a move; code is the rename the issue
// detail screen offers, checked for duplicates by the controller.
const UPDATE_FIELDS = new Set([...ISSUE_FIELDS, "projectId", "code", "resolvedAt", "workloadConfirm", "editorImageKeys", "editorImageClaims"]);
// Bulk operations and the raw route skip the controller's move, rename and image checks, so those
// fields are not available there.
const DIRECT_FIELDS = new Set(ISSUE_FIELDS);

// Codes the server mints are <prefix>-<n>, or <parent code>-<n> for a sub-issue. Project prefixes are
// not validated at creation, so a rename may also use the project's own prefix verbatim.
const ISSUE_CODE_RE = /^[A-Z][A-Z0-9]*-\d+(-\d+)?$/;
function isValidIssueCode(code, projectPrefix) {
  if (typeof code !== "string" || !code) return false;
  if (ISSUE_CODE_RE.test(code)) return true;
  if (!projectPrefix) return false;
  const escaped = String(projectPrefix).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}-\\d+(-\\d+)?$`).test(code);
}

function pickFields(body, allowed) {
  const out = {};
  for (const [k, v] of Object.entries(body || {})) if (allowed.has(k)) out[k] = v;
  return out;
}

function invalidFileKey() {
  return Object.assign(new Error(t("errors.file.attachment_key_invalid")), { statusCode: 400, errorCode: "ATTACHMENT_KEY_INVALID" });
}

// editorImageKeys is the list the issue deletes from storage along with itself, and the web client
// resends the whole list. The record's own keys stay. A key new to the record has to come with the
// claim the presign step issued to this user in this org; without one it is left off the record and
// the object is not touched, so an old browser tab can still save. Only a proven key is read, and
// deleted if it turns out not to be an image.
async function resolveEditorImageKeys(claimed, existing, claims, { userId, orgId }) {
  const keys = new Set(Array.isArray(existing) ? existing : []);
  if (!Array.isArray(claimed)) return [...keys];
  for (const key of claimed) {
    if (keys.has(key)) continue;
    if (!fileSvc.isEditorImageKey(key)) throw invalidFileKey();
    const claim = claims && typeof claims === "object" && Object.hasOwn(claims, key) ? claims[key] : null;
    if (!fileSvc.verifyEditorImageClaim(claim, key, userId, orgId)) continue;
    await fileSvc.assertStoredImage(key);
    keys.add(key);
  }
  return [...keys];
}

// Comment attachments are uploaded before the comment exists, so their metadata comes back in the
// body. An entry the comment already has is kept as stored; a new one must live in this comment's
// own folder, has its server-owned fields filled in here, and is checked if it claims to be an image.
async function checkCommentAttachments(list, { issueId, commentId, uploadedBy, previous = [] }) {
  const known = new Map(previous.map(a => [a.id, a]));
  const now = new Date().toISOString();
  const out = [];
  for (const a of list) {
    if (a && known.has(a.id)) { out.push(known.get(a.id)); continue; }
    if (!a || !a.id || !a.fileName || !fileSvc.isIssueFileKey(a.s3Key, issueId, commentId)) throw invalidFileKey();
    const contentType = fileSvc.uploadContentType(a.fileName, a.contentType);
    if (fileSvc.isInlineImageName(a.fileName)) await fileSvc.assertStoredImage(a.s3Key);
    out.push({
      id: String(a.id), fileName: String(a.fileName), fileSize: Number(a.fileSize) || 0,
      contentType, s3Key: a.s3Key, uploadedBy: uploadedBy || null, uploadedAt: now,
    });
  }
  return out;
}

module.exports = { CREATE_FIELDS, UPDATE_FIELDS, DIRECT_FIELDS, pickFields, isValidIssueCode, resolveEditorImageKeys, checkCommentAttachments };
