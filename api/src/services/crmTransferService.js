// IST-89-4: the customer-support part of a project `.itk` file.
//
// A CRM project travels as a project file with `project.template = "crm"`. What it adds:
//
//   crm.accounts[]     the companies its tickets name, each with its contacts (personal data in full,
//                      which is why the export needs a reason and is recorded as `crm_itk`)
//   issue.accountRef   the ticket's company; contactRef, crm (intake fields) and sla (what its
//                      statuses did) beside it
//
// Import adds one phase before releases: companies and contacts, in batches. A company in the file
// either joins an existing one (by name unless the importer chose otherwise) or is created; a contact
// joining an existing company is matched by e-mail or phone number. Every id is decided at begin, so
// a repeated batch writes nothing twice, and everything created carries `importedFrom.importId`, so
// an undo removes exactly that and nothing anyone else made or used.

const crypto = require("crypto");
const svc = require("./issueManagerService");
const { getRepos } = require("../repositories");
const { normalizePhone, contactPhoneList } = require("../utils/contactMatch");
const { CRM_LIMITS, LIMITS, stripControl, isOptionKey, isEmail } = require("./itkFormat");

const base = () => require("./issueTransferService").internals;
const accounts = () => getRepos().accountRepo;
const fail = (code, status, detail) => base().fail(code, status, detail);
const lower = (s) => String(s || "").trim().toLowerCase();

// ── Export ──────────────────────────────────────────────────────────────────────────────────────

const CRM_KEY_FIELDS = ["channel", "serviceType", "receptionType", "cause", "resolutionMethod"];

// A ticket's own CRM fields and SLA record, cut down to what the format carries.
function ticketExport(issue, { contacts }) {
  const c = issue.crm && typeof issue.crm === "object" ? issue.crm : {};
  const crm = {};
  if (typeof c.receivedAt === "string") crm.receivedAt = c.receivedAt;
  for (const k of CRM_KEY_FIELDS) if (isOptionKey(c[k])) crm[k] = c[k];
  if (c.category && typeof c.category === "object") {
    const category = {};
    for (const k of ["major", "mid", "request"]) if (isOptionKey(c.category[k])) category[k] = c.category[k];
    if (Object.keys(category).length) crm.category = category;
  }
  if (typeof c.resolutionNote === "string") crm.resolutionNote = stripControl(c.resolutionNote).slice(0, LIMITS.NOTE * 5);
  if (typeof c.handlerName === "string") crm.handlerName = stripControl(c.handlerName).slice(0, LIMITS.SHORT_TEXT);
  // The number used for this ticket is the contact's, so it goes only where the contacts go.
  if (contacts && typeof c.contactPhone === "string") crm.contactPhone = stripControl(c.contactPhone).slice(0, LIMITS.SHORT_TEXT);
  if (c.misjudgedFault === true) crm.misjudgedFault = true;
  const s = issue.sla && typeof issue.sla === "object" ? issue.sla : null;
  const sla = s || issue.resolvedAt ? {
    firstRespondedAt: s?.firstRespondedAt || null, holdSince: s?.holdSince || null,
    holdMinutes: Number.isSafeInteger(s?.holdMinutes) ? s.holdMinutes : 0, reopenCount: Number.isSafeInteger(s?.reopenCount) ? s.reopenCount : 0,
    resolvedAt: issue.resolvedAt || null,
  } : null;
  return { crm, sla };
}

// Collects the companies one export page names. Read once per page; the browser merges pages.
function createAccountCollector(orgId, { contacts: withContacts }) {
  const { stableRef } = base();
  const seen = new Map();
  const add = async (accountId) => {
    if (!accountId || typeof accountId !== "string") return null;
    if (seen.has(accountId)) return seen.get(accountId);
    const account = await accounts().getAccount(orgId, accountId);
    if (!account) { seen.set(accountId, null); return null; }
    const list = withContacts ? (await accounts().listContacts(orgId, accountId)).slice(0, CRM_LIMITS.CONTACTS_PER_ACCOUNT) : [];
    const entry = {
      ref: stableRef("a", account.id),
      name: stripControl(account.name).trim().slice(0, LIMITS.SHORT_TEXT) || stableRef("a", account.id),
      memo: stripControl(account.memo).slice(0, LIMITS.NOTE),
      serviceTypes: (Array.isArray(account.serviceTypes) ? account.serviceTypes : []).filter(isOptionKey).slice(0, CRM_LIMITS.SERVICE_TYPES),
      contacts: list.filter((c) => stripControl(c.name).trim()).map((c) => ({
        ref: stableRef("k", c.id),
        name: stripControl(c.name).trim().slice(0, LIMITS.SHORT_TEXT),
        phones: contactPhoneList(c).map((p) => stripControl(p).trim().slice(0, LIMITS.SHORT_TEXT)).filter(Boolean).slice(0, CRM_LIMITS.PHONES),
        email: isEmail(c.email) ? c.email : "",
        memo: stripControl(c.memo).slice(0, LIMITS.NOTE),
      })),
    };
    entry.contactIds = new Set(list.map((c) => c.id));
    seen.set(accountId, entry);
    return entry;
  };
  // What the page sends: each company once, without the lookup set.
  const list = () => [...seen.values()].filter(Boolean).map(({ contactIds: _ids, ...rest }) => rest);
  return { add, list };
}

