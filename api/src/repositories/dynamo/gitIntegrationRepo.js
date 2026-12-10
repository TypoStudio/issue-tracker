// gitIntegrationRepo (DynamoDB implementation) — git refs and org-level git integrations.
// Data access only: normalisation, secret/token encryption and provider calls live in gitIntegrationService.
//
// Storage scheme — DYNAMODB_ISSUES_TABLE (falling back to IssueItems), org-scoped, mirroring issueLinkRepo:
//   PK = ORG#<orgId>#PROJECT#<projectId>
//   GITREF      : SK = ISSUE#<issueId>#GITREF#<refId>          (project partition)
//   INTEGRATION : PK = ORG#<orgId>#GITINTEGRATION, SK = INTEGRATION#<id>  (org partition, mirroring global triggers)
//   → both sit under the ORG#<orgId># prefix, so the org hard-delete cascade clears them too.
//
// Integrations are looked up without an orgId when a webhook arrives with only an integrationId, so each one
// also carries GSI1PK=GITINTEGRATION#<id>, GSI1SK=INTEGRATION#<id> (the same reverse-index pattern as LINKTARGET#
// on issue links). GSI1PK is a uuid, so it is globally unique.
//
// Domain objects cross this boundary without PK/SK/GSI1PK/GSI1SK/type; the keys are derived on every write.
"use strict";

const { PutCommand, GetCommand, QueryCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const GSI1 = "GSI1";

// ── Key helpers ──
const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const refSK = (issueId, refId) => `ISSUE#${issueId}#GITREF#${refId}`;
const integPK = (orgId) => `ORG#${orgId}#GITINTEGRATION`;
const integSK = (id) => `INTEGRATION#${id}`;
const integGsiPK = (id) => `GITINTEGRATION#${id}`;

// Removes the physical keys and the type discriminator so only the domain object is returned.
function strip(item) {
  if (!item) return null;
  const { PK, SK, GSI1PK, GSI1SK, type, ...rest } = item;
  return rest;
}

async function queryAll(params) {
  const out = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(new QueryCommand({ ...params, ExclusiveStartKey }));
    out.push(...(res.Items || []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

// ── GITREF ──

async function listRefs(orgId, projectId, issueId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": pk(orgId, projectId),
      ":sk": `ISSUE#${issueId}#GITREF#`,
    },
  });
  return items.map(strip);
}

// Whole-record write (upsert by orgId, projectId, issueId and id). Returns the stored domain object.
async function putRef(ref) {
  const item = {
    PK: pk(ref.orgId, ref.projectId),
    SK: refSK(ref.issueId, ref.id),
    type: "GITREF",
    orgId: ref.orgId,
    projectId: ref.projectId,
    issueId: ref.issueId,
    id: ref.id,
    provider: ref.provider,
    kind: ref.kind,
    number: ref.number ?? null,
    sha: ref.sha || null,
    branch: ref.branch || null,
    url: ref.url || null,
    title: ref.title || null,
    state: ref.state || null,
    repo: ref.repo || null,
    createdAt: ref.createdAt,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteRef(orgId, projectId, issueId, refId) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: refSK(issueId, refId) },
  }));
}

// ── Integrations ──

async function getIntegration(orgId, id) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: integPK(orgId), SK: integSK(id) },
  }));
  return strip(Item);
}

// Reverse lookup with no orgId, used by webhooks: GSI1PK=GITINTEGRATION#<id>.
async function getIntegrationById(id) {
  if (!id) return null;
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": integGsiPK(id) },
    Limit: 1,
  }));
  return strip((Items && Items[0]) || null);
}

async function listIntegrations(orgId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": integPK(orgId),
      ":sk": "INTEGRATION#",
    },
  });
  return items.map(strip);
}

// Whole-record write. Index keys are always re-derived, which also repairs legacy records.
async function putIntegration(integration) {
  const { orgId, id } = integration;
  const item = {
    ...integration,
    PK: integPK(orgId),
    SK: integSK(id),
    GSI1PK: integGsiPK(id),
    GSI1SK: integSK(id),
    type: "GITINTEGRATION",
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteIntegration(orgId, id) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: integPK(orgId), SK: integSK(id) },
  }));
}

module.exports = {
  listRefs,
  putRef,
  deleteRef,
  getIntegration,
  getIntegrationById,
  listIntegrations,
  putIntegration,
  deleteIntegration,
};
