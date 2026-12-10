// Token screen: the list must include tokens stored past the first Scan page, newest first, and
// bulk delete must remove only the caller's own tokens among the ids given.
//
// The DynamoDB client is the only fake — the real repo, service and pagination loop run.

const test = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-unit-tests-only-32b";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";
process.env.DB_BACKEND = "dynamo";

const docClient = require("../src/config/dynamodb");
const authService = require("../src/services/authService");

const USER = "u_alice";
const past = new Date(Date.now() - 86400000).toISOString();
const future = new Date(Date.now() + 86400000).toISOString();

// Three Scan pages, as DynamoDB returns them when the table is larger than 1MB. The newest token
// is on the last page — the one the old single-call scan never read.
let store;
const deleted = [];
function reset() {
  store = [
    [{ UserID: "TOKEN#a", tokenId: "a", userId: USER, createdAt: "2026-01-01T00:00:00Z", expiresAt: past }],
    [{ UserID: "TOKEN#b", tokenId: "b", userId: USER, createdAt: "2026-02-01T00:00:00Z", expiresAt: future },
     { UserID: "TOKEN#x", tokenId: "x", userId: "u_bob", createdAt: "2026-02-01T00:00:00Z", expiresAt: past }],
    [{ UserID: "TOKEN#c", tokenId: "c", userId: USER, createdAt: "2026-03-01T00:00:00Z", expiresAt: null }],
  ];
  deleted.length = 0;
}

const originalSend = docClient.send.bind(docClient);
test.before(() => {
  docClient.send = async (cmd) => {
    const name = cmd.constructor.name;
    if (name === "ScanCommand") {
      const page = cmd.input.ExclusiveStartKey ? cmd.input.ExclusiveStartKey.page : 0;
      const u = cmd.input.ExpressionAttributeValues[":u"];
      const Items = store[page].filter(it => !deleted.includes(it.tokenId) && it.userId === u);
      return page + 1 < store.length ? { Items, LastEvaluatedKey: { page: page + 1 } } : { Items };
    }
    if (name === "DeleteCommand") {
      deleted.push(cmd.input.Key.UserID.replace(/^TOKEN#/, ""));
      return {};
    }
    throw new Error(`unexpected command ${name}`);
  };
});
test.after(() => { docClient.send = originalSend; });

test("lists tokens from every scan page, newest first", async () => {
  reset();
  const list = await authService.listApiTokens(USER);
  assert.deepStrictEqual(list.map(t => t.id), ["c", "b", "a"]);
});

test("bulk delete removes only the caller's tokens among the given ids", async () => {
  reset();
  // "x" is another user's token and "zz" does not exist — both must be skipped.
  const ids = await authService.deleteApiTokens(USER, ["a", "c", "x", "zz"]);
  assert.deepStrictEqual(ids.sort(), ["a", "c"]);
  assert.deepStrictEqual(deleted.sort(), ["a", "c"]);
  const list = await authService.listApiTokens(USER);
  assert.deepStrictEqual(list.map(t => t.id), ["b"]);
});
