// accountService — orchestration for CRM Accounts (companies) and Contacts.
// Data access is delegated to accountRepo (the backend abstraction); this layer only handles
// duplicate names (409), the delete guard (409 when issues still reference the record) and validation.
const { getRepos } = require("../repositories");
const { t } = require("../i18n");
const { maskContact, maskContacts } = require("./privacyMask");

const accountRepo = () => getRepos().accountRepo;

function badRequest(key) { const e = new Error(t(key)); e.statusCode = 400; return e; }
function notFound(key) { const e = new Error(t(key)); e.statusCode = 404; return e; }
function conflict(key) { const e = new Error(t(key)); e.statusCode = 409; return e; }

const norm = (s) => (s || "").trim();

// A contact keeps multiple phone numbers (phones). The singular phone field is kept in sync with
// the primary number (phones[0]) so existing data and existing response consumers (lists, ticket
// views) keep working unchanged.
function normalizeContactPhones(patch) {
  const hasPhones = Array.isArray(patch.phones);
  if (!hasPhones && patch.phone === undefined) return patch;
  const list = hasPhones ? patch.phones : [patch.phone];
  const phones = [...new Set(list.map((p) => norm(p)).filter(Boolean))];
  return { ...patch, phones, phone: phones[0] || "" };
}

async function listAccounts(orgId, keyword) {
  const all = await accountRepo().listAccounts(orgId);
  if (!keyword) return all;
  const kw = String(keyword).toLowerCase();
  return all.filter((a) => String(a.name || "").toLowerCase().includes(kw));
}

/**
 * A company plus its contact list. The contact list is personal data in bulk, so it comes back
 * masked unless the caller asked to reveal it — and the reveal is audited by the controller.
 * `contactsMasked` lets the client show the reveal action rather than guessing from the stars.
 */
async function getAccount(orgId, id, { reveal = false } = {}) {
  const account = await accountRepo().getAccount(orgId, id);
  if (!account) return null;
  const contacts = await accountRepo().listContacts(orgId, id);
  if (reveal) return { ...account, contacts, contactsMasked: false };
  return { ...account, contacts: maskContacts(contacts), contactsMasked: true };
}

/**
 * One contact, unmasked. Reading a single record is the detail view — the screens that legitimately
 * need a real phone number (ticket detail, intake form, contact edit) fetch exactly the one person
 * they are working with, which is what keeps the list masked without breaking the workflow.
 */
async function getContact(orgId, accountId, contactId) {
  const acc = await accountRepo().getAccount(orgId, accountId);
  if (!acc) throw notFound("errors.account.not_found");
  const contacts = await accountRepo().listContacts(orgId, accountId);
  const hit = (contacts || []).find((c) => c.id === contactId);
  if (!hit) throw notFound("errors.account.contact_not_found");
  return hit;
}

// Reverse lookup limits. Two characters is the shortest query worth running — a single character
// matches most of the address book — and twenty hits is as much as the intake dropdown can use.
const LOOKUP_MIN_LENGTH = 2;
const LOOKUP_LIMIT = 20;

/**
 * Reverse lookup for the intake form: a phone number, a contact name or an e-mail finds the person
 * and their company. This is a list response, so the contacts come back masked — the form re-reads
 * the one the agent picks through getContact, which is the single-record path that returns originals.
 */
async function searchContacts(orgId, q) {
  const query = norm(q);
  if (query.length < LOOKUP_MIN_LENGTH) throw badRequest("errors.account.lookup_query_too_short");
  const hits = await accountRepo().searchContacts(orgId, query);
  // Ordered here rather than in either repository: the two backends return their rows in different
  // orders, so without one rule the cap below would keep a different twenty on dynamo than on
  // postgres for the same query.
  const ordered = [...(hits || [])].sort((a, b) => {
    const byName = norm(a.contact?.name).localeCompare(norm(b.contact?.name));
    return byName !== 0 ? byName : norm(a.contact?.id).localeCompare(norm(b.contact?.id));
  });
  return ordered.slice(0, LOOKUP_LIMIT).map((h) => ({
    contact: maskContact(h.contact),
    account: { id: h.account?.id || h.contact?.accountId || "", name: h.account?.name || "" },
  }));
}

