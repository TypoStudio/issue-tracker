// create_account: register a CRM company.
//
// WRITE. params: { name, memo?, serviceTypes? }
//
// A duplicate name is rejected during the preview rather than at apply time, so the model can
// recover inside the same turn — it re-plans onto the existing company instead of the user
// approving a change that is going to fail.

const accountSvc = require("../accountService");
const { badRequest } = require("../agentCrmRefs");

exports.intent = "create_account";
exports.scope = "issues:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "고객사(Account) 등록",
  when: "티켓을 붙일 고객사가 아직 없을 때. 먼저 list_accounts 로 중복을 확인한다",
  returns: "{ account: { id, name, memo, serviceTypes } }",
  pitfalls: [
    "회사명은 조직 내에서 유일해야 한다(대소문자 무시) — 이미 있으면 409",
    "serviceTypes 는 분류체계(service_type)의 항목 key 배열",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "회사명 — 조직 내 유일" },
    memo: { type: "string", description: "메모" },
    serviceTypes: { type: "array", items: { type: "string" }, description: "서비스종류 분류 항목 key 목록" },
  },
  required: ["name"],
  additionalProperties: false,
};

exports.validate = (params) => {
  const name = String(params.name ?? "").trim();
  if (!name) throw badRequest("name 필수");
  return {
    name,
    memo: params.memo !== undefined ? String(params.memo) : undefined,
    serviceTypes: Array.isArray(params.serviceTypes) ? params.serviceTypes.map(String) : undefined,
  };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  if (dryRun) {
    const existing = await accountSvc.listAccounts(orgId);
    const dup = (existing || []).find(a => String(a.name || "").trim().toLowerCase() === v.name.toLowerCase());
    if (dup) {
      const e = new Error(`고객사 '${v.name}' 은(는) 이미 등록돼 있습니다 (id=${dup.id}) — 새로 만들지 말고 이 id 를 쓰세요`);
      e.statusCode = 409; e.errorCode = "ACCOUNT_NAME_DUPLICATE";
      throw e;
    }
    return {
      dryRun: true,
      wouldCreateAccount: { name: v.name, memo: v.memo ?? null, serviceTypes: v.serviceTypes || [] },
    };
  }

  const createdBy = req?.currentUser?.name || req?.user?.name || null;
  const account = await accountSvc.createAccount(orgId, {
    name: v.name, memo: v.memo, serviceTypes: v.serviceTypes, createdBy,
  });
  return { account };
};
