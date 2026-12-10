// accountController — HTTP handlers for CRM Accounts and Contacts. Response format is
// { success, data?, ... }.
// Authentication, org context and permissions (masterOnly on delete) are the router middleware's job.
const svc = require("../services/accountService");
const auditSvc = require("../services/auditService");
const privacy = require("../services/privacyAudit");
const { t, resolveRequestLocale } = require("../i18n");

const actorId = (req) => req.currentUser?.userId || req.user?.sub || null;
const isTrue = (v) => v === true || v === "true" || v === "1" || v === 1;

exports.listAccounts = async (req, res, next) => {
  try {
    const data = await svc.listAccounts(req.activeOrgId, req.query.keyword);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// The contact list is masked by default. ?reveal=1 returns the originals and requires ?reason=,
// which is written to the audit log along with how many records were unmasked.
exports.getAccount = async (req, res, next) => {
  try {
    const reveal = isTrue(req.query.reveal);
    const reason = reveal ? privacy.requireReason(req.query.reason, resolveRequestLocale(req)) : null;
    const data = await svc.getAccount(req.activeOrgId, req.params.id, { reveal });
    if (!data) { const e = new Error(t("errors.account.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    if (reveal) {
      privacy.recordAccess(req, "privacy.contacts_revealed", {
        reason, accountId: data.id, accountName: data.name, count: (data.contacts || []).length,
      });
    }
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// One contact, unmasked — the detail lookup the ticket view, the intake form and the edit form use.
// A single record is not bulk exposure, so no reason is required; the masking policy applies to lists.
exports.getContact = async (req, res, next) => {
  try {
    const data = await svc.getContact(req.activeOrgId, req.params.id, req.params.cid);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// Reverse lookup by phone number, contact name or e-mail — what the intake form calls when an agent
// types a caller's number instead of a company name. A list response, so the contacts are masked;
// the picked one is re-read through GET /accounts/:id/contacts/:cid.
exports.lookupContacts = async (req, res, next) => {
  try {
    // ?q=a&q=b parses to an array and ?q[x]=1 to an object; neither is a search term, so they fall
    // through to the service's own "too short" 400 rather than blowing up on a string method.
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const data = await svc.searchContacts(req.activeOrgId, q);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// Export source for the companies/contacts download. POST because it writes an audit record;
// the reason is mandatory whether or not the personal data is revealed, since even the masked file
// still carries the customer list.
exports.exportAccounts = async (req, res, next) => {
  try {
    const reveal = isTrue(req.body?.reveal);
    const reason = privacy.requireReason(req.body?.reason, resolveRequestLocale(req));
    const accounts = await svc.listAccountsWithContacts(req.activeOrgId, { reveal });
    const contactCount = accounts.reduce((n, a) => n + (a.contacts || []).length, 0);
    privacy.recordAccess(req, "privacy.exported", {
      reason, scope: "crm_accounts", revealed: reveal, accountCount: accounts.length, contactCount,
    });
    res.json({ success: true, data: { accounts, revealed: reveal } });
  } catch (e) { next(e); }
};

exports.createAccount = async (req, res, next) => {
  try {
    const { name, memo, serviceTypes } = req.body;
    const data = await svc.createAccount(req.activeOrgId, { name, memo, serviceTypes, createdBy: actorId(req) });
    auditSvc.recordFromReq(req, "account.created", { meta: { id: data.id, name: data.name } });
    res.status(201).json({ success: true, data });
  } catch (e) { next(e); }
};

exports.updateAccount = async (req, res, next) => {
  try {
    const { name, memo, serviceTypes } = req.body;
    const updates = {};
    if (name !== undefined) updates.name = name;
    if (memo !== undefined) updates.memo = memo;
    if (serviceTypes !== undefined) updates.serviceTypes = serviceTypes;
    const data = await svc.updateAccount(req.activeOrgId, req.params.id, updates);
    auditSvc.recordFromReq(req, "account.updated", { meta: { id: req.params.id } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.deleteAccount = async (req, res, next) => {
  try {
    await svc.deleteAccount(req.activeOrgId, req.params.id);
    auditSvc.recordFromReq(req, "account.deleted", { meta: { id: req.params.id } });
    res.json({ success: true });
  } catch (e) { next(e); }
};

exports.createContact = async (req, res, next) => {
  try {
    const { name, phone, phones, email, memo } = req.body;
    const data = await svc.createContact(req.activeOrgId, req.params.id, { name, phone, phones, email, memo });
    res.status(201).json({ success: true, data });
  } catch (e) { next(e); }
};

exports.updateContact = async (req, res, next) => {
  try {
    const { name, phone, phones, email, memo } = req.body;
    const updates = {};
    if (name !== undefined) updates.name = name;
    if (phone !== undefined) updates.phone = phone;
    if (phones !== undefined) updates.phones = phones;
    if (email !== undefined) updates.email = email;
    if (memo !== undefined) updates.memo = memo;
    const data = await svc.updateContact(req.activeOrgId, req.params.id, req.params.cid, updates);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.deleteContact = async (req, res, next) => {
  try {
    await svc.deleteContact(req.activeOrgId, req.params.id, req.params.cid);
    res.json({ success: true });
  } catch (e) { next(e); }
};
