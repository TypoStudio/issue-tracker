// IST-60 — org plugins (docs/design-org-plugins.md).
//
// Service-level rules pinned here:
//   - manifest validation and the static lint (§2, §9-4)
//   - install by a person is active; install over an API token is pending until approved (§9-3)
//   - audience gates everything at runtime with a 404 (§3-1); operators are target-project teams (D5)
//   - a bundle that asks for more permissions goes back to pending (§2)
//   - per-issue data keeps other plugins' entries; a plugin stores nothing outside issues (§5)

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const ORG = "org_p";
const PROJ_DESIGN = "p_design";
const PROJ_OTHER = "p_other";

// ── fakes ───────────────────────────────────────────────────────────────────────────────────────
const s3 = new Map();
const s3Client = {
  async send(cmd) {
    const name = cmd.constructor.name;
    if (name === "PutObjectCommand") { s3.set(cmd.input.Key, cmd.input.Body); return {}; }
    if (name === "GetObjectCommand") {
      const body = s3.get(cmd.input.Key);
      if (body === undefined) throw new Error("NoSuchKey");
      return { Body: { transformToString: async () => body } };
    }
    throw new Error(`unexpected s3 ${name}`);
  },
};
stubModule("src/config/s3.js", s3Client);
stubModule("src/services/fileService.js", {
  BUCKET: "b",
  async deleteByPrefix(prefix) { for (const k of [...s3.keys()]) if (k.startsWith(prefix)) s3.delete(k); },
});

const issues = new Map(); // id → issue
const issueSvc = {
  async getActiveOrgProjectIds() { return [PROJ_DESIGN, PROJ_OTHER]; },
  async getProject(id) {
    return { [PROJ_DESIGN]: { id: PROJ_DESIGN, name: "Design", prefix: "DSN", teamId: "team_design" },
      [PROJ_OTHER]: { id: PROJ_OTHER, name: "Other", prefix: "OTH", teamId: "team_other" } }[id] || null;
  },
  async resolveOrgLang() { return "ko"; },
  async getIssue(projectId, issueId) {
    const i = issues.get(issueId);
    return i && i.projectId === projectId ? JSON.parse(JSON.stringify(i)) : null;
  },
  async updateIssueRaw(projectId, issueId, updates) { Object.assign(issues.get(issueId), updates); },
  async getTeamsByOrgId() { return [{ id: "team_design" }, { id: "team_other" }, { id: "team_sales" }]; },
  async getIssuesByProject(pid) { return [...issues.values()].filter((i) => i.projectId === pid); },
  async getIssuesByAssignee(uid) { return [...issues.values()].filter((i) => i.assigneeId === uid); },
};
stubModule("src/services/issueManagerService.js", issueSvc);
stubModule("src/services/authService.js", {
  async getAllUsers() { return Object.values(USERS).map((u) => ({ userId: u.UserID, teamId: u.teamId || "", withdrawn: false })); },
});

const mem = (orgRole, userRole = "member") => [{ orgId: ORG, orgRole, userRole, projectIds: [] }];
const USERS = {
  admin: { UserID: "admin", name: "Admin", approved: true, memberships: mem("admin", "master") },
  designer: { UserID: "designer", name: "Designer", approved: true, teamId: "team_design", memberships: mem("member") },
  lead: { UserID: "lead", name: "Lead", approved: true, teamId: "team_design", memberships: mem("member", "leader") },
  requester: { UserID: "requester", name: "Requester", approved: true, teamId: "team_sales", memberships: mem("member") },
  outsider: { UserID: "outsider", name: "Outsider", approved: true, teamId: "team_other", memberships: mem("member") },
};

const plugins = new Map();
const drafts = new Map();
const repos = {
  pluginRepo: {
    async listPlugins() { return [...plugins.values()].map((p) => structuredClone(p)); },
    async getPlugin(o, id) { return plugins.has(id) ? structuredClone(plugins.get(id)) : null; },
    async putPlugin(o, p) { plugins.set(p.id, structuredClone(p)); return structuredClone(p); },
    async deletePlugin(o, id) { plugins.delete(id); },
    async listDrafts() { return [...drafts.values()].map((d) => structuredClone(d)); },
    async getDraft(o, id) { return drafts.has(id) ? structuredClone(drafts.get(id)) : null; },
    async putDraft(o, d) { drafts.set(d.id, structuredClone(d)); return structuredClone(d); },
    async deleteDraft(o, id) { drafts.delete(id); },
  },
  userRepo: {
    async listUsers() { return Object.values(USERS); },
    async getById(id) { return USERS[id] || null; },
  },
};
require("../src/repositories").getRepos = () => repos;

