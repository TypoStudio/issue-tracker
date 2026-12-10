// IST-90 — the paths that delete a stored object after a record is edited. A record written before
// bodies were filtered can name somebody else's object, so each sink only deletes keys inside the
// record's own folder. Real services over fake repositories; `deleteFiles` is the spy.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const ROOT = path.join(__dirname, "..", "src");
const ISSUE = "11111111-1111-4111-8111-111111111111";
const ORG = "org1";
const DOC = "doc1";
const FOREIGN = "upload/projects/project-b/issues/22222222-2222-4222-8222-222222222222/x/secret.pdf";

const world = { issue: null, comments: [], doc: null };
const fakeRepos = {
  orgRepo: {
    getProject: async () => ({ id: "p1", orgIds: [ORG] }),
    getProjects: async () => [{ id: "p1", orgIds: [ORG] }],
    getOrg: async () => ({ id: ORG, emailLang: "ko" }),
  },
  issueRepo: {
    getById: async () => world.issue,
    update: async (o, p, id, patch) => { Object.assign(world.issue, patch); return world.issue; },
  },
  documentRepo: {
    getById: async () => world.doc,
    listComments: async () => world.comments,
    deleteComment: async () => {},
    update: async () => {},
    updateComment: async (o, s, d, c, patch) => patch,
  },
  activityRepo: { record: async () => null },
  itkImportRepo: {
    get: async (_o, id) => ({ imp1: { status: "committed", issueIds: [ISSUE] }, imp2: { status: "committed", issueIds: ["someone-else"] }, imp3: { status: "committing", issueIds: [ISSUE] } })[id] || null,
  },
};
const reposPath = require.resolve(path.join(ROOT, "repositories", "index.js"));
require.cache[reposPath] = { id: reposPath, filename: reposPath, loaded: true, exports: { getRepos: () => fakeRepos } };

const fileSvc = require(path.join(ROOT, "services/fileService.js"));
const deletes = [];
fileSvc.deleteFiles = async (keys) => { deletes.push(...keys); };
const issueSvc = require(path.join(ROOT, "services/issueManagerService.js"));
const docSvc = require(path.join(ROOT, "services/documentService.js"));

const viewer = { userId: "u1", userName: "T", isManager: true };
const issueOwn = `upload/projects/p1/issues/${ISSUE}/comments/c1/u/a.txt`;
const docComment = `upload/docs/${ORG}/sp/${DOC}/comments/c1/u/a.txt`;
const docAttachment = `upload/docs/${ORG}/sp/${DOC}/u/a.txt`;

function reset() {
  deletes.length = 0;
  world.issue = { id: ISSUE, code: "AAA-1", comments: [{ id: "c1", userId: "u1", attachments: [{ id: "1", s3Key: issueOwn }, { id: "2", s3Key: FOREIGN }] }] };
  world.comments = [{ id: "c1", authorId: "u1", attachments: [{ id: "1", s3Key: docComment }, { id: "2", s3Key: FOREIGN }] }];
  world.doc = { id: DOC, code: "D-1", visibility: "org", attachments: [{ id: "own", s3Key: docAttachment }, { id: "bad", s3Key: FOREIGN }] };
}

test("deleting an issue comment deletes only its own files", async () => {
  reset();
  await issueSvc.deleteComment("p1", ISSUE, "c1", "u1");
  assert.deepStrictEqual(deletes, [issueOwn]);
});

const importedOwn = "upload/projects/old/imports/imp1/f1/file.txt";
const importedForeign = "upload/projects/old/imports/imp2/f1/file.txt";
const importedUnfinished = "upload/projects/old/imports/imp3/f1/file.txt";
const importedAttachments = () => [{ id: "1", s3Key: importedOwn }, { id: "2", s3Key: importedForeign }, { id: "3", s3Key: importedUnfinished }];

test("deleting a comment removes an imported file only when its import lists this issue", async () => {
  reset();
  world.issue.comments[0].attachments = importedAttachments();
  await issueSvc.deleteComment("p1", ISSUE, "c1", "u1");
  assert.deepStrictEqual(deletes, [importedOwn]);
});

test("taking imported files off a comment follows the same rule, and kept ones stay", async () => {
  reset();
  world.issue.comments[0].attachments = importedAttachments();
  await issueSvc.updateComment("p1", ISSUE, "c1", "u1", { attachments: [{ id: "3", s3Key: importedUnfinished }] });
  assert.deepStrictEqual(deletes, [importedOwn]);
  assert.deepStrictEqual(world.issue.comments[0].attachments.map((a) => a.id), ["3"]);
});

test("deleting an imported issue removes its own imported files and inline images only", async () => {
  reset();
  const inline = "upload/editor-images/abc/file.png";
  world.issue.attachments = importedAttachments();
  world.issue.editorImageKeys = [inline, "upload/projects/other/secret.pdf"];
  Object.assign(fakeRepos.issueRepo, { deleteAssigneeRefs: async () => {}, deleteInvolvedRefs: async () => {}, delete: async () => {} });
  await issueSvc.deleteIssue("p1", ISSUE, { type: "human" }, { silent: true });
  assert.deepStrictEqual(deletes, [importedOwn, inline]);
});

test("deleting a doc comment deletes only its own files", async () => {
  reset();
  await docSvc.deleteComment(ORG, "sp", DOC, "c1", viewer);
  assert.deepStrictEqual(deletes, [docComment]);
});

test("removing attachments from a doc comment deletes only its own files", async () => {
  reset();
  await docSvc.updateComment(ORG, "sp", DOC, "c1", viewer, { body: "x", attachments: [] });
  assert.deepStrictEqual(deletes, [docComment]);
});

test("removing a doc attachment never deletes an object outside the doc", async () => {
  reset();
  await docSvc.removeDocAttachment(ORG, "sp", DOC, viewer, "bad");
  assert.deepStrictEqual(deletes, []);
  await docSvc.removeDocAttachment(ORG, "sp", DOC, viewer, "own");
  assert.deepStrictEqual(deletes, [docAttachment]);
});

test("legacy upload/wiki/ doc keys still count as the doc's own", async () => {
  reset();
  const legacy = `upload/wiki/${ORG}/sp/${DOC}/u/old.txt`;
  world.doc.attachments = [{ id: "legacy", s3Key: legacy }];
  await docSvc.removeDocAttachment(ORG, "sp", DOC, viewer, "legacy");
  assert.deepStrictEqual(deletes, [legacy]);
});
