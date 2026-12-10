// mentionRepo (DynamoDB implementation) — data access for the forward/reverse mention index
// in the ISSUES table only. Orchestration (text parsing, diffing, the syncMentions flow)
// stays in the service.
//
// Table: DYNAMODB_ISSUES_TABLE  fallback IssueItems
//
// Key patterns:
//   Forward: PK=ORG#<orgId>#MSRC#<srcProjectId>#<srcIssueId>  SK=TGT#<targetCode>#<scope>
//   Reverse: PK=ORG#<orgId>#MENTION#<targetCode>              SK=SRC#<srcProjectId>#<srcIssueId>#<scope>
//
// Interface contract: PK/SK are never exposed. Inputs and outputs are domain objects.
// upsertPair / deletePair keep both directions in sync, writing them together via Promise.all.

const { PutCommand, QueryCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

// ── Key helpers (internal only) ───────────────────────────────────────────────
const srcPK = (orgId, projectId, issueId) =>
  `ORG#${orgId}#MSRC#${projectId}#${issueId}`;
const tgtPK = (orgId, targetCode) =>
  `ORG#${orgId}#MENTION#${targetCode}`;

// Strip Dynamo-internal keys from the returned object (keeps the domain boundary).
function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Raw forward lookup — includes PK/SK. Internal use only.
async function _listFromSourceRaw(orgId, projectId, issueId, scope) {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": srcPK(orgId, projectId, issueId),
        ":sk": "TGT#",
      },
    })
  );
  let items = result.Items || [];
  if (scope) items = items.filter((it) => it.scope === scope);
  return items;
}

// ── Public methods ────────────────────────────────────────────────────────────

// Forward mention list for a source issue. Filtered when scope is given. No PK/SK.
async function listFromSource(orgId, projectId, issueId, scope) {
  return (await _listFromSourceRaw(orgId, projectId, issueId, scope)).map(strip);
}

// Reverse mention list for a target code. No PK/SK.
async function listReverse(orgId, targetCode) {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": tgtPK(orgId, targetCode),
        ":sk": "SRC#",
      },
    })
  );
  return (result.Items || []).map(strip);
}

// Put the forward and reverse records together via Promise.all.
// mentionData: { sourceProjectId, sourceIssueId, sourceCode, targetCode, scope }
async function upsertPair(orgId, { sourceProjectId, sourceIssueId, sourceCode, targetCode, scope }) {
  const now = new Date().toISOString();
  const fwd = {
    PK: srcPK(orgId, sourceProjectId, sourceIssueId),
    SK: `TGT#${targetCode}#${scope}`,
    orgId,
    sourceProjectId,
    sourceIssueId,
    sourceCode,
    targetCode,
    scope,
    createdAt: now,
  };
  const rev = {
    PK: tgtPK(orgId, targetCode),
    SK: `SRC#${sourceProjectId}#${sourceIssueId}#${scope}`,
    orgId,
    sourceProjectId,
    sourceIssueId,
    sourceCode,
    targetCode,
    scope,
    createdAt: now,
  };
  await Promise.all([
    docClient.send(new PutCommand({ TableName: TABLE, Item: fwd })),
    docClient.send(new PutCommand({ TableName: TABLE, Item: rev })),
  ]);
}

// Delete the forward and reverse records together via Promise.all.
// mentionData: { sourceProjectId, sourceIssueId, targetCode, scope }
async function deletePair(orgId, { sourceProjectId, sourceIssueId, targetCode, scope }) {
  await Promise.all([
    docClient.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: {
          PK: srcPK(orgId, sourceProjectId, sourceIssueId),
          SK: `TGT#${targetCode}#${scope}`,
        },
      })
    ),
    docClient.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: {
          PK: tgtPK(orgId, targetCode),
          SK: `SRC#${sourceProjectId}#${sourceIssueId}#${scope}`,
        },
      })
    ),
  ]);
}

module.exports = {
  listFromSource,
  listReverse,
  upsertPair,
  deletePair,
};
