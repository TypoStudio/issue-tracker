// IST-92 — the agent install guide backfill for orgs seeded before the section existed.
//
// Runs the real seed and the real documentService over in-memory repos, so the seeded page, the
// doc codes and the version snapshot are what the app makes. What matters: the section lands once
// (appended to the seeded page, or as one org document when that page is gone), the user's text is
// untouched, and the org flag stops every later run — including after the user deletes the result.

const test = require("node:test");
const assert = require("node:assert");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

// One in-memory store per test. The org flag goes through updateOrgMeta, which both backends
// implement as a merge of arbitrary fields (dynamo SET, postgres data jsonb).
let db;
function freshDb() {
  db = { orgs: new Map(), projects: new Map(), docs: new Map(), versions: [], users: [] };
}
const docKey = (orgId, spaceId) => `${orgId}|${spaceId}`;
const docsOf = (orgId, spaceId) => {
  const k = docKey(orgId, spaceId);
  if (!db.docs.has(k)) db.docs.set(k, []);
  return db.docs.get(k);
};

const repos = {
  orgRepo: {
    async getOrg(id) { const o = db.orgs.get(id); return o ? { ...o } : null; },
    async updateOrgMeta(id, patch) { Object.assign(db.orgs.get(id), patch); return { ...db.orgs.get(id) }; },
    async getProjects(orgId) { return [...db.projects.values()].filter((p) => p.orgIds[0] === orgId); },
    async getProject(id) { return db.projects.get(id) || null; },
  },
  userRepo: {
    async getById(id) { return { UserID: id, name: "설치한 사람" }; },
    async listUsers() { return db.users; },
  },
  documentRepo: {
    async listBySpace(orgId, spaceId) { return docsOf(orgId, spaceId).map((d) => ({ ...d })); },
    async getById(orgId, spaceId, id) { const d = docsOf(orgId, spaceId).find((x) => x.id === id); return d ? { ...d } : null; },
    async create(orgId, spaceId, doc) { docsOf(orgId, spaceId).push({ ...doc }); return { ...doc }; },
    async update(orgId, spaceId, id, patch) {
      const d = docsOf(orgId, spaceId).find((x) => x.id === id);
      Object.assign(d, patch, { updatedAt: new Date().toISOString() });
      return { ...d };
    },
    async putVersion(orgId, spaceId, docId, v) { db.versions.push({ docId, ...v }); return v; },
    async replaceLinks() {},
  },
};
const registry = require("../src/repositories");
registry.getRepos = () => repos;

const { seedGuideDocs, ensureAgentInstallGuide, GUIDE_DOCS, GUIDE_DOCS_EN, AGENT_INSTALL, AGENT_INSTALL_EN, AGENT_INSTALL_SHIPPED, AGENT_INSTALL_VERSION, AGENT_INSTALL_FLAG } = require("../src/services/seedGuideDocs");
const { SAMPLE_PROJECT } = require("../src/services/seedFirstUserService");

const OWNER = "owner@example.com";
const OLD_AGENT_BODY = GUIDE_DOCS.find((d) => d.key === "agent").body.split("\n\n### 에이전트 설치")[0];
const V1 = AGENT_INSTALL_SHIPPED[0];
const orgDocBody = (section) => section.replace(/^### .*\n/, "");
const flagOf = (orgId) => db.orgs.get(orgId)[AGENT_INSTALL_FLAG];
let seq = 0;

// An org as the pre-IST-92 seed left it: the guide pages in the sample project, the agent page
// without the install section, and no flag.
async function oldSeededOrg() {
  const orgId = `org_${++seq}`;
  const project = { id: `p_${seq}`, name: SAMPLE_PROJECT.name, prefix: SAMPLE_PROJECT.prefix, orgIds: [orgId] };
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER });
  db.projects.set(project.id, project);
  await seedGuideDocs({ orgId, project, userId: OWNER, displayName: "설치한 사람" });
  delete db.orgs.get(orgId)[AGENT_INSTALL_FLAG];
  const page = agentPage(orgId, project.id);
  page.bodyHtml = OLD_AGENT_BODY;
  return { orgId, project, page };
}
const agentPage = (orgId, spaceId) => docsOf(orgId, spaceId).find((d) => d.title === "AI 에이전트");
const orgDocs = (orgId) => docsOf(orgId, "org");

test.beforeEach(freshDb);

test("a fresh seed records the flag, so the backfill leaves it alone", async () => {
  const orgId = "org_fresh";
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER });
  const project = { id: "p_fresh", name: SAMPLE_PROJECT.name, prefix: SAMPLE_PROJECT.prefix, orgIds: [orgId] };
  db.projects.set(project.id, project);
  await seedGuideDocs({ orgId, project, userId: OWNER, displayName: "설치한 사람" });
  assert.ok(db.orgs.get(orgId)[AGENT_INSTALL_FLAG]);
  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.reason], ["skip", "already-ran"]);
});

