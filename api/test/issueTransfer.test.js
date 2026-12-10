// IST-89-1 — the `.itk` transfer.
//
// The format half is pure and is where malicious input is refused. The service half runs against an
// in-memory issue store: it goes through the same issueManagerService/repo seam on both database
// backends, so what is worth pinning here is what the seam receives, and what is left behind when a
// write fails.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const svc = require("../src/services/issueManagerService");
const authSvc = require("../src/services/authService");
const fileSvc = require("../src/services/fileService");
const linkSvc = require("../src/services/issueLinkService");
const visSvc = require("../src/services/issueVisibility");
const customFieldSvc = require("../src/services/customFieldService");
const { parseItkPayload, LIMITS } = require("../src/services/itkFormat");
const transfer = require("../src/services/issueTransferService");
const transferCtrl = require("../src/controllers/issueTransferController");
const pubCtrl = require("../src/controllers/publicController");
const auditSvc = require("../src/services/auditService");
const { getRepos } = require("../src/repositories");
const { requiredScopesFor, DENY } = require("../src/config/scopePolicy");

const ORG = "org_1";
const PROJECT = { id: "proj_1", prefix: "TGT", name: "대상", maxFileSizeMb: 3 };

function validPayload() {
  return {
    manifest: {
      format: "itk", formatVersion: 1, kind: "issue", exportId: "e-1", exportedAt: "2026-11-01T00:00:00.000Z",
      exportedBy: "p1", root: "i1", source: { orgSlug: "src", orgName: "원본조직" },
      files: [
        { id: "f1", path: "files/f1/a.txt", name: "a.txt", size: 5, contentType: "text/plain", role: "attachment" },
        { id: "f2", path: "files/f2/b.png", name: "b.png", size: 7, contentType: "image/png", role: "attachment" },
        { id: "f3", path: "files/f3/shot.png", name: "shot.png", size: 9, contentType: "image/png", role: "inline", originalUrl: "https://src.example/upload/editor-images/abc/shot.png" },
      ],
    },
    people: [
      { ref: "p1", name: "내보낸사람", email: "exporter@src.example" },
      { ref: "p2", name: "김매칭", email: "Match@Target.example" },
      { ref: "p3", name: "홍길동", email: "gone@src.example" },
    ],
    issues: [
      {
        ref: "i1", parentRef: null, sourceId: "src-root", code: "SRC-7", title: "상위 이슈",
        description: '<p>[[SRC-7-1]] 와 [[OTHER-3]] <img src="https://src.example/upload/editor-images/abc/shot.png"></p>',
        type: "task", status: "in_progress", priority: "high", tags: ["x"], startDate: "2026-11-01", endDate: "2026-11-03",
        workMinutes: 60, customFields: { known: "v", gone: "w" }, reporter: "p3", assignees: ["p2", "p3"], watchers: ["p3"],
        createdAt: "2026-10-01T00:00:00.000Z", attachments: [{ file: "f1" }],
        comments: [
          { ref: "c1", parentRef: null, author: "p3", content: "첫 댓글", createdAt: "2026-10-02T00:00:00.000Z", agentVisible: true, mentions: ["p2"], attachments: [{ file: "f2" }] },
          { ref: "c2", parentRef: "c1", author: "p1", content: "답글", createdAt: "2026-10-03T00:00:00.000Z", agentVisible: false, mentions: [], attachments: [] },
        ],
        links: [
          { relation: "blocks", targetRef: "i2", targetCode: "SRC-7-1", targetTitle: "하위" },
          { relation: "relates-to", targetRef: null, targetCode: "OUT-1", targetTitle: "파일 밖" },
        ],
      },
      { ref: "i2", parentRef: "i1", sourceId: "src-sub", code: "SRC-7-1", title: "하위 이슈", description: "본문", type: "weird", status: "strange", priority: "high", tags: [], reporter: "p1", assignees: [], watchers: [], attachments: [], comments: [], links: [] },
    ],
  };
}

const mutate = (fn) => { const p = validPayload(); fn(p); return p; };

function rejects(payload, code, detailRe) {
  assert.throws(() => parseItkPayload(payload), (e) => {
    assert.equal(e.errorCode, code, `${e.errorCode}: ${e.detail}`);
    if (detailRe) assert.match(e.detail, detailRe);
    return true;
  });
}

// ── Format ──

test("a valid file parses and carries a stable fingerprint", () => {
  const a = parseItkPayload(validPayload());
  const b = parseItkPayload(validPayload());
  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(a.issues.length, 2);
  assert.notEqual(parseItkPayload(mutate((p) => { p.issues[0].title = "변경"; })).fingerprint, a.fingerprint);
});

test("identity and storage fields in the file never reach the parsed record", () => {
  const parsed = parseItkPayload(mutate((p) => {
    Object.assign(p.issues[0], { id: "evil", PK: "PROJECT#x", SK: "ISSUE#x", orgId: "other", reporterId: "ceo@target.example", projectId: "other", s3Key: "x", version: 99 });
    p.issues[0].comments[0].userId = "ceo@target.example";
  }));
  for (const k of ["id", "PK", "SK", "orgId", "reporterId", "projectId", "s3Key", "version"]) assert.equal(k in parsed.issues[0], false, k);
  assert.equal("userId" in parsed.issues[0].comments[0], false);
});

test("wrong format, version and kind are refused", () => {
  rejects(mutate((p) => { p.manifest.format = "zip"; }), "ITK_INVALID", /format/);
  rejects(mutate((p) => { p.manifest.formatVersion = 2; }), "ITK_VERSION_UNSUPPORTED");
  rejects(mutate((p) => { p.manifest.formatVersion = "1"; }), "ITK_INVALID");
  rejects(mutate((p) => { p.manifest.kind = "project"; }), "ITK_KIND_UNSUPPORTED");
});

test("unknown top-level sections are ignored, so later stages stay compatible", () => {
  const parsed = parseItkPayload(mutate((p) => { p.documents = [{ anything: true }]; p.manifest.sections = { documents: "data/documents.json" }; }));
  assert.equal("documents" in parsed, false);
});

test("path traversal in bundled file paths is refused", () => {
  const bad = ["../../etc/passwd", "files/f1/../../x", "/etc/passwd", "files/f1/a\\b", "files/f1/sub/a.txt", "files/other/a.txt", "files/f1/"];
  for (const path of bad) rejects(mutate((p) => { p.manifest.files[0].path = path; }), "ITK_INVALID", /path/);
});

test("file names cannot carry a path", () => {
  for (const name of ["../x", "a/b.txt", "a\\b.txt", ".."]) rejects(mutate((p) => { p.manifest.files[0].name = name; }), "ITK_INVALID", /name/);
});

test("deep nesting is refused before anything recurses over it", () => {
  let deep = "leaf";
  for (let i = 0; i < 40000; i++) deep = [deep];
  rejects(mutate((p) => { p.issues[0].customFields = { known: deep }; }), "ITK_TOO_LARGE", /nesting/);
});

test("count and size caps are enforced", () => {
  rejects(mutate((p) => { p.issues = Array.from({ length: LIMITS.ISSUES + 1 }, (_, i) => ({ ref: `i${i}`, title: "t" })); }), "ITK_TOO_LARGE", /issues/);
  rejects(mutate((p) => { p.issues[0].comments = Array.from({ length: LIMITS.COMMENTS_PER_ISSUE + 1 }, (_, i) => ({ ref: `c${i}`, content: "c" })); }), "ITK_TOO_LARGE", /comments/);
  rejects(mutate((p) => { p.issues[0].title = "x".repeat(LIMITS.TITLE + 1); }), "ITK_TOO_LARGE", /title/);
  rejects(mutate((p) => { p.issues[0].description = "x".repeat(LIMITS.DESCRIPTION + 1); }), "ITK_TOO_LARGE");
  rejects(mutate((p) => { p.people = Array.from({ length: LIMITS.PEOPLE + 1 }, (_, i) => ({ ref: `x${i}` })); }), "ITK_TOO_LARGE", /people/);
  rejects(mutate((p) => { p.manifest.files = Array.from({ length: LIMITS.FILES + 1 }, (_, i) => ({ id: `z${i}`, path: `files/z${i}/a`, name: "a", size: 1 })); }), "ITK_TOO_LARGE", /files/);
  rejects(mutate((p) => { p.issues[0].attachments = Array.from({ length: LIMITS.FILES_PER_OWNER + 1 }, () => ({ file: "f1" })); }), "ITK_TOO_LARGE", /attachments/);
  rejects(mutate((p) => { p.issues[0].description = "가".repeat(200000); }), "ITK_TOO_LARGE", /bytes/);
  rejects(mutate((p) => { p.junk = "x".repeat(LIMITS.PAYLOAD_BYTES + 1); }), "ITK_TOO_LARGE", /payload/);
});

test("broken cross-references are refused", () => {
  rejects(mutate((p) => { p.manifest.root = "nope"; }), "ITK_INVALID", /root/);
  rejects(mutate((p) => { p.issues[0].parentRef = "i2"; }), "ITK_INVALID", /root/);
  rejects(mutate((p) => { p.issues[1].parentRef = "i9"; }), "ITK_INVALID", /parentRef/);
  rejects(mutate((p) => { p.issues[0].reporter = "p9"; }), "ITK_INVALID", /person/);
  rejects(mutate((p) => { p.issues[0].comments[0].mentions = ["p9"]; }), "ITK_INVALID", /person/);
  rejects(mutate((p) => { p.issues[0].links[0].targetRef = "i9"; }), "ITK_INVALID", /target/);
  rejects(mutate((p) => { p.issues[0].comments[1].parentRef = "c9"; }), "ITK_INVALID", /parentRef/);
  rejects(mutate((p) => { p.issues[0].attachments = [{ file: "f9" }]; }), "ITK_INVALID", /file/);
  rejects(mutate((p) => { p.issues[0].attachments = [{ file: "f1" }, { file: "f1" }]; }), "ITK_INVALID", /twice/);
  rejects(mutate((p) => { p.issues[1].ref = "i1"; }), "ITK_INVALID", /duplicate/);
});

test("sub-issues and comment threads are one level deep, as everywhere else", () => {
  rejects(mutate((p) => { p.issues.push({ ref: "i3", parentRef: "i2", title: "손자" }); }), "ITK_INVALID", /root/);
  rejects(mutate((p) => { p.issues[0].comments.push({ ref: "c3", parentRef: "c2", content: "x" }); }), "ITK_INVALID", /one level/);
});

test("prototype-pollution keys and non-scalar custom field values are refused", () => {
  rejects(JSON.parse(JSON.stringify(validPayload()).replace('"known":"v"', '"__proto__":{"polluted":1}')), "ITK_INVALID", /field key/);
  assert.equal({}.polluted, undefined);
  rejects(mutate((p) => { p.issues[0].customFields = { known: { nested: 1 } }; }), "ITK_INVALID", /unsupported/);
});

test("wrong types are refused and control characters removed", () => {
  rejects(mutate((p) => { p.issues[0].title = 123; }), "ITK_INVALID", /title/);
  rejects(mutate((p) => { p.issues[0].title = "   "; }), "ITK_INVALID", /title/);
  rejects(mutate((p) => { p.people[0].email = "not-an-email"; }), "ITK_INVALID", /email/);
  rejects(mutate((p) => { p.issues[0].startDate = "soon"; }), "ITK_INVALID", /startDate/);
  const parsed = parseItkPayload(mutate((p) => { p.issues[0].title = "제목\u0000\u0007끝"; }));
  assert.equal(parsed.issues[0].title, "제목끝");
});

test("a bad timestamp degrades to none rather than refusing the file", () => {
  const parsed = parseItkPayload(mutate((p) => { p.issues[0].createdAt = "2999-01-01T00:00:00Z"; p.issues[0].comments[0].createdAt = "yesterday"; }));
  assert.equal(parsed.issues[0].createdAt, null);
  assert.equal(parsed.issues[0].comments[0].createdAt, null);
});