const pluginSvc = require("../src/services/pluginService");

// ── fixtures ──
const PAGES = { "form.html": "<html><body><h1>Request</h1></body></html>", "calendar.html": "<html><body>cal</body></html>" };
const manifest = (over = {}) => ({
  id: "design-request", name: "디자인 작업 요청", version: "1.0.0",
  pages: [
    { key: "form", title: "작업 요청", file: "form.html", menu: true },
    { key: "calendar", title: "작업 캘린더", file: "calendar.html", menu: true },
  ],
  permissions: ["issues:read", "issues:create", "pluginData"],
  updateFields: ["title", "description", "startDate", "endDate"],
  ...over,
});
const SETTINGS = {
  audience: { all: false, teamIds: ["team_sales"], userIds: [] },
  projectIds: [PROJ_DESIGN],
};
const adminActor = { userId: "admin" };

function reset() {
  s3.clear(); plugins.clear(); issues.clear(); drafts.clear();
  issues.set("i1", { id: "i1", projectId: PROJ_DESIGN, code: "DSN-1", title: "Banner", startDate: "2026-11-03", endDate: "2026-11-05", assigneeIds: ["designer"], pluginData: { other: { keep: 1 } } });
  issues.set("i2", { id: "i2", projectId: PROJ_DESIGN, code: "DSN-2", title: "Poster", startDate: "2026-11-04", endDate: "2026-11-06", assigneeIds: ["designer"] });
  issues.set("o1", { id: "o1", projectId: PROJ_OTHER, code: "OTH-1", title: "Elsewhere" });
}

async function installDefault() {
  return pluginSvc.install(ORG, { manifest: manifest(), pages: PAGES, settings: SETTINGS }, adminActor);
}

async function rejects(promise, code) {
  await assert.rejects(promise, (err) => { assert.strictEqual(err.errorCode, code, `${err.errorCode} !== ${code}: ${err.message}`); return true; });
}

// ── manifest ──
test("validateManifest rejects bad ids, unknown permissions, assignee update fields and missing pages", () => {
  assert.throws(() => pluginSvc.validateManifest(manifest({ id: "Bad Id" }), PAGES), /invalid_manifest/);
  assert.throws(() => pluginSvc.validateManifest(manifest({ permissions: ["issues:delete"] }), PAGES), /invalid_manifest/);
  assert.throws(() => pluginSvc.validateManifest(manifest({ updateFields: ["assigneeIds"] }), PAGES), /invalid_manifest/);
  assert.throws(() => pluginSvc.validateManifest(manifest(), { "form.html": "<p>x</p>" }), /page_missing/);
  const big = "x".repeat(pluginSvc.MAX_PAGE_BYTES + 1);
  assert.throws(() => pluginSvc.validateManifest(manifest(), { ...PAGES, "form.html": big }), /page_too_large/);
});

test("calendar: target projects plus target-team members' issues anywhere, confidential included", async () => {
  reset();
  await installDefault();
  issues.clear();
  // A designer's work in another project (confidential there), a non-member's, and one out of range.
  issues.set("d1", { id: "d1", projectId: PROJ_DESIGN, endDate: "2026-11-10", pluginData: { "design-request": { mode: "insert" }, other: { x: 1 } } });
  issues.set("o1", { id: "o1", projectId: PROJ_OTHER, assigneeId: "designer", startDate: "2026-11-03", endDate: "2026-11-05", confidential: true });
  issues.set("o2", { id: "o2", projectId: PROJ_OTHER, assigneeId: "outsider", endDate: "2026-11-05" });
  issues.set("o3", { id: "o3", projectId: PROJ_OTHER, assigneeId: "designer", endDate: "2026-12-20" });
  const range = { from: "2026-11-01", to: "2026-11-30" };

  // Without target teams: the target project only.
  let got = await pluginSvc.calendarIssues(ORG, "design-request", USERS.requester, range);
  assert.deepStrictEqual(got.map((i) => i.id), ["d1"]);
  assert.deepStrictEqual(got[0].pluginData, { "design-request": { mode: "insert" } }, "only this plugin's own data");

  await pluginSvc.updateSettings(ORG, "design-request", { settings: { teamIds: ["team_design"] } });
  got = await pluginSvc.calendarIssues(ORG, "design-request", USERS.requester, range);
  assert.deepStrictEqual(got.map((i) => i.id).sort(), ["d1", "o1"]);

  await rejects(pluginSvc.updateSettings(ORG, "design-request", { settings: { teamIds: ["team_x"] } }), "PLUGIN_TEAM_NOT_IN_ORG");
  await rejects(pluginSvc.calendarIssues(ORG, "design-request", USERS.requester, { from: "2026-11-30", to: "2026-11-01" }), "PLUGIN_INVALID_RANGE");
  await rejects(pluginSvc.calendarIssues(ORG, "design-request", USERS.outsider, range), "PLUGIN_NOT_FOUND");
});

