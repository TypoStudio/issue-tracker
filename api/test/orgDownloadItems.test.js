// IST-56 — the org's `downloadItems`: extra entries on the downloads page (mobile apps, store
// links, in-house tools) listed below the desktop and relay cards.
//
//   - the array is replaced wholesale, order preserved, empty → null (nothing shown),
//   - type whitelist, title 1–80, version ≤ 40, url http(s) ≤ 2048, at most 20 items → 400,
//   - a missing id is filled by the server,
//   - admin-tier like `desktopApp`; a member gets 403,
//   - members read it back from `/orgs/me`.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const ORG_ID = "org_dl";

// Who the next request is from. The stubbed auth middleware reads it, so a test switches roles by
// assignment rather than by minting tokens.
const CURRENT = { orgRole: "admin", platformRole: null };

function stubModule(relPath, exports) {
  const file = require.resolve(path.join(__dirname, "..", relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

stubModule("src/middleware/authMiddleware.js", (req, _res, next) => {
  req.currentUser = {
    UserID: "u_admin",
    platformRole: CURRENT.platformRole,
    memberships: [{ orgId: ORG_ID, slug: "acme", orgRole: CURRENT.orgRole, userRole: "user", projectIds: [] }],
  };
  next();
});

// ── In-memory org + user repos ──────────────────────────────────────────────────────────────────
// The two writes updateOrg makes (metadata, ORGS collection) land on the same object here, which is
// what dynamo's two records and postgres' single row both end up meaning.
const orgRow = { id: ORG_ID, slug: "acme", name: "Acme", ownerUserId: "u_owner" };

const fakeOrgRepo = {
  async getOrg(orgId) {
    return orgId === ORG_ID ? { ...orgRow } : null;
  },
  async listOrgs() {
    return [{ ...orgRow }];
  },
  async updateOrgMeta(orgId, patch) {
    if (orgId !== ORG_ID) return null;
    Object.assign(orgRow, patch);
    return { ...orgRow };
  },
  async updateOrgCollection(orgId, patch) {
    if (orgId === ORG_ID) Object.assign(orgRow, patch);
  },
};

const fakeUserRepo = {
  async getById() {
    return {
      UserID: "u_admin",
      memberships: [{ orgId: ORG_ID, slug: "acme", orgRole: "admin", userRole: "user", projectIds: [] }],
    };
  },
};

const reposModule = require("../src/repositories");
// The service captures getRepos at require time, so the patch has to land first.
reposModule.getRepos = () => ({ orgRepo: fakeOrgRepo, userRepo: fakeUserRepo });

const orgService = require("../src/services/orgService");
const orgRoutes = require("../src/routes/orgRoutes");
const errorHandler = require("../src/middleware/errorHandler");

const app = express();
app.use(express.json());
app.use("/api/orgs", orgRoutes);
app.use(errorHandler);

let server;
let base;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api/orgs`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test.beforeEach(() => {
  CURRENT.orgRole = "admin";
  CURRENT.platformRole = null;
  delete orgRow.desktopApp;
  delete orgRow.downloadItems;
});

async function patchOrg(body) {
  const res = await fetch(`${base}/${ORG_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const item = (over = {}) => ({ type: "ios", title: "Tracker iOS", version: "1.0", url: "https://apps.example.test/ios", ...over });

test("downloadItems are stored in order and missing ids are filled", async () => {
  const updated = await orgService.updateOrg(ORG_ID, {
    downloadItems: [item(), item({ id: "keep_me", type: "android", title: "Tracker Android", version: "" })],
  });
  assert.equal(updated.downloadItems.length, 2);
  assert.match(updated.downloadItems[0].id, /^dl_[0-9a-f]{12}$/);
  assert.equal(updated.downloadItems[1].id, "keep_me");
  assert.deepStrictEqual(updated.downloadItems.map(i => i.type), ["ios", "android"]);
  // An empty version is stored as null, like desktopApp's.
  assert.equal(updated.downloadItems[1].version, null);
});

test("duplicate ids are replaced so every item stays addressable", async () => {
  const updated = await orgService.updateOrg(ORG_ID, { downloadItems: [item({ id: "a" }), item({ id: "a" })] });
  assert.equal(updated.downloadItems[0].id, "a");
  assert.notEqual(updated.downloadItems[1].id, "a");
});

test("an empty array or null clears the field", async () => {
  await orgService.updateOrg(ORG_ID, { downloadItems: [item()] });
  assert.equal((await orgService.updateOrg(ORG_ID, { downloadItems: [] })).downloadItems, null);
  await orgService.updateOrg(ORG_ID, { downloadItems: [item()] });
  assert.equal((await orgService.updateOrg(ORG_ID, { downloadItems: null })).downloadItems, null);
});

test("downloadItems do not disturb desktopApp", async () => {
  await orgService.updateOrg(ORG_ID, { desktopApp: { version: "0.2.64", macUrl: "https://t.example.test/d.dmg" } });
  await orgService.updateOrg(ORG_ID, { downloadItems: [item()] });
  assert.equal((await orgService.getOrgById(ORG_ID)).desktopApp.version, "0.2.64");
});

test("invalid items are rejected", async () => {
  const rejects = (downloadItems, code = "INVALID_DOWNLOAD_ITEM") =>
    assert.rejects(() => orgService.updateOrg(ORG_ID, { downloadItems }), (err) => err.statusCode === 400 && err.errorCode === code);
  await rejects({ type: "ios" }); // not an array
  await rejects([item({ type: "symbian" })]);
  await rejects([item({ title: "  " })]);
  await rejects([item({ title: "x".repeat(81) })]);
  await rejects([item({ version: "v".repeat(41) })]);
  await rejects([item({ url: "javascript:alert(1)" })]);
  await rejects([item({ url: "" })]);
  await rejects([item({ url: `https://t.example.test/${"x".repeat(2048)}` })]);
  await rejects(Array.from({ length: 21 }, () => item()), "TOO_MANY_DOWNLOAD_ITEMS");
  // Exactly the limits pass.
  const ok = await orgService.updateOrg(ORG_ID, {
    downloadItems: Array.from({ length: 20 }, () => item({ title: "x".repeat(80), version: "v".repeat(40) })),
  });
  assert.equal(ok.downloadItems.length, 20);
});

test("an org admin may set downloadItems, a member may not", async () => {
  const res = await patchOrg({ downloadItems: [item()] });
  assert.equal(res.status, 200);
  assert.equal(res.json.data.downloadItems[0].title, "Tracker iOS");

  CURRENT.orgRole = "member";
  assert.equal((await patchOrg({ downloadItems: [item()] })).status, 403);
});

test("a bad item comes back as 400 over HTTP", async () => {
  const res = await patchOrg({ downloadItems: [item({ url: "ftp://x" })] });
  assert.equal(res.status, 400);
  assert.equal(res.json.error.code, "INVALID_DOWNLOAD_ITEM");
});

test("members read downloadItems back from their membership list", async () => {
  await orgService.updateOrg(ORG_ID, { downloadItems: [item()] });
  const [membership] = await orgService.listOrgsForUser("u_admin");
  assert.equal(membership.downloadItems[0].type, "ios");
});
