// search_issues: paged issue search across the active organization.
//
// READ-ONLY. This is the tool that natural-language search resolves to: rather than parsing the
// user's sentence ourselves, the model is handed this schema and fills it in. That keeps one
// definition of what a filter is — `applyIssueFilters` in issueManagerService — instead of a
// second, drifting parser that only the agent path uses.
//
// params: see inputSchema. Returns: { items, page, pageSize, total, totalPages }

const issueSvc = require("../issueManagerService");

// Must match the UI options exactly. A model that invents `normal` produces a filter that
// silently matches nothing, which reads as "the agent is broken" rather than "bad enum".
const PRIORITIES = ["urgent", "critical", "high", "medium", "low"];
const STATUSES = ["triage", "backlog", "planned", "in_progress", "review", "done", "blocked"];

exports.intent = "search_issues";
exports.scope = "issues:read";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "조건으로 이슈를 검색해 페이지 단위로 반환",
  when: "사용자가 이슈를 찾거나 목록을 보고 싶어할 때. '내 미완료 업무', '이번 주 마감', '긴급 버그' 같은 요청은 모두 이 도구로 해결한다",
  returns: "{ items, page, pageSize, total, totalPages }",
  pitfalls: [
    "assigneeId 에 '@me' 를 넣으면 요청자 본인으로 해석된다",
    "status·priority 는 쉼표로 여러 개를 넘길 수 있다",
    "본문은 반환하지 않는다 — 상세가 필요하면 get_issue",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    q: {
      type: "string",
      description:
        "검색 DSL. 예: 'status:open assignee:me priority:high'. 개별 필드와 함께 쓰면 q 가 우선한다",
    },
    keyword: { type: "string", description: "제목·본문 부분 일치" },
    projectId: { type: "string", description: "프로젝트 id. 쉼표로 여러 개" },
    assigneeId: { type: "string", description: "담당자 userId. '@me' 는 요청자 본인" },
    status: {
      type: "string",
      description: `쉼표 구분. 값: ${STATUSES.join(", ")}. 미완료 전체는 'backlog,planned,in_progress,review'`,
    },
    priority: { type: "string", description: `쉼표 구분. 값: ${PRIORITIES.join(", ")}` },
    type: { type: "string", description: "이슈 유형 키" },
    tag: { type: "string", description: "태그 하나로 필터" },
    releaseId: { type: "string", description: "이 배포(릴리스)에 묶인 이슈만" },
    startBefore: { type: "string", description: "YYYY-MM-DD. 이 날짜 이전에 시작하는 이슈" },
    endAfter: { type: "string", description: "YYYY-MM-DD. 이 날짜 이후에 끝나는 이슈" },
    sortBy: { type: "string", description: "createdAt | updatedAt | priority | endDate" },
    sortOrder: { type: "string", enum: ["asc", "desc"] },
    page: { type: "number", description: "1부터 시작 (기본 1)" },
    pageSize: { type: "number", description: "1~100 (기본 20)" },
  },
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

function assertEnumList(value, allowed, field) {
  if (!value) return undefined;
  const parts = String(value).split(",").map(s => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!allowed.includes(p)) {
      throw badRequest(`${field}='${p}' 은(는) 없는 값입니다. 가능: ${allowed.join(", ")}`);
    }
  }
  return parts.join(",");
}

exports.validate = (params = {}) => {
  const pageSize = params.pageSize !== undefined ? Number(params.pageSize) : 20;
  if (!Number.isFinite(pageSize) || pageSize < 1 || pageSize > 100) {
    throw badRequest("pageSize는 1~100");
  }
  const page = params.page !== undefined ? Number(params.page) : 1;
  if (!Number.isFinite(page) || page < 1) throw badRequest("page는 1 이상");

  return {
    q: params.q || undefined,
    keyword: params.keyword || undefined,
    projectId: params.projectId || undefined,
    assigneeId: params.assigneeId || undefined,
    status: assertEnumList(params.status, STATUSES, "status"),
    priority: assertEnumList(params.priority, PRIORITIES, "priority"),
    type: params.type || undefined,
    tag: params.tag || undefined,
    releaseId: params.releaseId || undefined,
    startBefore: params.startBefore || undefined,
    endAfter: params.endAfter || undefined,
    sortBy: params.sortBy || undefined,
    sortOrder: params.sortOrder || undefined,
    page,
    pageSize,
  };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);

  // The model is told to write "@me" rather than being handed the requester's id in the system
  // prompt — an id there would be a per-user byte in the cached prefix and split the prompt cache
  // across every user in the organization.
  if (v.assigneeId === "@me") v.assigneeId = req?.user?.sub;

  // AIW-2-2: the DSL is accepted as well as the structured fields, which is what lets this one
  // definition back both callers. MCP's search_issues has always taken `q`, and external agents
  // are already written against it; a "unification" that dropped it would break them, so the
  // intent is the superset rather than a second, competing contract under the same name.
  // Same precedence as the REST controller: q wins where the two disagree.
  let opts = { ...v, orgId: req?.activeOrgId };
  if (v.q) {
    const { parseQ } = require("../queryDslParser");
    opts = { ...opts, ...parseQ(v.q, { currentUserId: req?.user?.sub }) };
    delete opts.q;
  }

  return issueSvc.searchIssues(opts);
};
