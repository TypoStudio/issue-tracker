// IST-17 — quick-chat files referenced by the issue the agent creates.
//
// The files themselves never reach the server, so what is proven here is the contract the browser
// relies on: the ids are normalized and capped at the per-issue limit, and the preview echoes them
// (with the title, which the browser checks before uploading to the predicted code).

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const intentRunner = require("../src/services/intentRunner");

const req = () => ({
  user: { sub: "user_1", name: "담당자" },
  actor: { userId: "user_1", type: "human" },
  activeOrgId: "org_1",
});

function world() {
  const issues = [];
  const restore = [];
  const patch = (mod, name, fn) => { restore.push([mod, name, mod[name]]); mod[name] = fn; };
  patch(issueSvc, "getProjectByPrefix", async () => ({ id: "p_dev", prefix: "DEV", name: "개발" }));
  patch(issueSvc, "getIssuesByProject", async () => issues);
  patch(issueSvc, "getOrgIssueCodeSet", async () => new Set(issues.map(i => i.code)));
  patch(issueSvc, "createIssue", async (projectId, data) => {
    const issue = { id: `i_${issues.length + 1}`, projectId, ...data };
    issues.push(issue);
    return issue;
  });
  return { issues, restore: () => { for (const [m, n, f] of restore) m[n] = f; } };
}

const run = (params, dryRun) =>
  intentRunner.dispatch("create_issue_with_setup", params, { req: req(), dryRun });

test("the preview echoes the attachment ids and the title", async () => {
  const w = world();
  try {
    const out = await run({
      projectPrefix: "DEV",
      title: "로그인 오류",
      // A path is reduced to its id, and a repeat is dropped.
      attachments: ["/Users/me/relay/attachments/conv/att_Abc-1", "att_Abc-1", "att_X_2"],
    }, true);
    assert.equal(out.title, "로그인 오류");
    assert.deepEqual(out.attachments, ["att_Abc-1", "att_X_2"]);
    assert.ok(out.wouldCreateCode);
  } finally { w.restore(); }
});

test("an issue without attachments previews without the field", async () => {
  const w = world();
  try {
    const out = await run({ projectPrefix: "DEV", title: "첨부 없음" }, true);
    assert.equal("attachments" in out, false);
  } finally { w.restore(); }
});

test("something other than a chat attachment id is refused", async () => {
  const w = world();
  try {
    await assert.rejects(
      () => run({ projectPrefix: "DEV", title: "t", attachments: ["screenshot.png"] }, true),
      (err) => err.statusCode === 400 && /att_ id/.test(err.message),
    );
  } finally { w.restore(); }
});

test("more than the per-issue limit is refused", async () => {
  const w = world();
  try {
    const ids = Array.from({ length: 11 }, (_, i) => `att_${i}`);
    await assert.rejects(
      () => run({ projectPrefix: "DEV", title: "t", attachments: ids }, true),
      (err) => err.statusCode === 400,
    );
  } finally { w.restore(); }
});

test("create_ticket accepts and echoes attachments too", async () => {
  const out = intentRunner.getCatalog().find(c => c.intent === "create_ticket");
  assert.ok(out);
  const createTicket = require("../src/services/intentExecutors/createTicket");
  const v = createTicket.validate({ projectPrefix: "CS", title: "문의", accountName: "가나다", attachments: ["att_1"] });
  assert.deepEqual(v.attachments, ["att_1"]);
});