// ── Service, against an in-memory store ──

// The state machine both repositories implement, with the same "false on a lost race" contract.
function fakeImportRepo() {
  const rows = new Map();
  const locks = new Map();
  const fresh = (id) => !rows.has(id) || rows.get(id).status === "prepared";
  const to = (id, from, patch) => { const r = rows.get(id); if (!r || r.status !== from) return false; Object.assign(r, patch); return true; };
  return {
    rows, locks,
    upsertPrepared: async (_o, r) => {
      if (!fresh(r.importId)) return false;
      const inlineKeys = [...new Set([...(rows.get(r.importId)?.inlineKeys || []), ...r.inlineKeys])];
      rows.set(r.importId, { ...r, inlineKeys, status: "prepared", updatedAt: r.now, issueIds: [] });
      return true;
    },
    claimForCommit: async (_o, r) => {
      if (!fresh(r.importId)) return false;
      const cur = rows.get(r.importId);
      rows.set(r.importId, { inlineKeys: [], expiresAt: r.now, issueIds: [], ...cur, ...r, status: "committing", updatedAt: r.now });
      return true;
    },
    finish: async (_o, id, status, now, issueIds = []) => to(id, "committing", { status, updatedAt: now, issueIds }),
    release: async (_o, id, now) => to(id, "committing", { status: "prepared", updatedAt: now }),
    beginSweep: async (_o, id, from, at, now) => (rows.get(id)?.updatedAt === at ? to(id, from, { status: "sweeping", updatedAt: now }) : false),
    endSweep: async (_o, id, status, now, issueIds = []) => to(id, "sweeping", { status, updatedAt: now, issueIds }),
    get: async (_o, id) => rows.get(id) || null,
    listSweepable: async (_o, now, stale) => [...rows.values()].filter((r) => (r.status === "prepared" && r.expiresAt < now) || (["committing", "sweeping"].includes(r.status) && r.updatedAt < stale)),
    lockExport: async (_o, l) => {
      const k = `${l.projectId}|${l.exportId}`;
      const cur = locks.get(k);
      if (cur && cur.lockedUntil >= l.now) return false;
      locks.set(k, l);
      return true;
    },
    listStaleJobs: async () => [],
    unlockExport: async (_o, l) => { const k = `${l.projectId}|${l.exportId}`; if (locks.get(k)?.importId === l.importId) locks.delete(k); },
  };
}

function harness(overrides = {}) {
  const issues = new Map();
  const importRepo = fakeImportRepo();
  getRepos().itkImportRepo = importRepo;
  const uploadCalls = [];
  const audit = [];
  auditSvc.recordFromReq = async (_r, type, opts) => { audit.push({ type, ...opts }); };
  require("../src/services/mentionService").syncMentions = async (m) => { mentionCalls.push(m); return {}; };
  const mentionCalls = [];
  const links = [];
  const objects = new Map();
  const deletes = { prefixes: [], keys: [] };
  const calls = { silentCreate: [], createdWithWebhook: 0 };
  const project = { ...PROJECT, ...overrides.project };

  Object.assign(svc, {
    getProject: async (id) => (id === project.id ? project : null),
    getProjects: async () => [project],
    getStatusOptions: async () => [{ key: "backlog", label: "백로그", category: "todo" }, { key: "in_progress", label: "진행 중", category: "doing" }, { key: "done", label: "완료", category: "done" }],
    getTypeOptions: async () => [{ key: "task", label: "작업" }, { key: "bug", label: "버그" }],
    getResolutionOptions: async () => [{ key: "fixed", label: "해결" }],
    getIssuesByProject: async () => [...issues.values()],
    getAllIssues: async () => [...issues.values()],
    getProjectOrgId: async () => ORG,
    getOrgIssueCodeSet: async () => new Set([...issues.values()].map((i) => i.code)),
    getIssue: async (_p, id) => issues.get(id) || null,
    confidentialProjectIdSet: async () => new Set(overrides.confidential ? [project.id] : []),
    resolveOrgLang: async () => "ko",
    deriveCategory: (key, opts) => (opts.find((o) => o.key === key) || {}).category || "todo",
    createIssue: async (projectId, data, createdBy, actor, opts) => {
      if (overrides.failOn && data.title === overrides.failOn) throw Object.assign(new Error("boom"), { statusCode: 500 });
      calls.silentCreate.push(opts?.silent === true);
      const id = `new-${issues.size + 1}`;
      const item = { id, projectId, createdAt: "now", ...data };
      issues.set(id, item);
      return item;
    },
    addInvolved: async () => {},
    updateIssueRaw: async (_p, id, patch) => { Object.assign(issues.get(id), patch); },
    deleteIssue: async (_p, id, _a, opts) => {
      assert.equal(opts?.silent, true);
      if (overrides.failDelete === issues.get(id)?.title) throw new Error("delete failed");
      issues.delete(id);
    },
  });
  authSvc.getAllUsers = async () => [
    { userId: "me@target.example", name: "나", email: "me@target.example", actorType: "human" },
    { userId: "match@target.example", name: "김매칭(대상)", email: "match@target.example", actorType: "human" },
    { userId: "left@target.example", name: "탈퇴", email: "gone@src.example", actorType: "human", withdrawn: true },
  ];
  Object.assign(fileSvc, {
    generateImportUploadUrl: async (key, ct, expiresIn) => { uploadCalls.push({ key, ct, expiresIn }); return `https://s3/put/${key}?ct=${ct || ""}`; },
    generateDownloadUrl: async (key) => `https://s3/get/${key}`,
    statObject: async (key) => objects.get(key) || null,
    assertStoredImage: async (key) => { if (overrides.notImage && overrides.notImage(key)) throw Object.assign(new Error("not an image"), { statusCode: 400, errorCode: "IMAGE_CONTENT_MISMATCH" }); },
    deletePrefixOneByOne: async (prefix) => { deletes.prefixes.push(prefix); for (const k of [...objects.keys()]) if (k.startsWith(prefix)) objects.delete(k); },
    deleteKeysOneByOne: async (keys) => { deletes.keys.push(...keys); keys.forEach((k) => objects.delete(k)); },
  });
  linkSvc.createLink = async (projectId, issueId, body) => { const l = { id: `l${links.length + 1}`, projectId, issueId, ...body }; links.push(l); return l; };
  linkSvc.deleteLink = async (_p, _i, id) => { links.splice(links.findIndex((l) => l.id === id), 1); };
  linkSvc.listLinks = async () => overrides.links || [];
  customFieldSvc.listCustomFields = async () => [{ key: "known", label: "알려진", appliesTo: "issue" }];
  visSvc.buildViewer = async () => (overrides.viewer || { isManager: true, reporterIds: null, userId: "me@target.example" });

  const req = {
    user: { sub: "me@target.example" }, currentUser: { name: "나", userId: "me@target.example", projectIds: [project.id] },
    actor: overrides.actor || { userId: "me@target.example", type: "human" }, activeOrgId: ORG,
  };
  return { issues, links, objects, deletes, calls, req, project, importRepo, audit, mentionCalls, uploadCalls };
}

const MAPPING = {
  status: { strange: "backlog" }, type: { weird: "bug" }, priority: {}, resolution: {},
  users: { p1: "me@target.example", p2: "match@target.example" }, customField: {}, defaultResolution: "fixed",
};

async function uploadAll(h, preview, payload) {
  const { uploads } = await transfer.prepareUploads(h.req, { projectId: h.project.id, token: preview.token, files: payload.manifest.files });
  const importId = require("jsonwebtoken").decode(preview.token).importId;
  for (const f of payload.manifest.files) {
    h.objects.set(transfer.storageKeyFor(f, h.project.id, importId), { size: f.size });
  }
  return uploads;
}

test("preview: exporter, e-mail match, unmatched, unknown keys, withdrawn members never match", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  const by = Object.fromEntries(preview.people.map((x) => [x.ref, x]));
  assert.equal(by.p1.matchedUserId, "me@target.example");
  assert.equal(by.p1.matchedBy, "exporter");
  assert.equal(by.p2.matchedUserId, "match@target.example");
  assert.equal(by.p2.matchedBy, "email");
  assert.equal(by.p3.matchedUserId, "", "withdrawn member must not be matched by email");
  assert.deepEqual(preview.unknown.status.map((u) => u.key), ["strange"]);
  assert.deepEqual(preview.unknown.type.map((u) => u.key), ["weird"]);
  assert.deepEqual(preview.unknown.customField.map((u) => u.key), ["gone"]);
  assert.equal(preview.summary.issues, 2);
  assert.equal(preview.summary.comments, 2);
  assert.equal(preview.options.members.some((m) => m.email === "gone@src.example"), false);
  assert.equal(h.issues.size, 0, "preview writes nothing");
});

test("commit: renumbers, keeps the original code, maps people, rewrites references", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  const uploads = await uploadAll(h, preview, p);
  assert.equal(uploads.length, 3);
  assert.equal(uploads.find((u) => u.fileId === "f3").contentType, "image/png");
  assert.equal(uploads.find((u) => u.fileId === "f1").contentType, "text/plain");

  const res = await transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING });
  assert.equal(res.root.code, "TGT-1");
  assert.deepEqual(res.created.map((c) => c.code), ["TGT-1", "TGT-1-1"]);
  assert.ok(h.calls.silentCreate.every(Boolean), "issues are created silently");

  const root = h.issues.get(res.root.id);
  assert.equal(root.importedFrom.sourceCode, "SRC-7");
  assert.equal(root.importedFrom.fingerprint.length, 64);
  // Unmatched reporter: empty, with the original kept on the record.
  assert.equal(root.reporterId, "");
  assert.deepEqual(root.importedFrom.reporter, { name: "홍길동" }, "name only is the default");
  assert.deepEqual(root.assigneeIds, ["match@target.example"], "unmatched assignee is dropped");
  // References: inside the file renumbered, outside it plain text.
  assert.match(root.description, /\[\[TGT-1-1\]\]/);
  assert.doesNotMatch(root.description, /\[\[OTHER-3\]\]/);
  assert.match(root.description, /OTHER-3/);
  assert.doesNotMatch(root.description, /src\.example/, "inline image URL is rewritten");
  assert.equal(root.editorImageKeys.length, 1);
  // Comments.
  const [c1, c2] = root.comments;
  assert.equal(c1.userId, null);
  assert.equal(c1.userName, "홍길동 (가져옴)");
  assert.deepEqual(c1.importedAuthor, { name: "홍길동" });
  assert.deepEqual(c1.mentions, ["match@target.example"]);
  assert.equal(c1.attachments.length, 1);
  assert.equal(c2.userId, "me@target.example");
  assert.equal(c2.parentCommentId, c1.id);
  assert.equal(c2.agentVisible, false);
  assert.equal(c2.importedAuthor.name, "내보낸사람");
  assert.equal("email" in c2.importedAuthor, false, "a mapped person's address is not kept");
  assert.equal(c2.importedMarker, true);
  assert.equal(c1.importedMarker, undefined, "an unmatched author is already labelled by the name");
  // Custom field matched by key, unknown one set aside on the record.
  assert.deepEqual(root.customFields, { known: "v" });
  assert.deepEqual(root.importedFrom.droppedCustomFields, { gone: "w" });
  // Sub-issue, with mapped fallbacks.
  const sub = h.issues.get(res.created[1].id);
  assert.equal(sub.parentId, res.root.id);
  assert.equal(sub.status, "backlog");
  assert.equal(sub.type, "bug");
  // Link inside the file is structural; the one leaving the file is text.
  assert.equal(h.links.length, 2);
  assert.equal(h.links[0].targetIssueId, res.created[1].id);
  assert.equal(h.links[1].externalRef.note, "OUT-1 · 파일 밖");
  assert.equal(h.links[1].targetIssueId, undefined);
  // Attachment keys stay inside this import's own prefix.
  assert.ok(root.attachments[0].s3Key.startsWith(`upload/projects/${h.project.id}/imports/`));
});

