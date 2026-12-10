// Git integration on DynamoDB: the repo must keep the exact production storage scheme (keys, type attributes,
// stored attributes), and the service must work through it without importing the AWS SDK itself.
// The DynamoDB doc client is the only fake — the real repo and service run.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";
process.env.DB_BACKEND = "dynamo";
delete process.env.DYNAMODB_ISSUES_TABLE;

const docClient = require("../src/config/dynamodb");
const issueSvc = require("../src/services/issueManagerService");
const svc = require("../src/services/gitIntegrationService");
const { getRepos } = require("../src/repositories");

const ORG = "org_1";
const PROJ = "p_1";
const ISSUE = "i_1";

// In-memory table keyed by PK|SK with the GSI1 reverse index resolved by scanning.
let table;
let sent;
const originalSend = docClient.send.bind(docClient);
const originalGetProjectOrgId = issueSvc.getProjectOrgId;

test.before(() => {
  issueSvc.getProjectOrgId = async () => ORG;
  docClient.send = async (cmd) => {
    const name = cmd.constructor.name;
    const input = cmd.input;
    sent.push({ name, input });
    if (name === "PutCommand") {
      table.set(`${input.Item.PK}|${input.Item.SK}`, structuredClone(input.Item));
      return {};
    }
    if (name === "GetCommand") {
      return { Item: structuredClone(table.get(`${input.Key.PK}|${input.Key.SK}`)) };
    }
    if (name === "DeleteCommand") {
      table.delete(`${input.Key.PK}|${input.Key.SK}`);
      return {};
    }
    if (name === "QueryCommand") {
      const v = input.ExpressionAttributeValues;
      let items = [...table.values()];
      if (input.IndexName === "GSI1") items = items.filter((i) => i.GSI1PK === v[":pk"]);
      else items = items.filter((i) => i.PK === v[":pk"] && i.SK.startsWith(v[":sk"]));
      items.sort((a, b) => (a.SK < b.SK ? -1 : 1));
      if (input.Limit) items = items.slice(0, input.Limit);
      return { Items: structuredClone(items) };
    }
    throw new Error(`unexpected command ${name}`);
  };
});
test.after(() => {
  docClient.send = originalSend;
  issueSvc.getProjectOrgId = originalGetProjectOrgId;
});
test.beforeEach(() => { table = new Map(); sent = []; });

test("service no longer imports the AWS SDK or the dynamodb config", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/services/gitIntegrationService.js"), "utf8");
  assert.ok(!/@aws-sdk\//.test(src));
  assert.ok(!/config\/dynamodb/.test(src));
});

test("registry exposes the same method names on both backends", () => {
  const names = ["listRefs", "putRef", "deleteRef", "getIntegration", "getIntegrationById", "listIntegrations", "putIntegration", "deleteIntegration"];
  const dyn = require("../src/repositories/dynamo/gitIntegrationRepo");
  assert.deepStrictEqual(Object.keys(dyn).sort(), [...names].sort());
  assert.strictEqual(getRepos().gitIntegrationRepo, dyn);
});

test("GITREF keeps the original keys and stored attributes", async () => {
  const pub = await svc.attachGitRef(PROJ, ISSUE, { provider: "github", kind: "pr", number: 7, url: "u", title: "t", state: "open", repo: "a/b" });
  const put = sent.find((s) => s.name === "PutCommand").input;
  assert.strictEqual(put.TableName, "IssueItems");
  const item = put.Item;
  assert.strictEqual(item.PK, `ORG#${ORG}#PROJECT#${PROJ}`);
  assert.strictEqual(item.SK, `ISSUE#${ISSUE}#GITREF#${pub.id}`);
  assert.deepStrictEqual(Object.keys(item).sort(), [
    "PK", "SK", "branch", "createdAt", "id", "issueId", "kind", "number", "orgId", "projectId",
    "provider", "repo", "sha", "state", "title", "type", "url",
  ].sort());
  assert.strictEqual(item.type, "GITREF");
  assert.strictEqual(item.sha, null);
  assert.strictEqual(item.createdAt, pub.createdAt);

  // upsert of the same PR keeps id and createdAt
  const again = await svc.attachGitRef(PROJ, ISSUE, { provider: "github", kind: "pr", number: "7", title: "t2" });
  assert.strictEqual(again.id, pub.id);
  assert.strictEqual(again.createdAt, pub.createdAt);
  assert.strictEqual(table.size, 1);

  const q = sent.find((s) => s.name === "QueryCommand").input;
  assert.strictEqual(q.ExpressionAttributeValues[":sk"], `ISSUE#${ISSUE}#GITREF#`);

  const list = await svc.listGitRefs(PROJ, ISSUE);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].title, "t2");

  await svc.deleteGitRef(PROJ, ISSUE, pub.id);
  assert.strictEqual(table.size, 0);
  const del = sent.find((s) => s.name === "DeleteCommand").input;
  assert.deepStrictEqual(del.Key, { PK: `ORG#${ORG}#PROJECT#${PROJ}`, SK: `ISSUE#${ISSUE}#GITREF#${pub.id}` });
});

