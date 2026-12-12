// IST-65 — org public holidays: the stored list, the yearly Nager.Date import, and who may change them.

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const ORG_ID = "org_holidays";

// Nager.Date is stubbed at the global fetch; requests to the local test server pass through.
const NAGER = { status: 200, calls: [], rows: [
  { date: "2027-01-01", localName: "새해", name: "New Year's Day", global: true },
  { date: "2027-03-01", localName: "삼일절", name: "Independence Movement Day", global: true },
  { date: "2027-04-01", localName: "지역", name: "Regional", global: false },
] };
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (String(url).startsWith("https://date.nager.at/")) {
    NAGER.calls.push(String(url));
    return new Response(NAGER.status === 200 ? JSON.stringify(NAGER.rows) : null, { status: NAGER.status });
  }
  return realFetch(url, opts);
};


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
  delete orgRow.holidays;
  delete orgRow.holidayCountry;
  NAGER.status = 200;
  NAGER.calls = [];
});

async function patchOrg(body) {
  const res = await fetch(`${base}/${ORG_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function importYear(body) {
  const res = await fetch(`${base}/${ORG_ID}/holidays/import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

test("import stores the year's nationwide holidays and the country", async () => {
  const { status, json } = await importYear({ year: 2027, countryCode: "kr" });
  assert.equal(status, 200);
  assert.deepEqual(NAGER.calls, ["https://date.nager.at/api/v3/PublicHolidays/2027/KR"]);
  assert.deepEqual(json.data.holidays, [
    { date: "2027-01-01", name: "새해", source: "api" },
    { date: "2027-03-01", name: "삼일절", source: "api" },
  ]);
  assert.equal(json.data.holidayCountry, "KR");
});

test("re-import keeps hand-added entries and lets them win a date clash", async () => {
  await orgService.updateOrg(ORG_ID, { holidays: [
    { date: "2027-03-01", name: "회사 휴무", source: "custom" },
    { date: "2027-06-01", name: "창립기념일", source: "custom" },
  ] });
  const { json } = await importYear({ year: 2027 });
  assert.deepEqual(json.data.holidays.map((h) => `${h.date}:${h.name}:${h.source}`), [
    "2027-01-01:새해:api",
    "2027-03-01:회사 휴무:custom",
    "2027-06-01:창립기념일:custom",
  ]);
});

test("an unknown country is a 400, an upstream failure a 502", async () => {
  NAGER.status = 404;
  assert.equal((await importYear({ year: 2027, countryCode: "XX" })).json.error.code, "HOLIDAY_COUNTRY_UNSUPPORTED");
  NAGER.status = 500;
  const r = await importYear({ year: 2027 });
  assert.equal(r.status, 502);
  assert.equal(r.json.error.code, "HOLIDAY_FETCH_FAILED");
});

test("a bad year never reaches the API", async () => {
  assert.equal((await importYear({ year: 1999 })).status, 400);
  assert.equal(NAGER.calls.length, 0);
});

test("admins may edit holidays, plain members may not", async () => {
  const ok = await patchOrg({ holidays: [{ date: "2027-06-01", name: "창립기념일" }] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.data.holidays, [{ date: "2027-06-01", name: "창립기념일", source: "custom" }]);
  CURRENT.orgRole = "member";
  assert.equal((await patchOrg({ holidays: [] })).status, 403);
  assert.equal((await importYear({ year: 2027 })).status, 403);
});

test("members read holidays from their membership list", async () => {
  await orgService.updateOrg(ORG_ID, { holidays: [{ date: "2027-01-01", name: "새해" }], holidayCountry: "KR" });
  const [membership] = await orgService.listOrgsForUser("u_admin");
  assert.deepEqual(membership.holidays, [{ date: "2027-01-01", name: "새해", source: "custom" }]);
  assert.equal(membership.holidayCountry, "KR");
});
