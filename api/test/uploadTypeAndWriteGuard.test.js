// IST-90 — what an issue-writing request may set, and what an upload may be stored as.
//
// Two facts are pinned here. A request body only reaches an issue through a list of client-writable
// fields, so comments, attachments, ids and timestamps cannot be forged; and a presigned PUT binds
// Content-Type to a type the server picked from the file extension, so an upload cannot be stored as
// something a browser would run. The S3 calls and the issue service are the stubs — the code under
// test is the controller filtering and the fileService rules around them.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";
process.env.AWS_ACCESS_KEY_ID = "AKIATESTTESTTESTTEST";
process.env.AWS_SECRET_ACCESS_KEY = "testsecrettestsecrettestsecrettestsecret";

const ROOT = path.join(__dirname, "..", "src");

function stubModule(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const PROJECT = "project-a";
const ISSUE = "11111111-1111-4111-8111-111111111111";
const OTHER_ISSUE = "22222222-2222-4222-8222-222222222222";
const ownKey = (name) => `upload/projects/${PROJECT}/issues/${ISSUE}/abc/${name}`;
const commentKey = (cid, name) => `upload/projects/${PROJECT}/issues/${ISSUE}/comments/${cid}/abc/${name}`;
const foreignKey = `upload/projects/project-b/issues/${OTHER_ISSUE}/abc/secret.pdf`;

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

// In-memory issue service: records what would be written.
const world = { created: [], updated: [], rawWrites: [], issue: null };
const issueSvc = {
  getIssuesByProject: async () => [],
  getOrgIssueCodeSet: async () => new Set(),
  getProjects: async () => [{ id: PROJECT, prefix: "AAA" }],
  nextUniqueCode: () => "AAA-1",
  createIssue: async (projectId, issueData, createdBy) => {
    world.created.push({ projectId, issueData, createdBy });
    return { id: "new", code: issueData.code, ...issueData };
  },
  getIssue: async () => world.issue,
  updateIssue: async (projectId, issueId, updates) => {
    world.updated.push({ projectId, issueId, updates });
    return { id: issueId, ...updates };
  },
  updateIssueRaw: async (projectId, issueId, updates) => { world.rawWrites.push(updates); return updates; },
  getActiveOrgProjectIds: async () => [PROJECT],
  getProjectOrgId: async () => "org1",
  getProject: async () => ({ id: PROJECT }),
};
stubModule("services/issueManagerService.js", issueSvc);
stubModule("services/notificationService.js", { createNotification: async () => {} });
stubModule("services/googleChatService.js", { notifyPersonalCard: async () => {} });
stubModule("services/authService.js", { getAllUsers: async () => [] });
stubModule("services/triggerService.js", { dispatch: async () => {} });
stubModule("services/customFieldService.js", { validateValues: async (o, v) => v });
stubModule("services/workloadService.js", { gateForApi: async () => null });
stubModule("services/issueVisibility.js", {
  buildViewer: async () => ({ isManager: true }), canView: () => true, filterIssues: (a) => a,
  assertCanEdit: async () => {}, isSelfWatchToggle: () => false, requireIssueEdit: () => (q, s, n) => n(),
});
stubModule("middleware/roleMiddleware.js", {
  getUserScope: () => ({ unrestricted: true }),
  assertProjectAccess: () => {},
  assertProjectInActiveOrg: async () => {},
});

// S3 stub: answers ranged GETs from `stored`, records deletes.
const s3Client = require(path.join(ROOT, "config/s3.js"));
const stored = new Map();
const deleted = [];
s3Client.send = async (cmd) => {
  const name = cmd.constructor.name;
  if (name === "GetObjectCommand") {
    if (!stored.has(cmd.input.Key)) { const e = new Error("no key"); e.name = "NoSuchKey"; throw e; }
    const bytes = stored.get(cmd.input.Key);
    return { Body: { transformToByteArray: async () => new Uint8Array(bytes) } };
  }
  if (name === "DeleteObjectCommand") { deleted.push(cmd.input.Key); stored.delete(cmd.input.Key); return {}; }
  throw new Error(`unexpected S3 call ${name}`);
};

const fileSvc = require(path.join(ROOT, "services/fileService.js"));
const guard = require(path.join(ROOT, "services/issueWriteGuard.js"));
const ctrl = require(path.join(ROOT, "controllers/issueController.js"));

function call(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(p) { resolve({ status: this.statusCode, body: p }); return this; },
    };
    Promise.resolve(handler(req, res, reject)).catch(reject);
  });
}

