// issueLinkRepo (DynamoDB implementation) — data access for the ISSUES table's issue-link (LINK) records only.
// Orchestration — validating link types (blocks, duplicates and so on), deriving the inverse relation,
// preventing self-links and cycles, permissions, activity logging and webhooks — stays in issueLinkService. This file is pure CRUD, queries and the paired bidirectional write.
//
// Table: DYNAMODB_ISSUES_TABLE (falling back to IssueItems)
//   The forward and reverse records share the same scheme:
//   PK     = ORG#<orgId>#PROJECT#<projectId>
//   SK     = ISSUE#<issueId>#LINK#<linkId>
//   GSI1PK = ORG#<orgId>#LINKTARGET#<targetIssueId>   (internal links only)
//   GSI1SK = LINK#<linkId>
//
// Interface contract: Dynamo-internal keys such as PK/SK are never exposed — they are stripped on return.
// Domain identifiers (id, orgId, projectId, issueId, targetCode, relation and so on) are kept.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
  BatchWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const GSI1 = "GSI1";

const now = () => new Date().toISOString();

// ── Key helpers (repo-internal only) ──
const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const linkSK = (issueId, linkId) => `ISSUE#${issueId}#LINK#${linkId}`;
const targetGsiPK = (orgId, targetIssueId) => `ORG#${orgId}#LINKTARGET#${targetIssueId}`;

// Removes Dynamo-internal keys from the returned object to keep the domain boundary — just PK/SK, as in issueRepo.
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Keys a client may not touch on update. GSI keys are derived and managed by the repo.
const IMMUTABLE = new Set([
  "PK", "SK", "id", "orgId", "projectId", "issueId", "type", "createdAt",
  "GSI1PK", "GSI1SK",
]);

// Turns a domain link object into a storable item by attaching the PK/SK/GSI and type keys.
// link: { id, projectId, issueId, relation, targetProjectId, targetIssueId,
//         targetCode, externalRef, resolvedAt, createdAt, createdBy }
function toItem(orgId, link) {
  const item = {
    ...link,
    PK: pk(orgId, link.projectId),
    SK: linkSK(link.issueId, link.id),
    type: "LINK",
    orgId,
  };
  // Only internal links, where the target issue exists, are indexed into the LINKTARGET# reverse GSI.
  if (link.targetIssueId) {
    item.GSI1PK = targetGsiPK(orgId, link.targetIssueId);
    item.GSI1SK = `LINK#${link.id}`;
  }
  return item;
}

// ── CRUD ──

// Writes the forward link, and optionally the reverse one, together in a BatchWrite. The inverse exists only for internal links.
// Both forward and inverse are domain link objects. Returns the stripped forward item.
async function create(orgId, forward, inverse = null) {
  const forwardItem = toItem(orgId, forward);
  const items = [forwardItem];
  if (inverse) items.push(toItem(orgId, inverse));

  await docClient.send(new BatchWriteCommand({
    RequestItems: {
      [TABLE]: items.map((Item) => ({ PutRequest: { Item } })),
    },
  }));
  return strip(forwardItem);
}

// Every link for one issue, via begins_with ISSUE#<id>#LINK#.
async function listByIssue(orgId, projectId, issueId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": pk(orgId, projectId),
      ":sk": `ISSUE#${issueId}#LINK#`,
    },
  }));
  return (Items || []).map(strip);
}

async function get(orgId, projectId, issueId, linkId) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: linkSK(issueId, linkId) },
  }));
  return Item ? strip(Item) : null;
}

// Partial patch SET: automatic updatedAt and protected immutable keys. Returns the stripped ALL_NEW item.
async function update(orgId, projectId, issueId, linkId, patch) {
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

  const { Attributes } = await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: linkSK(issueId, linkId) },
    UpdateExpression: `SET ${sets.join(", ")}`,
    ExpressionAttributeValues: values,
    ExpressionAttributeNames: names,
    ReturnValues: "ALL_NEW",
  }));
  return strip(Attributes);
}

// Deletes the forward link, plus the reverse one for internal links. link is the domain link object being removed.
async function remove(orgId, link) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, link.projectId), SK: linkSK(link.issueId, link.id) },
  }));
  if (link.targetIssueId && link.targetProjectId) {
    await docClient.send(new DeleteCommand({
      TableName: TABLE,
      Key: {
        PK: pk(orgId, link.targetProjectId),
        SK: linkSK(link.targetIssueId, link.id),
      },
    }));
  }
}

// Reverse lookup through GSI1 of every link targeting a given issue, forward and reverse alike.
async function listByTarget(orgId, targetIssueId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": targetGsiPK(orgId, targetIssueId),
      ":sk": "LINK#",
    },
  }));
  return (Items || []).map(strip);
}

module.exports = {
  create,
  listByIssue,
  get,
  update,
  delete: remove,
  listByTarget,
};