test("commit: a file imported twice needs explicit confirmation", async () => {
  const h = harness();
  const p = validPayload();
  let preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  await transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING });
  preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  assert.equal(preview.duplicates.length, 1);
  assert.equal(preview.duplicates[0].code, "TGT-1");
  await uploadAll(h, preview, p);
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), (e) => e.errorCode === "ITK_DUPLICATE" && e.statusCode === 409);
  const res = await transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING, confirmDuplicate: true });
  assert.equal(res.root.code, "TGT-2");
});

test("commit: the token is bound to user, project and exact payload", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  const invalid = (e) => e.errorCode === "ITK_TOKEN_INVALID";
  await assert.rejects(transfer.commitImport(h.req, { projectId: "other", token: preview.token, payload: p, mapping: MAPPING }), invalid);
  await assert.rejects(transfer.commitImport({ ...h.req, user: { sub: "x@y" } }, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), invalid);
  await assert.rejects(transfer.commitImport({ ...h.req, activeOrgId: "org_2" }, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), invalid);
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: "garbage", payload: p, mapping: MAPPING }), invalid);
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: mutate((x) => { x.issues[0].title = "바꿈"; }), mapping: MAPPING }), invalid);
  // Signed with the session key rather than the derived one: not an import token.
  const forged = require("jsonwebtoken").sign({ typ: "itk-import", importId: "x", orgId: ORG, projectId: h.project.id, userId: "me@target.example", fingerprint: parseItkPayload(p).fingerprint }, process.env.JWT_SECRET);
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: forged, payload: p, mapping: MAPPING }), invalid);
  assert.equal(h.issues.size, 0);
});

test("commit: mapping cannot point at someone outside the org, or a value that does not exist", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  const bad = (mapping, detail) => assert.rejects(
    transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping }),
    (e) => e.errorCode === "ITK_MAPPING_INVALID" && e.detail.includes(detail),
  );
  await bad({ ...MAPPING, users: { p3: "stranger@else.example" } }, "users.p3");
  await bad({ ...MAPPING, users: { p3: "left@target.example" } }, "users.p3");
  await bad({ ...MAPPING, status: { strange: "nonexistent" } }, "status.strange");
  await bad({ ...MAPPING, status: {} }, "status.strange");
  await bad({ ...MAPPING, type: { weird: "__proto__" } }, "type.weird");
  assert.equal(h.issues.size, 0);
});

test("commit: unmatched people can be assigned to a member by hand", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  const res = await transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: { ...MAPPING, users: { p3: "match@target.example", p2: "" } } });
  const root = h.issues.get(res.root.id);
  assert.equal(root.reporterId, "match@target.example");
  assert.equal(root.comments[0].userName, "김매칭(대상)");
  assert.deepEqual(root.assigneeIds, ["match@target.example"]);
});

test("commit: a missing upload stops before any issue is written", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  h.objects.delete(transfer.storageKeyFor(parseItkPayload(p).manifest.files[0], h.project.id, require("jsonwebtoken").decode(preview.token).importId));
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), (e) => e.errorCode === "ITK_FILE_MISSING");
  assert.equal(h.issues.size, 0);
  assert.equal(h.deletes.prefixes.length, 0, "a refusal before the claim deletes nothing");
});

test("commit: a file over the project's limit is refused even if declared small", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  const importId = require("jsonwebtoken").decode(preview.token).importId;
  h.objects.set(transfer.storageKeyFor(parseItkPayload(p).manifest.files[0], h.project.id, importId), { size: 99 * 1024 * 1024 });
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), (e) => e.errorCode === "ITK_FILE_TOO_LARGE");
  assert.equal(h.issues.size, 0);
});

test("preview: files over the limit are listed and left out, not silently lost", async () => {
  const h = harness();
  const p = mutate((x) => { x.manifest.files[1].size = 50 * 1024 * 1024; });
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  assert.deepEqual(preview.skippedFiles.map((f) => f.fileId), ["f2"]);
  assert.equal(preview.summary.files, 2);
  const { accepted } = { accepted: p.manifest.files.filter((f) => f.id !== "f2") };
  await transfer.prepareUploads(h.req, { projectId: h.project.id, token: preview.token, files: accepted });
  const importId = require("jsonwebtoken").decode(preview.token).importId;
  for (const f of accepted) h.objects.set(transfer.storageKeyFor(f, h.project.id, importId), { size: f.size });
  const res = await transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING });
  assert.deepEqual(res.skippedFiles.map((f) => f.fileId), ["f2"]);
  assert.equal(h.issues.get(res.root.id).comments[0].attachments.length, 0);
});

test("commit: a failure halfway removes everything already written", async () => {
  const h = harness({ failOn: "하위 이슈" });
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), (e) => {
    assert.equal(e.errorCode, "ITK_IMPORT_FAILED");
    assert.equal(e.statusCode, 422);
    assert.deepEqual(e.data, { leftover: [], removed: 1, filesRemoved: true });
    return true;
  });
  assert.equal(h.issues.size, 0, "no half-created tree");
  assert.equal(h.links.length, 0);
  assert.equal(h.deletes.prefixes.length, 1);
  assert.equal(h.deletes.keys.length, 1);
});

test("commit: if the rollback itself fails, the leftovers are named", async () => {
  const h = harness({ failOn: "하위 이슈", failDelete: "상위 이슈" });
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), (e) => {
    assert.equal(e.errorCode, "ITK_IMPORT_PARTIAL");
    assert.deepEqual(e.data.leftover, ["TGT-1"]);
    return true;
  });
});

test("commit: a rollback whose file cleanup fails reports that too", async () => {
  const h = harness({ failOn: "하위 이슈" });
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  fileSvc.deletePrefixOneByOne = async () => { throw new Error("MissingContentMD5"); };
  await assert.rejects(transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING }), (e) => {
    assert.equal(e.errorCode, "ITK_IMPORT_FAILED_FILES");
    assert.equal(e.data.filesRemoved, false);
    assert.deepEqual(e.data.leftover, []);
    return true;
  });
  assert.equal(h.issues.size, 0);
});

test("CRM and archived target projects are refused", async () => {
  const crm = harness({ project: { template: "crm" } });
  await assert.rejects(transfer.previewImport(crm.req, { projectId: crm.project.id, payload: validPayload() }), (e) => e.errorCode === "ITK_CRM_UNSUPPORTED");
  const archived = harness({ project: { archived: true } });
  await assert.rejects(transfer.previewImport(archived.req, { projectId: archived.project.id, payload: validPayload() }), (e) => e.errorCode === "ITK_PROJECT_ARCHIVED");
});

test("prepare: inline files must be allowed image types", async () => {
  const h = harness();
  const p = validPayload();
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await assert.rejects(
    transfer.prepareUploads(h.req, { projectId: h.project.id, token: preview.token, files: [{ id: "x", name: "a.svg", size: 1, role: "inline", contentType: "image/svg+xml" }] }),
    (e) => e.errorCode === "UNSUPPORTED_IMAGE_TYPE",
  );
  rejects(mutate((x) => { x.manifest.files[2].originalUrl = "javascript:alert(1)"; }), "ITK_INVALID", /originalUrl/);
});

test("preview: an inline SVG in the file is refused", async () => {
  const h = harness();
  const p = mutate((x) => { x.manifest.files[2].name = "shot.svg"; x.manifest.files[2].path = "files/f3/shot.svg"; x.manifest.files[2].contentType = "image/svg+xml"; });
  await assert.rejects(transfer.previewImport(h.req, { projectId: h.project.id, payload: p }), (e) => e.errorCode === "ITK_INVALID");
});

// ── Export ──

function exportHarness(extra = {}) {
  const h = harness(extra);
  const root = {
    id: "r1", projectId: h.project.id, code: "TGT-5", title: "루트", description: '<img src="https://s3.example/upload/editor-images/0123456789abcdef0123456789abcdef/shot.png">',
    type: "task", status: "done", priority: "high", resolution: "fixed", tags: ["t"], reporterId: "me@target.example",
    assigneeIds: ["match@target.example"], watcherIds: [], createdAt: "2026-01-01T00:00:00.000Z",
    attachments: [{ id: "a1", fileName: "보고서.pdf", fileSize: 10, contentType: "application/pdf", s3Key: "upload/projects/p/issues/r1/a1/x.pdf" }],
    comments: [
      { id: "c1", userId: "match@target.example", userName: "김매칭", content: "<p>c</p>", createdAt: "2026-01-02T00:00:00.000Z", attachments: [{ id: "a2", fileName: "b.png", fileSize: 3, contentType: "image/png", s3Key: "upload/projects/proj_1/issues/r1/comments/c1/x/b.png" }], mentions: [] },
      { id: "c2", userId: "me@target.example", userName: "나", content: "agent hidden", agentVisible: false, createdAt: "2026-01-03T00:00:00.000Z", attachments: [], mentions: [] },
    ],
  };
  h.issues.set("r1", root);
  h.issues.set("s1", { id: "s1", projectId: h.project.id, parentId: "r1", code: "TGT-5-1", title: "하위", reporterId: "other@x", attachments: [], comments: [] });
  h.issues.set("s2", { id: "s2", projectId: h.project.id, parentId: "r1", code: "TGT-5-2", title: "내 하위", reporterId: "me@target.example", attachments: [], comments: [] });
  require("../src/services/orgService").getOrgById = async () => ({ slug: "acme", name: "에이크미" });
  return h;
}

const ALL = { attachments: true, subIssues: true, comments: true };

test("export: produces a payload the importer accepts, with no storage keys or internal ids", async () => {
  const h = exportHarness();
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  const { fileUrls, ...body } = out;
  const parsed = parseItkPayload(body);
  assert.equal(parsed.issues.length, 3);
  const json = JSON.stringify(body);
  assert.doesNotMatch(json, /upload\/projects/);
  assert.doesNotMatch(json, /"s3Key"/);
  assert.equal(Object.keys(fileUrls).length, body.manifest.files.length);
  assert.equal(body.manifest.files.find((f) => f.role === "inline").contentType, "image/png");
  assert.equal(body.manifest.exportedBy, "p1");
  assert.equal(body.people[0].email, "me@target.example");
});

test("export: the options are honoured", async () => {
  const h = exportHarness();
  const none = await transfer.buildIssueExport(h.req, h.project.id, "r1", { attachments: false, subIssues: false, comments: false });
  assert.equal(none.issues.length, 1);
  assert.equal(none.issues[0].comments.length, 0);
  assert.equal(none.manifest.files.length, 0);
  assert.deepEqual(none.fileUrls, {});
});

test("export: a confidential project's sub-issues are filtered like any read", async () => {
  const viewer = { isManager: false, reporterIds: new Set(["me@target.example"]), userId: "me@target.example" };
  const h = exportHarness({ confidential: true, viewer });
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.deepEqual(out.issues.map((i) => i.code), ["TGT-5", "TGT-5-2"]);
});

test("export: a confidential issue the viewer cannot open is 404", async () => {
  const viewer = { isManager: false, reporterIds: new Set(["someone@else"]), userId: "someone@else" };
  const h = exportHarness({ confidential: true, viewer });
  await assert.rejects(transfer.buildIssueExport(h.req, h.project.id, "r1", ALL), (e) => e.statusCode === 404);
});

test("export: an agent token does not receive human-only comments", async () => {
  const h = exportHarness({ actor: { userId: "me@target.example", type: "agent" } });
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.equal(out.issues[0].comments.length, 1);
  assert.doesNotMatch(JSON.stringify(out.issues[0]), /agent hidden/);
});

test("export: a CRM project is refused rather than exported without its customer data", async () => {
  const h = exportHarness({ project: { template: "crm" } });
  await assert.rejects(transfer.buildIssueExport(h.req, h.project.id, "r1", ALL), (e) => e.errorCode === "ITK_CRM_UNSUPPORTED");
});

