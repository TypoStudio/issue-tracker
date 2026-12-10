// IST-59 — per-assignee workload: issueManagerService.getWorkload and GET /api/manage/stats/workload.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const SERVICE = path.join(__dirname, "..", "src", "services", "issueManagerService.js");
const REPOS = path.join(__dirname, "..", "src", "repositories", "index.js");

const day = (offset) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

const STATUSES = [
  { key: "backlog", label: "백로그", category: "todo" },
  { key: "in_progress", label: "진행 중", category: "doing" },
  { key: "done", label: "완료", category: "done" },
  { key: "legacy_doing", label: "QA요청" }, // no category: label fallback → doing
];

// Loads the service against stub repositories; byAssignee maps userId → issues the assignee index returns.
function load(byAssignee) {
  const servicePath = require.resolve(SERVICE);
  const reposPath = require.resolve(REPOS);
  const savedService = require.cache[servicePath];
  const savedRepos = require.cache[reposPath];
  delete require.cache[servicePath];
  const calls = [];
  require.cache[reposPath] = {
    id: reposPath,
    filename: reposPath,
    loaded: true,
    exports: {
      getRepos: () => ({
        orgRepo: {
          getProjects: async () => [
            { id: "p1", orgIds: ["org1"] },
            { id: "p2", orgIds: ["org1"] },
            { id: "conf", orgIds: ["org1"], confidential: true },
            { id: "arch", orgIds: ["org1"], archived: true },
          ],
        },
        configRepo: { listStatuses: async () => STATUSES },
        issueRepo: {
          listByAssignee: async (orgId, userId) => {
            calls.push({ orgId, userId });
            return byAssignee[userId] || [];
          },
        },
      }),
    },
  };
  const svc = require(servicePath);
  const restore = () => {
    delete require.cache[servicePath];
    if (savedService) require.cache[servicePath] = savedService;
    if (savedRepos) require.cache[reposPath] = savedRepos;
    else delete require.cache[reposPath];
  };
  return { svc, calls, restore };
}

const issue = (id, extra) => ({ id, code: id.toUpperCase(), title: `t-${id}`, projectId: "p1", priority: "medium", ...extra });

test("getWorkload counts open top-level work per assignee through the assignee index", async () => {
  const { svc, calls, restore } = load({
    u1: [
      issue("a", { status: "in_progress", priority: "high", endDate: day(-2) }),          // overdue, in progress
      issue("b", { status: "legacy_doing", endDate: day(1) }),                             // due soon, in progress (label fallback)
      issue("c", { status: "backlog", priority: "urgent", startDate: day(10), endDate: day(20) }),
      issue("d", { status: "in_progress" }),                                                // in progress, no endDate → last
      issue("e", { status: "done", endDate: day(-5) }),                                     // done — ignored
      issue("f", { status: "in_progress", parentId: "a" }),                                 // sub-issue — ignored
      issue("g", { status: "in_progress", projectId: "other-org" }),                        // outside org — ignored
      issue("h", { status: "in_progress", projectId: "arch" }),                             // archived project — ignored
      issue("i", { status: "in_progress", projectId: "conf", reporterId: "someone" }),      // confidential, not visible
    ],
    u2: [],
  });
  try {
    const out = await svc.getWorkload({
      userIds: ["u1", "u2", "u1"], orgId: "org1", projectIdScope: null,
      viewer: { isManager: false, reporterIds: new Set(["me"]) },
    });
    assert.deepEqual(calls, [{ orgId: "org1", userId: "u1" }, { orgId: "org1", userId: "u2" }]);
    assert.equal(out.length, 2);
    const [w1, w2] = out;
    assert.equal(w1.userId, "u1");
    assert.equal(w1.open, 4);
    assert.equal(w1.inProgress, 3);
    assert.equal(w1.overdue, 1);
    assert.equal(w1.dueSoon, 1);
    assert.deepEqual(w1.byPriority, { urgent: 1, critical: 0, high: 1, medium: 2, low: 0 });
    assert.equal(w1.overlapping, null);
    assert.equal(w1.overlappingItems, null);
    assert.deepEqual(w1.inProgressItems.map(i => i.code), ["A", "B", "D"]);
    assert.deepEqual(Object.keys(w1.inProgressItems[0]).sort(),
      ["code", "endDate", "id", "priority", "projectId", "startDate", "status", "title"]);
    assert.deepEqual(w2, {
      userId: "u2", open: 0, inProgress: 0, overdue: 0, dueSoon: 0,
      byPriority: { urgent: 0, critical: 0, high: 0, medium: 0, low: 0 }, overlapping: null, overlappingItems: null, inProgressItems: [],
    });
  } finally {
    restore();
  }
});

