// triage_inbox: unassigned/unclassified issues + recommended actions
//
// READ-ONLY. params:
//   projectPrefix?: string — project prefix (all projects if omitted)
//   ageDays?: number = 7   — only unassigned issues older than this many days
//   limit?: number = 20

const issueSvc = require("../issueManagerService");

exports.intent = "triage_inbox";
exports.scope = "issues:read";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "미할당/미분류 신규 이슈를 모아 트리아지 후보를 반환",
  when: "트리아지 큐를 사람 손으로 훑기 전, 우선순위·담당자 추천이 필요할 때",
  returns: "{ items: [{ issue, hint, suggested: { priority, tags } }], total }",
  pitfalls: ["status=triage 인 이슈만 본다 — done/closed 제외", "추천은 휴리스틱 — Suggestion API로 제출"],
};

exports.inputSchema = {
  type: "object",
  properties: {
    projectPrefix: { type: "string", description: "프로젝트 접두어. 생략하면 전체 프로젝트" },
    ageDays: { type: "number", description: "이 일수보다 오래된 미할당 이슈만 (기본 7)" },
    limit: { type: "number", description: "1~100 (기본 20)" },
  },
  additionalProperties: false,
};

exports.validate = (params) => {
  const ageDays = params.ageDays !== undefined ? Number(params.ageDays) : 7;
  const limit = params.limit !== undefined ? Number(params.limit) : 20;
  if (!Number.isFinite(ageDays) || ageDays < 0) throw badRequest("ageDays는 0 이상 숫자여야 합니다");
  if (!Number.isFinite(limit) || limit < 1 || limit > 100) throw badRequest("limit은 1~100");
  return { ageDays, limit, projectPrefix: params.projectPrefix || null };
};

exports.run = async ({ params, req }) => {
  const { ageDays, limit, projectPrefix } = exports.validate(params);
  const since = new Date(Date.now() - ageDays * 86400000).toISOString();

  // status=triage issues only, unassigned first
  // orgId first: without it the triage queue is assembled from every organization the deployment
  // holds, which is the one leak no approval step can take back — the data is already on screen.
  const opts = { orgId: req?.activeOrgId, status: "triage", page: 1, pageSize: limit, sortBy: "createdAt", sortOrder: "asc" };
  if (projectPrefix) {
    const projects = await issueSvc.getProjects(req?.activeOrgId);
    const proj = projects.find(p => p.prefix === projectPrefix);
    if (!proj) throw badRequest(`projectPrefix '${projectPrefix}' 미존재`);
    opts.projectId = proj.id;
  }
  const result = await issueSvc.searchIssues(opts);
  const items = (result.items || []).map(issue => ({
    issue: { id: issue.id, code: issue.code, title: issue.title, status: issue.status, priority: issue.priority || null, assigneeId: issue.assigneeId || null, createdAt: issue.createdAt },
    suggested: suggestForTriage(issue),
  }));
  return {
    items,
    total: result.total ?? items.length,
    note: "추천은 Suggestion API로 제출 권장. 직접 변경 자제.",
  };
};

function suggestForTriage(issue) {
  const out = { priority: null, tags: [] };
  // Title keyword heuristics
  const title = String(issue.title || "").toLowerCase();
  if (/긴급|장애|outage|critical|p0|down/.test(title)) out.priority = "urgent";
  else if (/버그|bug|결제|payment|환불|refund/.test(title)) out.priority = "high";
  else if (/문서|docs|오타/.test(title)) out.priority = "low";

  if (/버그|bug|에러|error/.test(title)) out.tags.push("bug");
  if (/문서|docs/.test(title)) out.tags.push("docs");
  if (/api/.test(title)) out.tags.push("api");
  return out;
}

function badRequest(msg) {
  const e = new Error(msg); e.statusCode = 400; e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}