function reqFor(body, params = {}) {
  return { body, params, activeOrgId: "org1", user: { sub: "u1", name: "Tester" }, currentUser: { name: "Tester" }, actor: { userId: "u1" } };
}

function reset() {
  world.created.length = 0; world.updated.length = 0; world.rawWrites.length = 0;
  world.issue = { id: ISSUE, projectId: PROJECT, code: "AAA-1", title: "t", editorImageKeys: [], attachments: [] };
  stored.clear(); deleted.length = 0;
}

const FORGED = {
  comments: [{ id: "c", userId: "someone-else", createdAt: "2001-01-01" }],
  activities: [{ type: "fake" }],
  attachments: [{ id: "a", s3Key: foreignKey, fileName: "secret.pdf" }],
  importedFrom: { system: "jira" },
  pluginData: { p: { x: 1 } },
  code: "FAKE-1",
  createdBy: "someone-else",
  createdAt: "2001-01-01T00:00:00.000Z",
  updatedAt: "2001-01-01T00:00:00.000Z",
  id: OTHER_ISSUE,
  PK: "PROJECT#x", SK: "ISSUE#y",
  orgId: "org2",
};

// ─── Bug 1: request bodies ───

test("create: forged server-owned fields never reach the record", async () => {
  reset();
  const body = { projectId: PROJECT, title: "real", description: "d", reporterId: "u2", assigneeIds: ["u1"], tags: ["x"], ...FORGED };
  const out = await call(ctrl.createIssue, reqFor(body));
  assert.strictEqual(out.status, 201);
  const { issueData, createdBy } = world.created[0];
  for (const k of Object.keys(FORGED)) if (k !== "code") assert.ok(!(k in issueData), `${k} was written`);
  assert.strictEqual(issueData.code, "AAA-1", "the code is the server's");
  assert.strictEqual(createdBy, "Tester", "the author is the caller, not the body");
  assert.strictEqual(issueData.reporterId, "u2", "the reporter picker still works");
  assert.deepStrictEqual(issueData.assigneeIds, ["u1"]);
});

test("create: sub-issue fields and CRM fields still pass", async () => {
  reset();
  const body = { projectId: PROJECT, title: "c", parentId: "", accountId: "acc", contactId: "con", crm: { channel: "x" }, workloadConfirm: "keep", workMinutes: 60, status: "backlog" };
  const out = await call(ctrl.createIssue, reqFor(body));
  assert.strictEqual(out.status, 201);
  const { issueData } = world.created[0];
  assert.strictEqual(issueData.accountId, "acc");
  assert.deepStrictEqual(issueData.crm, { channel: "x" });
  assert.strictEqual(issueData.workMinutes, 60);
});

test("create: a server path can still record its own fields beside the body", async () => {
  reset();
  const req = reqFor({ projectId: PROJECT, title: "from widget", widget: { pageUrl: "forged" } });
  req.serverIssueFields = { widget: { pageUrl: "https://page" } };
  await call(ctrl.createIssue, req);
  assert.strictEqual(world.created[0].issueData.widget.pageUrl, "https://page", "the body's widget lost to the server's");
});

test("update: forged fields are dropped; normal fields, code and project move remain", async () => {
  reset();
  const out = await call(ctrl.updateIssue, reqFor({ title: "edited", status: "review", code: "AAA-77", resolvedAt: "2026-01-01", ...FORGED, code: "AAA-77" }, { projectId: PROJECT, issueId: ISSUE }));
  assert.strictEqual(out.status, 200);
  const { updates } = world.updated[0];
  assert.strictEqual(updates.title, "edited");
  assert.strictEqual(updates.code, "AAA-77", "the rename the UI offers still works");
  assert.strictEqual(updates.resolvedAt, "2026-01-01");
  for (const k of ["comments", "activities", "attachments", "importedFrom", "pluginData", "createdBy", "createdAt", "id", "PK", "SK", "orgId"]) {
    assert.ok(!(k in updates), `${k} was written`);
  }
});

