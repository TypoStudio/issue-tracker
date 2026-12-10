// Resolving CRM references (account, contact) for the quick-chat agent.
//
// Why this exists: a write intent is previewed first and applied only after a person approves, and
// the approval applies the proposals in the order the model produced them. So "register the
// company, its contact and a ticket" is three proposals in one approval — and at preview time the
// company does not exist yet, which means the contact and the ticket cannot carry an accountId.
//
// The reference is therefore carried by *name*, not by id. An account name is unique within an org
// (accountService.createAccount rejects a duplicate), so the same name resolves to exactly one
// record once the earlier proposal has created it. During the preview an unresolved name is
// reported as `pending: true` — not an error — and the same lookup at apply time finds the record
// the previous proposal just wrote. If it still does not exist then, that is a real error.
//
// Contact names are not unique, so a contact reference resolves only within one account and an
// ambiguous name is rejected rather than guessed at.

const accountSvc = require("./accountService");

const norm = (s) => String(s == null ? "" : s).trim();
const lower = (s) => norm(s).toLowerCase();

function badRequest(msg) {
  const e = new Error(msg); e.statusCode = 400; e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}
function notFound(msg) {
  const e = new Error(msg); e.statusCode = 404; e.errorCode = "NOT_FOUND";
  return e;
}

/**
 * Resolve an account from an id or a name.
 *
 * @returns {{ account: Object|null, id: string|null, name: string, pending: boolean }}
 *          `pending` is only ever true during a dry run, and only for a name reference.
 */
async function resolveAccountRef(orgId, { accountId, accountName } = {}, { dryRun = false, required = true } = {}) {
  const id = norm(accountId);
  const name = norm(accountName);
  if (!id && !name) {
    if (!required) return { account: null, id: null, name: "", pending: false };
    throw badRequest("accountId 또는 accountName 중 하나는 필수입니다");
  }

  if (id) {
    const account = await accountSvc.getAccount(orgId, id);
    if (!account) throw notFound(`고객사 id '${id}' 미존재 — list_accounts 로 확인하세요`);
    return { account, id: account.id, name: account.name, pending: false };
  }

  const all = await accountSvc.listAccounts(orgId);
  const hit = (all || []).find(a => lower(a.name) === lower(name));
  if (hit) return { account: hit, id: hit.id, name: hit.name, pending: false };
  if (dryRun) return { account: null, id: null, name, pending: true };
  throw notFound(`고객사 '${name}' 미존재 — create_account 로 먼저 등록해야 합니다`);
}

/**
 * Resolve a contact from an id or a name, within one account.
 *
 * Pending when the account itself is still pending (nothing to look in yet) or when the name has
 * not been created at preview time.
 */
async function resolveContactRef(orgId, accountRef, { contactId, contactName } = {}, { dryRun = false } = {}) {
  const id = norm(contactId);
  const name = norm(contactName);
  if (!id && !name) return { contact: null, id: null, name: "", pending: false };

  if (!accountRef?.id) {
    // The account is being created in this same approval, so its contact list does not exist yet.
    if (dryRun) return { contact: null, id: null, name: name || id, pending: true };
    throw badRequest("담당자를 지정하려면 고객사가 먼저 확정돼야 합니다");
  }

  const detail = await accountSvc.getAccount(orgId, accountRef.id, { reveal: true });
  const contacts = detail?.contacts || [];

  if (id) {
    const hit = contacts.find(c => c.id === id);
    if (!hit) throw notFound(`담당자 id '${id}' 가 고객사 '${accountRef.name}' 에 없습니다`);
    return { contact: hit, id: hit.id, name: hit.name, pending: false };
  }

  const matches = contacts.filter(c => lower(c.name) === lower(name));
  if (matches.length > 1) {
    throw badRequest(`고객사 '${accountRef.name}' 에 '${name}' 담당자가 ${matches.length}명 있습니다 — contactId 로 지정하세요`);
  }
  if (matches.length === 1) {
    const hit = matches[0];
    return { contact: hit, id: hit.id, name: hit.name, pending: false };
  }
  if (dryRun) return { contact: null, id: null, name, pending: true };
  throw notFound(`고객사 '${accountRef.name}' 에 담당자 '${name}' 미존재 — create_contact 로 먼저 등록해야 합니다`);
}

module.exports = { resolveAccountRef, resolveContactRef, badRequest, notFound };
