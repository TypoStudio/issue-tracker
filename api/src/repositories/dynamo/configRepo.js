// configRepo (DynamoDB implementation) — data access for the CONFIG table only.
// Four SK kinds: status options (STATUS#), type options (TYPE#), resolution options (RESOLUTION#)
// and custom field definitions (CUSTOMFIELD#).
//
// Table: DYNAMODB_CONFIG_TABLE (falling back to IssueConfig)
//   org-scoped:   PK=ORG#<orgId>#CONFIG
//   legacy global: PK=CONFIG        (when orgId is falsy)
//
// Interface contract: PK/SK are never exposed.
// Inputs are domain objects, and outputs are domain objects with PK/SK stripped.
// Deciding between global and org scope is the service's job; the repo only derives the key pattern from the orgId it is given.

"use strict";

const {
  PutCommand,
  GetCommand,
  QueryCommand,
  DeleteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../../config/dynamodb");

const TABLE = process.env.DYNAMODB_CONFIG_TABLE || "IssueConfig";

// A truthy orgId means org-scoped, a falsy one means legacy global.
const pk = (orgId) => (orgId ? `ORG#${orgId}#CONFIG` : "CONFIG");

function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// ─── Status Options ───────────────────────────────────────────────────────────

async function listStatuses(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "STATUS#" },
    })
  );
  return (Items || []).map(strip);
}

// statusObj: { key, label, color, order?, category?, pausesSla? }
async function putStatus(orgId, statusObj) {
  const { key, label, color, order, category, pausesSla } = statusObj;
  const item = { PK: pk(orgId), SK: `STATUS#${key}`, key, label, color };
  if (order !== undefined) item.order = order;
  if (category !== undefined) item.category = category;
  if (pausesSla !== undefined) item.pausesSla = pausesSla;
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteStatus(orgId, key) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId), SK: `STATUS#${key}` },
    })
  );
}

// ─── Type Options ─────────────────────────────────────────────────────────────

async function listTypes(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "TYPE#" },
    })
  );
  return (Items || []).map(strip);
}

// typeObj: { key, label, color, order? }
async function putType(orgId, typeObj) {
  const { key, label, color, order } = typeObj;
  const item = { PK: pk(orgId), SK: `TYPE#${key}`, key, label, color };
  if (order !== undefined) item.order = order;
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteType(orgId, key) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId), SK: `TYPE#${key}` },
    })
  );
}

// ─── Resolution Options ───────────────────────────────────────────────────────
// The resolution (해결상태) answers "how did this end", a separate axis from status. Same shape as type options.

async function listResolutions(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "RESOLUTION#" },
    })
  );
  return (Items || []).map(strip);
}

// resolutionObj: { key, label, color, order? }
async function putResolution(orgId, resolutionObj) {
  const { key, label, color, order } = resolutionObj;
  const item = { PK: pk(orgId), SK: `RESOLUTION#${key}`, key, label, color };
  if (order !== undefined) item.order = order;
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteResolution(orgId, key) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId), SK: `RESOLUTION#${key}` },
    })
  );
}

// ─── Custom Fields ────────────────────────────────────────────────────────────

async function getCustomField(orgId, key) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId), SK: `CUSTOMFIELD#${key}` },
    })
  );
  return Item ? strip(Item) : null;
}

async function listCustomFields(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "CUSTOMFIELD#" },
    })
  );
  return (Items || []).map(strip);
}

// domainItem: the domain object without PK/SK. The repo attaches them on write.
async function putCustomField(orgId, domainItem) {
  const item = {
    ...domainItem,
    PK: pk(orgId),
    SK: `CUSTOMFIELD#${domainItem.key}`,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function deleteCustomField(orgId, key) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(orgId), SK: `CUSTOMFIELD#${key}` },
    })
  );
}

// ─── Email Templates ────────────────────────────────────────────────────────
// Body, per language : SK=EMAILTPL#<key>#<lang>
// Send on/off        : SK=EMAILTPLENABLED#<key>   (per template, language-independent)
// The key scheme matches the legacy emailTemplateService, so dynamo is unchanged.

const tplSk = (key, lang) => `EMAILTPL#${key}#${lang}`;
const tplEnabledSk = (key) => `EMAILTPLENABLED#${key}`;