test("raw route: only client-writable fields are written, and no code or project", async () => {
  reset();
  await call(ctrl.updateIssueRaw, reqFor({ title: "r", code: "X-1", projectId: "other", resolvedAt: "2026-01-01", ...FORGED, code: "X-1" }, { projectId: PROJECT, issueId: ISSUE }));
  const w = world.rawWrites[0];
  assert.strictEqual(w.title, "r");
  for (const k of ["code", "projectId", "resolvedAt", "attachments", "comments", "importedFrom"]) assert.ok(!(k in w), `${k} was written`);
});

test("bulk: create and update operations are filtered too", async () => {
  reset();
  const req = reqFor({ operations: [
    { op: "create", payload: { projectId: PROJECT, title: "b1", ...FORGED } },
    { op: "update", payload: { projectId: PROJECT, issueId: ISSUE, title: "b2", resolvedAt: "2026-01-01", ...FORGED } },
  ] });
  const out = await call(ctrl.bulkIssues, req);
  assert.deepStrictEqual(out.body.data.results.map(r => r.success), [true, true]);
  assert.strictEqual(world.created[0].issueData.title, "b1");
  assert.ok(!("attachments" in world.created[0].issueData));
  assert.strictEqual(world.created[0].issueData.code, "AAA-1");
  assert.ok(!("attachments" in world.updated[0].updates));
  assert.ok(!("code" in world.updated[0].updates), "bulk has no duplicate-code check, so no rename");
  assert.ok(!("resolvedAt" in world.updated[0].updates));
});

const ME = { userId: "u1", orgId: "org1" };
const presignedImage = async (who = ME) => {
  const r = await fileSvc.generateEditorImageUrl("a.png", "image/png", who);
  return { key: r.s3Key, claim: r.claim };
};

test("editorImageKeys: a key outside editor-images is refused, keys already on the record stay", async () => {
  reset();
  await assert.rejects(() => guard.resolveEditorImageKeys([foreignKey], [], {}, ME), (e) => e.statusCode === 400);
  const old = "upload/editor-images/abc/a.png";
  assert.deepStrictEqual(await guard.resolveEditorImageKeys([old], [old], {}, ME), [old], "no claim needed for what the record has");
  assert.deepStrictEqual(await guard.resolveEditorImageKeys(undefined, [old], {}, ME), [old]);
});

test("editorImageKeys: a presigned key with its claim is added", async () => {
  reset();
  const { key, claim } = await presignedImage();
  stored.set(key, PNG_BYTES);
  assert.deepStrictEqual(await guard.resolveEditorImageKeys([key], [], { [key]: claim }, ME), [key]);
  assert.strictEqual(deleted.length, 0);
});

test("editorImageKeys: an unproven key is left off and the object is neither read nor deleted", async () => {
  reset();
  const victim = "upload/editor-images/victim/photo.png";
  stored.set(victim, Buffer.from("<html>not an image, and not ours</html>"));
  const reads = [];
  const send = s3Client.send;
  s3Client.send = async (cmd) => { reads.push(cmd.input.Key); return send(cmd); };
  try {
    const { key: mine, claim: myClaim } = await presignedImage();
    const cases = [{}, { [victim]: "garbage" }, { [victim]: myClaim }];
    for (const claims of cases) {
      assert.deepStrictEqual(await guard.resolveEditorImageKeys([victim], [], claims, ME), [], JSON.stringify(claims));
    }
    assert.deepStrictEqual(reads, [], "the object was not touched");
    assert.deepStrictEqual(deleted, []);
    assert.ok(stored.has(victim));

    const other = await presignedImage({ userId: "u2", orgId: "org1" });
    assert.deepStrictEqual(await guard.resolveEditorImageKeys([other.key], [], { [other.key]: other.claim }, ME), [], "another user's claim");
    const otherOrg = await presignedImage({ userId: "u1", orgId: "org2" });
    assert.deepStrictEqual(await guard.resolveEditorImageKeys([otherOrg.key], [], { [otherOrg.key]: otherOrg.claim }, ME), [], "another org's claim");
    assert.strictEqual(fileSvc.verifyEditorImageClaim(`1.${"0".repeat(64)}`, mine, ME.userId, ME.orgId), false, "expired");
  } finally { s3Client.send = send; }
});

