// The sample ("시작하기" / "Getting started") project is stored text, so it is written in the org
// language. What this file pins down —
//   - lang "en" gives an English project name, release titles and guide issues;
//   - the English issues are the same issues: only title, description and tags differ;
//   - without lang the org's language is looked up;
//   - the sample is recognised by its prefix or by either name.
const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const guideDocs = require("../src/services/seedGuideDocs");
const seed = require("../src/services/seedFirstUserService");

const HANGUL = /[ㄱ-ㆎ가-힣]/;

// Runs the seed against stubs and returns what it asked the service to create.
async function run(t, args, orgLang = "ko") {
  const out = { project: null, releases: [], issues: [] };
  t.mock.method(issueSvc, "createProject", async (p) => (out.project = { id: "p1", ...p }));
  t.mock.method(issueSvc, "createRelease", async (projectId, r) => { out.releases.push(r); return { id: `rel-${r.code}`, ...r }; });
  t.mock.method(issueSvc, "getResolutionOptions", async () => [{ key: "done" }]);
  t.mock.method(issueSvc, "createIssue", async (projectId, payload) => { out.issues.push(payload); return payload; });
  out.orgLang = t.mock.method(issueSvc, "resolveOrgLang", async () => orgLang);
  out.docs = t.mock.method(guideDocs, "seedGuideDocs", async () => 0);
  t.mock.method(console, "log", () => {});
  await seed.seedSampleProject({ orgId: "org1", userId: "u1", displayName: "U", ...args });
  return out;
}

test("an English org gets the sample project, releases and issues in English", async (t) => {
  const en = await run(t, { lang: "en" });
  assert.strictEqual(en.project.name, "Getting started");
  assert.strictEqual(en.project.prefix, "GUIDE");
  assert.deepStrictEqual(en.releases.map((r) => r.title), ["First release", "Next milestone"]);
  assert.strictEqual(en.issues.length, 23);
  for (const i of en.issues) {
    assert.ok(i.title && i.description && i.tags.length, i.code);
    assert.doesNotMatch(`${i.title}\n${i.description}\n${i.tags.join(" ")}`, HANGUL, i.code);
  }
  assert.strictEqual(en.orgLang.mock.callCount(), 0);
  // The manual pages are seeded in the same language.
  assert.strictEqual(en.docs.mock.calls[0].arguments[0].lang, "en");
  // The issues name the manual pages by their English titles.
  const { GUIDE_DOCS_EN } = guideDocs;
  for (const key of ["home", "palette", "org"]) {
    const title = GUIDE_DOCS_EN.find((d) => d.key === key).title;
    assert.ok(en.issues.some((i) => i.description.includes(title)), title);
  }
});

test("the English issues differ from the Korean ones only in their text", async (t) => {
  const ko = await run(t, { lang: "ko" });
  t.mock.restoreAll();
  const en = await run(t, { lang: "en" });
  assert.strictEqual(ko.project.name, "시작하기");
  assert.strictEqual(ko.docs.mock.calls[0].arguments[0].lang, "ko");
  assert.deepStrictEqual(ko.releases.map((r) => r.title), ["첫 배포", "다음 마일스톤"]);
  const shape = ({ title, description, tags, ...rest }) => ({ ...rest, tagCount: tags.length });
  assert.deepStrictEqual(en.issues.map(shape), ko.issues.map(shape));
  assert.ok(ko.issues.every((i, n) => i.title !== en.issues[n].title));
});

test("without a language the org's language decides", async (t) => {
  const en = await run(t, {}, "en");
  assert.strictEqual(en.project.name, "Getting started");
  assert.deepStrictEqual(en.orgLang.mock.calls.map((c) => c.arguments[0]), ["org1"]);
  t.mock.restoreAll();
  const ko = await run(t, { lang: "fr" }, "ko");
  assert.strictEqual(ko.project.name, "시작하기");
  assert.strictEqual(ko.issues[0].title, "👋 이슈트래커에 오신 걸 환영합니다");
});

test("the sample is recognised by prefix or by either name", () => {
  assert.ok(seed.isSampleProject({ prefix: "GUIDE", name: "renamed" }));
  assert.ok(seed.isSampleProject({ prefix: "X", name: "시작하기" }));
  assert.ok(seed.isSampleProject({ prefix: "X", name: "Getting started" }));
  assert.ok(!seed.isSampleProject({ prefix: "X", name: "Other" }));
  assert.ok(!seed.isSampleProject(null));
});
