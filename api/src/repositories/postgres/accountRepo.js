// accountRepo (PostgreSQL implementation) — CRM Accounts (companies) and Contacts.
//   accounts  → owned by an org (org_id FK → orgs ON DELETE CASCADE). name/memo are first-class
//               columns, everything else lives in the data jsonb.
//   contacts  → owned by an account (account_id FK → accounts ON DELETE CASCADE).
//               name/phone/email are first-class columns.
// A hard org delete cascades through orgs → accounts → contacts automatically, matching dynamo's
// ORG# prefix scan.
//
// Interface contract (same as dynamo): inputs and outputs are domain objects, and orgId/accountId
// are preserved.
"use strict";

const knex = require("./pool");
const crypto = require("crypto");
const { matchesContact } = require("../../utils/contactMatch");

const uuid = () => crypto.randomUUID();
function toIso(v) {
  return v instanceof Date ? v.toISOString() : v || null;
}

// ── Account mapping ──
function rowToAccount(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    memo: row.memo || "",
    serviceTypes: Array.isArray(data.serviceTypes) ? data.serviceTypes : [],
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

const ACCOUNT_IMMUTABLE = new Set(["id", "orgId", "createdAt", "updatedAt"]);
function splitAccountUpdate(patch) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (ACCOUNT_IMMUTABLE.has(k)) continue;
    if (k === "name") cols.name = v;
    else if (k === "memo") cols.memo = v;
    else extra[k] = v;
  }
  return { cols, extra };
}

async function createAccount(orgId, account) {
  const id = account.id || uuid();
  const extra = {};
  for (const [k, v] of Object.entries(account || {})) {
    if (["id", "orgId", "name", "memo", "createdAt", "updatedAt"].includes(k)) continue;
    extra[k] = v;
  }
  const [row] = await knex("accounts")
    .insert({
      id,
      org_id: orgId,
      name: account.name,
      memo: account.memo || null,
      data: JSON.stringify(extra),
    })
    .returning("*");
  return rowToAccount(row);
}

async function getAccount(orgId, id) {
  const row = await knex("accounts").where({ id, org_id: orgId }).first();
  return rowToAccount(row || null);
}

async function listAccounts(orgId) {
  const rows = await knex("accounts").where({ org_id: orgId }).orderBy("name");
  return rows.map(rowToAccount);
}

async function updateAccount(orgId, id, updates) {
  const { cols, extra } = splitAccountUpdate(updates);
  cols.updated_at = knex.fn.now();
  const hasExtra = Object.keys(extra).length > 0;
  const updateObj = hasExtra
    ? { ...cols, data: knex.raw("data || ?::jsonb", [JSON.stringify(extra)]) }
    : cols;
  const [row] = await knex("accounts")
    .where({ id, org_id: orgId })
    .update(updateObj)
    .returning("*");
  return rowToAccount(row || null);
}

async function deleteAccount(orgId, id) {
  // contacts are cleaned up automatically by the FK ON DELETE CASCADE.
  await knex("accounts").where({ id, org_id: orgId }).delete();
}

// ── Contact mapping ──
function rowToContact(row) {
  if (!row) return null;
  const data = row.data || {};
  return {
    ...data,
    id: row.id,
    accountId: row.account_id,
    orgId: row.org_id,
    name: row.name,
    phone: row.phone || "",
    email: row.email || "",
    memo: data.memo || "",
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

const CONTACT_IMMUTABLE = new Set(["id", "accountId", "orgId", "createdAt", "updatedAt"]);
function splitContactUpdate(patch) {
  const cols = {};
  const extra = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (CONTACT_IMMUTABLE.has(k)) continue;
    if (k === "name") cols.name = v;
    else if (k === "phone") cols.phone = v || null;
    else if (k === "email") cols.email = v || null;
    else extra[k] = v;
  }
  return { cols, extra };
}

async function createContact(orgId, accountId, contact) {
  const id = contact.id || uuid();
  const extra = {};
  for (const [k, v] of Object.entries(contact || {})) {
    if (["id", "accountId", "orgId", "name", "phone", "email", "createdAt", "updatedAt"].includes(k))
      continue;
    extra[k] = v;
  }
  const [row] = await knex("contacts")
    .insert({
      id,
      account_id: accountId,
      org_id: orgId,
      name: contact.name,
      phone: contact.phone || null,
      email: contact.email || null,
      data: JSON.stringify(extra),
    })
    .returning("*");
  return rowToContact(row);
}

async function listContacts(orgId, accountId) {
  const rows = await knex("contacts")
    .where({ org_id: orgId, account_id: accountId })
    .orderBy("name");
  return rows.map(rowToContact);
}

/**
 * Reverse lookup across the whole org: phone number, contact name or e-mail → [{ contact, account }]
 * where account is { id, name }. The org's contacts are joined to their company in SQL and the match
 * itself is the shared pure predicate rather than a SQL LIKE — phone numbers are stored as typed
 * (hyphens, spaces, +82) and the `phones` list lives in the data jsonb, so normalizing in SQL would
 * be a second, drifting copy of the rule dynamo uses.
 */
async function searchContacts(orgId, q) {
  const rows = await knex("contacts as c")
    .join("accounts as a", "a.id", "c.account_id")
    .where("c.org_id", orgId)
    .andWhere("a.org_id", orgId)
    .select("c.*", knex.ref("a.name").as("acc_name"))
    .orderBy("c.name");
  const out = [];
  for (const row of rows) {
    const contact = rowToContact(row);
    if (matchesContact(contact, q)) {
      out.push({ contact, account: { id: row.account_id, name: row.acc_name || "" } });
    }
  }
  return out;
}

// Accounts and contacts one .itk import created, for undoing it.
async function listImported(orgId, importId) {
  const [accounts, contacts] = await Promise.all([
    knex("accounts").where({ org_id: orgId }).whereRaw("data->'importedFrom'->>'importId' = ?", [importId]),
    knex("contacts").where({ org_id: orgId }).whereRaw("data->'importedFrom'->>'importId' = ?", [importId]),
  ]);
  return { accounts: accounts.map(rowToAccount), contacts: contacts.map(rowToContact) };
}

async function updateContact(orgId, accountId, contactId, updates) {
  const { cols, extra } = splitContactUpdate(updates);
  cols.updated_at = knex.fn.now();
  const hasExtra = Object.keys(extra).length > 0;
  const updateObj = hasExtra
    ? { ...cols, data: knex.raw("data || ?::jsonb", [JSON.stringify(extra)]) }
    : cols;
  const [row] = await knex("contacts")
    .where({ id: contactId, org_id: orgId, account_id: accountId })
    .update(updateObj)
    .returning("*");
  return rowToContact(row || null);
}

async function deleteContact(orgId, accountId, contactId) {
  await knex("contacts")
    .where({ id: contactId, org_id: orgId, account_id: accountId })
    .delete();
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