test("editorImageKeys: a proven upload that is not an image is deleted and refused", async () => {
  reset();
  const { key, claim } = await presignedImage();
  stored.set(key, Buffer.from("<html><script>alert(1)</script></html>"));
  await assert.rejects(() => guard.resolveEditorImageKeys([key], [], { [key]: claim }, ME), (e) => e.statusCode === 400 && e.errorCode === "IMAGE_CONTENT_MISMATCH");
  assert.deepStrictEqual(deleted, [key], "the object does not stay behind");
});

test("create and update consume the claims and never store them", async () => {
  reset();
  const { key, claim } = await presignedImage();
  stored.set(key, PNG_BYTES);
  await call(ctrl.createIssue, reqFor({ projectId: PROJECT, title: "x", editorImageKeys: [key], editorImageClaims: { [key]: claim } }));
  assert.deepStrictEqual(world.created[0].issueData.editorImageKeys, [key]);
  assert.ok(!("editorImageClaims" in world.created[0].issueData));

  const next = await presignedImage();
  stored.set(next.key, PNG_BYTES);
  world.issue.editorImageKeys = [key];
  await call(ctrl.updateIssue, reqFor({ editorImageKeys: [key, next.key], editorImageClaims: { [next.key]: next.claim } }, { projectId: PROJECT, issueId: ISSUE }));
  assert.deepStrictEqual(world.updated[0].updates.editorImageKeys, [key, next.key]);
  assert.ok(!("editorImageClaims" in world.updated[0].updates));
});

test("PATCH code: must be a well-formed string; empty and non-strings are refused", async () => {
  const patch = (code) => call(ctrl.updateIssue, reqFor({ code }, { projectId: PROJECT, issueId: ISSUE }));
  reset();
  for (const bad of [{ a: 1 }, 123, ["AAA-1"], null, "", "aaa-1", "AAA", "AAA-", "AAA-1-2-3", "-1", "AAA-x"]) {
    await assert.rejects(patch(bad), (e) => e.statusCode === 400 && e.errorCode === "ISSUE_CODE_INVALID", JSON.stringify(bad));
  }
  assert.strictEqual(world.updated.length, 0, "nothing was written");
  for (const good of ["AAA-77", "A2B-1", "AAA-77-3"]) {
    reset();
    assert.strictEqual((await patch(good)).status, 200, good);
    assert.strictEqual(world.updated[0].updates.code, good);
  }
  reset();
  assert.strictEqual((await patch("AAA-1")).status, 200, "the unchanged code is not re-validated");
});

test("PATCH code: a project with an unusual prefix can still rename within it, duplicates stay refused", async () => {
  reset();
  const original = issueSvc.getProject;
  issueSvc.getProject = async () => ({ id: PROJECT, prefix: "개발.1" });
  try {
    assert.strictEqual((await call(ctrl.updateIssue, reqFor({ code: "개발.1-9" }, { projectId: PROJECT, issueId: ISSUE }))).status, 200);
    await assert.rejects(call(ctrl.updateIssue, reqFor({ code: "개발x1-9" }, { projectId: PROJECT, issueId: ISSUE })), (e) => e.statusCode === 400);
  } finally { issueSvc.getProject = original; }
  const codes = issueSvc.getOrgIssueCodeSet;
  issueSvc.getOrgIssueCodeSet = async () => new Set(["AAA-5"]);
  try {
    await assert.rejects(call(ctrl.updateIssue, reqFor({ code: "AAA-5" }, { projectId: PROJECT, issueId: ISSUE })), (e) => e.statusCode === 409);
  } finally { issueSvc.getOrgIssueCodeSet = codes; }
});

test("comment attachments: this comment's key passes with server-owned metadata, others are refused", async () => {
  reset();
  const ok = await guard.checkCommentAttachments(
    [{ id: "a1", fileName: "n.txt", fileSize: 3, contentType: "text/html", s3Key: commentKey("c1", "n.txt"), uploadedBy: "someone-else" }],
    { issueId: ISSUE, commentId: "c1", uploadedBy: "Tester" });
  assert.strictEqual(ok[0].contentType, "text/plain", "the type comes from the extension");
  assert.strictEqual(ok[0].uploadedBy, "Tester");
  await assert.rejects(
    () => guard.checkCommentAttachments([{ id: "a2", fileName: "n.txt", s3Key: foreignKey }], { issueId: ISSUE, commentId: "c1", uploadedBy: "T" }),
    (e) => e.statusCode === 400 && e.errorCode === "ATTACHMENT_KEY_INVALID");
  await assert.rejects(
    () => guard.checkCommentAttachments([{ id: "a3", fileName: "n.txt", s3Key: commentKey("c-other", "n.txt") }], { issueId: ISSUE, commentId: "c1", uploadedBy: "T" }),
    /Error/, "another comment's folder is not this comment's");
});