test("appends the section to the seeded page once, keeping the user's text", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  page.bodyHtml = `${OLD_AGENT_BODY}\n\n사용자가 덧붙인 메모\n`;
  const before = page.bodyHtml;

  const dry = await ensureAgentInstallGuide(orgId, { dryRun: true });
  assert.strictEqual(dry.action, "append");
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml, before, "dry run writes nothing");
  assert.ok(!db.orgs.get(orgId)[AGENT_INSTALL_FLAG]);

  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "append");
  assert.strictEqual(r.code, "GUIDE-7");
  const after = agentPage(orgId, project.id);
  assert.strictEqual(after.bodyHtml, `${before.trimEnd()}\n\n${AGENT_INSTALL}`);
  assert.strictEqual(after.updatedBy, OWNER, "edited as the seed author");
  assert.strictEqual(db.versions.length, 1, "the old body is kept as a version");
  assert.strictEqual(db.versions[0].bodyHtml, before);
  assert.strictEqual(orgDocs(orgId).length, 0);
  assert.ok(db.orgs.get(orgId)[AGENT_INSTALL_FLAG]);

  const again = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([again.action, again.reason], ["skip", "already-ran"]);
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml.split("### 에이전트 설치").length, 2);
});

test("a page with a section of the user's own is not touched", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  page.bodyHtml = `${OLD_AGENT_BODY}\n\n## 에이전트 설치\n직접 쓴 안내`;
  const before = { ...page };
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "edited");
  assert.deepStrictEqual(agentPage(orgId, project.id), before);
  assert.strictEqual(db.versions.length, 0);
  assert.strictEqual(orgDocs(orgId).length, 0);
  assert.ok(db.orgs.get(orgId)[AGENT_INSTALL_FLAG]);
});

test("a renamed sample project is still found by its prefix", async () => {
  const { orgId, project } = await oldSeededOrg();
  project.name = "온보딩";
  assert.strictEqual((await ensureAgentInstallGuide(orgId)).action, "append");
});

test("no guide page: one org document with a code, found by the 에이전트 설치 search", async () => {
  const orgId = "org_noguide";
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER });
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "create");
  assert.strictEqual(r.code, "ORG-1");
  const [doc] = orgDocs(orgId);
  assert.strictEqual(orgDocs(orgId).length, 1);
  assert.strictEqual(doc.title, "에이전트 설치");
  assert.strictEqual(doc.bodyFormat, "markdown");
  assert.strictEqual(doc.visibility, "org");
  assert.strictEqual(doc.createdBy, OWNER);
  assert.strictEqual(doc.createdByName, "설치한 사람");
  assert.ok(doc.bodyHtml.includes("https://code.claude.com/docs/en/setup"));
  assert.ok(!doc.bodyHtml.startsWith("###"), "the title already says it");

  const docSvc = require("../src/services/documentService");
  const hits = await docSvc.searchDocs(orgId, { userId: "someone", isManager: false, teamId: "" }, "에이전트 설치", 10);
  assert.deepStrictEqual(hits.map((h) => h.code), ["ORG-1"]);
  // What the agent settings page searches for (LocalAgentSettings.vue).
  const byLink = await docSvc.searchDocs(orgId, { userId: "someone", isManager: false, teamId: "" }, SETTINGS_PAGE_QUERY, 10);
  assert.deepStrictEqual(byLink.map((h) => h.code), ["ORG-1"]);
});

// ── English orgs: the guide pages, and so the install section, are seeded in English ──────────

// The query of the agent settings page's link. One query has to find the section in either language.
const SETTINGS_PAGE_QUERY = "OpenAI Codex CLI";
const EN_AGENT_TITLE = GUIDE_DOCS_EN.find((d) => d.key === "agent").title;

async function englishSeededOrg() {
  const orgId = `org_en_${++seq}`;
  const project = { id: `p_en_${seq}`, name: "Getting started", prefix: SAMPLE_PROJECT.prefix, orgIds: [orgId] };
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER, emailLang: "en" });
  db.projects.set(project.id, project);
  await seedGuideDocs({ orgId, project, userId: OWNER, displayName: "Owner", lang: "en" });
  return { orgId, project, page: docsOf(orgId, project.id).find((d) => d.title === EN_AGENT_TITLE) };
}

