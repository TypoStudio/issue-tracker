// create_contact: register a contact under a CRM company.
//
// WRITE. params: { accountId? | accountName?, name, phone?, phones?, email?, memo? }
//
// accountName is what makes "고객사·담당자를 한 번에" work: the company may still be a proposal
// when this one is previewed, so the reference is carried by name and resolved again at apply
// time, once the earlier proposal has created it. See agentCrmRefs for why the name is safe to
// use as the key.
//
// phone and e-mail are personal data. They are only ever what the user just dictated — nothing is
// read back out of the database here — so the preview echoes them so the user can check the
// number before approving.

const accountSvc = require("../accountService");
const { resolveAccountRef, badRequest } = require("../agentCrmRefs");

exports.intent = "create_contact";
exports.scope = "issues:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "고객사의 담당자(Contact) 등록. 전화·이메일 등 개인정보를 포함할 수 있다",
  when: "고객사에 연락 담당자를 추가할 때. 같은 대화에서 방금 만들기로 한 고객사라면 accountName 으로 참조한다",
  returns: "{ contact: { id, accountId, name, phone, phones, email, memo } }",
  pitfalls: [
    "accountId 와 accountName 중 하나는 필수 — 아직 만들지 않은 고객사는 accountName 으로 참조하고, 반드시 create_account 를 먼저 호출한다",
    "전화·이메일은 개인정보다 — 사용자가 말한 것만 넣고 추측해서 채우지 말 것",
    "번호가 여러 개면 phones 배열로 준다(대표번호는 phones[0])",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    accountId: { type: "string", description: "고객사 id — list_accounts 참조" },
    accountName: { type: "string", description: "고객사 이름. 같은 승인에서 create_account 로 만들 고객사를 가리킬 때 쓴다" },
    name: { type: "string", description: "담당자 이름" },
    phone: { type: "string", description: "대표 연락처. phones 를 주면 생략 가능" },
    phones: { type: "array", items: { type: "string" }, description: "연락처 목록. 첫 번째가 대표번호" },
    email: { type: "string", description: "이메일" },
    memo: { type: "string", description: "메모(직책·담당 업무 등)" },
  },
  required: ["name"],
  additionalProperties: false,
};

exports.validate = (params) => {
  const name = String(params.name ?? "").trim();
  if (!name) throw badRequest("name 필수");
  if (!params.accountId && !params.accountName) {
    throw badRequest("accountId 또는 accountName 중 하나는 필수입니다");
  }
  return {
    accountId: params.accountId ? String(params.accountId) : undefined,
    accountName: params.accountName ? String(params.accountName) : undefined,
    name,
    phone: params.phone !== undefined ? String(params.phone) : undefined,
    phones: Array.isArray(params.phones) ? params.phones.map(String) : undefined,
    email: params.email !== undefined ? String(params.email) : undefined,
    memo: params.memo !== undefined ? String(params.memo) : undefined,
  };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;
  const account = await resolveAccountRef(orgId, v, { dryRun });

  if (dryRun) {
    return {
      dryRun: true,
      account: { id: account.id, name: account.name, pending: account.pending },
      wouldCreateContact: {
        name: v.name,
        phones: v.phones || (v.phone ? [v.phone] : []),
        email: v.email ?? null,
        memo: v.memo ?? null,
      },
      note: account.pending ? `고객사 '${account.name}' 은(는) 이 승인에서 먼저 생성된다` : undefined,
    };
  }

  const contact = await accountSvc.createContact(orgId, account.id, {
    name: v.name, phone: v.phone, phones: v.phones, email: v.email, memo: v.memo,
  });
  return { contact, account: { id: account.id, name: account.name } };
};