test("export: re-exporting an imported record does not stack the imported suffix", async () => {
  const h = exportHarness();
  const root = h.issues.get("r1");
  root.reporterId = "";
  root.importedFrom = { reporter: { name: "홍길동", email: "gone@src.example" } };
  root.comments[0] = { id: "c1", userId: null, userName: "홍길동 (가져옴)", importedAuthor: { name: "홍길동", email: "gone@src.example" }, content: "x", attachments: [], mentions: [] };
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  const names = out.people.map((p) => p.name);
  assert.ok(names.includes("홍길동"));
  assert.equal(names.filter((n) => n.includes("가져옴")).length, 0);
});

// ── Security review findings ──

async function ready(h, p = validPayload()) {
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  await uploadAll(h, preview, p);
  return { preview, p, args: { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING } };
}

test("M4: commit applies only what the client confirmed, never the file's claims", async () => {
  const h = harness();
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, { ...args, mapping: { ...MAPPING, users: {} } });
  const root = h.issues.get(res.root.id);
  assert.deepEqual(root.assigneeIds, [], "an e-mail match is only a suggestion");
  assert.equal(root.comments[1].userId, null, "the exporter is not mapped to the importer server-side");
  assert.equal(h.issues.get(res.created[1].id).reporterId, "");
});

test("M4: no API or agent token may reach the import, at any scope", () => {
  for (const p of ["/api/manage/transfer/issues/preview", "/api/manage/transfer/issues/prepare", "/api/manage/transfer/issues/commit"]) {
    assert.equal(requiredScopesFor("POST", p), DENY, p);
  }
});

test("M5: a replay creates nothing and deletes nothing of the first import's", async () => {
  const h = harness();
  const { args } = await ready(h);
  await transfer.commitImport(h.req, args);
  const before = h.issues.size;
  const objects = h.objects.size;
  await assert.rejects(transfer.commitImport(h.req, { ...args, confirmDuplicate: true }), (e) => e.errorCode === "ITK_ALREADY_USED" && e.statusCode === 409);
  assert.equal(h.issues.size, before);
  assert.equal(h.objects.size, objects);
  assert.equal(h.deletes.prefixes.length, 0);
});

test("M5: of two concurrent commits exactly one writes the tree", async () => {
  const h = harness();
  const { args } = await ready(h);
  const results = await Promise.allSettled([transfer.commitImport(h.req, args), transfer.commitImport(h.req, args)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.errorCode, "ITK_ALREADY_USED");
  assert.equal(h.issues.size, 2);
  assert.equal(h.deletes.prefixes.length, 0);
});

test("M5: prepare is refused once the import is consumed", async () => {
  const h = harness();
  const { args, p } = await ready(h);
  await transfer.commitImport(h.req, args);
  await assert.rejects(transfer.prepareUploads(h.req, { projectId: h.project.id, token: args.token, files: p.manifest.files }), (e) => e.errorCode === "ITK_ALREADY_USED");
});

test("M5: a failed import stays used, and its replay runs no second cleanup", async () => {
  const h = harness({ failOn: "하위 이슈" });
  const { args } = await ready(h);
  await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_IMPORT_FAILED");
  assert.equal(h.deletes.prefixes.length, 1);
  await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_ALREADY_USED");
  assert.equal(h.deletes.prefixes.length, 1);
});

test("M5: a planned code taken by someone else moves the children and the references with it", async () => {
  const h = harness();
  const create = svc.createIssue;
  svc.createIssue = async (projectId, data, ...rest) => create(projectId, data.code === "TGT-1" ? { ...data, code: "TGT-2" } : data, ...rest);
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, args);
  assert.deepEqual(res.created.map((c) => c.code), ["TGT-2", "TGT-2-1"]);
  assert.match(h.issues.get(res.root.id).description, /\[\[TGT-2-1\]\]/);
  assert.equal(h.links[0].targetCode, "TGT-2-1");
});

test("M6: more links than the cap are refused at preview", async () => {
  const h = harness();
  const p = mutate((x) => {
    const link = { relation: "relates-to", targetCode: "X-1" };
    x.issues[0].links = Array.from({ length: LIMITS.LINKS_PER_ISSUE }, () => link);
    x.issues.push(...Array.from({ length: 5 }, (_, i) => ({ ref: `s${i}`, parentRef: "i1", title: "t", links: Array.from({ length: LIMITS.LINKS_PER_ISSUE }, () => link) })));
  });
  await assert.rejects(transfer.previewImport(h.req, { projectId: h.project.id, payload: p }), (e) => e.errorCode === "ITK_TOO_LARGE" && /links/.test(e.detail));
});

test("M6: the deadline counts from request entry and is checked before writing", async () => {
  const h = harness();
  const { args } = await ready(h);
  await assert.rejects(transfer.commitImport({ ...h.req, itkStartedAt: Date.now() - 60000 }, args), (e) => e.errorCode === "ITK_TIMED_OUT");
  assert.equal(h.issues.size, 0);
  // Stopped before claiming, so the same token still works.
  const res = await transfer.commitImport(h.req, args);
  assert.equal(res.root.code, "TGT-1");
});

test("M6: the deadline also stops the link loop, and the tree is rolled back", async () => {
  const h = harness();
  const { args } = await ready(h);
  const realNow = Date.now;
  let linkCalls = 0;
  linkSvc.createLink = async (_p, issueId) => {
    linkCalls++;
    Date.now = () => realNow() + 60000;
    return { id: `l${linkCalls}`, issueId };
  };
  try {
    await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_IMPORT_FAILED");
  } finally {
    Date.now = realNow;
  }
  assert.equal(linkCalls, 1);
  assert.equal(h.issues.size, 0);
});

function mockRes() {
  const res = { body: null, headers: {}, code: 200 };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
async function callExport(req) {
  const res = mockRes();
  let error = null;
  await transferCtrl.exportIssue({ params: { projectId: PROJECT.id, issueId: "r1" }, headers: {}, ...req }, res, (e) => { error = e; });
  return { res, error };
}

test("M7: export without a reason is refused and hands out nothing", async () => {
  const h = exportHarness();
  const { res, error } = await callExport({ ...h.req, query: { attachments: "1" } });
  assert.equal(error.statusCode, 400);
  assert.equal(error.errorCode, "PRIVACY_REASON_REQUIRED");
  assert.equal(res.body, null);
});

test("M7: the server records the export, and no record means no data", async () => {
  const h = exportHarness();
  const original = auditSvc.recordFromReq;
  const events = [];
  auditSvc.recordFromReq = async (_r, type, opts) => { events.push({ type, ...opts }); };
  try {
    const ok = await callExport({ ...h.req, query: { reason: "이관", format: "pdf" } });
    assert.equal(ok.res.body.success, true);
    assert.equal(events[0].type, "privacy.exported");
    assert.equal(events[0].meta.scope, "issue_pdf");
    assert.equal(events[0].meta.reason, "이관");
    assert.equal(events[0].strict, true);
    auditSvc.recordFromReq = async () => { throw new Error("audit down"); };
    const failed = await callExport({ ...h.req, query: { reason: "이관" } });
    assert.ok(failed.error);
    assert.equal(failed.res.body, null);
  } finally {
    auditSvc.recordFromReq = original;
  }
});

test("M8: uploads nobody committed are removed once expired, and that import cannot be used afterwards", async () => {
  const h = harness();
  const { args, p } = await ready(h);
  const importId = require("jsonwebtoken").decode(args.token).importId;
  h.importRepo.rows.get(importId).expiresAt = "2000-01-01T00:00:00.000Z";
  await transfer.sweepExpired(ORG);
  assert.equal(h.deletes.prefixes.length, 1);
  assert.equal(h.deletes.keys.length, 1, "the inline image is outside the import's prefix");
  await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_ALREADY_USED");
  assert.equal(h.issues.size, 0);
});

test("audit: a finished import is recorded, and awaited", async () => {
  const h = harness();
  const { args } = await ready(h);
  await transfer.commitImport(h.req, args);
  const event = h.audit.find((e) => e.type === "issue.imported");
  assert.equal(event.strict, true);
  assert.equal(event.meta.issueCode, "TGT-1");
  assert.equal(event.meta.issues, 2);
});

test("audit: if the record cannot be written the import is undone", async () => {
  const h = harness();
  const { args } = await ready(h);
  auditSvc.recordFromReq = async () => { throw new Error("audit down"); };
  await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_IMPORT_FAILED");
  assert.equal(h.issues.size, 0);
});

test("L9: custom field values are checked against the definitions", async () => {
  const h = harness();
  customFieldSvc.listCustomFields = async () => [{ key: "known", type: "number", appliesTo: "issue" }];
  const { args } = await ready(h);
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: args.payload });
  assert.deepEqual(preview.invalidCustomFields, [{ key: "known", count: 1 }]);
  const res = await transfer.commitImport(h.req, args);
  const root = h.issues.get(res.root.id);
  assert.equal(root.customFields, undefined);
  assert.equal(root.importedFrom.droppedCustomFields.known, "v");
});

test("L10: dates have to be real calendar dates", () => {
  for (const bad of ["2026-02-31", "2026-13-01", "2026-11-09junk", "2026-11-09T99"]) {
    rejects(mutate((p) => { p.issues[0].startDate = bad; }), "ITK_INVALID", /startDate/);
  }
  for (const good of ["2026-02-28", "2026-11-09T10:00:00.000Z", "2026-11-09T10:00"]) {
    assert.equal(parseItkPayload(mutate((p) => { p.issues[0].startDate = good; })).issues[0].startDate, good);
  }
});

test("L11: a failed import does not put the cause in the response", async () => {
  const h = harness({ failOn: "하위 이슈" });
  const { args } = await ready(h);
  await assert.rejects(transfer.commitImport(h.req, args), (e) => {
    assert.equal(e.detail, "");
    assert.doesNotMatch(JSON.stringify(e.data), /boom/);
    return true;
  });
});

test("L12: content over the format's limits is cut to fit and reported", async () => {
  const h = exportHarness();
  h.issues.get("r1").title = "x".repeat(LIMITS.TITLE + 1);
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.equal(out.issues[0].title.length, LIMITS.TITLE);
  assert.ok(out.warnings.some((w) => w.kind === "trimmed" && /title/.test(w.name)));
});

test("L12: legacy data the format cannot carry is normalised rather than blocking the export", async () => {
  const h = exportHarness();
  Object.assign(h.issues.get("r1"), { startDate: "언젠가", endDate: "2026-02-31" });
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.equal(out.issues[0].startDate, "");
  assert.equal(out.issues[0].endDate, "");
});

test("L13: prepare and commit derive the same key from a name with control characters", async () => {
  const h = harness();
  const p = mutate((x) => { x.manifest.files[0].name = "a\u0007b.txt"; });
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  const seen = [];
  fileSvc.generateImportUploadUrl = async (key) => { seen.push(key); return "u"; };
  await transfer.prepareUploads(h.req, { projectId: h.project.id, token: preview.token, files: p.manifest.files });
  const importId = require("jsonwebtoken").decode(preview.token).importId;
  assert.equal(seen[0], transfer.storageKeyFor(parseItkPayload(p).manifest.files[0], h.project.id, importId));
});

test("L16: the title of a linked issue is exported only if the exporter can open it", async () => {
  const h = exportHarness({ links: [
    { relation: "relates-to", targetProjectId: "secret", targetIssueId: "x", targetCode: "SEC-1", targetTitle: "비공개 제목" },
    { relation: "relates-to", targetProjectId: PROJECT.id, targetIssueId: "s2", targetCode: "TGT-5-2", targetTitle: "내 하위" },
  ] });
  const out = await transfer.buildIssueExport(h.req, h.project.id, "s1", { attachments: false, subIssues: false, comments: false });
  assert.equal(out.issues[0].links[0].targetCode, "SEC-1");
  assert.equal(out.issues[0].links[0].targetTitle, "");
  assert.doesNotMatch(JSON.stringify(out), /비공개 제목/);
  assert.equal(out.issues[0].links[1].targetTitle, "내 하위");
});

