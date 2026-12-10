// System org (slug "_"): holds the guide and policy projects, its members are the platform admins.
// What this file pins down —
//   - no join path reaches it (addMembership, invites, signup policy, agents), except the internal flag;
//   - it is not counted as an active org, and its slug/archive/delete/purge are refused;
//   - ensureSystemOrg creates what is missing once and nothing on a second run;
//   - the public prefix lookup honours ?org= so another org's public project cannot shadow it.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const orgService = require("../src/services/orgService");
const authService = require("../src/services/authService");
const systemOrgService = require("../src/services/systemOrgService");
const issueSvc = require("../src/services/issueManagerService");
const docSvc = require("../src/services/documentService");
const seedFirstUser = require("../src/services/seedFirstUserService");
const emailTemplates = require("../src/services/emailTemplateService");
const publicController = require("../src/controllers/publicController");
const { getRepos } = require("../src/repositories");
const authz = require("../src/utils/authz");
const { requireMembership } = require("../src/middleware/orgContext");

const SYS = { id: "org_sys", slug: "_", name: "Issue Tracker", system: true };
const ACME = { id: "org_acme", slug: "acme", name: "Acme" };

// Org lookups answer from a fixed set of org records.
function mockOrgs(t, orgs) {
  const repo = getRepos().orgRepo;
  t.mock.method(repo, "getOrg", async (id) => { const o = orgs.find((x) => x.id === id); return o ? { ...o } : null; });
  t.mock.method(repo, "getOrgBySlug", async (slug) => {
    const o = orgs.find((x) => x.slug === slug);
    return o ? { kind: "active", orgId: o.id, slug: o.slug } : null;
  });
  t.mock.method(repo, "listOrgs", async () => orgs.map((o) => ({ ...o })));
}

async function rejectsSystemOrg(promise) {
  await assert.rejects(promise, (err) => err.errorCode === "SYSTEM_ORG" && err.statusCode === 403);
}

test("addMembership refuses the system org unless the internal flag is passed", async (t) => {
  mockOrgs(t, [SYS, ACME]);
  const user = { UserID: "u1", memberships: [] };
  t.mock.method(getRepos().userRepo, "getById", async () => ({ ...user }));
  const update = t.mock.method(getRepos().userRepo, "update", async () => {});

  await rejectsSystemOrg(orgService.addMembership({ userId: "u1", orgId: SYS.id, slug: "_", orgRole: "member" }));
  assert.strictEqual(update.mock.callCount(), 0);

  await orgService.addMembership({ userId: "u1", orgId: SYS.id, slug: "_", orgRole: "owner", allowSystemOrg: true });
  await orgService.addMembership({ userId: "u1", orgId: ACME.id, slug: "acme", orgRole: "member" });
  assert.strictEqual(update.mock.callCount(), 2);
});

test("the system org is not an active org and never the signup default", async (t) => {
  mockOrgs(t, [SYS, ACME]);
  t.mock.method(getRepos().userRepo, "hasPasswordUser", async () => true);
  assert.deepStrictEqual((await orgService.listActiveOrgs()).map((o) => o.id), [ACME.id]);

  const prevSlug = process.env.DEFAULT_ORG_SLUG;
  const prevPublic = process.env.PUBLIC_SIGNUP;
  try {
    delete process.env.PUBLIC_SIGNUP;
    delete process.env.DEFAULT_ORG_SLUG;
    assert.strictEqual((await authService.getSignupPolicy()).defaultOrg.orgId, ACME.id);
    process.env.DEFAULT_ORG_SLUG = "_";
    assert.strictEqual((await authService.getSignupPolicy()).defaultOrg.orgId, ACME.id);
  } finally {
    if (prevSlug === undefined) delete process.env.DEFAULT_ORG_SLUG; else process.env.DEFAULT_ORG_SLUG = prevSlug;
    if (prevPublic === undefined) delete process.env.PUBLIC_SIGNUP; else process.env.PUBLIC_SIGNUP = prevPublic;
  }

  // Only the system org left → no open signup at all.
  mockOrgs(t, [SYS]);
  assert.strictEqual((await authService.getSignupPolicy()).openSignup, false);
});

