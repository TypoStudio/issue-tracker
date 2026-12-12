// A platform_admin stands in as master of an org that has no master.
//
// A platform_admin creates orgs without joining them, so a new org starts with nobody who can invite
// or approve anyone. Until a master is appointed, the platform_admins act as that org's master. What
// this file pins down —
//
//   - /orgs/me gives a platform_admin a master stand-in entry for each masterless org, and raises
//     their own plain membership in one; the stand-in goes away once the org has a master;
//   - only a usable person counts as a sitting master (not withdrawn, pending, disabled or an agent);
//   - archived, deleted and system orgs get no stand-in, and nobody else gets one;
//   - the platform org list flags which orgs still need a master;
//   - notices and signup mail meant for a masterless org's managers reach the platform_admins.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

// Who the next /orgs/me request is from. The stubbed auth middleware reads it.
const CURRENT = { UserID: "u_pa" };
function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  req.currentUser = { ...CURRENT };
  next();
});

const orgService = require("../src/services/orgService");
const notificationService = require("../src/services/notificationService");
const { getRepos } = require("../src/repositories");
const orgRoutes = require("../src/routes/orgRoutes");
const errorHandler = require("../src/middleware/errorHandler");

const SYS = { id: "org_sys", slug: "_", name: "System", system: true };
const NEW = { id: "org_new", slug: "fresh", name: "Fresh" }; // created by the platform_admin, no members
const RUN = { id: "org_run", slug: "running", name: "Running" }; // has a master
const ARCH = { id: "org_arch", slug: "old", name: "Old", archived: true };
const GONE = { id: "org_gone", slug: "gone", name: "Gone", deleted: true };

const mem = (org, extra = {}) => ({ orgId: org.id, slug: org.slug, orgRole: "member", userRole: "user", projectIds: [], teamId: null, ...extra });

// The platform_admin belongs only to the system org, as setPlatformRole leaves them.
const PA = { UserID: "u_pa", email: "pa@x.test", name: "PA", platformRole: "platform_admin", approved: true, memberships: [mem(SYS, { orgRole: "owner", userRole: "master" })] };
const RUN_MASTER = { UserID: "u_master", email: "m@x.test", platformRole: "platform_user", approved: true, memberships: [mem(RUN, { userRole: "master" })] };
const PLAIN = { UserID: "u_plain", email: "p@x.test", platformRole: "platform_user", approved: true, memberships: [mem(NEW), mem(RUN)] };

function setup(t, { orgs = [SYS, NEW, RUN, ARCH, GONE], users = [PA, RUN_MASTER, PLAIN] } = {}) {
  const orgRepo = getRepos().orgRepo;
  const userRepo = getRepos().userRepo;
  t.mock.method(orgRepo, "listOrgs", async () => orgs.map((o) => ({ ...o })));
  t.mock.method(orgRepo, "getOrg", async (id) => { const o = orgs.find((x) => x.id === id); return o ? { ...o } : null; });
  t.mock.method(userRepo, "listUsers", async () => users.map((u) => ({ ...u })));
  t.mock.method(userRepo, "getById", async (id) => { const u = users.find((x) => x.UserID === id); return u ? { ...u } : null; });
}

const byOrg = (list) => Object.fromEntries(list.map((m) => [m.orgId, m]));

test("a platform_admin gets a master stand-in for each masterless org", async (t) => {
  setup(t);
  const list = await orgService.listOrgsForUser("u_pa", { platformStandIns: true });
  const got = byOrg(list);

  assert.ok(got[NEW.id], "the memberless org is listed");
  assert.strictEqual(got[NEW.id].userRole, "master");
  assert.strictEqual(got[NEW.id].standIn, true);
  assert.strictEqual(got[NEW.id].slug, "fresh");
  assert.strictEqual(got[NEW.id].name, "Fresh");

  assert.strictEqual(got[RUN.id], undefined, "an org with a master gets no stand-in");
  assert.strictEqual(got[ARCH.id], undefined, "archived orgs are left out");
  assert.strictEqual(got[GONE.id], undefined, "deleted orgs are left out");
  // The system org is still there, as the platform_admin's real membership — not as a stand-in.
  assert.ok(got[SYS.id]);
  assert.strictEqual(got[SYS.id].standIn, undefined);
});