test("L17: a job token does not receive human-only comments either", async () => {
  const h = exportHarness({ actor: { userId: "me@target.example", type: "agent_job" } });
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.doesNotMatch(JSON.stringify(out.issues[0]), /agent hidden/);
});

test("export: an attachment key that is not this issue's is skipped and reported", async () => {
  const h = exportHarness();
  h.importRepo.rows.set("imp1", { status: "committed", issueIds: ["r1"] });
  h.importRepo.rows.set("imp2", { status: "committed", issueIds: ["someone-else"] });
  h.importRepo.rows.set("imp3", { status: "committing", issueIds: ["r1"] });
  h.issues.get("r1").attachments.push(
    { id: "bad1", fileName: "타 프로젝트.pdf", s3Key: "upload/projects/other/issues/someone-else/a/x.pdf" },
    { id: "bad2", fileName: "traversal.pdf", s3Key: "upload/projects/p/issues/r1/../../x.pdf" },
    { id: "bad3", fileName: "private.pdf", s3Key: "secrets/x.pdf" },
    { id: "bad4", fileName: "planted.pdf", s3Key: `upload/projects/${h.project.id}/imports/imp2/f1/x.pdf` },
    { id: "bad5", fileName: "unknown.pdf", s3Key: `upload/projects/${h.project.id}/imports/nope/f1/x.pdf` },
    { id: "bad6", fileName: "unfinished.pdf", s3Key: `upload/projects/${h.project.id}/imports/imp3/f1/x.pdf` },
    { id: "ok", fileName: "own.pdf", s3Key: "upload/projects/moved-from/issues/r1/b/own.pdf" },
    { id: "imp", fileName: "moved-import.pdf", s3Key: "upload/projects/moved-from/imports/imp1/f1/file.pdf" },
  );
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.deepEqual(out.warnings.map((w) => w.name), ["타 프로젝트.pdf", "traversal.pdf", "private.pdf", "planted.pdf", "unknown.pdf", "unfinished.pdf"]);
  const names = out.manifest.files.map((f) => f.name);
  assert.ok(names.includes("own.pdf") && names.includes("moved-import.pdf"));
  assert.doesNotMatch(JSON.stringify(out.fileUrls), /someone-else|secrets|imp2|imp3/);
});

test("H1: the public route exposes none of the import's records", async () => {
  const h = harness({ project: { isPublicReadable: true, prefix: "H1PUB" } });
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, { ...args, personalData: "name_email", mapping: { ...MAPPING, users: { p2: "match@target.example" } } });
  const stored = h.issues.get(res.root.id);
  assert.ok(stored.importedFrom.reporter.email, "fixture must actually hold an address");
  stored.code = "H1PUB-1";
  authSvc.listUsers = authSvc.listUsers || (async () => []);
  linkSvc.computeIsBlocked = async () => false;
  linkSvc.summarizeCounts = () => ({ blockedBy: 0, blocks: 0 });
  linkSvc.listLinks = async () => [];
  const out = mockRes();
  let error = null;
  await pubCtrl.getIssueByCode({ params: { code: "H1PUB-1" }, headers: {} }, out, (e) => { error = e; });
  assert.equal(error, null, error && error.stack);
  const json = JSON.stringify(out.body);
  for (const leak of ["importedFrom", "importedAuthor", "droppedCustomFields", "editorImageKeys", "gone@src.example", "me@target.example", "importedBy", "fingerprint"]) {
    assert.ok(!json.includes(leak), leak);
  }
  assert.equal(out.body.data.comments[0].userName, "홍길동 (가져옴)");
});

// ── Personal-data handling ──

const widgetSvcStubs = () => require("../src/controllers/widgetController");

function modePayload() {
  return mutate((x) => {
    x.people.push({ ref: "p4", name: "이몽룡", email: "mong@src.example" });
    x.issues[0].title = "gone@src.example 건 @홍길동";
    x.issues[0].description = "<p>담당 @홍길동 연락 gone@src.example 그리고 @이몽룡.</p>";
    x.issues[0].comments[0].content = "@이몽룡 확인 부탁 mong@src.example";
    x.issues[0].comments[1].author = "p4";
  });
}

async function importWith(mode, extra = {}) {
  const h = harness();
  const { args } = await ready(h, modePayload());
  const res = await transfer.commitImport(h.req, { ...args, ...(mode ? { personalData: mode } : {}), ...extra });
  return { h, res, root: h.issues.get(res.root.id) };
}

async function publicViewOf(h, res) {
  h.project.isPublicReadable = true;
  h.project.prefix = `PD${h.project.id.length}${Date.now() % 100000}`;
  const stored = h.issues.get(res.root.id);
  stored.code = `${h.project.prefix}-1`;
  linkSvc.computeIsBlocked = async () => false;
  linkSvc.summarizeCounts = () => ({ blockedBy: 0, blocks: 0 });
  linkSvc.listLinks = async () => [];
  // The public route caches the project list; a fresh prefix per call looks it up again via the slow path.
  const realGetProjects = svc.getProjects;
  svc.getProjects = async () => [h.project];
  const out = mockRes();
  let error = null;
  await pubCtrl.getIssueByCode({ params: { code: stored.code }, headers: {} }, out, (e) => { error = e; });
  svc.getProjects = realGetProjects;
  return { out, error };
}

async function reexport(h, res, rootStored) {
  linkSvc.listLinks = async () => [];
  rootStored.parentId = undefined;
  return transfer.buildIssueExport(h.req, h.project.id, res.root.id, { attachments: false, subIssues: false, comments: true });
}

test("name only (default): the name is kept, the address is gone everywhere", async () => {
  const { h, res, root } = await importWith(undefined);
  assert.deepEqual(root.importedFrom.reporter, { name: "홍길동" });
  assert.deepEqual(root.comments[0].importedAuthor, { name: "홍길동" });
  assert.equal(root.comments[0].userName, "홍길동 (가져옴)");
  assert.equal(root.comments[1].userName, "이몽룡 (가져옴)");
  assert.deepEqual(root.assigneeIds, ["match@target.example"]);
  assert.doesNotMatch(JSON.stringify(root), /gone@src\.example|mong@src\.example/);
  assert.match(root.description, /@홍길동/, "the name stays");
  const out = await reexport(h, res, root);
  assert.doesNotMatch(JSON.stringify(out), /gone@src\.example|mong@src\.example/);
});

test("name and e-mail: both are kept on the record, and only members can read them", async () => {
  const { h, res, root } = await importWith("name_email");
  assert.deepEqual(root.importedFrom.reporter, { name: "홍길동", email: "gone@src.example" });
  assert.deepEqual(root.comments[1].importedAuthor, { name: "이몽룡", email: "mong@src.example" });
  assert.match(root.description, /gone@src\.example/, "text is left as it was");
  const out = await reexport(h, res, root);
  assert.equal(out.people.find((p) => p.name === "홍길동").email, "gone@src.example");
  const { out: pub, error } = await publicViewOf(h, res);
  assert.equal(error, null, error && error.stack);
  const pubJson = JSON.stringify(pub.body);
  for (const leak of ["importedFrom", "importedAuthor"]) assert.ok(!pubJson.includes(leak), leak);
  assert.doesNotMatch(JSON.stringify(pub.body.data.comments.map((c) => c.userName)), /@src\.example/);
  assert.match(JSON.stringify(pub.body.data.comments), /홍길동/);
});

test("anonymise: neither name nor address survives, and labels stay consistent per person", async () => {
  const { h, res, root } = await importWith("anonymize");
  const stored = JSON.stringify(root);
  for (const leak of ["홍길동", "이몽룡", "gone@src.example", "mong@src.example"]) assert.ok(!stored.includes(leak), leak);
  assert.deepEqual(root.importedFrom.reporter, { name: "사용자 1" });
  assert.deepEqual(root.comments[0].importedAuthor, { name: "사용자 1" });
  assert.equal(root.comments[0].userName, "사용자 1 (가져옴)");
  assert.equal(root.comments[1].userName, "사용자 2 (가져옴)");
  assert.match(root.description, /@사용자 1 연락 사용자 1 그리고 @사용자 2\./);
  assert.match(root.comments[0].content, /^@사용자 2 확인 부탁 사용자 2$/);
  assert.equal(root.title, "사용자 1 건 @사용자 1");
  const reexported = await reexport(h, res, root);
  assert.doesNotMatch(JSON.stringify(reexported), /홍길동|이몽룡|gone@|mong@/);
  const { out: pub, error } = await publicViewOf(h, res);
  assert.equal(error, null, error && error.stack);
  assert.doesNotMatch(JSON.stringify(pub.body), /홍길동|이몽룡|gone@|mong@/);
  assert.match(JSON.stringify(pub.body.data.comments), /사용자 1 \(가져옴\)/);
});

test("anonymise: a person mapped to a member is not anonymised, and the mapping decides who is", async () => {
  const { root } = await importWith("anonymize", { mapping: { ...MAPPING, users: { p1: "me@target.example", p2: "match@target.example", p3: "match@target.example" } } });
  assert.equal(root.reporterId, "match@target.example");
  assert.equal(root.comments[0].userName, "김매칭(대상)");
  assert.equal(root.comments[1].userName, "사용자 1 (가져옴)", "numbering covers the unmapped only");
  assert.match(root.description, /@홍길동/, "a mapped person's mention is left alone");
});

test("the server enforces the mode whatever else the client sends", async () => {
  const h = harness();
  const { args } = await ready(h, modePayload());
  await assert.rejects(transfer.commitImport(h.req, { ...args, personalData: "keep_everything" }), (e) => e.errorCode === "ITK_MAPPING_INVALID" && e.detail === "personalData");
  assert.equal(h.issues.size, 0);
});

test("the chosen mode is in the import's audit event", async () => {
  const { h } = await importWith("anonymize");
  assert.equal(h.audit.find((e) => e.type === "issue.imported").meta.personalData, "anonymize");
});

test("a widget comment list returns the stored display name and no address", async () => {
  const { h, root } = await importWith("name_email");
  const widgetSvc = require("../src/services/widgetService");
  Object.assign(widgetSvc, {
    getByKeyForOrigin: async () => ({ id: "w1", orgId: ORG, projectId: h.project.id }),
    relationFor: () => ["reporter"],
    issueBelongsToIntegration: async () => true,
  });
  svc.findIssueByCode = async () => ({ issue: root });
  const out = mockRes();
  let error = null;
  await widgetSvcStubs().listComments({
    params: { code: root.code }, query: { key: "k" }, body: {}, headers: {}, get: () => "",
    user: h.req.user, actor: h.req.actor, currentUser: { ...h.req.currentUser, platformRole: "platform_admin" },
  }, out, (e) => { error = e; });
  assert.equal(error, null, error && error.stack);
  const items = out.body.data.items;
  assert.equal(items[0].userName, "홍길동 (가져옴)");
  assert.equal(items[1].importedMarker, false, "this author was not mapped in this run");
  for (const leak of ["importedAuthor", "importedFrom"]) assert.ok(!JSON.stringify(items).includes(leak), leak);
});

test("context answers from the project and export id alone", async () => {
  const h = harness();
  const { args } = await ready(h);
  await transfer.commitImport(h.req, args);
  const ctx = await transfer.importContext(h.req, { projectId: h.project.id, exportId: "e-1" });
  assert.equal(ctx.duplicates.length, 1);
  assert.equal(ctx.project.maxFileBytes, 3 * 1024 * 1024);
  assert.ok(ctx.options.status.length);
  assert.deepEqual(ctx.options.customField.map((f) => f.key), ["known"]);
  assert.deepEqual((await transfer.importContext(h.req, { projectId: h.project.id, exportId: "other" })).duplicates, []);
});

test("a file without an export id is refused, or duplicates could not be detected", () => {
  rejects(mutate((p) => { p.manifest.exportId = ""; }), "ITK_INVALID", /exportId/);
});

// ── One validator shape: the same cases run against web/src/utils/itkValidate.ts ──

const conformance = require("./fixtures/itk-validation-cases.json");

