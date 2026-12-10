// webhookRepo (DynamoDB implementation) — data access for WEBHOOK records in the ISSUES table only.
// Orchestration (HTTP dispatch, signing, event filtering) stays in webhookService.
//
// Table: DYNAMODB_ISSUES_TABLE  (fallback: IssueItems)
//   V2 (in production): PK=ORG#<orgId>#PROJECT#<projectId>, SK=WEBHOOK#<id>
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed.
// Inputs are domain objects and outputs are domain objects with PK/SK stripped.

"use strict";

const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const sk = (id) => `WEBHOOK#${id}`;
const now = () => new Date().toISOString();

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys the client may never change on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "projectId"]);

// webhook: domain object (includes id, no PK/SK). PK/SK are attached on write.
async function create(orgId, projectId, webhook) {
  const item = {
    ...webhook,
    PK: pk(orgId, projectId),
    SK: sk(webhook.id),
    orgId,
    projectId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function listByProject(orgId, projectId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": pk(orgId, projectId),
        ":sk": "WEBHOOK#",
      },
    })
  );
  return (Items || []).map(strip);
}

async function getById(orgId, projectId, id) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(id) },
    })
  );
  return Item ? strip(Item) : null;
}

// Partial update of the keys in patch only. updatedAt is always set. Returns ALL_NEW.
async function update(orgId, projectId, id, patch) {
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
      Key: { PK: pk(orgId, projectId), SK: sk(id) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function remove(orgId, projectId, id) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(id) },
    })
  );
}

module.exports = {
  create,
  listByProject,
  getById,
  update,
  delete: remove,
};
