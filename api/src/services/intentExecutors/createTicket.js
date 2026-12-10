// create_ticket: file a customer-support ticket into a CRM project.
//
// WRITE. params: { projectPrefix, title, description?, accountId? | accountName?,
//                  contactId? | contactName?, assigneeId?, priority?, status?, tags?, crm?,
//                  attachments? }  — quick-chat `att_` ids, uploaded by the approving browser (IST-17)
//
// A ticket is an issue with a company attached, which is why this is separate from
// create_issue_with_setup: that one takes neither accountId nor the crm.* block, so a ticket filed
// through it is rejected by the CRM project's account requirement.
//
// Company and contact may both still be proposals when this is previewed, so they are referenced
// by name and resolved again at apply time — see agentCrmRefs.

const issueSvc = require("../issueManagerService");
const { generateIssueCode } = require("../issueCodeGen");
const { resolveAccountRef, resolveContactRef, badRequest, notFound } = require("../agentCrmRefs");
const attachmentRefs = require("../agentAttachmentRefs");

exports.intent = "create_ticket";
exports.scope = "issues:write";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "고객지원 티켓 생성 — 고객사·담당자·접수정보(crm.*)를 함께 기록",
  when: "template 이 crm 인 프로젝트에 고객 문의를 등록할 때. 일반 이슈는 create_issue_with_setup 을 쓴다",
  returns: "{ issue, account: { id, name }, contact: { id, name } | null, attachments? }",
  pitfalls: [
    "CRM 프로젝트에만 가능 — 어떤 프로젝트가 crm 인지는 list_projects 의 template 으로 확인한다",
    "accountId 와 accountName 중 하나는 필수. 아직 없는 고객사는 accountName 으로 참조하고 create_account 를 먼저 호출한다",
    "crm.* 값은 분류체계의 실제 항목 key 여야 한다 — 모르면 비워 둘 것(잘못된 값은 걸러지지 않고 그대로 저장된다)",
    "담당자 알림·자동 트리아지·customFields 는 적용되지 않는다 — 화면에서 등록할 때만 동작하는 로직이다",
    "attachments 는 사용자가 이 대화에 올린 파일만 가리킨다 — 업로드는 승인한 브라우저가 한다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    projectPrefix: { type: "string", description: "고객지원 프로젝트 접두어 (예: CS)" },
    title: { type: "string", description: "티켓 제목 — 문의 내용을 한 줄로" },
    description: { type: "string", description: "접수 내용. 항목 구분은 개행으로" },
    accountId: { type: "string", description: "고객사 id — list_accounts 참조" },
    accountName: { type: "string", description: "고객사 이름. 같은 승인에서 create_account 로 만들 고객사를 가리킬 때 쓴다" },
    contactId: { type: "string", description: "담당자 id" },
    contactName: { type: "string", description: "담당자 이름. 같은 승인에서 create_contact 로 만들 담당자를 가리킬 때 쓴다" },
    assigneeId: { type: "string", description: "처리 담당자 userId" },
    priority: {
      type: "string",
      enum: ["urgent", "critical", "high", "medium", "low"],
      description: "우선순위. 생략하면 기본값",
    },
    status: { type: "string", description: "상태 key. 생략하면 backlog" },
    tags: { type: "array", items: { type: "string" }, description: "분류 태그" },
    crm: {
      type: "object",
      description: "CRM 접수 정보. 값은 분류체계 항목 key",
      properties: {
        receivedAt: { type: "string", description: "접수 일시(ISO). 생략하면 생성 시각" },
        channel: { type: "string", description: "접수 채널 항목 key" },
        serviceType: { type: "string", description: "서비스종류 항목 key" },
        receptionType: { type: "string", description: "접수유형 항목 key" },
        resolutionMethod: { type: "string", description: "해결방법 항목 key" },
        cause: { type: "string", description: "원인" },
        resolutionNote: { type: "string", description: "처리 내용" },
        handlerName: { type: "string", description: "처리자 이름" },
        misjudgedFault: { type: "boolean", description: "장애로 잘못 접수된 건인지" },
        contactPhone: { type: "string", description: "이 접수에 사용된 담당자 연락처" },
        category: {
          type: "object",
          description: "카테고리 3단계 항목 key",
          properties: {
            major: { type: "string", description: "대분류" },
            mid: { type: "string", description: "중분류" },
            request: { type: "string", description: "요청 구분" },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    attachments: attachmentRefs.schema,
  },
  required: ["projectPrefix", "title"],
  additionalProperties: false,
};

exports.validate = (params) => {
  const projectPrefix = String(params.projectPrefix ?? "").trim();
  const title = String(params.title ?? "").trim();
  if (!projectPrefix) throw badRequest("projectPrefix 필수");
  if (!title) throw badRequest("title 필수");
  if (!params.accountId && !params.accountName) {
    throw badRequest("accountId 또는 accountName 중 하나는 필수입니다 — 고객지원 티켓은 고객사 없이 만들 수 없습니다");
  }
  return {
    projectPrefix, title,
    description: params.description !== undefined ? String(params.description) : undefined,
    accountId: params.accountId ? String(params.accountId) : undefined,
    accountName: params.accountName ? String(params.accountName) : undefined,
    contactId: params.contactId ? String(params.contactId) : undefined,
    contactName: params.contactName ? String(params.contactName) : undefined,
    assigneeId: params.assigneeId ? String(params.assigneeId) : undefined,
    priority: params.priority ? String(params.priority) : undefined,
    status: params.status ? String(params.status) : undefined,
    tags: Array.isArray(params.tags) ? params.tags.map(String) : undefined,
    crm: params.crm && typeof params.crm === "object" && !Array.isArray(params.crm) ? params.crm : undefined,
    attachments: attachmentRefs.normalize(params.attachments, badRequest),
  };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  const project = await issueSvc.getProjectByPrefix(v.projectPrefix, orgId);
  if (!project) throw notFound(`projectPrefix '${v.projectPrefix}' 미존재 — list_projects 로 확인하세요`);
  // The completion condition for this tool: a non-CRM project says so plainly instead of failing
  // deeper down on the account requirement, where the message would be about a missing accountId.
  if ((project.template || "default") !== "crm") {
    throw badRequest(
      `프로젝트 '${project.name}'(${project.prefix}) 은(는) 고객지원(crm) 프로젝트가 아니라 티켓을 만들 수 없습니다 — `
      + "일반 이슈는 create_issue_with_setup 을 쓰거나, list_projects 로 template=crm 인 프로젝트를 찾으세요",
    );
  }

  const account = await resolveAccountRef(orgId, v, { dryRun });
  const contact = await resolveContactRef(orgId, account, v, { dryRun });

  const [existingIssues, orgCodes] = await Promise.all([
    issueSvc.getIssuesByProject(project.id),
    issueSvc.getOrgIssueCodeSet(orgId),
  ]);
  const code = generateIssueCode(existingIssues, { prefix: project.prefix || "OPS", parent: null, orgCodes });

  if (dryRun) {
    return {
      dryRun: true,
      projectId: project.id,
      wouldCreateCode: code,
      wouldCreateTicket: {
        title: v.title,
        priority: v.priority ?? null,
        status: v.status ?? null,
        tags: v.tags || [],
        crm: v.crm || null,
      },
      ...(v.attachments ? { attachments: v.attachments } : {}),
      account: { id: account.id, name: account.name, pending: account.pending },
      contact: contact.name ? { id: contact.id, name: contact.name, pending: contact.pending } : null,
      note: account.pending || contact.pending ? "고객사·담당자는 이 승인에서 티켓보다 먼저 생성된다" : undefined,
    };
  }

  const createdBy = req?.currentUser?.name || req?.user?.name || null;
  const issueData = {
    code, title: v.title, description: v.description,
    accountId: account.id, contactId: contact.id || undefined,
    assigneeId: v.assigneeId, priority: v.priority, status: v.status, tags: v.tags,
    crm: v.crm,
    reporterId: req?.user?.sub || undefined,
  };
  for (const k of Object.keys(issueData)) if (issueData[k] === undefined) delete issueData[k];

  const issue = await issueSvc.createIssue(project.id, issueData, createdBy, req?.actor);
  return {
    issue,
    account: { id: account.id, name: account.name },
    contact: contact.id ? { id: contact.id, name: contact.name } : null,
    ...(v.attachments ? { attachments: v.attachments } : {}),
  };
};
