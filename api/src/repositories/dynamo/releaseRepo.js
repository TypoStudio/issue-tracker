// releaseRepo (DynamoDB implementation) — data access for the RELEASES table only.
// Orchestration (activity records, bulk-closing issues, webhooks, …) stays in the service.
//
// Table: DYNAMODB_RELEASES_TABLE  PK=ORG#<orgId>#PROJECT#<projectId>  SK=RELEASE#<id>
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed.
// Inputs are domain objects and outputs are domain objects with PK/SK stripped.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  BatchWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_RELEASES_TABLE || "IssueReleases";

const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const sk = (releaseId) => `RELEASE#${releaseId}`;
const now = () => new Date().toISOString();

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys the client may never change on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "projectId"]);

async function listByProject(orgId, projectId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": pk(orgId, projectId),
        ":sk": "RELEASE#",
      },
    })
  );
  return (Items || []).map(strip);
}

async function getById(orgId, projectId, releaseId) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(releaseId) },
    })
  );
  return Item ? strip(Item) : null;
}

// release: domain object (includes id). PK/SK are attached on write.
async function create(orgId, projectId, release) {
  const item = {
    ...release,
    PK: pk(orgId, projectId),
    SK: sk(release.id),
    orgId,
    projectId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Partial update of the keys in patch only. updatedAt is always set. Returns ALL_NEW.
async function update(orgId, projectId, releaseId, patch) {
  const sets = [];
  const values = { ":updatedAt": now() };
  const names = { "#updatedAt": "updatedAt" };
  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    sets.push(`#${k} = :${k}`);
    values[`:${k}`] = v;
    names[`#${k}`] = k;
  }
  sets.push("#updatedAt = :updatedAt");

  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(releaseId) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function remove(orgId, projectId, releaseId) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(releaseId) },
    })
  );
}

// Delete one batch of a project's releases (purge cascade). Returns { deleted, done }.
async function deleteByProjectBatch(orgId, projectId, { limit = 200 } = {}) {
  const res = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": pk(orgId, projectId), ":sk": "RELEASE#" },
    Limit: limit,
  }));
  const items = res.Items || [];
  if (!items.length) return { deleted: 0, done: true };
  for (let i = 0; i < items.length; i += 25) {
    const chunk = items.slice(i, i + 25);
    await docClient.send(new BatchWriteCommand({
      RequestItems: {
        [TABLE]: chunk.map(k => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })),
      },
    }));
  }
  return { deleted: items.length, done: !res.LastEvaluatedKey };
}

module.exports = {
  listByProject,
  getById,
  create,
  update,
  delete: remove,
  deleteByProjectBatch,
};
