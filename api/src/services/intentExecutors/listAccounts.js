// list_accounts: CRM companies of the active org, optionally with their contacts.
//
// READ-ONLY. params: { keyword?, includeContacts? }
//
// Contacts are personal data, so they come back through privacyMask.maskContacts — this is a list
// response, and the policy is that raw names, phone numbers and e-mail addresses only ever leave
// the server one record at a time through an audited path. The agent never needs the originals:
// it references a contact by id when filing a ticket.

const accountSvc = require("../accountService");

exports.intent = "list_accounts";
exports.scope = "issues:read";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "고객사(Account) 목록. keyword 로 회사명 부분검색, includeContacts 로 담당자까지",
  when: "티켓에 붙일 고객사를 찾을 때, 또는 create_account 전에 이미 등록됐는지 확인할 때",
  returns: "[{ id, name, memo, serviceTypes, contactCount, contacts? }] — contacts 의 이름·전화·이메일은 마스킹된 값(masked: true)",
  pitfalls: [
    "마스킹된 값을 실제 연락처로 쓰거나 사용자에게 원문인 것처럼 전달하지 말 것",
    "담당자 원문은 개인정보라 목록으로 조회할 수 없다 — 필요하면 화면(고객사 상세)에서 사유를 남기고 열람한다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    keyword: { type: "string", description: "회사명 부분일치" },
    includeContacts: { type: "boolean", description: "담당자 목록까지 포함(마스킹됨). 기본 false" },
  },
  additionalProperties: false,
};

exports.validate = (params) => ({
  keyword: params.keyword ? String(params.keyword).trim() : null,
  includeContacts: params.includeContacts === true,
});

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  if (!v.includeContacts) {
    const accounts = await accountSvc.listAccounts(orgId, v.keyword);
    return { items: (accounts || []).map(brief), total: (accounts || []).length, contactsMasked: false };
  }

  // Masked by default — listAccountsWithContacts only reveals through the audited export path.
  const withContacts = await accountSvc.listAccountsWithContacts(orgId);
  const kw = v.keyword ? v.keyword.toLowerCase() : null;
  const items = (withContacts || [])
    .filter(a => !kw || String(a.name || "").toLowerCase().includes(kw))
    .map(a => ({
      ...brief(a),
      contacts: (a.contacts || []).map(c => ({
        id: c.id, name: c.name, phone: c.phone, email: c.email, memo: c.memo || null, masked: true,
      })),
    }));
  return { items, total: items.length, contactsMasked: true };
};

function brief(a) {
  return {
    id: a.id,
    name: a.name || "",
    memo: a.memo || null,
    serviceTypes: a.serviceTypes || [],
    contactCount: Array.isArray(a.contacts) ? a.contacts.length : undefined,
  };
}