test("an English seed makes the English pages, and the settings page's search finds the section", async () => {
  const { orgId, project, page } = await englishSeededOrg();
  const docs = docsOf(orgId, project.id);
  assert.deepStrictEqual(docs.map((d) => d.title), GUIDE_DOCS_EN.map((d) => d.title));
  assert.ok(docs.every((d) => !/[\uAC00-\uD7A3]/.test(`${d.title}${d.summary}${d.bodyHtml}${d.tags.join("")}`)));
  // The tree is the same as the Korean one: every page but the first hangs under the home page.
  assert.ok(docs.slice(1).every((d) => d.parentId === docs[0].id));
  assert.ok(page.bodyHtml.endsWith(AGENT_INSTALL_EN));

  const docSvc = require("../src/services/documentService");
  const hits = await docSvc.searchDocs(orgId, { userId: "someone", isManager: false, teamId: "" }, SETTINGS_PAGE_QUERY, 10);
  assert.deepStrictEqual(hits.map((h) => h.title), [EN_AGENT_TITLE]);

  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.reason], ["skip", "already-ran"]);
});

test("an English page that already has the section is recognised, not given a second one", async () => {
  const { orgId, page } = await englishSeededOrg();
  delete db.orgs.get(orgId)[AGENT_INSTALL_FLAG];
  const before = page.bodyHtml;
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "present");
  assert.strictEqual(page.bodyHtml, before);
  assert.strictEqual(orgDocs(orgId).length, 0);
  assert.strictEqual(flagOf(orgId).version, AGENT_INSTALL_VERSION);
});

test("an English page without the section gets it in English", async () => {
  const { orgId, page } = await englishSeededOrg();
  delete db.orgs.get(orgId)[AGENT_INSTALL_FLAG];
  page.bodyHtml = `${page.bodyHtml.split("\n\n### Installing an agent")[0]}\n\nA note the user added\n`;
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "append");
  assert.ok(page.bodyHtml.includes("A note the user added"));
  assert.ok(page.bodyHtml.endsWith(AGENT_INSTALL_EN));
  assert.ok(!page.bodyHtml.includes(AGENT_INSTALL));
});

test("an English page whose section the user rewrote is left alone", async () => {
  const { orgId, page } = await englishSeededOrg();
  delete db.orgs.get(orgId)[AGENT_INSTALL_FLAG];
  page.bodyHtml = `${page.bodyHtml.split("\n\n### Installing an agent")[0]}\n\n## Installing an agent\nOur own notes`;
  const before = page.bodyHtml;
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "edited");
  assert.strictEqual(page.bodyHtml, before);
  assert.strictEqual(orgDocs(orgId).length, 0);
});

test("an English org with no guide page gets the org document in English", async () => {
  const orgId = "org_en_noguide";
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER, emailLang: "en" });
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "create");
  const [doc] = orgDocs(orgId);
  assert.strictEqual(doc.title, "Installing an agent");
  assert.ok(!doc.bodyHtml.startsWith("###"), "the title already says it");
  assert.ok(!/[\uAC00-\uD7A3]/.test(`${doc.summary}${doc.bodyHtml}${doc.tags.join("")}`));
  const docSvc = require("../src/services/documentService");
  const hits = await docSvc.searchDocs(orgId, { userId: "someone", isManager: false, teamId: "" }, SETTINGS_PAGE_QUERY, 10);
  assert.deepStrictEqual(hits.map((h) => h.code), [doc.code]);

  // A second run finds that document by its English title and does not make another.
  delete db.orgs.get(orgId)[AGENT_INSTALL_FLAG];
  const again = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(again.action, "present");
  assert.strictEqual(orgDocs(orgId).length, 1);
});

test("a deleted sample project falls back to the org document", async () => {
  const { orgId, project } = await oldSeededOrg();
  db.projects.delete(project.id);
  assert.strictEqual((await ensureAgentInstallGuide(orgId)).action, "create");
  assert.strictEqual(orgDocs(orgId).length, 1);
});

test("a seeded page saved as HTML by the editor gets the org document instead", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  Object.assign(page, { bodyHtml: "<p>편집한 본문</p>", bodyFormat: "html" });
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "create");
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml, "<p>편집한 본문</p>");
  assert.strictEqual(orgDocs(orgId).length, 1);
});

test("a deleted result is not brought back", async () => {
  const orgId = "org_deleted";
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER });
  await ensureAgentInstallGuide(orgId);
  db.docs.set(docKey(orgId, "org"), []);
  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.reason], ["skip", "already-ran"]);
  assert.strictEqual(orgDocs(orgId).length, 0);
});

test("an org without an owner record is written by one of its managers", async () => {
  const orgId = "org_ownerless";
  db.orgs.set(orgId, { id: orgId, ownerUserId: null });
  db.users = [{ UserID: "admin@example.com", name: "관리자", approved: true, memberships: [{ orgId, orgRole: "admin" }] }];
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "create");
  assert.strictEqual(orgDocs(orgId)[0].createdBy, "admin@example.com");
});

test("an org with nobody to write it is skipped and left for a later run", async () => {
  const orgId = "org_empty";
  db.orgs.set(orgId, { id: orgId, ownerUserId: null });
  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.reason], ["skip", "no-author"]);
  assert.ok(!db.orgs.get(orgId)[AGENT_INSTALL_FLAG]);
});