test("invites into the system org are refused, even for a platform admin", async (t) => {
  mockOrgs(t, [SYS, ACME]);
  t.mock.method(getRepos().userRepo, "getById", async () => ({ UserID: "admin", platformRole: "platform_admin" }));
  const put = t.mock.method(getRepos().userRepo, "putInvite", async () => {});
  await rejectsSystemOrg(authService.createInviteLink({ orgSlug: "_", inviterUserId: "admin" }));
  await rejectsSystemOrg(authService.sendOrgInvite({ email: "x@y.z", orgSlug: "_", inviterUserId: "admin" }));
  assert.strictEqual(put.mock.callCount(), 0);

  // An invite record pointing at it (made before the guard existed) does not let anyone sign up.
  const secret = "s3cret";
  t.mock.method(getRepos().userRepo, "getInvite", async () => ({
    inviteId: "abc", hash: crypto.createHash("sha256").update(secret).digest("hex"),
    orgId: SYS.id, orgSlug: "_", used: false, expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }));
  await rejectsSystemOrg(authService.resolveSignupTarget({ inviteToken: `inv_abc_${secret}`, email: "x@y.z" }));
});

test("admin-created users and agents cannot be placed in the system org", async (t) => {
  mockOrgs(t, [SYS, ACME]);
  t.mock.method(getRepos().userRepo, "getById", async () => null);
  t.mock.method(getRepos().userRepo, "findByEmail", async () => null);
  const create = t.mock.method(getRepos().userRepo, "create", async () => {});
  await rejectsSystemOrg(authService.adminCreateUser({ name: "N", email: "n@x.y", orgSlug: "_" }));
  await rejectsSystemOrg(authService.createAgent({ name: "bot", orgId: SYS.id }));
  assert.strictEqual(create.mock.callCount(), 0);
});

test("slug change, archive, delete and purge are refused on the system org", async (t) => {
  mockOrgs(t, [{ ...SYS, archived: true }]);
  await rejectsSystemOrg(orgService.changeOrgSlug(SYS.id, "renamed"));
  await rejectsSystemOrg(orgService.archiveOrg(SYS.id, true));
  await rejectsSystemOrg(orgService.archiveOrg(SYS.id, false));
  await rejectsSystemOrg(orgService.deleteOrg(SYS.id));
  await rejectsSystemOrg(orgService.getOrgPurgePreview(SYS.id));
  await rejectsSystemOrg(orgService.purgeOrgBatch(SYS.id, null));
});

test("the policy page slugs are reserved and '_' cannot be chosen", () => {
  for (const slug of ["privacy", "term", "terms"]) {
    assert.throws(() => orgService.validateSlug(slug), (err) => err.errorCode === "RESERVED_SLUG");
  }
  assert.throws(() => orgService.validateSlug("_"), (err) => err.errorCode === "INVALID_SLUG");
});

