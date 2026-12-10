// IST-12 — CRM tools on the quick-chat agent.
//
// The two things worth proving here are the ones the design rests on:
//   1. A ticket can only be filed into a CRM project, and says so in a way the model can act on.
//   2. "고객사 + 담당자 + 티켓" survives one approval — the company is still a proposal when the
//      contact and the ticket are previewed, so they reference it by name, and the same lookup at
//      apply time finds the record the earlier proposal wrote.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const issueSvc = require("../src/services/issueManagerService");
const accountSvc = require("../src/services/accountService");
const intentRunner = require("../src/services/intentRunner");

const req = () => ({
  user: { sub: "user_1", name: "담당자" },
  actor: { userId: "user_1", type: "human" },
  activeOrgId: "org_1",
});

// One in-memory org: projects fixed, accounts and contacts written by the executors under test.
function world() {
  const state = {
    projects: [
      { id: "p_cs", prefix: "CS", name: "고객지원", template: "crm" },
      { id: "p_dev", prefix: "DEV", name: "개발", template: "default" },
    ],
    accounts: [],
    contacts: {},   // accountId -> [contact]
    issues: [],
  };
  const restore = [];
  const patch = (mod, name, fn) => {
    restore.push([mod, name, mod[name]]);
    mod[name] = fn;
  };

  patch(issueSvc, "getProjects", async () => state.projects);
  patch(issueSvc, "getProjectByPrefix", async (prefix) =>
    state.projects.find(p => p.prefix === String(prefix).toUpperCase()) || null);
  patch(issueSvc, "getIssuesByProject", async (pid) => state.issues.filter(i => i.projectId === pid));
  patch(issueSvc, "getOrgIssueCodeSet", async () => new Set(state.issues.map(i => i.code)));
  patch(issueSvc, "createIssue", async (projectId, data) => {
    const issue = { id: `i_${state.issues.length + 1}`, projectId, ...data };
    state.issues.push(issue);
    return issue;
  });

  patch(accountSvc, "listAccounts", async (_orgId, keyword) => {
    if (!keyword) return state.accounts;
    const kw = String(keyword).toLowerCase();
    return state.accounts.filter(a => a.name.toLowerCase().includes(kw));
  });
  patch(accountSvc, "getAccount", async (_orgId, id) => {
    const a = state.accounts.find(x => x.id === id);
    return a ? { ...a, contacts: state.contacts[id] || [] } : null;
  });
  patch(accountSvc, "listAccountsWithContacts", async () => {
    const { maskContacts } = require("../src/services/privacyMask");
    return state.accounts.map(a => ({ ...a, contacts: maskContacts(state.contacts[a.id] || []) }));
  });
  patch(accountSvc, "createAccount", async (_orgId, { name, memo, serviceTypes }) => {
    const acc = { id: `acc_${state.accounts.length + 1}`, name, memo: memo || null, serviceTypes: serviceTypes || [] };
    state.accounts.push(acc);
    return acc;
  });
  patch(accountSvc, "createContact", async (_orgId, accountId, { name, phone, phones, email, memo }) => {
    const list = state.contacts[accountId] || (state.contacts[accountId] = []);
    const c = {
      id: `c_${list.length + 1}`, accountId, name,
      phones: phones || (phone ? [phone] : []), phone: (phones && phones[0]) || phone || "",
      email: email || "", memo: memo || null,
    };
    list.push(c);
    return c;
  });

  state.restore = () => { for (const [mod, name, fn] of restore) mod[name] = fn; };
  return state;
}

const dry = (intent, params, r) => intentRunner.dispatch(intent, params, { req: r, dryRun: true });
const apply = (intent, params, r) => intentRunner.dispatch(intent, params, { req: r, dryRun: false });

test("create_ticket refuses a project that is not a CRM project", async () => {
  const w = world();
  try {
    await assert.rejects(
      () => dry("create_ticket", { projectPrefix: "DEV", title: "문의", accountName: "가나다" }, req()),
      (err) => {
        assert.equal(err.statusCode, 400);
        // The message has to name the reason, not the symptom: the model retries on a CRM
        // project rather than guessing at a missing accountId.
        assert.match(err.message, /고객지원\(crm\) 프로젝트가 아니/);
        assert.match(err.message, /list_projects/);
        return true;
      },
    );
  } finally { w.restore(); }
});

test("create_ticket needs a company", async () => {
  const w = world();
  try {
    await assert.rejects(
      () => dry("create_ticket", { projectPrefix: "CS", title: "문의" }, req()),
      (err) => err.statusCode === 400 && /accountId 또는 accountName/.test(err.message),
    );
  } finally { w.restore(); }
});

