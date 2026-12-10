// navigate_to: ask the client to move to a screen.
//
// The server validates and returns; it never navigates. The web client decides whether to follow,
// and shows the destination and the reason first so the user can decline — an agent that moves the
// screen out from under someone mid-sentence is the fastest way to make the feature feel unsafe.
//
// READ-ONLY in the sense that matters: nothing is written, so this never needs approval.

const issueSvc = require("../issueManagerService");
const searchIssues = require("./searchIssues");

// Allow-list rather than free-form paths: the model must not be able to point the client at an
// arbitrary URL, and a typo'd route should fail here rather than land the user on a blank screen.
//
// `route` must match a name in web/src/router/index.ts. CalendarView exists as a component but
// has no route, so there is deliberately no calendar target — offering one would send the
// client to a route that cannot resolve.
const TARGETS = {
  issues: { route: "issues", label: "이슈관리" },
  issue_detail: { route: "issue-detail", label: "이슈 상세", needs: ["issueCode"] },
  dashboard: { route: "dashboard", label: "대시보드" },
  timeline: { route: "gantt", label: "타임라인" },
  releases: { route: "releases", label: "배포관리" },
  team: { route: "team", label: "팀 워크로드" },
  docs: { route: "docs", label: "문서관리" },
};

exports.intent = "navigate_to";
exports.scope = "issues:read";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "사용자를 특정 화면으로 이동시키도록 클라이언트에 요청",
  when: "검색·조회 결과를 목록이나 상세 화면에서 보여주는 편이 나을 때. 결과를 텍스트로만 나열하지 말고 해당 화면으로 안내한다",
  returns: "{ target, route, params, label, reason }",
  pitfalls: [
    "실제 이동은 클라이언트가 하며 사용자가 취소할 수 있다",
    "filters 는 이슈관리 화면에서만 반영된다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    target: { type: "string", enum: Object.keys(TARGETS), description: "이동할 화면" },
    issueCode: { type: "string", description: "target=issue_detail 일 때 필수 (예: FON-123)" },
    projectId: { type: "string", description: "해당 프로젝트로 좁혀서 연다" },
    filters: {
      type: "object",
      additionalProperties: false,
      // The keys the issue list reads (web/src/utils/agentFilters.ts QUERY_KEY), as search_issues has them.
      properties: Object.fromEntries(
        ["keyword", "projectId", "assigneeId", "status", "priority", "type", "tag", "releaseId"]
          .map((k) => [k, searchIssues.inputSchema.properties[k]]),
      ),
      description: "이슈관리 화면에 적용할 필터. search_issues 와 같은 키를 쓴다",
    },
    reason: { type: "string", description: "왜 이 화면으로 가는지 한 문장. 사용자에게 그대로 보인다" },
  },
  required: ["target", "reason"],
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

exports.validate = (params = {}) => {
  const target = String(params.target || "");
  const spec = TARGETS[target];
  if (!spec) {
    throw badRequest(`target='${target}' 은(는) 없습니다. 가능: ${Object.keys(TARGETS).join(", ")}`);
  }
  for (const need of spec.needs || []) {
    if (!params[need]) throw badRequest(`target=${target} 에는 ${need} 가 필요합니다`);
  }
  if (!params.reason) throw badRequest("reason 필수 — 사용자에게 이동 목적을 보여줘야 합니다");

  return {
    target,
    issueCode: params.issueCode || undefined,
    projectId: params.projectId || undefined,
    filters: params.filters && typeof params.filters === "object" ? params.filters : undefined,
    reason: String(params.reason),
  };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const spec = TARGETS[v.target];

  // Resolve the issue code here rather than letting the client discover on arrival that the issue
  // does not exist (or belongs to another organization).
  let resolved = {};
  if (v.issueCode) {
    const found = await issueSvc.findIssueByCode(v.issueCode, req?.activeOrgId);
    if (!found) throw badRequest(`이슈 ${v.issueCode} 을(를) 찾을 수 없습니다`);
    // The issue-detail route is keyed by code (/:orgSlug/issues/:code), so that is what the
    // client needs; the ids ride along for anything that wants to skip a lookup.
    resolved = { code: v.issueCode, issueId: found.issue.id, projectId: found.project.id };
  }

  return {
    target: v.target,
    route: spec.route,
    label: spec.label,
    reason: v.reason,
    params: {
      ...(v.projectId ? { projectId: v.projectId } : {}),
      ...(v.issueCode ? { issueCode: v.issueCode } : {}),
      ...resolved,
    },
    filters: v.filters || null,
  };
};