test("comment attachments: an image name is byte-checked even when declared octet-stream", async () => {
  reset();
  const key = commentKey("c1", "n.png");
  stored.set(key, Buffer.from("<html></html>"));
  await assert.rejects(() => guard.checkCommentAttachments([{ id: "a1", fileName: "n.png", contentType: "application/octet-stream", s3Key: key }], { issueId: ISSUE, commentId: "c1", uploadedBy: "T" }),
    (e) => e.errorCode === "IMAGE_CONTENT_MISMATCH");
});

test("comment attachments: a HEIC photo is not byte-checked, it is not shown inline", async () => {
  reset();
  const ok = await guard.checkCommentAttachments(
    [{ id: "a1", fileName: "phone.heic", contentType: "image/heic", s3Key: commentKey("c1", "phone.heic") }],
    { issueId: ISSUE, commentId: "c1", uploadedBy: "T" });
  assert.strictEqual(ok[0].contentType, "image/heic");
  assert.strictEqual(deleted.length, 0);
});

test("comment attachments: an image that is really HTML is refused; existing entries are not re-read", async () => {
  reset();
  const key = commentKey("c1", "n.png");
  stored.set(key, Buffer.from("<html></html>"));
  await assert.rejects(() => guard.checkCommentAttachments([{ id: "a1", fileName: "n.png", s3Key: key }], { issueId: ISSUE, commentId: "c1", uploadedBy: "T" }),
    (e) => e.errorCode === "IMAGE_CONTENT_MISMATCH");
  assert.deepStrictEqual(deleted, [key]);

  const previous = [{ id: "a1", fileName: "old.png", s3Key: foreignKey }];
  const kept = await guard.checkCommentAttachments([{ id: "a1", fileName: "changed.png", s3Key: "changed" }], { issueId: ISSUE, commentId: "c1", uploadedBy: "T", previous });
  assert.deepStrictEqual(kept, previous, "an existing entry is the record's, not the client's");
});

test("isDocFileKey: the current and the pre-rename folder are both a doc's own", () => {
  assert.ok(fileSvc.isDocFileKey("upload/docs/o1/sp/d1/u/a.png", "o1", "d1"));
  assert.ok(fileSvc.isDocFileKey("upload/wiki/o1/sp/d1/u/a.png", "o1", "d1"), "documents from before the rename");
  assert.ok(fileSvc.isDocFileKey("upload/wiki/o1/sp/d1/comments/c1/u/a.png", "o1", "d1", "c1"));
  assert.ok(!fileSvc.isDocFileKey("upload/projects/o1/sp/d1/u/a.png", "o1", "d1"));
  assert.ok(!fileSvc.isDocFileKey("upload/docs/o2/sp/d1/u/a.png", "o1", "d1"));
  assert.ok(!fileSvc.isDocFileKey("upload/docs/o1/sp/d2/u/a.png", "o1", "d1"));
});

test("isIssueFileKey: scoped to the issue and comment, moved issues keep working", () => {
  assert.ok(fileSvc.isIssueFileKey(ownKey("a.png"), ISSUE));
  assert.ok(fileSvc.isIssueFileKey(`upload/projects/old-project/issues/${ISSUE}/uuid/a.png`, ISSUE), "a moved issue keeps its old project in the key");
  assert.ok(!fileSvc.isIssueFileKey(foreignKey, ISSUE));
  assert.ok(!fileSvc.isIssueFileKey(`upload/projects/${PROJECT}/issues/${ISSUE}/../../../x/y/z`, ISSUE));
  assert.ok(!fileSvc.isIssueFileKey(null, ISSUE));
  assert.ok(fileSvc.isIssueFileKey(commentKey("c1", "a.png"), ISSUE, "c1"));
  assert.ok(!fileSvc.isIssueFileKey(ownKey("a.png"), ISSUE, "c1"));
});

