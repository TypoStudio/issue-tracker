// The org's `desktopApp` download record (originally RLY-5-5's `relayApp`, folded in by IST-86-2).
//
// The desktop app (Simple Issue Tracker, built from `standalone/`) took over the old desktop shell's bundle, update
// channel and org field, so there is one download record again. What this file pins down —
//
//   - the URL rule (http/https, 2048 chars) and the empty-clears-it rule,
//   - `desktopApp` is admin-tier, not owner-only,
//   - members read it back from `/orgs/me`, which is where the downloads page gets it,
//   - the retired `relayApp` field is no longer accepted or returned.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const ORG_ID = "org_desktop";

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
  delete orgRow.relayApp;
});

async function patchOrg(body) {
  const res = await fetch(`${base}/${ORG_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

// ── The field itself ────────────────────────────────────────────────────────────────────────────

test("desktopApp is stored with its version and links", async () => {
  const updated = await orgService.updateOrg(ORG_ID, {
    desktopApp: {
      version: "0.3.0",
      macUrl: "https://t.example.test/upload/downloads/Issue-Tracker-Desktop_0.3.0_macOS_universal.dmg",
      winUrl: "https://t.example.test/upload/downloads/Issue-Tracker-Desktop_0.3.0_Windows_x64.msi",
      releaseNotesUrl: null,
    },
  });
  assert.equal(updated.desktopApp.version, "0.3.0");
  assert.match(updated.desktopApp.macUrl, /Desktop_0\.3\.0_macOS_universal\.dmg$/);
  assert.equal(updated.desktopApp.releaseNotesUrl, null);
});

test("an empty desktopApp clears the record, which is what hides the card", async () => {
  await orgService.updateOrg(ORG_ID, { desktopApp: { version: "0.3.0", macUrl: "https://t.example.test/d.dmg" } });
  const cleared = await orgService.updateOrg(ORG_ID, { desktopApp: { version: "", macUrl: "", winUrl: "", releaseNotesUrl: "" } });
  assert.equal(cleared.desktopApp, null);
});

test("desktopApp takes only http(s) URLs", async () => {
  await assert.rejects(
    () => orgService.updateOrg(ORG_ID, { desktopApp: { macUrl: "javascript:alert(1)" } }),
    (err) => err.errorCode === "INVALID_DESKTOP_URL",
  );
  await assert.rejects(
    () => orgService.updateOrg(ORG_ID, { desktopApp: { winUrl: `https://t.example.test/${"x".repeat(2048)}` } }),
    (err) => err.errorCode === "INVALID_DESKTOP_URL",
  );
});

test("the retired relayApp field is ignored", async () => {
  const { status, json } = await patchOrg({ relayApp: { version: "0.1.1", macUrl: "https://t.example.test/r.dmg" } });
  assert.equal(status, 200);
  assert.equal(json.data.relayApp, undefined);
  assert.equal(orgRow.relayApp, undefined);
  // An old record still in the table is not handed to the downloads page either.
  orgRow.relayApp = { version: "0.1.22", macUrl: "https://t.example.test/r.dmg" };
  const [membership] = await orgService.listOrgsForUser("u_admin");
  assert.equal(membership.relayApp, undefined);
});

// ── Who may write it ────────────────────────────────────────────────────────────────────────────

test("an org admin may publish the desktop app", async () => {
  const { status, json } = await patchOrg({ desktopApp: { version: "0.3.0", macUrl: "https://t.example.test/d.dmg" } });
  assert.equal(status, 200);
  assert.equal(json.data.desktopApp.version, "0.3.0");
});

test("a plain member may not", async () => {
  CURRENT.orgRole = "member";
  const { status } = await patchOrg({ desktopApp: { version: "0.3.0" } });
  assert.equal(status, 403);
});

test("desktopApp is not one of the owner-only fields", async () => {
  // `name` is; sending it as an admin has to fail, and sending desktopApp alone has to pass —
  // that is the whole difference between the two tiers.
  CURRENT.orgRole = "admin";
  assert.equal((await patchOrg({ name: "Renamed" })).status, 403);
  assert.equal((await patchOrg({ desktopApp: { version: "0.3.1", macUrl: "https://t.example.test/d.dmg" } })).status, 200);
});

// ── How the downloads page reads it ─────────────────────────────────────────────────────────────

test("members read desktopApp back from their membership list", async () => {
  await orgService.updateOrg(ORG_ID, { desktopApp: { version: "0.3.0", macUrl: "https://t.example.test/d.dmg" } });
  const [membership] = await orgService.listOrgsForUser("u_admin");
  assert.equal(membership.desktopApp.version, "0.3.0");
});

test("absent desktopApp reads back as null, not undefined", async () => {
  const [membership] = await orgService.listOrgsForUser("u_admin");
  assert.equal(membership.desktopApp, null);
});