// ── ensureSystemOrg ───────────────────────────────────────────────────────────────────────────
// An in-memory install: org records, users, projects and docs. The seeding services are stubbed to
// record what they were asked to create.
function fakeInstall(t, { users }) {
  const orgs = [ACME];
  const projects = [];
  const docs = [];
  const repos = getRepos();
  t.mock.method(repos.orgRepo, "getOrg", async (id) => { const o = orgs.find((x) => x.id === id); return o ? { ...o } : null; });
  t.mock.method(repos.orgRepo, "getOrgBySlug", async (slug) => {
    const o = orgs.find((x) => x.slug === slug);
    return o ? { kind: "active", orgId: o.id, slug } : null;
  });
  t.mock.method(repos.orgRepo, "listOrgs", async () => orgs.map((o) => ({ ...o })));
  t.mock.method(repos.orgRepo, "createOrg", async ({ orgId, slug, name }) => { orgs.push({ id: orgId, slug, name }); });
  t.mock.method(repos.orgRepo, "updateOrgMeta", async (id, patch) => Object.assign(orgs.find((o) => o.id === id), patch));
  t.mock.method(repos.orgRepo, "updateOrgCollection", async () => {});
  t.mock.method(repos.orgRepo, "getProjectsByOrgId", async (orgId) => projects.filter((p) => p.orgIds.includes(orgId)));
  t.mock.method(repos.userRepo, "listUsers", async () => users.map((u) => ({ ...u })));
  t.mock.method(repos.userRepo, "getById", async (id) => users.find((u) => u.UserID === id) || null);
  t.mock.method(repos.userRepo, "update", async (id, patch) => Object.assign(users.find((u) => u.UserID === id), patch));
  t.mock.method(repos.documentRepo, "listBySpace", async (orgId, spaceId) => docs.filter((d) => d.spaceId === spaceId));
  t.mock.method(emailTemplates, "seedDefaults", async () => {});
  t.mock.method(issueSvc, "seedDefaultConfig", async () => {});
  t.mock.method(seedFirstUser, "seedSampleProject", async ({ orgId }) => {
    const p = { id: "p_guide", prefix: "GUIDE", orgIds: [orgId] };
    projects.push(p);
    return p;
  });
  t.mock.method(issueSvc, "createProject", async (p) => {
    const created = { ...p, id: "p_policy", orgIds: [p.orgId] };
    projects.push(created);
    return created;
  });
  const createDoc = t.mock.method(docSvc, "createDoc", async (orgId, viewer, d) => {
    const doc = { ...d, id: `d${docs.length + 1}`, visibility: d.visibility };
    docs.push(doc);
    return doc;
  });
  return { orgs, projects, docs, createDoc };
}

test("ensureSystemOrg creates the org, members, projects and policy docs once", async (t) => {
  const users = [
    { UserID: "admin1", platformRole: "platform_admin", memberships: [{ orgId: ACME.id, slug: "acme", orgRole: "owner" }] },
    { UserID: "admin2", platformRole: "platform_admin", memberships: [] },
    { UserID: "plain", platformRole: "platform_user", memberships: [] },
  ];
  const install = fakeInstall(t, { users });
  // A demoted admin whose withdrawal never landed — set up once the org exists (below).

  const dry = await systemOrgService.ensureSystemOrg({ actorUserId: "admin1", dryRun: true });
  assert.strictEqual(install.orgs.length, 1, "dry run writes nothing");
  assert.deepStrictEqual(dry.membersAdded, ["admin1", "admin2"]);

  const first = await systemOrgService.ensureSystemOrg({ actorUserId: "admin1", displayName: "Admin" });
  const sys = install.orgs.find((o) => o.slug === "_");
  assert.ok(sys && sys.system === true);
  assert.deepStrictEqual(first.created, [
    "org", "project:GUIDE", "project:POLICY",
    "doc:privacy/ko", "doc:privacy/en", "doc:terms/ko", "doc:terms/en",
  ]);
  assert.deepStrictEqual(first.membersAdded, ["admin1", "admin2"]);
  const policyProject = install.projects.find((p) => p.prefix === "POLICY");
  assert.strictEqual(policyProject.isPublicReadable, true);
  assert.ok(install.docs.every((d) => d.visibility === "org" && d.bodyFormat === "markdown"));
  for (const u of users.filter((x) => x.platformRole === "platform_admin")) {
    const m = u.memberships.find((x) => x.orgId === sys.id);
    assert.strictEqual(m.orgRole, "owner");
    assert.strictEqual(m.userRole, "master");
  }
  assert.strictEqual(users[2].memberships.length, 0);
  assert.deepStrictEqual(first.membersWithdrawn, []);
  // Seeded content carries the org's name, not the actor's name or email; createdBy keeps the id.
  for (const call of install.createDoc.mock.calls) assert.strictEqual(call.arguments[1].userName, "Issue Tracker");
  assert.strictEqual(policyProject.createdByName, "Issue Tracker");
  assert.strictEqual(policyProject.createdBy, "admin1");

  users.push({ UserID: "demoted", platformRole: "platform_user", tokenVersion: 0,
    memberships: [{ orgId: sys.id, slug: "_", orgRole: "owner", userRole: "master" }] });
  const dry2 = await systemOrgService.ensureSystemOrg({ actorUserId: "admin1", dryRun: true });
  assert.deepStrictEqual(dry2.membersWithdrawn, ["demoted"]);
  assert.notStrictEqual(users[3].memberships[0].withdrawn, true, "dry run writes nothing");

  const second = await systemOrgService.ensureSystemOrg({ actorUserId: "admin1" });
  assert.deepStrictEqual(second.created, []);
  assert.deepStrictEqual(second.membersAdded, []);
  assert.deepStrictEqual(second.membersWithdrawn, ["demoted"]);
  assert.strictEqual(users[3].memberships[0].withdrawn, true);
  assert.strictEqual(install.createDoc.mock.callCount(), 4);
});