test("GITINTEGRATION keeps the original keys, GSI1 reverse index and encrypted secret", async () => {
  const pub = await svc.createIntegration(ORG, { provider: "github", repo: "a/b", secret: "s3cret", token: "tok", projectIds: [PROJ] });
  assert.strictEqual(pub.hasSecret, true);
  const item = sent.find((s) => s.name === "PutCommand").input.Item;
  assert.strictEqual(item.PK, `ORG#${ORG}#GITINTEGRATION`);
  assert.strictEqual(item.SK, `INTEGRATION#${pub.id}`);
  assert.strictEqual(item.GSI1PK, `GITINTEGRATION#${pub.id}`);
  assert.strictEqual(item.GSI1SK, `INTEGRATION#${pub.id}`);
  assert.strictEqual(item.type, "GITINTEGRATION");
  assert.strictEqual(item.orgId, ORG);
  assert.notStrictEqual(item.secret, "s3cret"); // stored encrypted or not, never exposed publicly
  assert.ok(!("secret" in pub) && !("token" in pub));

  const repo = getRepos().gitIntegrationRepo;
  const byId = await repo.getIntegrationById(pub.id);
  assert.strictEqual(byId.orgId, ORG);
  assert.ok(!("PK" in byId) && !("GSI1PK" in byId) && !("SK" in byId));
  assert.strictEqual(await repo.getIntegrationById("nope"), null);
  const gsiQuery = sent.filter((s) => s.name === "QueryCommand").pop().input;
  assert.strictEqual(gsiQuery.IndexName, "GSI1");
  assert.strictEqual(gsiQuery.Limit, 1);

  assert.strictEqual((await svc.listIntegrations(ORG)).length, 1);
  assert.strictEqual((await svc.getIntegration(ORG, pub.id)).id, pub.id);
  assert.strictEqual(await svc.getIntegration(ORG, "other"), null);

  await svc.deleteIntegration(ORG, pub.id);
  assert.strictEqual(table.size, 0);
});

test("updateIntegration repairs legacy records: index keys rewritten, autoTransitionStatus dropped", async () => {
  table.set(`ORG#${ORG}#GITINTEGRATION|INTEGRATION#legacy`, {
    PK: `ORG#${ORG}#GITINTEGRATION`, SK: "INTEGRATION#legacy", GSI1PK: "wrong", GSI1SK: "wrong",
    type: "GITINTEGRATION", orgId: ORG, id: "legacy", provider: "github", repo: "a/b",
    autoTransitionStatus: "done", projectIds: [], enabled: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const pub = await svc.updateIntegration(ORG, "legacy", { repo: "c/d" });
  assert.strictEqual(pub.repo, "c/d");
  const stored = table.get(`ORG#${ORG}#GITINTEGRATION|INTEGRATION#legacy`);
  assert.strictEqual(stored.GSI1PK, "GITINTEGRATION#legacy");
  assert.strictEqual(stored.GSI1SK, "INTEGRATION#legacy");
  assert.strictEqual(stored.type, "GITINTEGRATION");
  assert.ok(!("autoTransitionStatus" in stored));
  assert.strictEqual(stored.createdAt, "2026-01-01T00:00:00.000Z");
  assert.notStrictEqual(stored.updatedAt, "2026-01-01T00:00:00.000Z");
  await assert.rejects(() => svc.updateIntegration(ORG, "missing", {}), (e) => e.statusCode === 404);
});