test("without the option, or for anyone but a platform_admin, there are no stand-ins", async (t) => {
  setup(t);
  const plain = await orgService.listOrgsForUser("u_pa");
  assert.deepStrictEqual(plain.map((m) => m.orgId), [SYS.id]);

  const member = await orgService.listOrgsForUser("u_plain", { platformStandIns: true });
  const got = byOrg(member);
  assert.strictEqual(got[NEW.id].userRole, "user", "a plain member of a masterless org stays a plain member");
  assert.strictEqual(got[NEW.id].standIn, undefined);
});

test("a platform_admin's own plain membership in a masterless org is raised to master", async (t) => {
  const pa = { ...PA, memberships: [...PA.memberships, mem(NEW, { displayName: "Ops" })] };
  setup(t, { users: [pa, RUN_MASTER] });
  const list = await orgService.listOrgsForUser("u_pa", { platformStandIns: true });
  const entries = list.filter((m) => m.orgId === NEW.id);
  assert.strictEqual(entries.length, 1, "the real membership is not duplicated by a stand-in");
  assert.strictEqual(entries[0].userRole, "master");
  assert.strictEqual(entries[0].standIn, true);
  assert.strictEqual(entries[0].displayName, "Ops", "the membership's own fields are kept");
});

test("the stand-in goes away once the org has a master", async (t) => {
  const appointed = { ...PLAIN, memberships: [mem(NEW, { userRole: "master" })] };
  setup(t, { users: [PA, RUN_MASTER, appointed] });
  const list = await orgService.listOrgsForUser("u_pa", { platformStandIns: true });
  assert.strictEqual(byOrg(list)[NEW.id], undefined);
  assert.strictEqual(await orgService.isOrgMasterless(NEW.id), false);
});

test("only a usable person counts as a sitting master", async (t) => {
  const cases = {
    withdrawnAccount: { withdrawn: true },
    pendingApproval: { approved: false },
    disabled: { disabled: true },
    agent: { actorType: "agent" },
    archivedMembership: { memberships: [mem(NEW, { userRole: "master", withdrawn: true })] },
  };
  for (const [name, patch] of Object.entries(cases)) {
    await t.test(name, async (st) => {
      const master = { UserID: "u_x", email: "x@x.test", approved: true, memberships: [mem(NEW, { userRole: "master" })], ...patch };
      setup(st, { users: [PA, master] });
      assert.strictEqual(await orgService.isOrgMasterless(NEW.id), true);
      const list = await orgService.listOrgsForUser("u_pa", { platformStandIns: true });
      assert.strictEqual(byOrg(list)[NEW.id]?.standIn, true);
    });
  }
  // A master without an email is still a master (getOrgMasters skips them as a mail recipient only).
  const noEmail = { UserID: "u_y", approved: true, memberships: [mem(NEW, { userRole: "master" })] };
  setup(t, { users: [PA, noEmail] });
  assert.strictEqual(await orgService.isOrgMasterless(NEW.id), false);
});

test("GET /orgs/me returns the stand-ins", async (t) => {
  setup(t);
  const app = express();
  app.use(express.json());
  app.use("/api/orgs", orgRoutes);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/orgs`;

  CURRENT.UserID = "u_pa";
  let body = await (await fetch(`${base}/me`)).json();
  assert.strictEqual(body.success, true);
  assert.strictEqual(byOrg(body.data)[NEW.id]?.userRole, "master");

  CURRENT.UserID = "u_plain";
  body = await (await fetch(`${base}/me`)).json();
  assert.strictEqual(byOrg(body.data)[NEW.id]?.userRole, "user");
});

test("the platform org list flags orgs that still need a master", async (t) => {
  setup(t);
  const list = await orgService.listAllOrgs();
  const got = Object.fromEntries(list.map((o) => [o.id, o]));
  assert.strictEqual(got[NEW.id].hasMaster, false);
  assert.strictEqual(got[RUN.id].hasMaster, true);
});

test("notices for a masterless org's managers reach the platform_admins", async (t) => {
  setup(t);
  const sent = [];
  t.mock.method(getRepos().notificationRepo, "create", async (_orgId, _recipientId, item) => { sent.push(item); return item; });

  await notificationService.notifyOrgManagers(NEW.id, { type: "member", messageKey: "notify.member.signup", vars: { name: "A", email: "a@x.test", orgName: "Fresh" } });
  assert.deepStrictEqual(sent.map((n) => n.recipientId), ["u_pa"]);

  sent.length = 0;
  await notificationService.notifyOrgManagers(RUN.id, { type: "member", messageKey: "notify.member.signup", vars: { name: "A", email: "a@x.test", orgName: "Running" } });
  assert.deepStrictEqual(sent.map((n) => n.recipientId), ["u_master"], "an org with a master is left to its master");
});
