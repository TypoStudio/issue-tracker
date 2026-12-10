// Real-PostgreSQL round trip of the git integration repo. Skipped unless TEST_DATABASE_URL is set
// (the database must have all migrations applied).

const test = require("node:test");
const assert = require("node:assert");

const URL = process.env.TEST_DATABASE_URL;

test("gitIntegrationRepo (postgres)", { skip: !URL && "TEST_DATABASE_URL not set" }, async (t) => {
  process.env.DATABASE_URL = URL; // pool.js reads this when it is first required
  const knex = require("../src/repositories/postgres/pool");
  const repo = require("../src/repositories/postgres/gitIntegrationRepo");
  const ORG = `t_org_${Date.now()}`;
  const OTHER = `${ORG}_other`;

  t.after(async () => {
    await knex("git_refs").whereIn("org_id", [ORG, OTHER]).delete();
    await knex("git_integrations").whereIn("org_id", [ORG, OTHER]).delete();
    await knex.destroy();
  });

  const ref = (over = {}) => ({
    orgId: ORG, projectId: "p1", issueId: "i1", id: "b-ref", provider: "github", kind: "pr",
    number: 7, sha: null, branch: null, url: "http://x", title: "T", state: "open", repo: "a/b",
    createdAt: "2026-03-04T05:06:07.089Z", ...over,
  });

  await t.test("refs: put, list, upsert, isolation, delete", async () => {
    const stored = await repo.putRef(ref());
    assert.deepStrictEqual(stored, ref());
    await repo.putRef(ref({ id: "a-ref", kind: "commit", number: null, sha: "abc123" }));
    await repo.putRef(ref({ issueId: "i2", id: "c-ref" }));
    await repo.putRef(ref({ orgId: OTHER, id: "d-ref" }));

    let list = await repo.listRefs(ORG, "p1", "i1");
    assert.deepStrictEqual(list.map((r) => r.id), ["a-ref", "b-ref"]); // id order, like the Dynamo SK
    assert.deepStrictEqual(list[1], ref());
    assert.strictEqual(list[1].number, 7);
    assert.strictEqual(list[0].number, null);

    await repo.putRef(ref({ title: "T2", state: "merged" })); // upsert of the same ref
    list = await repo.listRefs(ORG, "p1", "i1");
    assert.strictEqual(list.length, 2);
    assert.strictEqual(list[1].title, "T2");
    assert.strictEqual(list[1].createdAt, "2026-03-04T05:06:07.089Z");

    assert.strictEqual((await repo.listRefs(ORG, "p1", "i2")).length, 1);
    assert.strictEqual((await repo.listRefs(OTHER, "p1", "i1")).length, 1);
    assert.strictEqual((await repo.listRefs(ORG, "p9", "i1")).length, 0);

    await repo.deleteRef(OTHER, "p1", "i1", "b-ref"); // wrong org: no effect on ORG's ref
    assert.strictEqual((await repo.listRefs(ORG, "p1", "i1")).length, 2);
    await repo.deleteRef(ORG, "p1", "i1", "b-ref");
    assert.deepStrictEqual((await repo.listRefs(ORG, "p1", "i1")).map((r) => r.id), ["a-ref"]);
    await repo.deleteRef(ORG, "p1", "i1", "nope"); // no throw
  });

  await t.test("integrations: put, get, reverse lookup, list, update, isolation, delete", async () => {
    const integ = (over = {}) => ({
      orgId: ORG, id: "int-2", provider: "github", repo: "a/b", baseUrl: null, baseBranch: "main", branchTemplate: null,
      secret: "enc:s", token: null, projectIds: ["p1"], statusMap: { prOpened: "doing", prMerged: "done", prClosed: null, commit: null },
      autoBranchStatus: null, enabled: true, createdAt: "2026-01-02T03:04:05.006Z", updatedAt: "2026-01-02T03:04:05.006Z", ...over,
    });
    assert.deepStrictEqual(await repo.putIntegration(integ()), integ());
    await repo.putIntegration(integ({ id: "int-1" }));
    await repo.putIntegration(integ({ orgId: OTHER, id: "int-3" }));

    assert.deepStrictEqual(await repo.getIntegration(ORG, "int-2"), integ());
    assert.strictEqual(await repo.getIntegration(OTHER, "int-2"), null); // org isolation
    assert.strictEqual(await repo.getIntegration(ORG, "missing"), null);

    const byId = await repo.getIntegrationById("int-3"); // no orgId
    assert.strictEqual(byId.orgId, OTHER);
    assert.strictEqual(await repo.getIntegrationById("missing"), null);
    assert.strictEqual(await repo.getIntegrationById(""), null);

    assert.deepStrictEqual((await repo.listIntegrations(ORG)).map((i) => i.id), ["int-1", "int-2"]);
    assert.deepStrictEqual((await repo.listIntegrations(OTHER)).map((i) => i.id), ["int-3"]);

    await repo.putIntegration(integ({ repo: "c/d", enabled: false, updatedAt: "2026-02-02T00:00:00.000Z" })); // upsert
    const upd = await repo.getIntegration(ORG, "int-2");
    assert.strictEqual(upd.repo, "c/d");
    assert.strictEqual(upd.enabled, false);
    assert.strictEqual(upd.createdAt, "2026-01-02T03:04:05.006Z");
    assert.strictEqual(upd.updatedAt, "2026-02-02T00:00:00.000Z");
    assert.deepStrictEqual(upd.statusMap, integ().statusMap);
    assert.strictEqual((await repo.listIntegrations(ORG)).length, 2);

    await repo.deleteIntegration(OTHER, "int-2"); // wrong org
    assert.ok(await repo.getIntegration(ORG, "int-2"));
    await repo.deleteIntegration(ORG, "int-2");
    assert.strictEqual(await repo.getIntegration(ORG, "int-2"), null);
    assert.strictEqual(await repo.getIntegrationById("int-2"), null);
    assert.strictEqual((await repo.listIntegrations(ORG)).length, 1);
  });
});