/**
 * Every company with its contacts, for the export. Masked by default; `reveal` is only reached
 * through the audited export endpoint.
 */
async function listAccountsWithContacts(orgId, { reveal = false } = {}) {
  const accounts = await accountRepo().listAccounts(orgId);
  return Promise.all((accounts || []).map(async (a) => {
    const contacts = await accountRepo().listContacts(orgId, a.id);
    return { ...a, contacts: reveal ? contacts : maskContacts(contacts) };
  }));
}

async function createAccount(orgId, { name, memo, serviceTypes, createdBy } = {}) {
  const nm = norm(name);
  if (!nm) throw badRequest("errors.account.name_required");
  const existing = await accountRepo().listAccounts(orgId);
  if (existing.some((a) => norm(a.name).toLowerCase() === nm.toLowerCase())) {
    throw conflict("errors.account.name_duplicate");
  }
  return accountRepo().createAccount(orgId, { name: nm, memo, serviceTypes, createdBy });
}

async function updateAccount(orgId, id, updates = {}) {
  const cur = await accountRepo().getAccount(orgId, id);
  if (!cur) throw notFound("errors.account.not_found");
  const next = { ...updates };
  if (next.name !== undefined) {
    const nm = norm(next.name);
    if (!nm) throw badRequest("errors.account.name_required");
    const existing = await accountRepo().listAccounts(orgId);
    if (existing.some((a) => a.id !== id && norm(a.name).toLowerCase() === nm.toLowerCase())) {
      throw conflict("errors.account.name_duplicate");
    }
    next.name = nm;
  }
  return accountRepo().updateAccount(orgId, id, next);
}

async function deleteAccount(orgId, id) {
  const cur = await accountRepo().getAccount(orgId, id);
  if (!cur) throw notFound("errors.account.not_found");
  // Refuse the delete if even one issue references it (judged by searchIssues' total).
  const svc = require("./issueManagerService");
  const res = await svc.searchIssues({ orgId, accountId: id, pageSize: 1 });
  if (res && res.total > 0) throw conflict("errors.account.in_use");
  await accountRepo().deleteAccount(orgId, id);
}

async function createContact(orgId, accountId, { name, phone, phones, email, memo } = {}) {
  const acc = await accountRepo().getAccount(orgId, accountId);
  if (!acc) throw notFound("errors.account.not_found");
  const nm = norm(name);
  if (!nm) throw badRequest("errors.account.contact_name_required");
  const withPhones = normalizeContactPhones({ phone, phones });
  return accountRepo().createContact(orgId, accountId, {
    name: nm, phone: withPhones.phone || "", phones: withPhones.phones || [], email, memo,
  });
}

async function updateContact(orgId, accountId, contactId, updates = {}) {
  const acc = await accountRepo().getAccount(orgId, accountId);
  if (!acc) throw notFound("errors.account.not_found");
  let next = { ...updates };
  if (next.name !== undefined) {
    const nm = norm(next.name);
    if (!nm) throw badRequest("errors.account.contact_name_required");
    next.name = nm;
  }
  next = normalizeContactPhones(next);
  return accountRepo().updateContact(orgId, accountId, contactId, next);
}

async function deleteContact(orgId, accountId, contactId) {
  const acc = await accountRepo().getAccount(orgId, accountId);
  if (!acc) throw notFound("errors.account.not_found");
  await accountRepo().deleteContact(orgId, accountId, contactId);
}

module.exports = {
  listAccounts,
  getAccount,
  getContact,
  searchContacts,
  listAccountsWithContacts,
  createAccount,
  updateAccount,
  deleteAccount,
  createContact,
  updateContact,
  deleteContact,
};
