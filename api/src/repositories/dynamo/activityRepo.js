// activityRepo (DynamoDB implementation) — data access for the ACTIVITY table only.
// Orchestration such as event payload assembly and actor normalization stays in the service.
//
// Table: DYNAMODB_ACTIVITY_TABLE  PK=ORG#<orgId>#PROJECT#<projectId>  SK=EVENT#<isoTs>#<eventId>
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed.
// Inputs are domain objects (no PK/SK) and outputs are domain objects with PK/SK stripped.
// The pagination cursor is an opaque token wrapping Dynamo's LastEvaluatedKey in base64.
const { PutCommand, QueryCommand, BatchWriteCommand, ScanCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ACTIVITY_TABLE || "IssueActivity";

const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const sk = (ts, eventId) => `EVENT#${ts}#${eventId}`;

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

function decodeCursor(cursor) {
  if (!cursor) return undefined;
  try { return JSON.parse(Buffer.from(cursor, "base64").toString("utf8")); } catch { return undefined; }
}

function encodeCursor(lastKey) {
  if (!lastKey) return null;
  return Buffer.from(JSON.stringify(lastKey)).toString("base64");
}

function clampLimit(limit) {
  return Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
}

// event domain object → storage item (PK/SK attached). No I/O.
// Reused by issueRepo.updateWithActivity to build the Put item of a TransactWriteItems call.
function buildRecordItem(orgId, projectId, event) {
  return {
    ...event,
    PK: pk(orgId, projectId),
    SK: sk(event.createdAt, event.eventId),
  };
}

// event: domain object (includes eventId and createdAt, no PK/SK). PK/SK are attached on write.
async function record(orgId, projectId, event) {
  const item = buildRecordItem(orgId, projectId, event);
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Activity log for a single issue (newest first). Returns { items, nextCursor }.
async function listByIssue(orgId, projectId, issueId, { limit = 50, cursor } = {}) {
  const params = {
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": pk(orgId, projectId),
      ":sk": "EVENT#",
      ":iid": issueId,
    },
    FilterExpression: "issueId = :iid",
    Limit: clampLimit(limit),
    ScanIndexForward: false,
  };
  const ek = decodeCursor(cursor);
  if (ek) params.ExclusiveStartKey = ek;
  const result = await docClient.send(new QueryCommand(params));
  return { items: (result.Items || []).map(strip), nextCursor: encodeCursor(result.LastEvaluatedKey) };
}

// Activity log for a whole project (newest first). When since (ISO) is given, only events after
// it. Returns { items, nextCursor }.
async function listByProject(orgId, projectId, { since, limit = 50, cursor } = {}) {
  const params = {
    TableName: TABLE,
    Limit: clampLimit(limit),
    ScanIndexForward: false,
  };
  if (since) {
    params.KeyConditionExpression = "PK = :pk AND SK BETWEEN :sk0 AND :sk1";
    params.ExpressionAttributeValues = {
      ":pk": pk(orgId, projectId),
      ":sk0": `EVENT#${since}`,
      ":sk1": "EVENT#~",
    };
  } else {
    params.KeyConditionExpression = "PK = :pk AND begins_with(SK, :sk)";
    params.ExpressionAttributeValues = {
      ":pk": pk(orgId, projectId),
      ":sk": "EVENT#",
    };
  }
  const ek = decodeCursor(cursor);
  if (ek) params.ExclusiveStartKey = ek;
  const result = await docClient.send(new QueryCommand(params));
  return { items: (result.Items || []).map(strip), nextCursor: encodeCursor(result.LastEvaluatedKey) };
}

// Delete one batch of a project's activity log (purge cascade). Returns { deleted, done }.
async function deleteByProjectBatch(orgId, projectId, { limit = 200 } = {}) {
  const res = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": pk(orgId, projectId), ":sk": "EVENT#" },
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

// Collect every activity event for a runId (Scan + FilterExpression), ordered by SK ascending.
async function listByRunId(runId) {
  if (!runId) return [];
  const params = {
    TableName: TABLE,
    FilterExpression: "actorRunId = :rid",
    ExpressionAttributeValues: { ":rid": runId },
  };
  const out = [];
  let lastKey;
  do {
    const resp = await docClient.send(new ScanCommand({ ...params, ExclusiveStartKey: lastKey }));
    if (resp.Items) out.push(...resp.Items);
    lastKey = resp.LastEvaluatedKey;
  } while (lastKey);
  out.sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
  return out.map(strip);
}

module.exports = {
  TABLE,
  buildRecordItem,
  record,
  listByIssue,
  listByProject,
  deleteByProjectBatch,
  listByRunId,
};