test("issueBadges: equality rules on the plugin's own data, listed for any member of running plugins", async () => {
  const rule = { field: "mode", equals: "insert", label: "끼워넣기" };
  assert.deepStrictEqual(pluginSvc.validateManifest(manifest({ issueBadges: [rule] }), PAGES).issueBadges, [rule]);
  assert.strictEqual(pluginSvc.validateManifest(manifest(), PAGES).issueBadges, undefined);
  for (const b of [{ ...rule, field: "a.b" }, { ...rule, equals: { x: 1 } }, { ...rule, label: "" }, { ...rule, label: "x".repeat(21) }]) {
    assert.throws(() => pluginSvc.validateManifest(manifest({ issueBadges: [b] }), PAGES), /invalid_manifest/);
  }
  assert.throws(() => pluginSvc.validateManifest(manifest({ issueBadges: Array(6).fill(rule) }), PAGES), /invalid_manifest/);

  reset();
  await pluginSvc.install(ORG, { manifest: manifest({ issueBadges: [rule] }), pages: PAGES, settings: SETTINGS }, adminActor);
  assert.deepStrictEqual(await pluginSvc.listBadgeRules(ORG), [{ pluginId: "design-request", rules: [rule] }]);
});

test("lint warns about code the CSP will break", () => {
  const m = pluginSvc.validateManifest(manifest(), PAGES);
  const w = pluginSvc.lintPages(m, { ...PAGES, "form.html": '<script src="https://cdn.x/y.js"></script><script>localStorage.x=1;fetch("/a")</script>' });
  assert.deepStrictEqual(w.sort(), ["form.html: browser_storage", "form.html: external_url", "form.html: network_call"]);
});

// ── install / approval ──
test("a person's install is active; an API-token install is pending and invisible until approved", async () => {
  reset();
  const active = await installDefault();
  assert.strictEqual(active.status, "active");
  assert.strictEqual(active.enabled, true);
  assert.deepStrictEqual(await pluginSvc.listForMe(ORG, USERS.requester), [
    { id: "design-request", name: "디자인 작업 요청", version: "1.0.0", pages: [{ key: "form", title: "작업 요청" }, { key: "calendar", title: "작업 캘린더" }] },
  ]);

  const pending = await pluginSvc.install(ORG, { manifest: manifest({ id: "agent-made" }), pages: PAGES, settings: SETTINGS }, adminActor, { fromToken: true });
  assert.strictEqual(pending.status, "pending");
  assert.deepStrictEqual(pending.addedPermissions, manifest().permissions);
  await rejects(pluginSvc.getPage(ORG, "agent-made", "form", USERS.requester), "PLUGIN_NOT_FOUND");
  await rejects(pluginSvc.approve(ORG, "agent-made", "stale-bundle"), "PLUGIN_BUNDLE_CHANGED");
  const approved = await pluginSvc.approve(ORG, "agent-made", pending.bundleId);
  assert.strictEqual(approved.status, "active");
  assert.strictEqual((await pluginSvc.getPage(ORG, "agent-made", "form", USERS.requester)).html, PAGES["form.html"]);
});