function expand(v) {
  if (Array.isArray(v)) return v.map(expand);
  if (v && typeof v === "object") {
    if (v.$chars) return (v.char || "x").repeat(v.$chars);
    if (v.$nest) { let deep = "leaf"; for (let i = 0; i < v.$nest; i++) deep = [deep]; return deep; }
    if (v.$repeat) return Array.from({ length: v.$repeat }, (_, i) => JSON.parse(JSON.stringify(v.item).replaceAll("$i", String(i))));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]));
  }
  return v;
}
function applyCase(c) {
  const out = JSON.parse(JSON.stringify(conformance.base));
  for (const [path, value] of c.patch) {
    const segs = path.split(".");
    const last = segs.pop();
    let at = out;
    for (const s of segs) at = at[s];
    at[last] = expand(value);
  }
  return out;
}

test("conformance: LIMITS are the ones the browser uses", () => {
  assert.deepEqual({ ...LIMITS }, conformance.limits);
});

const { parseProjectHeader, hashChunk, parseIssueChunk, PROJECT_LIMITS } = require("../src/services/itkFormat");
function applyTo(base, patches) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [path, value] of patches) {
    const segs = path.split(".");
    const last = segs.pop();
    let at = out;
    for (const s of segs) at = at[s];
    at[last] = expand(value);
  }
  return out;
}

test("conformance: project limits are the ones the browser uses", () => {
  assert.deepEqual({ ...PROJECT_LIMITS }, conformance.projectLimits);
});

test("conformance: a chunk hashes the same as in the browser", () => {
  const { body, hash } = conformance.projectBase.chunk;
  assert.equal(hashChunk(body.issues, body.files), hash);
});

const { parseDocsHeader, parseDocChunk, hashDocChunk, DOCS_LIMITS } = require("../src/services/itkFormat");
test("conformance (docs): limits and chunk hash", () => {
  assert.deepEqual(DOCS_LIMITS, conformance.docsLimits);
  assert.equal(hashDocChunk(conformance.docsBase.chunk.body), conformance.docsBase.chunk.hash);
});
for (const c of conformance.docsCases) {
  test(`conformance (docs ${c.on}): ${c.name}`, () => {
    const header = applyTo(conformance.docsBase.header, c.on === "header" ? c.patch : []);
    const body = applyTo(conformance.docsBase.chunk.body, c.on === "chunk" ? c.patch : []);
    const run = () => {
      const parsed = parseDocsHeader(header);
      if (c.on === "chunk") parseDocChunk(body, { seq: conformance.docsBase.chunk.seq, personRefs: new Set(parsed.people.map((p) => p.ref)), docIndex: new Map(parsed.index.map((e) => [e.ref, e])) });
    };
    if (!c.code) { run(); return; }
    assert.throws(run, (e) => e.errorCode === c.code && new RegExp(c.detail).test(e.detail));
  });
}

for (const c of conformance.projectCases) {
  test(`conformance (project ${c.on}): ${c.name}`, () => {
    const header = applyTo(conformance.projectBase.header, c.on === "header" ? c.patch : []);
    const body = applyTo(conformance.projectBase.chunk.body, c.on === "chunk" ? c.patch : []);
    const run = () => {
      const parsed = parseProjectHeader(header);
      if (c.on === "chunk") {
        parseIssueChunk(body, {
          seq: conformance.projectBase.chunk.seq, personRefs: new Set(parsed.people.map((p) => p.ref)),
          issueIndex: new Map(parsed.index.map((e) => [e.ref, e])), releaseRefs: new Set(parsed.releases.map((r) => r.ref)),
        });
      }
    };
    if (!c.code) { run(); return; }
    assert.throws(run, (e) => {
      assert.equal(e.errorCode, c.code, `${e.errorCode}: ${e.detail}`);
      assert.match(e.detail, new RegExp(c.detail));
      return true;
    });
  });
}

const { crmRefsOf, CRM_LIMITS } = require("../src/services/itkFormat");
test("conformance (crm): limits are the ones the browser uses", () => {
  assert.deepEqual({ ...CRM_LIMITS }, conformance.crmLimits);
});
for (const c of conformance.crmCases) {
  test(`conformance (crm ${c.on}): ${c.name}`, () => {
    const header = applyTo(conformance.crmBase.header, c.on === "header" ? c.patch : []);
    const body = applyTo(conformance.crmBase.chunk.body, c.on === "chunk" ? c.patch : []);
    const run = () => {
      const parsed = parseProjectHeader(header);
      if (c.on === "chunk") {
        parseIssueChunk(body, {
          seq: conformance.crmBase.chunk.seq, personRefs: new Set(parsed.people.map((p) => p.ref)),
          issueIndex: new Map(parsed.index.map((e) => [e.ref, e])), releaseRefs: new Set(parsed.releases.map((r) => r.ref)),
          crmRefs: parsed.crm ? crmRefsOf(parsed.crm) : null,
        });
      }
    };
    if (!c.code) { run(); return; }
    assert.throws(run, (e) => {
      assert.equal(e.errorCode, c.code, `${e.errorCode}: ${e.detail}`);
      assert.match(e.detail, new RegExp(c.detail));
      return true;
    });
  });
}

for (const c of conformance.cases) {
  test(`conformance: ${c.name}`, () => {
    if (!c.code) { parseItkPayload(applyCase(c)); return; }
    rejects(applyCase(c), c.code, new RegExp(c.detail));
  });
}

// ── Second review ──

const EMAIL = "gone@src.example";
function leakyPayload() {
  return mutate((x) => {
    x.issues[0].tags = [`담당-${EMAIL}`, "plain"];
    x.issues[0].customFields = { known: `연락 ${EMAIL}`, gone: `메모 ${EMAIL}` };
    x.manifest.files[0].name = `${EMAIL} 보고서.txt`;
    x.issues[0].links.push({ relation: "relates-to", targetCode: "OUT-2", targetTitle: `${EMAIL} 건`, note: `문의 ${EMAIL}`, url: `https://example.com/?u=${EMAIL}` });
  });
}

async function importLeaky(mode) {
  const h = harness();
  const { args } = await ready(h, leakyPayload());
  const res = await transfer.commitImport(h.req, { ...args, personalData: mode });
  return { h, res, root: h.issues.get(res.root.id), everything: JSON.stringify({ issues: [...h.issues.values()], links: h.links, keys: [...h.objects.keys()] }) };
}

test("A: under name only, no address survives in any stored field or storage key", async () => {
  const { root, everything } = await importLeaky("name_only");
  assert.ok(!everything.includes(EMAIL), everything.slice(everything.indexOf(EMAIL) - 40, everything.indexOf(EMAIL) + 40));
  assert.ok(!everything.includes("gone_src"), "the storage key carries no part of the name");
  assert.ok(root.tags[0].includes("홍길동"));
  assert.ok(root.importedFrom.droppedCustomFields.gone.includes("홍길동"));
  assert.ok(root.attachments[0].fileName.startsWith("홍길동"));
  assert.match(root.customFields.known, /홍길동/);
});

test("A: under anonymise, no address and no dropped field values survive", async () => {
  const { root, everything } = await importLeaky("anonymize");
  assert.ok(!everything.includes(EMAIL));
  assert.equal("droppedCustomFields" in root.importedFrom, false);
  assert.ok(root.tags[0].includes("사용자 1"));
  assert.doesNotMatch(everything, /메모/);
});

test("A: name and e-mail leaves the fields as they were", async () => {
  const { root, h } = await importLeaky("name_email");
  assert.ok(root.tags[0].includes(EMAIL));
  assert.ok(root.importedFrom.droppedCustomFields.gone.includes(EMAIL));
  assert.ok(h.links.some((l) => l.externalRef?.url?.includes(EMAIL)));
});

test("A: the hints say what is and is not replaced", () => {
  const ko = require("../../web/src/i18n/locales/ko.json").views.issueTransfer;
  const en = require("../../web/src/i18n/locales/en.json").views.issueTransfer;
  assert.match(ko.personal_anonymize_hint, /바뀌지 않으니/);
  assert.match(en.personal_anonymize_hint, /is not replaced/);
  assert.match(ko.personal_name_only_hint, /태그/);
  assert.match(en.personal_name_only_hint, /tags/);
});

test("B: public links carry no member id", async () => {
  const h = harness({ project: { isPublicReadable: true, prefix: "H1PUB" } });
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, args);
  h.issues.get(res.root.id).code = "H1PUB-2";
  linkSvc.computeIsBlocked = async () => false;
  linkSvc.summarizeCounts = () => ({ blockedBy: 0, blocks: 0 });
  linkSvc.listLinks = async () => [{ id: "l1", relation: "relates-to", externalRef: { note: "n" }, createdBy: "member@target.example", createdAt: "x", targetProjectId: null }];
  const out = mockRes();
  let error = null;
  await pubCtrl.getIssueByCode({ params: { code: "H1PUB-2" }, headers: {} }, out, (e) => { error = e; });
  assert.equal(error, null, error && error.stack);
  assert.equal(out.body.data.links[0].id, "l1");
  assert.ok(!JSON.stringify(out.body).includes("member@target.example"));
});

test("B: public documents are an allowlist too", async () => {
  const h = harness({ project: { isPublicReadable: true, prefix: "H1PUB", orgIds: [ORG] } });
  svc.getProjects = async () => [h.project];
  const docSvc = require("../src/services/documentService");
  docSvc.getPublicDoc = async () => ({ id: "d1", title: "T", bodyHtml: "<p>b</p>", createdBy: "a@x.example", updatedBy: "b@x.example", createdByName: "A", attachments: [{ s3Key: "k" }], links: ["x"], somethingNew: "c@x.example", PK: "x" });
  const out = mockRes();
  let error = null;
  await pubCtrl.getProjectDoc({ params: { prefix: "H1PUB", docId: "d1" }, headers: {} }, out, (e) => { error = e; });
  assert.equal(error, null, error && error.stack);
  assert.equal(out.body.data.title, "T");
  assert.equal(out.body.data.createdByName, "A");
  for (const leak of ["@x.example", "s3Key", "PK"]) assert.ok(!JSON.stringify(out.body).includes(leak), leak);
});

test("I: real-world content types and odd records never block an export", async () => {
  const h = exportHarness();
  const r = h.issues.get("r1");
  Object.assign(r, {
    title: "\u0001\u0002", description: null, type: "진행 중 유형", status: "in progress", priority: 7, resolution: null,
    tags: ["a", 3, "x".repeat(500), null], customFields: { "bad key": 1, ok: { nested: true }, list: ["a"], __proto__x: 1 },
    assigneeIds: "not-a-list", watcherIds: null, comments: [
      { id: "c1", userId: `${"x".repeat(150)}@${"y".repeat(100)}`, content: null },
      { id: "c2", userId: null, userName: null, content: "z".repeat(LIMITS.COMMENT + 10), parentCommentId: "c1", attachments: "nope", mentions: "nope" },
      { id: "c3", userId: "me@target.example", content: "ok", parentCommentId: "c2" },
      null,
    ],
    attachments: [
      { fileName: "a.txt", contentType: "text/plain; charset=utf-8", s3Key: "upload/projects/p/issues/r1/a/a.txt", fileSize: "12" },
      { fileName: "\u0001", contentType: "weird type", s3Key: "upload/projects/p/issues/r1/b/b", fileSize: -5 },
      { fileName: "..", s3Key: "upload/projects/p/issues/r1/c/c" },
      { fileName: "a/b\\c.txt", contentType: "", s3Key: "upload/projects/p/issues/r1/d/d" },
    ],
  });
  h.issues.set("r2", r);
  linkSvc.listLinks = async () => [{ relation: "unknown-rel", targetCode: "A" }, { relation: "blocks", targetCode: "c".repeat(500), externalRef: { url: `https://x/${"u".repeat(3000)}` } }];
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.equal(out.manifest.files[0].contentType, "text/plain");
  assert.equal(out.manifest.files[1].contentType, "application/octet-stream");
  assert.equal(out.manifest.files[1].name, "file");
  assert.equal(out.manifest.files[3].name, "a_b_c.txt");
  assert.equal(out.issues[0].title, "TGT-5", "a blank title falls back to the code");
  assert.equal(out.issues[0].status, "");
  assert.equal(out.issues[0].links.length, 1);
  assert.ok(out.warnings.length >= 3);
});