const fileCtrl = require(path.join(ROOT, "controllers/fileController.js"));

test("download: a record naming a foreign object answers 404, its own object gets a URL", async () => {
  reset();
  world.issue.attachments = [
    { id: "ok", s3Key: ownKey("n.txt"), fileName: "n.txt" },
    { id: "forged", s3Key: foreignKey, fileName: "secret.pdf" },
  ];
  world.issue.comments = [{ id: "c1", attachments: [
    { id: "ok", s3Key: commentKey("c1", "n.txt"), fileName: "n.txt" },
    { id: "forged", s3Key: foreignKey, fileName: "secret.pdf" },
    { id: "other-comment", s3Key: commentKey("c2", "n.txt"), fileName: "n.txt" },
  ] }];
  const url = (handler, attachmentId, extra = {}) =>
    call(handler, reqFor({}, { projectId: PROJECT, issueId: ISSUE, attachmentId, ...extra }));

  assert.match((await url(fileCtrl.getDownloadUrl, "ok")).body.data.url, /n\.txt/);
  await assert.rejects(url(fileCtrl.getDownloadUrl, "forged"), (e) => e.statusCode === 404);
  assert.match((await url(fileCtrl.getCommentDownloadUrl, "ok", { commentId: "c1" })).body.data.url, /n\.txt/);
  await assert.rejects(url(fileCtrl.getCommentDownloadUrl, "forged", { commentId: "c1" }), (e) => e.statusCode === 404);
  await assert.rejects(url(fileCtrl.getCommentDownloadUrl, "other-comment", { commentId: "c1" }), (e) => e.statusCode === 404);
});

test("deleting an attachment never deletes an object outside the issue", async () => {
  reset();
  const deletes = [];
  const realDelete = fileSvc.deleteFiles;
  fileSvc.deleteFiles = async (keys) => { deletes.push(...keys); };
  try {
    world.issue.attachments = [{ id: "forged", s3Key: foreignKey, fileName: "secret.pdf" }, { id: "own", s3Key: ownKey("a.txt"), fileName: "a.txt" }];
    await call(fileCtrl.deleteAttachment, reqFor({}, { projectId: PROJECT, issueId: ISSUE, attachmentId: "forged" }));
    assert.deepStrictEqual(deletes, [], "only the metadata goes");
    await call(fileCtrl.deleteAttachment, reqFor({}, { projectId: PROJECT, issueId: ISSUE, attachmentId: "own" }));
    assert.deepStrictEqual(deletes, [ownKey("a.txt")]);
  } finally { fileSvc.deleteFiles = realDelete; }
});

// ─── Bug 2: upload types ───

test("uploadContentType: active content is forced to octet-stream, inert types pass through", () => {
  // The image extension always wins.
  assert.strictEqual(fileSvc.uploadContentType("a.png", "text/html"), "image/png");
  assert.strictEqual(fileSvc.uploadContentType("a.png", ""), "image/png");
  assert.strictEqual(fileSvc.uploadContentType("a.avif", "application/octet-stream"), "application/octet-stream", "the relay app's label for extensions it does not know");
  // Active declared types never survive.
  for (const type of ["text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml", "application/rss+xml",
    "text/javascript", "application/javascript", "application/x-javascript", "text/ecmascript", "multipart/x-mixed-replace", "message/rfc822", "TEXT/HTML; charset=utf-8",
    // Chrome sniffs these into HTML.
    "unknown/unknown", "UNKNOWN/UNKNOWN", "unknown/anything", "application/unknown", "application/x-unknown", "application/unknown; a=b", "*/*",
    // Empty and malformed.
    "", "   ", "text", "/", "a/", "/b", "a/b/c", "not a type", "text/plain x"]) {
    assert.strictEqual(fileSvc.uploadContentType("a.bin", type), "application/octet-stream", type);
  }
  assert.strictEqual(fileSvc.uploadContentType("a.pdf", "text/html"), "application/pdf");
  assert.strictEqual(fileSvc.uploadContentType("a.CSV", ""), "text/csv");
  // What deployed clients declare passes unchanged, so their PUT matches the signature.
  for (const [name, type] of [["a.gz", "application/gzip"], ["a.heic", "image/heic"], ["a.mp4", "video/mp4"], ["a.flac", "audio/flac"],
    ["a.7z", "application/x-7z-compressed"], ["a.rar", "application/vnd.rar"], ["a.tar", "application/x-tar"], ["a.hwp", "application/x-hwp"],
    ["a.docm", "application/vnd.ms-word.document.macroenabled.12"], ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["a.csv", "application/vnd.ms-excel"], ["a.py", "text/plain"], ["a.html", "text/plain"], ["a.bin", "application/octet-stream"]]) {
    assert.strictEqual(fileSvc.uploadContentType(name, type), type, `${name} ${type}`);
  }
  assert.strictEqual(fileSvc.uploadContentType("a.bin", "not a type"), "application/octet-stream");
  assert.strictEqual(fileSvc.uploadContentType("a.hwp", ""), "application/x-hwp");
});

