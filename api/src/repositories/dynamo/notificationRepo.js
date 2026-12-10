// notificationRepo (DynamoDB implementation) — data access for the NOTIFICATIONS table only.
// Supports both key patterns: V2 org-scoped (ORG#<orgId>#NOTIFY#<userId>) and legacy global
// (NOTIFY#<userId>).
//
// Table: DYNAMODB_NOTIFICATIONS_TABLE  fallback IssueNotifications
//
// Interface contract: PK/SK are never exposed. Inputs and outputs are domain objects.
// The markRead family does a raw internal lookup, uses PK/SK directly and strips the result
// before returning it.

const { PutCommand, QueryCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_NOTIFICATIONS_TABLE || "IssueNotifications";

// ── Key helpers ──────────────────────────────────────────────────────────────
const pkV2 = (orgId, userId) => `ORG#${orgId}#NOTIFY#${userId}`;
const pkLegacy = (userId) => `NOTIFY#${userId}`;

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Raw internal lookup — includes PK/SK. Used only by markRead / markAllRead.
async function _listRaw(pk, limit) {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk, ":sk": "NOTI#" },
      Limit: Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200),
      ScanIndexForward: false, // newest first
    })
  );
  return result.Items || [];
}

// ── V2 (Org-scoped) ──────────────────────────────────────────────────────────

// notiData: { id, createdAt, ... } — domain object built by the service. No PK/SK.
async function create(orgId, userId, notiData) {
  const item = {
    ...notiData,
    PK: pkV2(orgId, userId),
    SK: `NOTI#${notiData.createdAt}#${notiData.id}`,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function list(orgId, userId, limit = 50) {
  return (await _listRaw(pkV2(orgId, userId), limit)).map(strip);
}

async function getUnreadCount(orgId, userId) {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      FilterExpression: "#r = :false",
      ExpressionAttributeNames: { "#r": "read" },
      ExpressionAttributeValues: {
        ":pk": pkV2(orgId, userId),
        ":sk": "NOTI#",
        ":false": false,
      },
      Select: "COUNT",
    })
  );
  return result.Count || 0;
}

// notificationId: uuid. Looks up the SK internally and updates it. Returns null when not found.
async function markRead(orgId, userId, notificationId) {
  const raw = await _listRaw(pkV2(orgId, userId), 200);
  const noti = raw.find((n) => n.id === notificationId);
  if (!noti) return null;
  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: noti.PK, SK: noti.SK },
      UpdateExpression: "SET #r = :true",
      ExpressionAttributeNames: { "#r": "read" },
      ExpressionAttributeValues: { ":true": true },
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function markAllRead(orgId, userId) {
  const raw = await _listRaw(pkV2(orgId, userId), 200);
  for (const n of raw) {
    if (n.read) continue;
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: n.PK, SK: n.SK },
        UpdateExpression: "SET #r = :true",
        ExpressionAttributeNames: { "#r": "read" },
        ExpressionAttributeValues: { ":true": true },
      })
    );
  }
}

// ── Legacy global (NOTIFY#<userId>) ──────────────────────────────────────────

async function createLegacy(userId, notiData) {
  const item = {
    ...notiData,
    PK: pkLegacy(userId),
    SK: `NOTI#${notiData.createdAt}#${notiData.id}`,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function listLegacy(userId, limit = 50) {
  return (await _listRaw(pkLegacy(userId), limit)).map(strip);
}

async function getUnreadCountLegacy(userId) {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      FilterExpression: "#r = :false",
      ExpressionAttributeNames: { "#r": "read" },
      ExpressionAttributeValues: {
        ":pk": pkLegacy(userId),
        ":sk": "NOTI#",
        ":false": false,
      },
      Select: "COUNT",
    })
  );
  return result.Count || 0;
}

async function markReadLegacy(userId, notificationId) {
  const raw = await _listRaw(pkLegacy(userId), 200);
  const noti = raw.find((n) => n.id === notificationId);
  if (!noti) return null;
  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: noti.PK, SK: noti.SK },
      UpdateExpression: "SET #r = :true",
      ExpressionAttributeNames: { "#r": "read" },
      ExpressionAttributeValues: { ":true": true },
      ReturnValues: "ALL_NEW",
    })
  );
  return strip(Attributes);
}

async function markAllReadLegacy(userId) {
  const raw = await _listRaw(pkLegacy(userId), 200);
  for (const n of raw) {
    if (n.read) continue;
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: n.PK, SK: n.SK },
        UpdateExpression: "SET #r = :true",
        ExpressionAttributeNames: { "#r": "read" },
        ExpressionAttributeValues: { ":true": true },
      })
    );
  }
}

module.exports = {
  // V2 (org-scoped)
  create,
  list,
  getUnreadCount,
  markRead,
  markAllRead,
  // Legacy global
  createLegacy,
  listLegacy,
  getUnreadCountLegacy,
  markReadLegacy,
  markAllReadLegacy,
};