test("I: oversize issues lose their oldest comments first, and the file stays importable", async () => {
  const h = exportHarness();
  h.issues.get("r1").comments = Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, userId: "me@target.example", content: "가".repeat(20000) }));
  h.issues.get("r1").description = "나".repeat(LIMITS.DESCRIPTION);
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.ok(Buffer.byteLength(JSON.stringify(out.issues[0])) <= LIMITS.ISSUE_BYTES);
  assert.ok(out.warnings.some((w) => /size/.test(w.name)));
  const { fileUrls, warnings, ...body } = out;
  parseItkPayload(body);
});

test("I: an export too large in total drops sub-issues from the end", async () => {
  const h = exportHarness();
  for (let n = 0; n < 40; n++) h.issues.set(`b${n}`, { id: `b${n}`, projectId: h.project.id, parentId: "r1", code: `TGT-5-${n + 10}`, title: "b", description: "다".repeat(80000), attachments: [], comments: [] });
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.ok(Buffer.byteLength(JSON.stringify({ manifest: out.manifest, issues: out.issues, people: out.people })) <= LIMITS.PAYLOAD_BYTES);
  assert.ok(out.warnings.some((w) => /omitted/.test(w.name)));
});

test("K: a root move followed by a child collision still rewrites text, and the index gets final codes", async () => {
  const h = harness();
  const create = svc.createIssue;
  const seen = [];
  svc.createIssue = async (projectId, data, by, actor, opts) => {
    seen.push(opts);
    const code = data.code === "TGT-1" ? "TGT-2" : data.code === "TGT-2-1" ? "TGT-2-5" : data.code;
    return create(projectId, { ...data, code }, by, actor, opts);
  };
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, args);
  assert.deepEqual(res.created.map((c) => c.code), ["TGT-2", "TGT-2-5"]);
  assert.match(h.issues.get(res.root.id).description, /\[\[TGT-2-5\]\]/);
  assert.doesNotMatch(h.issues.get(res.root.id).description, /\[\[TGT-1-1\]\]|\[\[TGT-2-1\]\]/);
  assert.ok(seen.every((o) => o.skipMentionSync === true));
  const desc = h.mentionCalls.find((m) => m.scope === "desc" && m.sourceCode === "TGT-2");
  assert.match(desc.text, /\[\[TGT-2-5\]\]/);
});

test("M: running out of budget before the first write gives the token back", async () => {
  const h = harness();
  const { args } = await ready(h);
  const claim = h.importRepo.claimForCommit;
  const realNow = Date.now;
  h.importRepo.claimForCommit = async (...a) => { const r = await claim(...a); Date.now = () => realNow() + 60000; return r; };
  try {
    await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_TIMED_OUT");
  } finally {
    Date.now = realNow;
  }
  h.importRepo.claimForCommit = claim;
  assert.equal(h.deletes.prefixes.length, 0, "the uploads stay for the retry");
  assert.equal(h.importRepo.locks.size, 0);
  assert.equal((await transfer.commitImport(h.req, args)).root.code, "TGT-1");
});

test("E: upload URLs last as long as the upload needs, not half an hour", async () => {
  const h = harness();
  const { args, p } = await ready(h);
  const seen = [];
  fileSvc.generateImportUploadUrl = async (_k, _c, expiresIn) => { seen.push(expiresIn); return "u"; };
  await transfer.prepareUploads(h.req, { projectId: h.project.id, token: args.token, files: p.manifest.files });
  assert.ok(seen.every((s) => s === 121));
  seen.length = 0;
  await transfer.prepareUploads(h.req, { projectId: h.project.id, token: args.token, files: [{ id: "x", name: "big.bin", size: 2 * 1024 * 1024 }] });
  assert.equal(seen[0], 136);
});

test("F: a second prepare adds to the inline keys", async () => {
  const h = harness();
  const { args, p } = await ready(h);
  const importId = require("jsonwebtoken").decode(args.token).importId;
  const before = h.importRepo.rows.get(importId).inlineKeys.length;
  await transfer.prepareUploads(h.req, { projectId: h.project.id, token: args.token, files: [{ id: "g9", name: "o.png", size: 1, role: "inline", contentType: "image/png" }] });
  assert.equal(h.importRepo.rows.get(importId).inlineKeys.length, before + 1);
  assert.ok(p);
});

test("G: a failed deletion leaves the row to be retried, and only success expires it", async () => {
  const h = harness();
  const { args } = await ready(h);
  const importId = require("jsonwebtoken").decode(args.token).importId;
  const row = h.importRepo.rows.get(importId);
  row.expiresAt = "2000-01-01T00:00:00.000Z";
  const ok = fileSvc.deletePrefixOneByOne;
  fileSvc.deletePrefixOneByOne = async () => { throw new Error("storage down"); };
  await transfer.sweepExpired(ORG);
  assert.equal(row.status, "sweeping");
  fileSvc.deletePrefixOneByOne = ok;
  await transfer.sweepExpired(ORG);
  assert.equal(row.status, "sweeping", "not stale yet, so left alone");
  row.updatedAt = "2000-01-01T00:00:00.000Z";
  await transfer.sweepExpired(ORG);
  assert.equal(row.status, "expired");
  assert.equal(h.deletes.prefixes.length, 1);
});

test("G: a stale commit with no issues has its files removed; one with issues is left alone", async () => {
  const h = harness();
  const old = "2000-01-01T00:00:00.000Z";
  h.importRepo.rows.set("dead", { importId: "dead", projectId: "p", inlineKeys: ["k"], status: "committing", updatedAt: old, issueIds: [] });
  h.importRepo.rows.set("partial", { importId: "partial", projectId: "p", inlineKeys: ["k2"], status: "committing", updatedAt: old, issueIds: [] });
  h.issues.set("x", { id: "x", projectId: "p", importedFrom: { importId: "partial" } });
  await transfer.sweepExpired(ORG);
  assert.equal(h.importRepo.rows.get("dead").status, "expired");
  assert.equal(h.importRepo.rows.get("partial").status, "committed");
  assert.deepEqual(h.importRepo.rows.get("partial").issueIds, ["x"], "export can recognise its files afterwards");
  assert.deepEqual(h.deletes.keys, ["k"]);
});

test("G: the sweep never holds up a request", async () => {
  const h = harness();
  h.importRepo.listSweepable = () => new Promise(() => {});
  const { args, p } = await ready(h);
  await transfer.importContext(h.req, { projectId: h.project.id, exportId: "e-1" });
  await transfer.prepareUploads(h.req, { projectId: h.project.id, token: args.token, files: p.manifest.files });
  assert.ok(true);
});

test("H: an earlier import the caller cannot open is only said to exist", async () => {
  const viewer = { isManager: false, reporterIds: new Set(["me@target.example"]), userId: "me@target.example" };
  const h = harness({ confidential: true, viewer });
  h.issues.set("c1", { id: "c1", projectId: h.project.id, code: "SEC-1", reporterId: "other@x", importedFrom: { exportId: "e-1", importedAt: "2026" } });
  h.issues.set("c2", { id: "c2", projectId: h.project.id, code: "OWN-1", reporterId: "me@target.example", importedFrom: { exportId: "e-1", importedAt: "2026" } });
  const ctx = await transfer.importContext(h.req, { projectId: h.project.id, exportId: "e-1" });
  assert.deepEqual(ctx.duplicates.find((d) => !d.visible), { visible: false });
  assert.equal(ctx.duplicates.find((d) => d.visible).code, "OWN-1");
  assert.ok(!JSON.stringify(ctx.duplicates).includes("SEC-1"));
});

test("D: two tokens for one export cannot both import without confirmation", async () => {
  const h = harness();
  const p = validPayload();
  const a = await ready(h, p);
  const b = await ready(h, p);
  const results = await Promise.allSettled([transfer.commitImport(h.req, a.args), transfer.commitImport(h.req, b.args)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.errorCode, "ITK_DUPLICATE");
  assert.equal(h.issues.size, 2);
});

test("D: a confirmed repeat goes through, and a failed import frees the export", async () => {
  const h = harness({ failOn: "하위 이슈" });
  const p = validPayload();
  const a = await ready(h, p);
  await assert.rejects(transfer.commitImport(h.req, a.args), (e) => e.errorCode === "ITK_IMPORT_FAILED");
  assert.equal(h.importRepo.locks.size, 0);
  const ok = harness();
  const x = await ready(ok, p);
  const y = await ready(ok, p);
  await transfer.commitImport(ok.req, { ...x.args, confirmDuplicate: true });
  await transfer.commitImport(ok.req, { ...y.args, confirmDuplicate: true });
  assert.equal(ok.issues.size, 4);
});

// ── Final check ──

test("export: once the comment budget is used up, the remaining issues carry no comments", async () => {
  const h = exportHarness();
  h.issues.get("r1").comments = Array.from({ length: 500 }, (_, i) => ({ id: `r${i}`, content: "c" }));
  for (let n = 0; n < 6; n++) {
    h.issues.set(`b${n}`, { id: `b${n}`, projectId: h.project.id, parentId: "r1", code: `TGT-5-${n + 10}`, title: "b", attachments: [], comments: Array.from({ length: 500 }, (_, i) => ({ id: `x${i}`, content: "c" })) });
  }
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  assert.equal(out.issues.reduce((n, i) => n + i.comments.length, 0), LIMITS.COMMENTS_TOTAL);
  assert.ok(out.warnings.some((w) => /comments/.test(w.name)));
});

test("export: a pathological issue always exports, and the file is importable", async () => {
  const h = exportHarness();
  const longValue = "값".repeat(LIMITS.NOTE);
  Object.assign(h.issues.get("r1"), {
    description: "본".repeat(LIMITS.DESCRIPTION),
    customFields: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`f${i}`, Array.from({ length: 50 }, () => "가".repeat(LIMITS.SHORT_TEXT))])),
    assigneeIds: Array.from({ length: 2000 }, () => "me@target.example"),
    watcherIds: Array.from({ length: 2000 }, (_, i) => `w${i}@x.example`),
    comments: [
      { id: "dup", userId: "me@target.example", content: "a", mentions: Array.from({ length: 2000 }, () => "me@target.example") },
      { id: "dup", userId: "me@target.example", content: "b", parentCommentId: "dup" },
      { content: "no id" },
    ],
    attachments: [{ fileName: "x.bin", fileSize: Infinity, contentType: `a/${"b".repeat(500)}`, s3Key: "upload/projects/p/issues/r1/a/x.bin" }],
  });
  linkSvc.listLinks = async () => Array.from({ length: 100 }, (_, i) => ({ relation: "relates-to", targetCode: `T-${i}`, externalRef: { url: `https://x/${"u".repeat(2000)}`, note: longValue } }));
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  const { fileUrls, warnings, ...body } = out;
  assert.doesNotThrow(() => parseItkPayload(body));
  assert.ok(Buffer.byteLength(JSON.stringify(out.issues[0])) <= LIMITS.ISSUE_BYTES);
  assert.equal(out.manifest.files[0].size, 0);
  assert.equal(out.manifest.files[0].contentType, "application/octet-stream");
  assert.ok(warnings.some((w) => /links/.test(w.name)));
  assert.ok(warnings.some((w) => /custom fields/.test(w.name)));
  assert.ok(fileUrls);
});