test("imageUploadContentType: images only, SVG refused, names without an image extension use the declared type", () => {
  assert.strictEqual(fileSvc.imageUploadContentType("a.jpeg", "text/html"), "image/jpeg");
  assert.strictEqual(fileSvc.imageUploadContentType("blob", "image/webp"), "image/webp");
  assert.strictEqual(fileSvc.imageUploadContentType("shot 2026.01.01", "image/png"), "image/png", "a dotted name");
  for (const [name, type] of [["a.svg", "image/svg+xml"], ["a.svg", "image/png"], ["a.html", "image/png"], ["blob", "text/html"], ["blob", ""], ["a.txt", "text/plain"], ["a.heic", "image/heic"]]) {
    assert.throws(() => fileSvc.imageUploadContentType(name, type), (e) => e.statusCode === 400 && e.errorCode === "UNSUPPORTED_IMAGE_TYPE", `${name} ${type}`);
  }
});

test("avatars also take HEIC and ICO, and still refuse SVG", () => {
  const avatar = { avatar: true };
  assert.strictEqual(fileSvc.imageUploadContentType("me.heic", "image/heic", avatar), "image/heic");
  assert.strictEqual(fileSvc.imageUploadContentType("logo.ico", "", avatar), "image/x-icon");
  assert.strictEqual(fileSvc.imageUploadContentType("my.logo.png", "image/png", avatar), "image/png");
  assert.strictEqual(fileSvc.imageUploadContentType("logo.v2", "image/heic", avatar), "image/heic");
  assert.throws(() => fileSvc.imageUploadContentType("logo.svg", "image/svg+xml", avatar), (e) => e.errorCode === "UNSUPPORTED_IMAGE_TYPE");
});

test("presigned PUTs sign Content-Type", async () => {
  const check = (url) => {
    assert.match(url, /X-Amz-SignedHeaders=content-type%3Bhost/, url);
  };
  const [att] = await fileSvc.generateUploadUrls(PROJECT, ISSUE, [{ fileName: "a.png", fileSize: 1, contentType: "text/html" }], 0, 1024);
  check(att.uploadUrl);
  assert.strictEqual(att.contentType, "image/png", "the response tells the client what to send");
  const [cmt] = await fileSvc.generateCommentUploadUrls(PROJECT, ISSUE, "c1", [{ fileName: "a.html", fileSize: 1, contentType: "text/html" }], 1024);
  check(cmt.uploadUrl);
  assert.strictEqual(cmt.contentType, "application/octet-stream");
  const [doc] = await fileSvc.generateDocUploadUrls("org1", "sp", "d1", [{ fileName: "a.txt", fileSize: 1 }], 0, 1024);
  check(doc.uploadUrl);
  const [docc] = await fileSvc.generateDocCommentUploadUrls("org1", "sp", "d1", "c1", [{ fileName: "a.txt", fileSize: 1 }], 1024);
  check(docc.uploadUrl);
  const editor = await fileSvc.generateEditorImageUrl("a.png", "image/png");
  check(editor.uploadUrl);
  assert.strictEqual(editor.contentType, "image/png");
  check(await fileSvc.generateRelayAttachmentUploadUrl("upload/relay/o/c/a"));
});

