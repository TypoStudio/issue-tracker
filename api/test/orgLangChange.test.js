// Stored text follows the org's language as it is now.
//
// Activity lines and the sample ("시작하기" / "Getting started") project are written once, in the
// org language (org.emailLang), which issueManagerService caches for five minutes. Changing the
// language and creating the sample project straight away used to give the old language. What this
// file pins down —
//
//   - the language is cached between reads;
//   - changing it through orgService.updateOrg drops the cached value, so the next read is the new one;
//   - an update that does not touch the language leaves the cache alone;
//   - { fresh: true } reads the org whatever is cached (another instance may have changed it);
//   - the sample project asks for the fresh value when no language is given.

const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const orgService = require("../src/services/orgService");
const guideDocs = require("../src/services/seedGuideDocs");
const seed = require("../src/services/seedFirstUserService");
const { getRepos } = require("../src/repositories");

let seq = 0;
// One org held in memory behind the repo, with a count of how often it was read.
function setup(t, emailLang) {
  const org = { id: `org_lang_${++seq}`, slug: "acme", name: "Acme", ...(emailLang ? { emailLang } : {}) };
  const repo = getRepos().orgRepo;
  const reads = t.mock.method(repo, "getOrg", async (id) => (id === org.id ? { ...org } : null));
  t.mock.method(repo, "updateOrgMeta", async (id, patch) => { if (id === org.id) Object.assign(org, patch); });
  t.mock.method(repo, "updateOrgCollection", async () => {});
  return { org, reads };
}

test("the org language is cached between reads", async (t) => {
  const { org, reads } = setup(t, "ko");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko");
  const after = reads.mock.callCount();
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko");
  assert.strictEqual(reads.mock.callCount(), after, "the second read is served from the cache");
});

test("changing the org language shows on the next read", async (t) => {
  const { org } = setup(t, "ko");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko");
  await orgService.updateOrg(org.id, { emailLang: "en" });
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "en");
  await orgService.updateOrg(org.id, { emailLang: "ko" });
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko");
});

test("an update that leaves the language alone keeps the cached value", async (t) => {
  const { org, reads } = setup(t, "en");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "en");
  await orgService.updateOrg(org.id, { name: "Acme 2" });
  const after = reads.mock.callCount();
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "en");
  assert.strictEqual(reads.mock.callCount(), after);
});

test("{ fresh: true } reads the org whatever is cached", async (t) => {
  const { org } = setup(t, "ko");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko");
  org.emailLang = "en"; // changed behind this process's back, as another instance would
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko", "the cache still answers");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id, { fresh: true }), "en");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "en", "and the fresh value replaces it");
});

test("the sample project follows a language changed a moment ago", async (t) => {
  const { org } = setup(t, "ko");
  assert.strictEqual(await issueSvc.resolveOrgLang(org.id), "ko"); // cached as Korean
  org.emailLang = "en";

  let project = null;
  t.mock.method(issueSvc, "createProject", async (p) => (project = { id: "p1", ...p }));
  t.mock.method(issueSvc, "createRelease", async (_projectId, r) => ({ id: `rel-${r.code}`, ...r }));
  t.mock.method(issueSvc, "getResolutionOptions", async () => [{ key: "done" }]);
  const issues = [];
  t.mock.method(issueSvc, "createIssue", async (_projectId, payload) => { issues.push(payload); return payload; });
  const docs = t.mock.method(guideDocs, "seedGuideDocs", async () => 0);
  t.mock.method(console, "log", () => {});

  await seed.seedSampleProject({ orgId: org.id, userId: "u1", displayName: "U" });
  assert.strictEqual(project.name, "Getting started");
  assert.strictEqual(docs.mock.calls[0].arguments[0].lang, "en");
  assert.doesNotMatch(issues[0].title, /[가-힣]/);
});
