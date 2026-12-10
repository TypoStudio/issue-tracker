// auditRepo (DynamoDB implementation) — data access for the user audit log only.
// Orchestration such as payload assembly, actor normalization and request-context
// extraction stays in auditService.
//
// Keys are unchanged (no Dynamo migration): inside the shared ACTIVITY table
//   PK = `USER#<userId>`  (userId = the subject of the history)
//   SK = `AUDIT#<isoTs>#<eventId>`
// The PK prefix keeps this naturally separate from issue activity (PK=ORG#…#PROJECT#…).
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed (strip).
const { PutCommand, QueryCommand, ScanCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ACTIVITY_TABLE || "IssueActivity";

const pk = (userId) => `USER#${userId}`;
const sk = (ts, eventId) => `AUDIT#${ts}#${eventId}`;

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

// entry: audit domain object (includes eventId, userId (the subject) and createdAt, no PK/SK).
// PK/SK are attached for the Put, and the domain object is returned with them stripped.
async function record(entry) {
  const item = {
    ...entry,
    PK: pk(entry.userId),
    SK: sk(entry.createdAt, entry.eventId),
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Audit history of one user (newest first). Returns { items, nextCursor }; cursor is the
// LastEvaluatedKey in base64.
async function listByUser(userId, { limit = 50, cursor } = {}) {
  const params = {
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": pk(userId), ":sk": "AUDIT#" },
    ScanIndexForward: false, // newest first
    Limit: Math.max(1, Math.min(200, parseInt(limit, 10) || 50)),
  };
  const ek = decodeCursor(cursor);
  if (ek) params.ExclusiveStartKey = ek;
  const r = await docClient.send(new QueryCommand(params));
  return { items: (r.Items || []).map(strip), nextCursor: encodeCursor(r.LastEvaluatedKey) };
}

// Paginate the audit log of all users, newest first (offset cursor).
// Org isolation:
//  - with orgId: events of that org (orgId matches) are included, org-less events only when
//    the subject is a member, and events of other orgs are excluded.
//  - without orgId: only the allowedUserIds (member) filter applies.
// Scan order is not chronological, so everything is collected, sorted by createdAt descending
// and then paged by offset.
async function listAll({ limit = 100, cursor, allowedUserIds, orgId } = {}) {
  const allow = allowedUserIds instanceof Set
    ? allowedUserIds
    : (Array.isArray(allowedUserIds) ? new Set(allowedUserIds) : null);
  const includeItem = (it) => {
    if (orgId) {
      if (it.orgId === orgId) return true;
      if (!it.orgId) return !allow || allow.has(it.userId);
      return false; // event of another org
    }
    return !allow || allow.has(it.userId);
  };
  const pageSize = Math.max(1, Math.min(500, parseInt(limit, 10) || 100));
  const MAX_COLLECT = 10000; // safety cap for memory and cost
  const params = {
    TableName: TABLE,
    FilterExpression: "begins_with(PK, :pkPrefix) AND begins_with(SK, :skPrefix)",
    ExpressionAttributeValues: { ":pkPrefix": "USER#", ":skPrefix": "AUDIT#" },
    Limit: 500,
  };
  const items = [];
  let last;
  do {
    if (last) params.ExclusiveStartKey = last;
    const r = await docClient.send(new ScanCommand(params));
    items.push(...(r.Items || []).filter(includeItem));
    last = r.LastEvaluatedKey;
  } while (last && items.length < MAX_COLLECT);
  if (last) console.warn(`[auditRepo.listAll] ${MAX_COLLECT}건 상한 도달 — 일부 오래된 이력이 잘릴 수 있음`);
  items.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  let offset = 0;
  if (cursor) {
    try { offset = Math.max(0, parseInt(JSON.parse(Buffer.from(cursor, "base64").toString()).off, 10) || 0); }
    catch { /* legacy or corrupted cursor → start from the beginning */ }
  }
  const top = items.slice(offset, offset + pageSize).map(strip);
  const nextOff = offset + pageSize;
  return {
    items: top,
    nextCursor: nextOff < items.length ? Buffer.from(JSON.stringify({ off: nextOff })).toString("base64") : null,
  };
}

// Number of audit events that happened in one org (orgId matches; global/account events excluded).
async function countByOrg(orgId) {
  let count = 0, ExclusiveStartKey;
  do {
    const r = await docClient.send(new ScanCommand({
      TableName: TABLE,
      FilterExpression: "begins_with(SK, :sk) AND orgId = :o",
      ExpressionAttributeValues: { ":sk": "AUDIT#", ":o": orgId },
      Select: "COUNT",
      ExclusiveStartKey,
    }));
    count += r.Count || 0;
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return count;
}

module.exports = { record, listByUser, listAll, countByOrg };