test("platform role changes join and leave the system org", async (t) => {
  const users = [{ UserID: "u1", platformRole: "platform_user", memberships: [], tokenVersion: 0 }];
  const install = fakeInstall(t, { users });
  install.orgs.push({ ...SYS });

  await systemOrgService.syncPlatformAdminMembership("u1", true);
  assert.strictEqual(users[0].memberships.find((m) => m.orgId === SYS.id).withdrawn, undefined);

  await systemOrgService.syncPlatformAdminMembership("u1", false);
  assert.strictEqual(users[0].memberships.find((m) => m.orgId === SYS.id).withdrawn, true);

  // Promoting again restores the same entry.
  await systemOrgService.syncPlatformAdminMembership("u1", true);
  const m = users[0].memberships.filter((x) => x.orgId === SYS.id);
  assert.strictEqual(m.length, 1);
  assert.notStrictEqual(m[0].withdrawn, true);
});

test("findPolicyDoc prefers the requested language and falls back to the other", async (t) => {
  mockOrgs(t, [SYS]);
  t.mock.method(getRepos().orgRepo, "getProjectsByOrgId", async () => [
    { id: "p_policy", prefix: "POLICY", orgIds: [SYS.id], isPublicReadable: true },
    { id: "p_guide", prefix: "GUIDE", orgIds: [SYS.id], isPublicReadable: false },
  ]);
  const listPublic = t.mock.method(docSvc, "listPublicDocs", async () => [
    { id: "d_terms_en", tags: ["policy:terms", "lang:en"] },
    { id: "d_priv_ko", tags: ["policy:privacy", "lang:ko"] },
  ]);
  assert.deepStrictEqual(await systemOrgService.findPolicyDoc("terms", "ko"), { prefix: "POLICY", projectId: "p_policy", docId: "d_terms_en" });
  assert.deepStrictEqual(await systemOrgService.findPolicyDoc("privacy", "ko"), { prefix: "POLICY", projectId: "p_policy", docId: "d_priv_ko" });
  // Private projects are never searched.
  assert.ok(listPublic.mock.calls.every((c) => c.arguments[1] === "p_policy"));
});

test("public project lookups honour ?org= so a same-prefix project elsewhere cannot shadow it", async (t) => {
  mockOrgs(t, [SYS, ACME]);
  t.mock.method(issueSvc, "getProjects", async () => [
    { id: "p_acme", prefix: "POLICY", orgIds: [ACME.id], isPublicReadable: true },
    { id: "p_sys", prefix: "POLICY", orgIds: [SYS.id], isPublicReadable: true },
  ]);
  t.mock.method(docSvc, "listPublicDocs", async (orgId, spaceId) => [{ id: `doc-of-${spaceId}`, spaceId }]);
  const call = async (query) => {
    let body = null;
    let err = null;
    await publicController.getProjectDocs(
      { params: { prefix: "POLICY" }, query, headers: {} },
      { json(b) { body = b; return this; }, status() { return this; } },
      (e) => { err = e; },
    );
    if (err) throw err;
    return body.data.map((d) => d.spaceId);
  };
  assert.deepStrictEqual(await call({}), ["p_acme"]);
  assert.deepStrictEqual(await call({ org: "_" }), ["p_sys"]);
  await assert.rejects(call({ org: "missing" }), (e) => e.statusCode === 404);
});