test("install needs an audience and refuses duplicates and foreign projects", async () => {
  reset();
  await rejects(pluginSvc.install(ORG, { manifest: manifest(), pages: PAGES, settings: { ...SETTINGS, audience: { all: false, teamIds: [], userIds: [] } } }, adminActor), "PLUGIN_AUDIENCE_REQUIRED");
  await rejects(pluginSvc.install(ORG, { manifest: manifest(), pages: PAGES, settings: { ...SETTINGS, projectIds: ["p_foreign"] } }, adminActor), "PLUGIN_PROJECT_NOT_IN_ORG");
  await installDefault();
  await rejects(installDefault(), "PLUGIN_EXISTS");
});

test("a new bundle asking for more permissions goes back to pending; the old bundle is removed", async () => {
  reset();
  await installDefault();
  const before = [...s3.keys()];
  const same = await pluginSvc.replaceBundle(ORG, "design-request", { manifest: manifest({ version: "1.0.1" }), pages: PAGES });
  assert.strictEqual(same.status, "active");
  assert.ok(before.every((k) => !s3.has(k)), "old bundle cleaned up");
  const grown = await pluginSvc.replaceBundle(ORG, "design-request", { manifest: manifest({ version: "1.1.0", permissions: [...manifest().permissions, "issues:assign"] }), pages: PAGES });
  assert.strictEqual(grown.status, "pending");
  assert.deepStrictEqual(grown.addedPermissions, ["issues:assign"]);
  assert.deepStrictEqual(await pluginSvc.listForMe(ORG, USERS.requester), []);
});

// ── runtime roles ──
test("audience gates with 404; operators are the target-project team plus admins (D5)", async () => {
  reset();
  await installDefault();
  await rejects(pluginSvc.getContext(ORG, "design-request", USERS.outsider), "PLUGIN_NOT_FOUND");
  const req = await pluginSvc.getContext(ORG, "design-request", USERS.requester);
  assert.deepStrictEqual(req.roles, { audience: true, operator: false });
  assert.deepStrictEqual(req.projects.map((p) => p.id), [PROJ_DESIGN]);
  // the designer is not in the audience team, so they need the audience widened to see it
  await pluginSvc.updateSettings(ORG, "design-request", { settings: { audience: { all: true, teamIds: [], userIds: [] } } });
  const des = await pluginSvc.getContext(ORG, "design-request", USERS.designer);
  assert.strictEqual(des.roles.operator, true);
  const admin = await pluginSvc.getContext(ORG, "design-request", USERS.admin);
  assert.deepStrictEqual(admin.roles, { audience: true, operator: true });
});

test("disabled plugins are 404 even to the audience", async () => {
  reset();
  await installDefault();
  await pluginSvc.updateSettings(ORG, "design-request", { enabled: false });
  await rejects(pluginSvc.getPage(ORG, "design-request", "form", USERS.requester), "PLUGIN_NOT_FOUND");
});

// ── data stores ──
test("per-issue data is scoped to target projects and never clobbers another plugin's entry", async () => {
  reset();
  await installDefault();
  await rejects(pluginSvc.setIssueData(ORG, "design-request", PROJ_OTHER, "o1", { a: 1 }, USERS.requester), "PLUGIN_OUT_OF_SCOPE");
  await pluginSvc.setIssueData(ORG, "design-request", PROJ_DESIGN, "i1", { channel: "web" }, USERS.requester);
  assert.deepStrictEqual(issues.get("i1").pluginData, { other: { keep: 1 }, "design-request": { channel: "web" } });
  assert.deepStrictEqual(await pluginSvc.getIssueData(ORG, "design-request", PROJ_DESIGN, "i1", USERS.requester), { data: { channel: "web" } });
  await rejects(pluginSvc.setIssueData(ORG, "design-request", PROJ_DESIGN, "i1", { x: "y".repeat(9000) }, USERS.requester), "PLUGIN_VALUE_TOO_LARGE");
});

// ── P5 sample ──
test("the design-request sample bundle validates and lints clean", () => {
  const fs = require("node:fs");
  const dir = path.join(__dirname, "..", "..", "web", "src", "plugins-host", "samples", "design-request");
  const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const pages = Object.fromEntries(m.pages.map((p) => [p.file, fs.readFileSync(path.join(dir, p.file), "utf8")]));
  const valid = pluginSvc.validateManifest(m, pages);
  assert.deepStrictEqual(pluginSvc.lintPages(valid, pages), []);
});