// ── content versions ───────────────────────────────────────────────────────────────────────────

test("the current text is the last shipped version, and v1 is kept as it shipped", () => {
  assert.strictEqual(AGENT_INSTALL_SHIPPED[AGENT_INSTALL_VERSION - 1], AGENT_INSTALL);
  assert.ok(V1.endsWith("KoboldCpp, MLX-LM, text-generation-webui"));
  assert.notStrictEqual(V1, AGENT_INSTALL);
});

test("an untouched v1 section on the seeded page (Standalone 0.1.1) is replaced in place", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  page.bodyHtml = `${OLD_AGENT_BODY}\n\n${V1}\n\n사용자가 덧붙인 메모`;
  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.from], ["refresh", 1]);
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml, `${OLD_AGENT_BODY}\n\n${AGENT_INSTALL}\n\n사용자가 덧붙인 메모`);
  assert.strictEqual(db.versions.length, 1, "the v1 body is kept as a version");
  assert.deepStrictEqual([flagOf(orgId).version, flagOf(orgId).result], [AGENT_INSTALL_VERSION, "refresh"]);
  assert.strictEqual(orgDocs(orgId).length, 0);
  assert.strictEqual((await ensureAgentInstallGuide(orgId)).reason, "already-ran");
});

test("an untouched v1 org document is refreshed, keeping its code", async () => {
  const orgId = "org_v1doc";
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER, [AGENT_INSTALL_FLAG]: { version: 1, result: "create" } });
  orgDocs(orgId).push({ id: "d1", code: "ORG-1", spaceId: "org", title: "에이전트 설치", bodyHtml: orgDocBody(V1), bodyFormat: "markdown", visibility: "org", createdBy: OWNER, createdByName: "설치한 사람" });
  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.code], ["refresh", "ORG-1"]);
  assert.strictEqual(orgDocs(orgId)[0].bodyHtml, orgDocBody(AGENT_INSTALL));
  assert.strictEqual(orgDocs(orgId).length, 1);
});

test("a v1 section the user changed is left alone, and that is recorded", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  page.bodyHtml = `${OLD_AGENT_BODY}\n\n${V1.replace("새로고침 버튼을", "새로고침을")}`;
  const before = page.bodyHtml;
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "edited");
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml, before);
  assert.strictEqual(db.versions.length, 0);
  assert.deepStrictEqual([flagOf(orgId).version, flagOf(orgId).result], [AGENT_INSTALL_VERSION, "edited"]);
  assert.strictEqual(orgDocs(orgId).length, 0);
});

test("an org document the user changed is left alone and not duplicated", async () => {
  const orgId = "org_editeddoc";
  db.orgs.set(orgId, { id: orgId, ownerUserId: OWNER, [AGENT_INSTALL_FLAG]: { version: 1 } });
  orgDocs(orgId).push({ id: "d1", code: "ORG-1", spaceId: "org", title: "에이전트 설치", bodyHtml: "<p>우리 팀은 Claude Code 만 씁니다</p>", bodyFormat: "html", createdBy: OWNER });
  assert.strictEqual((await ensureAgentInstallGuide(orgId)).action, "edited");
  assert.strictEqual(orgDocs(orgId).length, 1);
  assert.strictEqual(orgDocs(orgId)[0].bodyHtml, "<p>우리 팀은 Claude Code 만 씁니다</p>");
});

test("a v1 result the user deleted is not brought back by v2", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  db.orgs.get(orgId)[AGENT_INSTALL_FLAG] = { version: 1, result: "append" };
  const before = page.bodyHtml; // the section was removed again by the user
  const r = await ensureAgentInstallGuide(orgId);
  assert.strictEqual(r.action, "removed");
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml, before);
  assert.strictEqual(orgDocs(orgId).length, 0);
  assert.strictEqual(flagOf(orgId).version, AGENT_INSTALL_VERSION);
});

test("a newer recorded version is not downgraded", async () => {
  const { orgId, project, page } = await oldSeededOrg();
  page.bodyHtml = `${OLD_AGENT_BODY}\n\n${V1}`;
  const newer = { version: AGENT_INSTALL_VERSION + 1, at: "2027-01-01T00:00:00.000Z", result: "refresh" };
  db.orgs.get(orgId)[AGENT_INSTALL_FLAG] = newer;
  const r = await ensureAgentInstallGuide(orgId);
  assert.deepStrictEqual([r.action, r.reason], ["skip", "already-ran"]);
  assert.strictEqual(agentPage(orgId, project.id).bodyHtml, `${OLD_AGENT_BODY}\n\n${V1}`);
  assert.deepStrictEqual(flagOf(orgId), newer);
});