test("GET /api/public/policy/:kind returns the default text when no doc exists, 404 for unknown kinds", async (t) => {
  mockOrgs(t, [ACME]); // no system org → no doc
  const call = async (kind, query) => {
    let body = null;
    let err = null;
    await publicController.getPolicy(
      { params: { kind }, query, headers: {} },
      { json(b) { body = b; return this; }, status() { return this; } },
      (e) => { err = e; },
    );
    if (err) throw err;
    return body.data;
  };
  const en = await call("terms", { lang: "en" });
  assert.strictEqual(en.title, "Terms of Service");
  assert.ok(en.markdown.includes("## 1. Purpose"));
  // (privacy/ko and terms/ko were cached by the findPolicyDoc test above; en is a fresh lookup.)
  assert.strictEqual((await call("privacy", { lang: "en" })).title, "Privacy Policy");
  await assert.rejects(call("constructor", {}), (e) => e.statusCode === 404);
});

// ── Authorization: a system org entry counts only for a platform admin ─────────────────────────
test("a stored system org membership grants nothing once the user is not a platform admin", async (t) => {
  const entry = { orgId: SYS.id, slug: "_", orgRole: "owner", userRole: "master" };
  const other = { orgId: ACME.id, slug: "acme", orgRole: "member", userRole: "user" };
  const demoted = { UserID: "u1", platformRole: "platform_user", memberships: [entry, other] };
  const admin = { ...demoted, platformRole: "platform_admin" };

  assert.strictEqual(authz.findActiveMembership(demoted, SYS.id), null);
  assert.strictEqual(authz.hasActiveMembership(demoted, SYS.id), false);
  assert.deepStrictEqual(authz.activeMemberships(demoted).map((m) => m.orgId), [ACME.id]);
  assert.strictEqual(authz.findActiveMembership(admin, SYS.id).orgRole, "owner");

  // Matched by orgId too, once the org has been seen, even if the cached slug is off.
  orgService.isSystemOrg(SYS);
  assert.strictEqual(authz.findActiveMembership({ ...demoted, memberships: [{ ...entry, slug: "" }] }, SYS.id), null);

  // requireMembership (org-scoped routes) refuses it.
  let err = null;
  requireMembership({ currentUser: demoted, activeOrgId: SYS.id }, {}, (e) => { err = e; });
  assert.strictEqual(err && err.statusCode, 403);

  // /orgs/me does not list it.
  mockOrgs(t, [SYS, ACME]);
  t.mock.method(getRepos().userRepo, "getById", async () => ({ ...demoted }));
  assert.deepStrictEqual((await orgService.listOrgsForUser("u1")).map((m) => m.orgId), [ACME.id]);
});

test("setPlatformRole fails closed when the demotion sync fails, and only logs for a promotion", async (t) => {
  t.mock.method(getRepos().userRepo, "getById", async () => ({ UserID: "u1", memberships: [] }));
  const update = t.mock.method(getRepos().userRepo, "update", async () => {});
  t.mock.method(systemOrgService, "syncPlatformAdminMembership", async () => { throw new Error("db down"); });
  const warn = t.mock.method(console, "warn", () => {});

  await assert.rejects(authService.setPlatformRole("u1", "platform_user"), /db down/);
  await authService.setPlatformRole("u1", "platform_admin");
  assert.strictEqual(warn.mock.callCount(), 1);
  assert.strictEqual(update.mock.callCount(), 2);
});
