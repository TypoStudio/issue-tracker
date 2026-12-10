// A deleted org that had projects keeps its record, and used to keep its slug with it: the same
// address could never be used again ("slug taken" by an org nobody can see). The slug now goes back
// when the org is deleted, and an org deleted before that gives it back when someone asks for it.

const test = require("node:test");
const assert = require("node:assert");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const orgService = require("../src/services/orgService");
const { getRepos } = require("../src/repositories");

function mockSlugHolder(t, org) {
  const repo = getRepos().orgRepo;
  t.mock.method(repo, "getOrgBySlug", async (slug) => (slug === "itk" ? { kind: "active", orgId: org.id, slug } : null));
  t.mock.method(repo, "getOrg", async (id) => (id === org.id ? { ...org } : null));
  return {
    release: t.mock.method(repo, "releaseSlugs", async () => {}),
    // Creation stops here: what is under test is whether it gets this far.
    create: t.mock.method(repo, "createOrg", async () => { throw new Error("reached createOrg"); }),
  };
}

test("a slug held by a living org is taken", async (t) => {
  const { release, create } = mockSlugHolder(t, { id: "org_live", slug: "itk", name: "Issue Tracker" });
  await assert.rejects(orgService.createOrg({ slug: "itk", name: "Again" }), (err) => err.errorCode === "SLUG_TAKEN" && err.statusCode === 409);
  assert.strictEqual(release.mock.callCount(), 0);
  assert.strictEqual(create.mock.callCount(), 0);
});

test("a slug held by a deleted org is given back and can be used again", async (t) => {
  const { release, create } = mockSlugHolder(t, { id: "org_old", slug: "itk", name: "Issue Tracker", archived: true, deleted: true });
  await assert.rejects(orgService.createOrg({ slug: "itk", name: "Again" }), /reached createOrg/);
  assert.deepStrictEqual(release.mock.calls.map((c) => c.arguments), [["org_old"]]);
  assert.strictEqual(create.mock.callCount(), 1);
  assert.strictEqual(create.mock.calls[0].arguments[0].slug, "itk");
});

test("deleting an org that had projects gives its slug back", async (t) => {
  const repo = getRepos().orgRepo;
  const steps = [];
  t.mock.method(repo, "getOrg", async () => ({ id: "org_old", slug: "itk", name: "Issue Tracker", archived: true }));
  t.mock.method(repo, "updateOrgMeta", async (id, patch) => { steps.push(["meta", id, patch.deleted]); });
  t.mock.method(repo, "updateOrgCollection", async (id, patch) => { steps.push(["collection", id, patch.deleted]); });
  t.mock.method(repo, "releaseSlugs", async (id) => { steps.push(["release", id]); });

  // The last step of a delete whose projects are already gone.
  const res = await orgService.purgeOrgBatch("org_old", { purgeIds: [], stripIds: [], hadProjects: true, finalized: false, deleted: 0, total: 1 });
  assert.strictEqual(res.done, true);
  assert.deepStrictEqual(steps, [["meta", "org_old", true], ["collection", "org_old", true], ["release", "org_old"]]);
});
