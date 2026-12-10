// suggestionRepo (DynamoDB implementation) — data access for SUGGESTION records in the ISSUES
// table only. Orchestration (updating the issue itself, notifications, activity records) stays
// in the service.
//
// Table: DYNAMODB_ISSUES_TABLE  fallback IssueItems
//   V2: PK=ORG#<orgId>#PROJECT#<projectId>  SK=ISSUE#<issueId>#SUGGESTION#<sid>
//
// Interface contract: PK/SK are never exposed. Inputs and outputs are domain objects.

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
const sk = (issueId, sid) => `ISSUE#${issueId}#SUGGESTION#${sid}`;
const now = () => new Date().toISOString();

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys the client may never change on update.
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "projectId", "issueId"]);

// domainItem: domain object built by the service (includes id and issueId, no PK/SK).
async function create(orgId, projectId, issueId, domainItem) {
  const item = {
    ...domainItem,
    PK: pk(orgId, projectId),
    SK: sk(issueId, domainItem.id),
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// options.status: optional filter.
async function listByIssue(orgId, projectId, issueId, { status } = {}) {
  const params = {
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": pk(orgId, projectId),
      ":sk": `ISSUE#${issueId}#SUGGESTION#`,
    },
  };
  if (status) {
    params.FilterExpression = "#st = :st";
    params.ExpressionAttributeNames = { "#st": "status" };
    params.ExpressionAttributeValues[":st"] = status;
  }
  const { Items } = await docClient.send(new QueryCommand(params));
  return (Items || []).map(strip);
}

async function getById(orgId, projectId, issueId, sid) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(issueId, sid) },
    })
  );
  return Item ? strip(Item) : null;
}

// Partial update of the keys in patch only. updatedAt is always set. Returns ALL_NEW.
async function update(orgId, projectId, issueId, sid, patch) {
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
      Key: { PK: pk(orgId, projectId), SK: sk(issueId, sid) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function remove(orgId, projectId, issueId, sid) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId, projectId), SK: sk(issueId, sid) },
    })
  );
}

module.exports = {
  create,
  listByIssue,
  getById,
  update,
  delete: remove,
};
