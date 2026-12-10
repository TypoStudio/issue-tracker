// IST-112 — my due-soon issues per org: issueManagerService.getMyDueSoon (assignee index, not a project scan).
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
            { id: "p1", name: "Proj 1", orgIds: ["org1"] },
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

test("getMyDueSoon keeps my open top-level issues due within 3 days, with project and status labels", async () => {
  const { svc, calls, restore } = load({
    me: [
      issue("a", { status: "in_progress", endDate: day(2) }),                               // kept
      issue("b", { status: "backlog", endDate: day(0) }),                                   // kept (today)
      issue("c", { status: "backlog", endDate: day(4) }),                                   // too far
      issue("d", { status: "backlog", endDate: day(-1) }),                                  // overdue — outside the window
      issue("e", { status: "done", endDate: day(1) }),                                      // done
      issue("f", { status: "backlog", endDate: day(1), parentId: "a" }),                    // sub-issue
      issue("g", { status: "backlog", endDate: day(1), projectId: "arch" }),                // archived project
      issue("h", { status: "backlog", endDate: day(1), projectId: "conf", reporterId: "x" }), // confidential, not visible
      issue("i", { status: "backlog", endDate: day(1) }),                                   // kept
      issue("j", { status: "backlog" }),                                                    // no endDate
    ],
  });
  try {
    const out = await svc.getMyDueSoon({ userId: "me", orgId: "org1", projectIdScope: null, viewer: { isManager: false, reporterIds: new Set(["me"]) } });
    assert.deepEqual(calls, [{ orgId: "org1", userId: "me" }]);
    assert.deepEqual(out.map(i => i.code).sort(), ["A", "B", "I"]);
    const a = out.find(i => i.code === "A");
    assert.equal(a.projectName, "Proj 1");
    assert.equal(a.statusLabel, "진행 중");

    const scoped = await svc.getMyDueSoon({ userId: "me", orgId: "org1", projectIdScope: ["p2"], viewer: null });
    assert.deepEqual(scoped, []);
    const manager = await svc.getMyDueSoon({ userId: "me", orgId: "org1", projectIdScope: null, viewer: { isManager: true } });
    assert.deepEqual(manager.map(i => i.code).sort(), ["A", "B", "H", "I"]);
  } finally {
    restore();
  }
});