// ── Import: planning ────────────────────────────────────────────────────────────────────────────

// What the dialog needs to show matches: every company's id and name. Company names are not
// personal data, and listing them is open to every member already.
async function accountChoices(orgId) {
  return (await accounts().listAccounts(orgId)).map((a) => ({ id: a.id, name: a.name }));
}

const own = (o, k) => !!o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

/**
 * Decides, before anything is written, which company and contact every one in the file becomes.
 * `choice[ref]` is an existing account id or "" to create one; a company the client did not send
 * joins the existing one of the same name, if there is one.
 */
async function planCrm(orgId, crm, choice) {
  const existing = await accounts().listAccounts(orgId);
  const byId = new Map(existing.map((a) => [a.id, a]));
  const byName = new Map(existing.map((a) => [lower(a.name), a]));
  const plan = { accounts: {}, contacts: {} };
  const records = [];
  let joined = 0;
  let matchedContacts = 0;
  for (const a of crm.accounts) {
    const picked = own(choice, a.ref) ? choice[a.ref] : undefined;
    let target = null;
    if (picked === undefined) target = byName.get(lower(a.name)) || null;
    else if (typeof picked === "string" && picked) {
      target = byId.get(picked);
      if (!target) throw fail("ITK_MAPPING_INVALID", 400, `accounts.${a.ref}`);
    } else if (picked !== "") throw fail("ITK_MAPPING_INVALID", 400, `accounts.${a.ref}`);
    if (!target && byName.has(lower(a.name))) throw fail("ITK_ACCOUNT_NAME_TAKEN", 409, a.name);

    if (target) {
      joined++;
      plan.accounts[a.ref] = { id: target.id, create: false };
      const theirs = await accounts().listContacts(orgId, target.id);
      const byEmail = new Map(theirs.filter((c) => c.email).map((c) => [lower(c.email), c]));
      const byPhone = new Map();
      for (const c of theirs) for (const p of contactPhoneList(c)) { const n = normalizePhone(p); if (n.length >= 7) byPhone.set(n, c); }
      for (const c of a.contacts) {
        const hit = (c.email && byEmail.get(lower(c.email))) || c.phones.map((p) => byPhone.get(normalizePhone(p))).find(Boolean);
        if (hit) { matchedContacts++; plan.contacts[c.ref] = { id: hit.id, accountId: target.id, create: false }; continue; }
        plan.contacts[c.ref] = { id: crypto.randomUUID(), accountId: target.id, create: true };
        records.push(["c", c.ref, a.ref]);
      }
    } else {
      const id = crypto.randomUUID();
      plan.accounts[a.ref] = { id, create: true };
      records.push(["a", a.ref]);
      for (const c of a.contacts) {
        plan.contacts[c.ref] = { id: crypto.randomUUID(), accountId: id, create: true };
        records.push(["c", c.ref, a.ref]);
      }
    }
  }
  return { plan, records, steps: Math.ceil(records.length / CRM_LIMITS.BATCH), summary: { accounts: crm.accounts.length, joined, contacts: Object.keys(plan.contacts).length, matchedContacts } };
}

// ── Import: the companies-and-contacts phase ────────────────────────────────────────────────────

async function runCrmStep(req, row, job, n, assertInTime) {
  const orgId = req.activeOrgId;
  const batch = job.crmRecords.slice((n - 1) * CRM_LIMITS.BATCH, n * CRM_LIMITS.BATCH);
  const byRef = new Map(job.crm.accounts.map((a) => [a.ref, a]));
  const contactByRef = new Map(job.crm.accounts.flatMap((a) => a.contacts.map((c) => [c.ref, c])));
  const importedFrom = { importId: row.importId, exportId: job.exportId };
  const serviceTypes = new Set(itemKeys(await svc.getTaxonomies(orgId).catch(() => []), "service_type"));
  let names = null;
  const contactsOf = new Map();
  for (const [kind, ref, accountRef] of batch) {
    assertInTime();
    if (kind === "a") {
      const planned = job.crmPlan.accounts[ref];
      if (await accounts().getAccount(orgId, planned.id)) continue;
      const a = byRef.get(ref);
      // Someone may have created a company of this name since begin. Two of one name are not allowed.
      if (!names) names = new Map((await accounts().listAccounts(orgId)).map((x) => [lower(x.name), x.id]));
      if (names.has(lower(a.name)) && names.get(lower(a.name)) !== planned.id) throw fail("ITK_ACCOUNT_NAME_TAKEN", 409, a.name);
      await accounts().createAccount(orgId, { id: planned.id, name: a.name, memo: a.memo, serviceTypes: a.serviceTypes.filter((s) => serviceTypes.has(s)), createdBy: base().actorId(req), importedFrom });
      names.set(lower(a.name), planned.id);
      continue;
    }
    const planned = job.crmPlan.contacts[ref];
    if (!contactsOf.has(planned.accountId)) contactsOf.set(planned.accountId, new Set((await accounts().listContacts(orgId, planned.accountId)).map((c) => c.id)));
    if (contactsOf.get(planned.accountId).has(planned.id)) continue;
    // A company the file joined may have been deleted meanwhile; its contacts have nowhere to go.
    if (!(await accounts().getAccount(orgId, planned.accountId))) throw fail("ITK_ACCOUNT_GONE", 409, byRef.get(accountRef)?.name || "");
    const c = contactByRef.get(ref);
    await accounts().createContact(orgId, planned.accountId, { id: planned.id, name: c.name, phone: c.phones[0] || "", phones: c.phones, email: c.email, memo: c.memo, importedFrom });
    contactsOf.get(planned.accountId).add(planned.id);
  }
}

