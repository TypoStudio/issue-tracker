// IST-120 — dashboard/sidebar stats read each project's issues once per 30 s, and a write through the service invalidates it.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const SERVICE = path.join(__dirname, "..", "src", "services", "issueManagerService.js");
const REPOS = path.join(__dirname, "..", "src", "repositories", "index.js");

function load() {
  const servicePath = require.resolve(SERVICE);
  const reposPath = require.resolve(REPOS);
  const savedService = require.cache[servicePath];
  const savedRepos = require.cache[reposPath];
  delete require.cache[servicePath];
  const reads = [];
  const issues = [
    { id: "a", code: "P-1", projectId: "p1", status: "backlog", priority: "high", description: "long body", activities: [{}], reporterId: "u1", assigneeId: "u1" },
  ];
  const project = { id: "p1", orgIds: ["org1"] };
  const repos = {
    orgRepo: { getProjects: async () => [project], getProject: async () => project },
    configRepo: { listStatuses: async () => [{ key: "backlog", label: "백로그", category: "todo" }, { key: "done", label: "완료", category: "done" }] },
    issueRepo: {
      listAllByProject: async (orgId, projectId) => { reads.push(projectId); return issues.map(i => ({ ...i })); },
      update: async (orgId, projectId, issueId, patch) => { Object.assign(issues.find(i => i.id === issueId), patch); return {}; },
    },
  };
  require.cache[reposPath] = { id: reposPath, filename: reposPath, loaded: true, exports: { getRepos: () => repos } };
  const svc = require(servicePath);
  const restore = () => {
    delete require.cache[servicePath];
    if (savedService) require.cache[servicePath] = savedService;
    if (savedRepos) require.cache[reposPath] = savedRepos;
    else delete require.cache[reposPath];
  };
  return { svc, reads, restore };
}

test("stats reuse the cached project list until a write invalidates it", async () => {
  const { svc, reads, restore } = load();
  try {
    const first = await svc.getDashboardStats({ orgId: "org1" });
    assert.equal(first.totals.total, 1);
    assert.equal(first.byPriority.high, 1);
    await svc.getDashboardStats({ orgId: "org1" });
    await svc.getSidebarStats({ userId: "u1", orgId: "org1" });
    assert.deepEqual(reads, ["p1"], "dashboard + dashboard + sidebar read the project once");

    await svc.updateIssueRaw("p1", "a", { status: "done" });
    const after = await svc.getDashboardStats({ orgId: "org1" });
    assert.deepEqual(reads, ["p1", "p1"], "a write forces a fresh read");
    assert.equal(after.byPriority.high, 0, "the done issue no longer counts as open");
  } finally {
    restore();
  }
});