test("export: files of cut comments and omitted sub-issues leave the archive", async () => {
  const h = exportHarness();
  const big = "가".repeat(20000);
  h.issues.get("r1").comments = Array.from({ length: 30 }, (_, i) => ({
    id: `c${i}`, userId: "me@target.example", content: big,
    attachments: [{ fileName: `c${i}.png`, s3Key: `upload/projects/p/issues/r1/comments/c${i}/x/c.png` }],
  }));
  h.issues.get("r1").description = '<img src="https://s3.example/upload/editor-images/0123456789abcdef0123456789abcdef/shot.png">';
  for (let n = 0; n < 40; n++) {
    h.issues.set(`b${n}`, { id: `b${n}`, projectId: h.project.id, parentId: "r1", code: `TGT-5-${n + 10}`, title: "b", description: "다".repeat(80000), comments: [], attachments: [{ fileName: `sub${n}.png`, s3Key: `upload/projects/p/issues/b${n}/x/c.png` }] });
  }
  const out = await transfer.buildIssueExport(h.req, h.project.id, "r1", ALL);
  const referenced = new Set(out.issues.flatMap((i) => [...i.attachments, ...i.comments.flatMap((c) => c.attachments)]).map((a) => a.file));
  for (const f of out.manifest.files) if (f.role === "attachment") assert.ok(referenced.has(f.id), f.name);
  assert.deepEqual(Object.keys(out.fileUrls).sort(), out.manifest.files.map((f) => f.id).sort());
  assert.ok(out.manifest.files.length < 30 + 40);
});

test("D: import, delete the issue, import again without confirmation works", async () => {
  const h = harness();
  const p = validPayload();
  const a = await ready(h, p);
  await transfer.commitImport(h.req, a.args);
  assert.equal(h.importRepo.locks.size, 0, "the issues mark it as imported from here on");
  h.issues.clear();
  const b = await ready(h, p);
  assert.equal((await transfer.commitImport(h.req, b.args)).root.code, "TGT-1");
});

test("D: a request that lost the claim cannot drop the winner's lock", async () => {
  const h = harness();
  const { args } = await ready(h);
  let lockCalls = 0;
  const lock = h.importRepo.lockExport;
  h.importRepo.lockExport = async (...a) => { lockCalls++; return lock(...a); };
  let unlocks = 0;
  const unlockReal = h.importRepo.unlockExport;
  h.importRepo.unlockExport = async (...a) => { unlocks++; return unlockReal(...a); };
  const results = await Promise.allSettled([transfer.commitImport(h.req, args), transfer.commitImport(h.req, args)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(lockCalls, 1, "only the winner of the claim touches the lock");
  assert.equal(unlocks, 1);
});

test("D: an import that loses the lock gives its token back and deletes nothing", async () => {
  const h = harness();
  const p = validPayload();
  const a = await ready(h, p);
  h.importRepo.locks.set(`${h.project.id}|e-1`, { importId: "other", lockedUntil: new Date(Date.now() + 60000).toISOString() });
  await assert.rejects(transfer.commitImport(h.req, a.args), (e) => e.errorCode === "ITK_DUPLICATE");
  assert.equal(h.deletes.prefixes.length, 0);
  assert.equal(h.importRepo.rows.get(require("jsonwebtoken").decode(a.args.token).importId).status, "prepared");
  assert.equal(h.importRepo.locks.get(`${h.project.id}|e-1`).importId, "other");
});

test("D: an import finished just before the lock was taken is still caught", async () => {
  const h = harness();
  const { args } = await ready(h);
  const lock = h.importRepo.lockExport;
  h.importRepo.lockExport = async (...a) => {
    const r = await lock(...a);
    h.issues.set("late", { id: "late", projectId: h.project.id, code: "TGT-9", importedFrom: { exportId: "e-1", importedAt: "x" } });
    return r;
  };
  await assert.rejects(transfer.commitImport(h.req, args), (e) => e.errorCode === "ITK_DUPLICATE");
  assert.equal(h.importRepo.locks.size, 0);
});

// ── After merging IST-90 ──

const fileCtrl = require("../src/controllers/fileController");
const writeGuard = require("../src/services/issueWriteGuard");

function importedFixture() {
  const h = exportHarness();
  const key = "upload/projects/old/imports/imp1/f1/file.pdf";
  h.importRepo.rows.set("imp1", { status: "committed", issueIds: ["r1"] });
  h.importRepo.rows.set("imp2", { status: "committing", issueIds: ["r1"] });
  h.importRepo.rows.set("imp3", { status: "committed", issueIds: ["other"] });
  const r = h.issues.get("r1");
  r.attachments = [
    { id: "own", fileName: "a.pdf", s3Key: key },
    { id: "unfinished", fileName: "b.pdf", s3Key: "upload/projects/old/imports/imp2/f1/file.pdf" },
    { id: "foreign", fileName: "c.pdf", s3Key: "upload/projects/old/imports/imp3/f1/file.pdf" },
    { id: "nope", fileName: "d.pdf", s3Key: "upload/projects/old/imports/missing/f1/file.pdf" },
    { id: "short", fileName: "e.pdf", s3Key: "upload/projects/old/imports/imp1/file.pdf" },
  ];
  r.comments = [{ id: "c1", userId: "u", content: "x", attachments: [{ id: "own", fileName: "a.pdf", s3Key: key }, { id: "foreign", fileName: "c.pdf", s3Key: "upload/projects/old/imports/imp3/f1/file.pdf" }] }];
  return h;
}

async function run(handler, req) {
  const res = mockRes();
  let error = null;
  await handler({ headers: {}, query: {}, ...req }, res, (e) => { error = e; });
  return { res, error };
}

test("downloads: an imported file is served only if its import is committed and lists the issue", async () => {
  const h = importedFixture();
  const params = { projectId: h.project.id, issueId: "r1" };
  for (const [attachmentId, ok] of [["own", true], ["unfinished", false], ["foreign", false], ["nope", false], ["short", false]]) {
    const { res, error } = await run(fileCtrl.getDownloadUrl, { ...h.req, params: { ...params, attachmentId } });
    if (ok) { assert.equal(error, null); assert.ok(res.body.data.url); }
    else assert.equal(error.statusCode, 404, attachmentId);
  }
  const good = await run(fileCtrl.getCommentDownloadUrl, { ...h.req, params: { ...params, commentId: "c1", attachmentId: "own" } });
  assert.equal(good.error, null);
  const bad = await run(fileCtrl.getCommentDownloadUrl, { ...h.req, params: { ...params, commentId: "c1", attachmentId: "foreign" } });
  assert.equal(bad.error.statusCode, 404);
});

test("downloads: the public routes apply the same rule", async () => {
  const h = importedFixture();
  h.project.isPublicReadable = true;
  h.project.prefix = "H1PUB";
  h.issues.get("r1").code = "H1PUB-3";
  svc.getProjects = async () => [h.project];
  const ok = await run(pubCtrl.getAttachmentUrl, { params: { code: "H1PUB-3", attachmentId: "own" } });
  assert.equal(ok.error, null, ok.error && ok.error.stack);
  const no = await run(pubCtrl.getAttachmentUrl, { params: { code: "H1PUB-3", attachmentId: "foreign" } });
  assert.equal(no.error.statusCode, 404);
  const cOk = await run(pubCtrl.getCommentAttachmentUrl, { params: { code: "H1PUB-3", commentId: "c1", attachmentId: "own" } });
  assert.equal(cOk.error, null);
  const cNo = await run(pubCtrl.getCommentAttachmentUrl, { params: { code: "H1PUB-3", commentId: "c1", attachmentId: "foreign" } });
  assert.equal(cNo.error.statusCode, 404);
});

test("deletes: filterIssueFiles keeps only what the issue owns", async () => {
  const h = importedFixture();
  const keys = h.issues.get("r1").attachments.map((a) => a.s3Key);
  const kept = await fileSvc.filterIssueFiles(keys, { projectId: h.project.id, issueId: "r1" });
  assert.deepEqual(kept, [keys[0]]);
});

test("delete route: an import file of this issue is removed, a planted one is not", async () => {
  const h = importedFixture();
  const removed = [];
  fileSvc.deleteFiles = async (k) => { removed.push(...k); };
  svc.updateIssueRaw = async () => {};
  const params = { projectId: h.project.id, issueId: "r1" };
  await run(fileCtrl.deleteAttachment, { ...h.req, params: { ...params, attachmentId: "foreign" } });
  assert.deepEqual(removed, []);
  h.issues.get("r1").attachments = importedFixture().issues.get("r1").attachments;
  await run(fileCtrl.deleteAttachment, { ...h.req, params: { ...params, attachmentId: "own" } });
  assert.deepEqual(removed, ["upload/projects/old/imports/imp1/f1/file.pdf"]);
});

test("IST-90 types: active content is stored as octet-stream, images by extension", async () => {
  const h = harness();
  const p = mutate((x) => { x.manifest.files[0] = { id: "f1", path: "files/f1/evil.html", name: "evil.html", size: 5, contentType: "text/html", role: "attachment" }; });
  const preview = await transfer.previewImport(h.req, { projectId: h.project.id, payload: p });
  const { uploads } = await transfer.prepareUploads(h.req, { projectId: h.project.id, token: preview.token, files: p.manifest.files });
  assert.equal(uploads.find((u) => u.fileId === "f1").contentType, "application/octet-stream");
  assert.equal(uploads.find((u) => u.fileId === "f2").contentType, "image/png");
  const importId = require("jsonwebtoken").decode(preview.token).importId;
  for (const f of p.manifest.files) h.objects.set(transfer.storageKeyFor(f, h.project.id, importId), { size: f.size });
  const res = await transfer.commitImport(h.req, { projectId: h.project.id, token: preview.token, payload: p, mapping: MAPPING });
  assert.equal(h.issues.get(res.root.id).attachments[0].contentType, "application/octet-stream");
  assert.ok(h.uploadCalls.every((c) => c.ct && c.expiresIn));
});

test("IST-90 bytes: a file named as an image that is not one is left out and reported", async () => {
  const h = harness({ notImage: (key) => key.endsWith(".png") && !key.includes("editor-images") });
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, args);
  assert.deepEqual(res.skippedFiles.map((f) => f.name), ["b.png"]);
  assert.equal(h.issues.get(res.root.id).comments[0].attachments.length, 0);
  assert.equal(h.issues.get(res.root.id).attachments.length, 1);
});

test("IST-90 claims: import keeps its inline keys without a claim, and editing does not lose them", async () => {
  const h = harness();
  const { args } = await ready(h);
  const res = await transfer.commitImport(h.req, args);
  const stored = h.issues.get(res.root.id).editorImageKeys;
  assert.equal(stored.length, 1);
  assert.ok(fileSvc.isEditorImageKey(stored[0]), "delete only touches keys of this shape");
  const ctx = { userId: "me@target.example", orgId: ORG };
  assert.deepEqual(await writeGuard.resolveEditorImageKeys(stored, stored, undefined, ctx), stored, "resent without a claim");
  assert.deepEqual(await writeGuard.resolveEditorImageKeys([], stored, undefined, ctx), stored, "a client sending none");
  assert.deepEqual(await writeGuard.resolveEditorImageKeys(undefined, stored, undefined, ctx), stored);
});

test("the guard for new comment attachments does not accept an import path", async () => {
  await assert.rejects(writeGuard.checkCommentAttachments(
    [{ id: "n", fileName: "a.txt", s3Key: "upload/projects/p/imports/imp1/f1/file.txt" }],
    { issueId: "r1", commentId: "c1", uploadedBy: "u", previous: [] },
  ), (e) => e.errorCode === "ATTACHMENT_KEY_INVALID");
});

const { parseOrgHeader, ORG_LIMITS } = require("../src/services/itkFormat");
test("conformance (org): limits are the ones the browser uses", () => {
  assert.deepEqual({ ...ORG_LIMITS }, conformance.orgLimits);
});
for (const c of conformance.orgCases) {
  test(`conformance (org ${c.on}): ${c.name}`, () => {
    const run = () => parseOrgHeader(applyTo(conformance.orgBase.header, c.patch));
    if (!c.code) { run(); return; }
    assert.throws(run, (e) => {
      assert.equal(e.errorCode, c.code, `${e.errorCode}: ${e.detail}`);
      assert.match(e.detail, new RegExp(c.detail));
      return true;
    });
  });
}
