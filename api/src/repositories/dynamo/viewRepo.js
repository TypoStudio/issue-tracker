// viewRepo (DynamoDB implementation) — data access for the VIEWS table only.
// Orchestration (scope validation, permission checks, response serialization) stays in the service.
//
// Table: DYNAMODB_VIEWS_TABLE  PK=ORG#<orgId>#USER#<userId>  SK=VIEW#<viewId>
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed.
// Inputs are domain objects and outputs are domain objects with PK/SK stripped.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  ScanCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_VIEWS_TABLE || "IssueViews";

const pk = (orgId, userId) => `ORG#${orgId}#USER#${userId}`;
const sk = (viewId) => `VIEW#${viewId}`;

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys the client may never change on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "ownerUserId", "createdAt"]);

// view: domain object (id, type, name, query, scope, pinned, ownerUserId, ownerTeamId,
// createdAt, updatedAt). PK/SK are attached on write.
async function create(orgId, userId, view) {
  const item = {
    ...view,
    PK: pk(orgId, userId),
    SK: sk(view.id),
    orgId,
    ownerUserId: userId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function getById(orgId, userId, viewId) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, userId), SK: sk(viewId) },
    })
  );
  return Item ? strip(Item) : null;
}

async function listByUser(orgId, userId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": pk(orgId, userId),
        ":sk": "VIEW#",
      },
    })
  );
  return (Items || []).map(strip);
}

// Scan every user's VIEW-type item in the org. This is a small dedicated table, so a Scan is cheap.
// Scope filtering (scope/team matching) is the service's job.
async function listSharedByOrg(orgId) {
  const { Items } = await docClient.send(
    new ScanCommand({
      TableName: TABLE,
      FilterExpression: "#t = :v AND #o = :o AND begins_with(PK, :p)",
      ExpressionAttributeNames: { "#t": "type", "#o": "orgId" },
      ExpressionAttributeValues: {
        ":v": "VIEW",
        ":o": orgId,
        ":p": `ORG#${orgId}#USER#`,
      },
    })
  );
  return (Items || []).map(strip);
}

// Partial update of the keys in patch only. updatedAt is always set. Returns ALL_NEW.
async function update(orgId, userId, viewId, patch) {
  const sets = [];
  const values = { ":updatedAt": new Date().toISOString() };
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
      Key: { PK: pk(orgId, userId), SK: sk(viewId) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function remove(orgId, userId, viewId) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, userId), SK: sk(viewId) },
    })
  );
}

module.exports = {
  create,
  getById,
  listByUser,
  listSharedByOrg,
  update,
  delete: remove,
};
