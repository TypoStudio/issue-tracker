// accountRepo (DynamoDB implementation) — CRM Accounts (companies) and Contacts. Stored in the
// org table (DYNAMODB_ORG_TABLE).
//   PK=ORG#<orgId>#ACCOUNT, SK=ACCOUNT#<id>                    — the Account
//   PK=ORG#<orgId>#ACCOUNT, SK=ACCOUNT#<id>#CONTACT#<cid>      — its Contacts (same partition)
// Listing accounts is a single Query on the PK; contacts use begins_with(SK, "ACCOUNT#<id>#CONTACT#").
// The ORG#<orgId># prefix means these rows are picked up automatically by the org hard-delete
// cascade (the prefix scan over orgRepo.ORG_SCOPED_TABLES).
//
// Interface contract: Dynamo-internal keys such as PK/SK are stripped on return, while the
// orgId/accountId domain identifiers are preserved.
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
} = require("@aws-sdk/lib-dynamodb");
const crypto = require("crypto");
const docClient = require("../../config/dynamodb");
const { matchesContact } = require("../../utils/contactMatch");

const TABLE = process.env.DYNAMODB_ORG_TABLE || "IssueOrg";
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

const accountPk = (orgId) => `ORG#${orgId}#ACCOUNT`;
const accountSk = (id) => `ACCOUNT#${id}`;
const contactSkPrefix = (accountId) => `ACCOUNT#${accountId}#CONTACT#`;
const contactSk = (accountId, cid) => `${contactSkPrefix(accountId)}${cid}`;

function strip(item) {
  if (!item) return item;
  const { PK, SK, ...rest } = item;
  return rest;
}

// Partial patch SET (updatedAt is automatic, immutable keys are protected).
const IMMUTABLE = new Set(["PK", "SK", "id", "orgId", "accountId", "createdAt", "updatedAt"]);
async function applyUpdate(key, patch) {
  const sets = [];
  const values = {};
  const names = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (IMMUTABLE.has(k)) continue;
    sets.push(`#${k} = :${k}`);
    values[`:${k}`] = v;
    names[`#${k}`] = k;
  }
  sets.push("#updatedAt = :updatedAt");
  values[":updatedAt"] = now();
  names["#updatedAt"] = "updatedAt";
  const res = await docClient.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: key,
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ReturnValues: "ALL_NEW",
    })
  );
  return res.Attributes || null;
}

// ── Account ──────────────────────────────────────────────────────────────────
async function createAccount(orgId, account) {
  const id = account.id || uuid();
  const ts = now();
  const item = {
    PK: accountPk(orgId),
    SK: accountSk(id),
    id,
    orgId,
    name: account.name,
    memo: account.memo || "",
    serviceTypes: Array.isArray(account.serviceTypes) ? account.serviceTypes : [],
    createdBy: account.createdBy || null,
    // Set by an .itk import, so undoing it can find what it made.
    ...(account.importedFrom ? { importedFrom: account.importedFrom } : {}),
    createdAt: ts,
    updatedAt: ts,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function getAccount(orgId, id) {
  const { Item } = await docClient.send(
    new GetCommand({ TableName: TABLE, Key: { PK: accountPk(orgId), SK: accountSk(id) } })
  );
  return Item ? strip(Item) : null;
}

async function updateAccount(orgId, id, updates) {
  const attrs = await applyUpdate({ PK: accountPk(orgId), SK: accountSk(id) }, updates);
  return attrs ? strip(attrs) : null;
}

// Deleting an account also removes its contacts (they live in the same partition).
async function deleteAccount(orgId, id) {
  const contacts = await listContacts(orgId, id);
  await Promise.all(
    contacts.map((c) =>
      docClient.send(
        new DeleteCommand({ TableName: TABLE, Key: { PK: accountPk(orgId), SK: contactSk(id, c.id) } })
      )
    )
  );
  await docClient.send(
    new DeleteCommand({ TableName: TABLE, Key: { PK: accountPk(orgId), SK: accountSk(id) } })
  );
}

// Account list: Query the whole partition, then drop contacts (SKs containing #CONTACT#).
async function listAccounts(orgId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": accountPk(orgId) },
    })
  );
  return (Items || []).filter((i) => !String(i.SK).includes("#CONTACT#")).map(strip);
}

// ── Contact ──────────────────────────────────────────────────────────────────
async function createContact(orgId, accountId, contact) {
  const id = contact.id || uuid();
  const ts = now();
  const item = {
    PK: accountPk(orgId),
    SK: contactSk(accountId, id),
    id,
    accountId,
    orgId,
    name: contact.name,
    phone: contact.phone || "",
    phones: Array.isArray(contact.phones) ? contact.phones : (contact.phone ? [contact.phone] : []),
    email: contact.email || "",
    memo: contact.memo || "",
    ...(contact.importedFrom ? { importedFrom: contact.importedFrom } : {}),
    createdAt: ts,
    updatedAt: ts,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return strip(item);
}

async function listContacts(orgId, accountId) {
  const { Items } = await docClient.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": accountPk(orgId), ":sk": contactSkPrefix(accountId) },
    })
  );
  return (Items || []).map(strip);
}

/**
 * Reverse lookup across the whole org: phone number, contact name or e-mail → [{ contact, account }]
 * where account is { id, name }. Accounts and their contacts share one partition, so a Query of it
 * plus an in-memory filter answers this — no secondary index is needed.
 *
 * The Query is paged to the end: Dynamo stops at 1 MB per page, and a silently truncated tail here
 * reads on screen as "that customer is not registered", which is the one answer a reverse lookup
 * must never give wrongly.
 */
async function searchContacts(orgId, q) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": accountPk(orgId) },
        ExclusiveStartKey,
      })
    );
    items.push(...(res.Items || []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  const accounts = new Map();
  const contacts = [];
  for (const item of items) {
    if (String(item.SK).includes("#CONTACT#")) contacts.push(item);
    else accounts.set(item.id, item);
  }
  return contacts
    .filter((c) => matchesContact(c, q))
    .map((c) => {
      const acc = accounts.get(c.accountId);
      return { contact: strip(c), account: { id: c.accountId, name: (acc && acc.name) || "" } };
    });
}

// Accounts and contacts one .itk import created, for undoing it. One partition holds both.
async function listImported(orgId, importId) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await docClient.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: "PK = :pk",
        FilterExpression: "importedFrom.importId = :iid",
        ExpressionAttributeValues: { ":pk": accountPk(orgId), ":iid": importId },
        ExclusiveStartKey,
      })
    );
    items.push(...(res.Items || []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const isContact = (i) => String(i.SK).includes("#CONTACT#");
  return { accounts: items.filter((i) => !isContact(i)).map(strip), contacts: items.filter(isContact).map(strip) };
}

async function updateContact(orgId, accountId, contactId, updates) {
  const attrs = await applyUpdate(
    { PK: accountPk(orgId), SK: contactSk(accountId, contactId) },
    updates
  );
  return attrs ? strip(attrs) : null;
}

async function deleteContact(orgId, accountId, contactId) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: accountPk(orgId), SK: contactSk(accountId, contactId) },
    })
  );
}

module.exports = {
  createAccount,
  getAccount,
  updateAccount,
  deleteAccount,
  listAccounts,
  createContact,
  listContacts,
  searchContacts,
  listImported,
  updateContact,
  deleteContact,
};
