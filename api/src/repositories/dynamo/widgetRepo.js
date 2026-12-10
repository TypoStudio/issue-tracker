// widgetRepo (DynamoDB implementation) — site widget integrations and their page index.
// Data access only: origin allowlist, pageKey derivation, defaults and key generation live in widgetService.
//
// Storage scheme — DYNAMODB_ISSUES_TABLE (falling back to IssueItems), org-scoped, mirroring
// gitIntegrationRepo:
//   INTEGRATION : PK = ORG#<orgId>#WIDGET,                SK = INTEGRATION#<id>
//                 GSI1PK = WIDGET#<key>, GSI1SK = INTEGRATION#<id>
//                 (a widget request arrives with only the public key and no orgId, so a reverse
//                 lookup is required — the same pattern as GITINTEGRATION#<id> and LINKTARGET#<id>)
//   PAGE INDEX  : PK = ORG#<orgId>#WIDGET#<integrationId>, SK = PAGE#<pageKey>#ISSUE#<issueId>
//   → both sit under the ORG#<orgId># prefix, so the org hard-delete cascade clears them too.
//
// The page index holds pointers only ({ issueId, projectId, reporterId, pageUrl, hostOrigin }).
// Issue state is read live at query time, so no hook has to be added to the issue update path to
// keep a denormalized status in sync.
//
// Dynamo keys (PK, SK, GSI1PK, GSI1SK) and the item `type` marker never leave this file.
"use strict";

const {
  PutCommand,
  QueryCommand,
  DeleteCommand,
  UpdateCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const GSI1 = "GSI1";

// ── Key helpers ──
const integPK = (orgId) => `ORG#${orgId}#WIDGET`;
const integSK = (id) => `INTEGRATION#${id}`;
const integGsiPK = (key) => `WIDGET#${key}`;
const pagePK = (orgId, integrationId) => `ORG#${orgId}#WIDGET#${integrationId}`;
const pageSK = (pageKey, issueId) => `PAGE#${pageKey}#ISSUE#${issueId}`;

function strip(item) {
  if (!item) return null;
  const { PK, SK, GSI1PK, GSI1SK, type, ...rest } = item;
  return rest;
}

// ── Integrations ──

async function listIntegrations(orgId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": integPK(orgId), ":sk": "INTEGRATION#" },
  }));
  return (Items || []).map(strip);
}

async function getIntegration(orgId, id) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK = :sk",
    ExpressionAttributeValues: { ":pk": integPK(orgId), ":sk": integSK(id) },
  }));
  return strip((Items || [])[0] || null);
}

// Reverse lookup for requests that carry only the public key.
async function getIntegrationByKey(key) {
  if (!key || typeof key !== "string") return null;
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": integGsiPK(key) },
    Limit: 1,
  }));
  return strip((Items || [])[0] || null);
}

// Whole-record write (create, update and key rotation). GSI1PK is derived from integration.key, so
// a rotated key stops resolving and the new one resolves.
async function putIntegration(orgId, integration) {
  const item = {
    ...integration,
    PK: integPK(orgId),
    SK: integSK(integration.id),
    GSI1PK: integGsiPK(integration.key),
    GSI1SK: integSK(integration.id),
    type: "WIDGET",
    orgId,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Removes the page index (paginated) and then the integration itself.
async function deleteIntegration(orgId, id) {
  let lastKey;
  do {
    const page = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": pagePK(orgId, id) },
      ExclusiveStartKey: lastKey,
    }));
    for (const item of page.Items || []) {
      await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: item.PK, SK: item.SK } }));
    }
    lastKey = page.LastEvaluatedKey;
  } while (lastKey);
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: integPK(orgId), SK: integSK(id) } }));
}

// Atomic counter bump (issueCount += 1).
async function incrementIssueCount(orgId, id) {
  await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { PK: integPK(orgId), SK: integSK(id) },
    UpdateExpression: "SET issueCount = if_not_exists(issueCount, :zero) + :one",
    ExpressionAttributeValues: { ":zero": 0, ":one": 1 },
  }));
}

// ── Page index ──

// pointers: [{ pageKey, issueId, projectId, reporterId, pageUrl, hostOrigin, createdAt }]
// Same (pageKey, issueId) twice overwrites, like the Put it is.
async function putPagePointers(orgId, integrationId, pointers) {
  for (const p of pointers) {
    await docClient.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: pagePK(orgId, integrationId),
        SK: pageSK(p.pageKey, p.issueId),
        type: "WIDGETPAGE",
        orgId,
        integrationId,
        issueId: p.issueId,
        projectId: p.projectId,
        reporterId: p.reporterId || null,
        pageKey: p.pageKey,
        pageUrl: p.pageUrl || null,
        hostOrigin: p.hostOrigin || null,
        createdAt: p.createdAt,
      },
    }));
  }
}

// Pointers under any of the page keys, in page-key order then SK order, one per issue.
async function listPagePointers(orgId, integrationId, pageKeys) {
  const seen = new Map();
  for (const pageKey of pageKeys) {
    const { Items } = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": pagePK(orgId, integrationId),
        ":sk": `PAGE#${pageKey}#ISSUE#`,
      },
    }));
    for (const item of Items || []) if (!seen.has(item.issueId)) seen.set(item.issueId, strip(item));
  }
  return [...seen.values()];
}

// True when this integration ever wrote a pointer for the issue.
async function issueBelongsToIntegration(orgId, integrationId, issueId) {
  let lastKey;
  do {
    const page = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      FilterExpression: "issueId = :iid",
      ExpressionAttributeValues: { ":pk": pagePK(orgId, integrationId), ":iid": issueId },
      ExclusiveStartKey: lastKey,
    }));
    if ((page.Items || []).length) return true;
    lastKey = page.LastEvaluatedKey;
  } while (lastKey);
  return false;
}

module.exports = {
  listIntegrations,
  getIntegration,
  getIntegrationByKey,
  putIntegration,
  deleteIntegration,
  incrementIssueCount,
  putPagePointers,
  listPagePointers,
  issueBelongsToIntegration,
};