// ── drafts (agent-built, installed by a person) ──
test("only org admins save drafts; a draft is invisible to the audience until installed", async () => {
  reset();
  await rejects(pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest(), pages: PAGES }, USERS.requester), "FORBIDDEN");
  await rejects(pluginSvc.saveDraft(ORG, "other-id", { manifest: manifest(), pages: PAGES }, USERS.admin), "PLUGIN_INVALID_MANIFEST");
  const d = await pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest(), pages: PAGES, issueCode: "DSN-9" }, USERS.admin);
  assert.deepStrictEqual([d.id, d.installed, d.issueCode], ["design-request", false, "DSN-9"]);
  await rejects(pluginSvc.getPage(ORG, "design-request", "form", USERS.requester), "PLUGIN_NOT_FOUND");
  assert.strictEqual((await pluginSvc.getDraftPage(ORG, "design-request", "form", USERS.admin)).html, PAGES["form.html"]);
  await rejects(pluginSvc.listDrafts(ORG, USERS.requester), "FORBIDDEN");
});

test("saving again replaces the draft and its old pages", async () => {
  reset();
  await pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest(), pages: PAGES, issueCode: "DSN-9" }, USERS.admin);
  const first = [...s3.keys()];
  const d = await pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest({ version: "1.0.1" }), pages: { ...PAGES, "form.html": "<p>v2</p>" } }, USERS.admin);
  assert.strictEqual(d.version, "1.0.1");
  assert.strictEqual(d.issueCode, "DSN-9", "issue link survives a save that omits it");
  assert.ok(first.every((k) => !s3.has(k)));
  assert.strictEqual((await pluginSvc.getDraftPage(ORG, "design-request", "form", USERS.admin)).html, "<p>v2</p>");
  assert.strictEqual((await pluginSvc.listDrafts(ORG, USERS.admin)).length, 1);
});

test("installing a new draft needs settings and removes the draft", async () => {
  reset();
  await pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest(), pages: PAGES }, USERS.admin);
  await rejects(pluginSvc.installDraft(ORG, "design-request", {}, USERS.admin), "PLUGIN_AUDIENCE_REQUIRED");
  const p = await pluginSvc.installDraft(ORG, "design-request", { settings: SETTINGS }, USERS.admin);
  assert.strictEqual(p.status, "active");
  assert.strictEqual((await pluginSvc.getPage(ORG, "design-request", "form", USERS.requester)).html, PAGES["form.html"]);
  assert.deepStrictEqual(await pluginSvc.listDrafts(ORG, USERS.admin), []);
});

test("a draft for an installed plugin becomes its new version; more permissions → pending", async () => {
  reset();
  await installDefault();
  const d = await pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest({ version: "2.0.0", permissions: [...manifest().permissions, "issues:assign"] }), pages: PAGES }, USERS.admin);
  assert.deepStrictEqual([d.installed, d.addedPermissions], [true, ["issues:assign"]]);
  const p = await pluginSvc.installDraft(ORG, "design-request", {}, USERS.admin);
  assert.deepStrictEqual([p.version, p.status], ["2.0.0", "pending"]);
});

test("get_plugin_source returns the installed files; 'drafts' is a reserved id", async () => {
  reset();
  await installDefault();
  const src = await pluginSvc.getSource(ORG, "design-request", USERS.admin);
  assert.deepStrictEqual(src.pages, PAGES);
  await rejects(pluginSvc.getSource(ORG, "design-request", USERS.requester), "FORBIDDEN");
  // draft: true reads the saved draft instead of the installed bundle.
  const draftPages = { ...PAGES, "form.html": PAGES["form.html"] + "<!-- v2 -->" };
  await pluginSvc.saveDraft(ORG, "design-request", { manifest: manifest({ version: "2.0.0" }), pages: draftPages }, USERS.admin);
  const fromDraft = await pluginSvc.getSource(ORG, "design-request", USERS.admin, { draft: true });
  assert.deepStrictEqual([fromDraft.manifest.version, fromDraft.pages], ["2.0.0", draftPages]);
  await rejects(pluginSvc.getSource(ORG, "missing", USERS.admin, { draft: true }), "PLUGIN_DRAFT_NOT_FOUND");
  assert.throws(() => pluginSvc.validateManifest(manifest({ id: "drafts" }), PAGES), /invalid_manifest/);
});