test("getWorkload honours projectIdScope, excludeIssueId and the from/to overlap window", async () => {
  const { svc, restore } = load({
    u1: [
      issue("a", { status: "in_progress", startDate: day(0), endDate: day(5) }),
      issue("b", { status: "backlog", startDate: day(30), endDate: day(40) }),
      issue("c", { status: "backlog", projectId: "p2", startDate: day(0), endDate: day(5) }),
      issue("x", { status: "backlog", startDate: day(0), endDate: day(5) }),
      issue("y", { status: "backlog", startDate: day(-1), endDate: day(4) }),
    ],
  });
  try {
    const [w] = await svc.getWorkload({
      userIds: ["u1"], orgId: "org1", projectIdScope: ["p1"], viewer: { isManager: true },
      from: day(3), to: day(10), excludeIssueId: "x",
    });
    assert.equal(w.open, 3); // c is outside the scope, x is excluded
    assert.equal(w.overlapping, 2); // a and y overlap [day+3, day+10]; b does not
    assert.deepEqual(w.overlappingItems.map(i => i.code), ["Y", "A"]); // startDate ascending
    assert.deepEqual(w.overlappingItems[1], {
      id: "a", code: "A", title: "t-a", projectId: "p1", status: "in_progress", priority: "medium", startDate: day(0), endDate: day(5),
    });
  } finally {
    restore();
  }
});

// ── controller ──
const svcReal = require(SERVICE);
const authSvc = require("../src/services/authService");
const visSvc = require("../src/services/issueVisibility");
const ctrl = require("../src/controllers/issueController");

async function callCtrl(query, { users, teams } = {}) {
  const saved = { getWorkload: svcReal.getWorkload, getTeams: svcReal.getTeams, getActiveOrgProjectIds: svcReal.getActiveOrgProjectIds, getAllUsers: authSvc.getAllUsers, buildViewer: visSvc.buildViewer };
  const seen = {};
  svcReal.getWorkload = async (opts) => { seen.opts = opts; return opts.userIds.map(userId => ({ userId, open: 1 })); };
  svcReal.getTeams = async () => teams || [];
  svcReal.getActiveOrgProjectIds = async () => ["p1"];
  authSvc.getAllUsers = async () => users || [];
  visSvc.buildViewer = async () => ({ isManager: true });
  const req = { query, activeOrgId: "org1", currentUser: { userId: "me", projectIds: ["p1", "p9"] }, headers: {} };
  const res = { body: null, json(b) { this.body = b; return this; } };
  let error = null;
  try {
    await ctrl.getWorkload(req, res, (e) => { error = e; });
  } finally {
    svcReal.getWorkload = saved.getWorkload; svcReal.getTeams = saved.getTeams; svcReal.getActiveOrgProjectIds = saved.getActiveOrgProjectIds;
    authSvc.getAllUsers = saved.getAllUsers; visSvc.buildViewer = saved.buildViewer;
  }
  return { body: res.body, error, opts: seen.opts };
}

const USERS = [
  { userId: "u1", name: "Kim", teamId: "design", actorType: "human" },
  { userId: "u2", name: "Lee", teamId: "design", actorType: "human" },
  { userId: "u3", name: "Gone", teamId: "design", actorType: "human", withdrawn: true },
  { userId: "bot", name: "Bot", teamId: "design", actorType: "agent" },
  { userId: "u4", name: "Park", teamId: "dev", actorType: "human" },
];
const TEAMS = [{ id: "design", name: "Design" }, { id: "dev", name: "Dev" }];

test("GET /stats/workload — userIds path drops non-members and passes options through", async () => {
  const { body, error, opts } = await callCtrl(
    { userIds: "u4, stranger,u1", from: "2026-11-01", to: "2026-11-30", excludeIssueId: "iss1" },
    { users: USERS, teams: TEAMS },
  );
  assert.equal(error, null);
  assert.deepEqual(opts.userIds, ["u4", "u1"]);
  assert.equal(opts.from, "2026-11-01");
  assert.equal(opts.to, "2026-11-30");
  assert.equal(opts.excludeIssueId, "iss1");
  assert.equal(opts.orgId, "org1");
  assert.deepEqual(opts.projectIdScope, ["p1"]);
  assert.deepEqual(body, { success: true, data: { team: null, users: [{ userId: "u4", name: "Park", open: 1 }, { userId: "u1", name: "Kim", open: 1 }] } });
});

test("GET /stats/workload — teamId expands to active human members", async () => {
  const { body, error, opts } = await callCtrl({ teamId: "design" }, { users: USERS, teams: TEAMS });
  assert.equal(error, null);
  assert.deepEqual(opts.userIds, ["u1", "u2"]);
  assert.deepEqual(body.data.team, { id: "design", name: "Design" });
  assert.deepEqual(body.data.users.map(u => u.name), ["Kim", "Lee"]);
});

test("GET /stats/workload — teamName resolves case-insensitively", async () => {
  const { body } = await callCtrl({ teamName: " design " }, { users: USERS, teams: TEAMS });
  assert.deepEqual(body.data.team, { id: "design", name: "Design" });
});

test("GET /stats/workload — errors", async () => {
  let r = await callCtrl({}, { users: USERS, teams: TEAMS });
  assert.equal(r.error.statusCode, 400);
  r = await callCtrl({ teamId: "nope" }, { users: USERS, teams: TEAMS });
  assert.equal(r.error.statusCode, 404);
  r = await callCtrl({ userIds: "u1", from: "11/01/2026" }, { users: USERS, teams: TEAMS });
  assert.equal(r.error.statusCode, 400);
  const many = Array.from({ length: 51 }, (_, i) => ({ userId: `m${i}`, name: `m${i}`, actorType: "human" }));
  r = await callCtrl({ userIds: many.map(u => u.userId).join(",") }, { users: many });
  assert.equal(r.error.statusCode, 400);
});