test("download URLs answer with a type chosen by name, and only images, PDFs and text are inline", async () => {
  const q = async (name) => new URL(await fileSvc.generateDownloadUrl("upload/x", name)).searchParams;
  assert.strictEqual((await q("a.png")).get("response-content-type"), "image/png");
  assert.strictEqual((await q("a.png")).get("response-content-disposition"), null);
  assert.strictEqual((await q("a.PDF")).get("response-content-type"), "application/pdf");
  assert.strictEqual((await q("a.txt")).get("response-content-type"), "text/plain; charset=utf-8");
  assert.strictEqual((await q("a.mp4")).get("response-content-type"), "video/mp4");
  assert.strictEqual((await q("a.mp4")).get("response-content-disposition"), null, "inline media cannot run script");
  assert.strictEqual((await q("a.wav")).get("response-content-type"), "audio/wav");
  for (const name of ["a.html", "a.svg", "a.docx", "a.zip", "no-extension"]) {
    const p = await q(name);
    assert.strictEqual(p.get("response-content-type"), "application/octet-stream", name);
    assert.strictEqual(p.get("response-content-disposition"), "attachment", name);
  }
});

test("assertStoredImage: real formats pass, and any listed format passes whatever the name says", async () => {
  reset();
  const samples = {
    png: PNG_BYTES,
    jpg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0]),
    gif: Buffer.from("GIF89a123"),
    webp: Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")]),
    avif: Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from("ftypmif1"), Buffer.from([0, 0, 0, 0]), Buffer.from("mif1avif")]),
    bmp: Buffer.concat([Buffer.from("BM"), Buffer.from([1, 2, 3, 4]), Buffer.from([0, 0, 0, 0, 54, 0, 0, 0])]),
    heic: Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.from([0, 0, 0, 0]), Buffer.from("mif1heic")]),
    ico: Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]),
  };
  for (const [ext, bytes] of Object.entries(samples)) {
    const key = `upload/editor-images/${ext}/a.png`;
    stored.set(key, bytes);
    await fileSvc.assertStoredImage(key);
  }
  assert.strictEqual(deleted.length, 0);
});

test("assertStoredImage: not-an-image, SVG and missing objects are refused", async () => {
  reset();
  const html = "upload/editor-images/html/a.png";
  const svg = "upload/editor-images/svg/a.png";
  stored.set(html, Buffer.from("<!doctype html><html></html>"));
  stored.set(svg, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  await assert.rejects(() => fileSvc.assertStoredImage(html), (e) => e.errorCode === "IMAGE_CONTENT_MISMATCH");
  await assert.rejects(() => fileSvc.assertStoredImage(svg), (e) => e.errorCode === "IMAGE_CONTENT_MISMATCH");
  await assert.rejects(() => fileSvc.assertStoredImage("upload/editor-images/none/a.png"), (e) => e.errorCode === "IMAGE_CONTENT_MISMATCH");
  assert.deepStrictEqual(deleted, [html, svg]);
});

test("direct upload stores a server-chosen type and refuses non-image bytes under an image name", async () => {
  reset();
  const puts = [];
  const original = s3Client.send;
  s3Client.send = async (cmd) => { if (cmd.constructor.name === "PutObjectCommand") { puts.push(cmd.input); return {}; } return original(cmd); };
  try {
    const ok = await fileSvc.uploadAttachmentsDirect(PROJECT, ISSUE, [{ originalname: "a.png", buffer: PNG_BYTES, size: 12, mimetype: "text/html" }], 0, 1024);
    assert.strictEqual(ok[0].contentType, "image/png");
    assert.strictEqual(puts[0].ContentType, "image/png");
    const html = await fileSvc.uploadAttachmentsDirect(PROJECT, ISSUE, [{ originalname: "a.html", buffer: Buffer.from("<html>"), size: 6, mimetype: "text/html" }], 0, 1024);
    assert.strictEqual(html[0].contentType, "application/octet-stream");
    await assert.rejects(
      () => fileSvc.uploadAttachmentsDirect(PROJECT, ISSUE, [{ originalname: "a.png", buffer: Buffer.from("<html>"), size: 6, mimetype: "image/png" }], 0, 1024),
      (e) => e.errorCode === "IMAGE_CONTENT_MISMATCH");
    assert.strictEqual(puts.length, 2, "a refused file is not stored");
  } finally { s3Client.send = original; }
});
