// get_work_overview: organization-wide work state in one call.
//
// READ-ONLY. Wraps the dashboard aggregate the web UI already uses, so the agent's idea of
// "how are we doing" and the dashboard's cannot drift apart.
//
// params: mine? (default false)
// Returns: { totals, byPriority, byProjectStatus, urgent, recent, mine? }

const issueSvc = require("../issueManagerService");

exports.intent = "get_work_overview";
exports.scope = "issues:read";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "조직 전체의 업무 현황 집계 (상태별·우선순위별 건수, 긴급/최근 이슈)",
  when: "'요즘 어때', '뭐가 급해', 주간 정리처럼 개별 이슈가 아니라 전체 그림을 물을 때",
  returns: "{ totals, byPriority, byProjectStatus, urgent: [], recent: [], mine? }",
  pitfalls: ["집계값이라 개별 이슈 목록이 필요하면 search_issues 를 따로 호출한다"],
};

exports.inputSchema = {
  type: "object",
  properties: {
    mine: { type: "boolean", description: "true 면 요청자 담당 이슈 요약을 함께 반환" },
  },
  additionalProperties: false,
};

exports.validate = (params = {}) => ({ mine: params.mine === true || params.mine === "true" });

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  const stats = await issueSvc.getDashboardStats({ orgId });

  const out = {
    totals: stats?.totals || null,
    byPriority: stats?.byPriority || null,
    byProjectStatus: stats?.byProjectStatus || null,
    urgent: stats?.urgent || [],
    recent: stats?.recent || [],
  };

  if (v.mine && req?.user?.sub) {
    // byAssignee is already computed by the dashboard aggregate; pulling the requester's slice out
    // of it avoids a second scan.
    out.mine = stats?.byAssignee?.[req.user.sub] || null;
  }

  return out;
};
