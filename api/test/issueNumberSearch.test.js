const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const SERVICE = path.join(__dirname, "..", "src", "services", "issueManagerService.js");
const REPOS = path.join(__dirname, "..", "src", "repositories", "index.js");

function load(rows) {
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
          ],
        },
        issueRepo: {
          listByCodeNumber: async (orgId, projectIds, number) => {
            calls.push({ orgId, projectIds, number });
            return rows.filter(row => projectIds.includes(row.projectId));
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

test("bare issue numbers use the scoped exact-number repository path", async () => {
  const { svc, calls, restore } = load([
    { id: "i1", projectId: "p1", code: "ONE-12", title: "other project", updatedAt: "2026-01-01" },
    { id: "i2", projectId: "p2", code: "TWO-12", title: "exact", updatedAt: "2026-02-01" },
    { id: "i3", projectId: "p2", code: "TWO-5-12", title: "sub-issue", parentId: "i5", updatedAt: "2026-03-01" },
  ]);
  try {
    const result = await svc.searchIssues({
      orgId: "org1",
      projectId: "p2",
      issueNumber: "12",
      pageSize: 6,
      sortBy: "updatedAt",
      sortOrder: "desc",
      viewer: { isManager: true },
    });

    assert.deepEqual(calls, [{ orgId: "org1", projectIds: ["p2"], number: "12" }]);
    assert.deepEqual(result.items.map(item => item.code), ["TWO-12"]);
  } finally {
    restore();
  }
});

test("invalid issue numbers fail closed without querying issues", async () => {
  const { svc, calls, restore } = load([]);
  try {
    const result = await svc.searchIssues({ orgId: "org1", issueNumber: "12x", viewer: { isManager: true } });
    assert.equal(result.total, 0);
    assert.deepEqual(calls, []);
  } finally {
    restore();
  }
});