// Reads the send on/off row, returning { templateKey, enabled, updatedAt } or null. Global-versus-org is the service's call.
async function getEmailTemplateEnabled(orgId, key) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: tplEnabledSk(key) } })
  );
  return Item ? strip(Item) : null;
}

// Upserts the send on/off setting. updatedAt is filled in by the repo.
async function setEmailTemplateEnabled(orgId, key, enabled) {
  const item = {
    PK: pk(orgId),
    SK: tplEnabledSk(key),
    templateKey: key,
    enabled: enabled !== false,
    updatedAt: new Date().toISOString(),
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// Reads one template body, returning { templateKey, lang, subject, html, text, updatedAt } or null.
async function getEmailTemplate(orgId, key, lang) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: tplSk(key, lang) } })
  );
  return Item ? strip(Item) : null;
}

// Lists every body row across languages, excluding the send on/off rows.
async function listEmailTemplates(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "EMAILTPL#" },
    })
  );
  return (Items || []).map(strip);
}

// Upserts a body. With overwrite=false it writes only when absent, which makes seeding idempotent.
// Returns the domain object when written, or null when skipped because it already existed. updatedAt is filled in by the repo.
async function putEmailTemplate(orgId, key, lang, fields, { overwrite = true } = {}) {
  const { subject, html, text } = fields || {};
  const item = {
    PK: pk(orgId),
    SK: tplSk(key, lang),
    templateKey: key,
    lang,
    subject: subject ?? "",
    html: html ?? "",
    text: text ?? "",
    updatedAt: new Date().toISOString(),
  };
  try {
    await docClient.send(
      new PutCommand({
        TableName: TABLE,
        Item: item,
        ...(overwrite ? {} : { ConditionExpression: "attribute_not_exists(PK)" }),
      })
    );
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
  return strip(item);
}

async function deleteEmailTemplate(orgId, key, lang) {
  await docClient.send(
    new DeleteCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: tplSk(key, lang) } })
  );
}

// ─── Mail Config ──────────────────────────────────────────────────────────────
// The single mail-delivery setting for the global or org scope, under a fixed SK. smtpPassEnc arrives already encrypted by the service.

const MAIL_SK = "MAILTRANSPORT#global";

async function getMailConfig(orgId) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: MAIL_SK } })
  );
  return Item ? strip(Item) : null;
}

// row: the domain object without PK/SK, including smtpPassEnc and updatedAt. The repo only attaches the keys.
async function putMailConfig(orgId, row) {
  const item = { ...row, PK: pk(orgId), SK: MAIL_SK };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

// ─── Taxonomies (CRM classification) ──────────────────────────────────────────
// SK=TAXONOMY#<key>. The whole definition (label, levels, items) is stored as item attributes.
async function listTaxonomies(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": pk(orgId), ":sk": "TAXONOMY#" },
    })
  );
  return (Items || []).map(strip);
}

async function getTaxonomy(orgId, key) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: `TAXONOMY#${key}` } })
  );
  return Item ? strip(Item) : null;
}

// item: { key, label, levels, items }. Put semantics — an existing entry is overwritten — with an automatic updatedAt.
async function putTaxonomy(orgId, item) {
  const record = {
    ...item,
    PK: pk(orgId),
    SK: `TAXONOMY#${item.key}`,
    updatedAt: new Date().toISOString(),
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: record }));
  return strip(record);
}

async function deleteTaxonomy(orgId, key) {
  await docClient.send(
    new DeleteCommand({ TableName: TABLE, Key: { PK: pk(orgId), SK: `TAXONOMY#${key}` } })
  );
}

module.exports = {
  // Status Options
  listStatuses,
  putStatus,
  deleteStatus,
  // Taxonomies (CRM)
  listTaxonomies,
  getTaxonomy,
  putTaxonomy,
  deleteTaxonomy,
  // Type Options
  listTypes,
  putType,
  deleteType,
  // Resolution Options
  listResolutions,
  putResolution,
  deleteResolution,
  // Custom Fields
  getCustomField,
  listCustomFields,
  putCustomField,
  deleteCustomField,
  // Email Templates
  getEmailTemplateEnabled,
  setEmailTemplateEnabled,
  getEmailTemplate,
  listEmailTemplates,
  putEmailTemplate,
  deleteEmailTemplate,
  // Mail Config
  getMailConfig,
  putMailConfig,
};