// ── Import: tickets ─────────────────────────────────────────────────────────────────────────────

function itemKeys(taxonomies, key) {
  const tax = (taxonomies || []).find((x) => x && x.key === key);
  return (tax?.items || []).map((i) => i.key);
}

const TAXONOMY_OF = { channel: "channel", serviceType: "service_type", receptionType: "reception_type", cause: "cause", resolutionMethod: "resolution_method" };

// The target org's lists, so a ticket only ever holds values that exist here.
function createTicketBuilder(taxonomies, { scrub, mode }) {
  const known = Object.fromEntries(Object.entries(TAXONOMY_OF).map(([field, key]) => [field, new Set(itemKeys(taxonomies, key))]));
  const tree = (taxonomies || []).find((x) => x && x.key === "category")?.items || [];
  return (i, job) => {
    const src = i.crm || {};
    const crm = {};
    const dropped = {};
    if (src.receivedAt) crm.receivedAt = src.receivedAt;
    for (const field of CRM_KEY_FIELDS) {
      if (!src[field]) continue;
      if (known[field].has(src[field])) crm[field] = src[field]; else dropped[field] = src[field];
    }
    if (src.category) {
      // Each level only counts under the one above it.
      const category = {};
      let level = tree;
      for (const k of ["major", "mid", "request"]) {
        if (!src.category[k]) break;
        const hit = level.find((x) => x && x.key === src.category[k]);
        if (!hit) { dropped.category = src.category; break; }
        category[k] = hit.key;
        level = hit.children || [];
      }
      if (Object.keys(category).length) crm.category = category;
    }
    if (src.resolutionNote) crm.resolutionNote = scrub(src.resolutionNote);
    // A staff member's name typed onto the ticket; anonymised imports keep no names.
    if (src.handlerName && mode !== "anonymize") crm.handlerName = scrub(src.handlerName);
    if (src.contactPhone && i.contactRef) crm.contactPhone = src.contactPhone;
    if (src.misjudgedFault) crm.misjudgedFault = true;
    const contact = i.contactRef ? job.crmPlan.contacts[i.contactRef] : null;
    return {
      fields: { accountId: job.crmPlan.accounts[i.accountRef].id, ...(contact ? { contactId: contact.id } : {}), crm },
      dropped: mode === "anonymize" || !Object.keys(dropped).length ? null : dropped,
    };
  };
}

// Written after the ticket exists: creating one starts its SLA record afresh, and this is its past.
function slaPatch(i) {
  if (!i.sla) return null;
  const { resolvedAt, ...sla } = i.sla;
  return { sla, ...(resolvedAt ? { resolvedAt } : {}) };
}

// ── Import: undo ────────────────────────────────────────────────────────────────────────────────

// Runs once the job's tickets are gone: what is still referenced was used by someone else, and stays.
async function removeOwnCrm(orgId, row, inTime) {
  const mine = await accounts().listImported(orgId, row.importId);
  if (!mine.accounts.length && !mine.contacts.length) return true;
  const used = { accounts: new Set(), contacts: new Set() };
  for (const i of await svc.getAllIssues(orgId)) {
    if (i.accountId) used.accounts.add(i.accountId);
    if (i.contactId) used.contacts.add(i.contactId);
  }
  const kept = new Set();
  for (const c of mine.contacts) {
    if (!inTime()) return false;
    if (used.contacts.has(c.id)) { kept.add(c.accountId); continue; }
    await accounts().deleteContact(orgId, c.accountId, c.id);
  }
  for (const a of mine.accounts) {
    if (!inTime()) return false;
    if (used.accounts.has(a.id) || kept.has(a.id)) continue;
    // A contact someone else added to it keeps it too.
    if ((await accounts().listContacts(orgId, a.id)).length) continue;
    await accounts().deleteAccount(orgId, a.id);
  }
  return true;
}

module.exports = { ticketExport, createAccountCollector, accountChoices, planCrm, runCrmStep, createTicketBuilder, slaPatch, removeOwnCrm };
