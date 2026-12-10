// pluginRepo (DynamoDB implementation) — org plugin installs and agent-built drafts (IST-60).
// Data access only: manifest validation, permission approval and audience checks live in pluginService.
//
// Table: DYNAMODB_ISSUES_TABLE (fallback IssueItems)
//   PK = ORG#<orgId>#PLUGIN               SK = PLUGIN#<pluginId>   install record
//   PK = ORG#<orgId>#PLUGINDRAFT          SK = DRAFT#<pluginId>    agent-built draft (pages in S3)
//
// Every key starts with ORG#<orgId>#, so an org hard delete sweeps them with everything else.
"use strict";

const { PutCommand, GetCommand, QueryCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";

const pluginPk = (orgId) => `ORG#${orgId}#PLUGIN`;
const pluginSk = (id) => `PLUGIN#${id}`;

function strip(item) {
  if (!item) return null;
  const { PK, SK, ...rest } = item;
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

async function listPlugins(orgId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": pluginPk(orgId), ":sk": "PLUGIN#" },
  });
  return items.map(strip);
}

async function getPlugin(orgId, id) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE, Key: { PK: pluginPk(orgId), SK: pluginSk(id) },
  }));
  return strip(Item);
}

// Whole-record write: the service always reads, modifies and writes the full install record.
async function putPlugin(orgId, plugin) {
  const item = { ...plugin, orgId, PK: pluginPk(orgId), SK: pluginSk(plugin.id) };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deletePlugin(orgId, id) {
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: pluginPk(orgId), SK: pluginSk(id) } }));
}

const draftPk = (orgId) => `ORG#${orgId}#PLUGINDRAFT`;
const draftSk = (id) => `DRAFT#${id}`;

async function listDrafts(orgId) {
  const items = await queryAll({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": draftPk(orgId) },
  });
  return items.map(strip);
}

async function getDraft(orgId, id) {
  const { Item } = await docClient.send(new GetCommand({ TableName: TABLE, Key: { PK: draftPk(orgId), SK: draftSk(id) } }));
  return strip(Item);
}

async function putDraft(orgId, draft) {
  const item = { ...draft, orgId, PK: draftPk(orgId), SK: draftSk(draft.id) };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteDraft(orgId, id) {
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: draftPk(orgId), SK: draftSk(id) } }));
}

module.exports = { listDrafts, getDraft, putDraft, deleteDraft, listPlugins, getPlugin, putPlugin, deletePlugin };