test("list_projects hands back the prefix and template of a project with no issues", async () => {
  const w = world();
  try {
    const out = await dry("list_projects", { keyword: "고객" }, req());
    assert.deepEqual(out.items, [{ id: "p_cs", prefix: "CS", name: "고객지원", template: "crm", teamId: null }]);

    const crmOnly = await dry("list_projects", { template: "crm" }, req());
    assert.deepEqual(crmOnly.items.map(p => p.prefix), ["CS"]);
  } finally { w.restore(); }
});

test("a company that does not exist yet previews as pending, not as an error", async () => {
  const w = world();
  try {
    const contactPreview = await dry(
      "create_contact",
      { accountName: "가나다상사", name: "홍길동", phone: "010-1234-5678" },
      req(),
    );
    assert.equal(contactPreview.account.pending, true);
    assert.equal(contactPreview.account.id, null);

    const ticketPreview = await dry(
      "create_ticket",
      { projectPrefix: "CS", title: "로그인 불가", accountName: "가나다상사", contactName: "홍길동" },
      req(),
    );
    assert.equal(ticketPreview.account.pending, true);
    assert.equal(ticketPreview.contact.pending, true);
    assert.equal(ticketPreview.wouldCreateCode, "CS-1");
    // Nothing was written by any of the previews.
    assert.equal(w.accounts.length, 0);
    assert.equal(w.issues.length, 0);
  } finally { w.restore(); }
});

test("approving company → contact → ticket in order resolves the pending references", async () => {
  const w = world();
  const r = req();
  try {
    // The order the approval applies them in: exactly the order the model called them.
    const account = await apply("create_account", { name: "가나다상사", memo: "계약사" }, r);
    assert.equal(account.account.name, "가나다상사");

    const contact = await apply(
      "create_contact",
      { accountName: "가나다상사", name: "홍길동", phone: "010-1234-5678", email: "gildong@example.com" },
      r,
    );
    assert.equal(contact.contact.accountId, account.account.id);
    assert.deepEqual(contact.contact.phones, ["010-1234-5678"]);

    const ticket = await apply(
      "create_ticket",
      {
        projectPrefix: "CS", title: "로그인 불가", description: "비밀번호 재설정 후에도 실패",
        accountName: "가나다상사", contactName: "홍길동",
        priority: "high", crm: { channel: "phone" },
      },
      r,
    );
    assert.equal(ticket.issue.code, "CS-1");
    assert.equal(ticket.issue.accountId, account.account.id);
    assert.equal(ticket.issue.contactId, contact.contact.id);
    assert.deepEqual(ticket.issue.crm, { channel: "phone" });
    assert.equal(ticket.issue.priority, "high");
  } finally { w.restore(); }
});

test("applying out of order fails loudly instead of writing a ticket with no company", async () => {
  const w = world();
  try {
    await assert.rejects(
      () => apply("create_ticket", { projectPrefix: "CS", title: "문의", accountName: "없는회사" }, req()),
      (err) => err.statusCode === 404 && /create_account 로 먼저 등록/.test(err.message),
    );
    assert.equal(w.issues.length, 0);
  } finally { w.restore(); }
});

test("create_account rejects a duplicate name during the preview", async () => {
  const w = world();
  const r = req();
  try {
    await apply("create_account", { name: "가나다상사" }, r);
    await assert.rejects(
      () => dry("create_account", { name: "가나다상사" }, r),
      (err) => err.statusCode === 409 && /이미 등록/.test(err.message),
    );
  } finally { w.restore(); }
});

test("list_accounts masks contact personal data", async () => {
  const w = world();
  const r = req();
  try {
    await apply("create_account", { name: "가나다상사" }, r);
    await apply(
      "create_contact",
      { accountName: "가나다상사", name: "홍길동", phone: "010-1234-5678", email: "gildong@example.com" },
      r,
    );

    const plain = await dry("list_accounts", {}, r);
    assert.equal(plain.contactsMasked, false);
    assert.equal(plain.items[0].contacts, undefined);

    const withContacts = await dry("list_accounts", { includeContacts: true }, r);
    assert.equal(withContacts.contactsMasked, true);
    const c = withContacts.items[0].contacts[0];
    assert.equal(c.masked, true);
    assert.equal(c.name, "홍*동");
    assert.equal(c.phone, "***-****-5678");
    assert.equal(c.email, "gi*****@example.com");
  } finally { w.restore(); }
});
