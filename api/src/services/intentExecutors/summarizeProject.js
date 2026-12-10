// summarize_project: project stats + risk factors + recommendations
//
// READ-ONLY. params:
//   projectPrefix: string
//   sinceDays?: number = 7

const issueSvc = require("../issueManagerService");

exports.intent = "summarize_project";
exports.scope = "issues:read";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "프로젝트 활동/지표 요약",
  when: "주간 정리, 보고서 작성, 위험 이슈 식별 전 문맥 수집",
  returns: "{ project, totals, byPriority, byStatus, atRisk: [], dueSoon: [], recentlyDone: [] }",
};

// AIW-2-1: the machine-readable half of `description`. validate() still owns enforcement — this
// is what the model is shown so it can fill the parameters in the first place.
exports.inputSchema = {
  type: "object",
  properties: {
    projectPrefix: { type: "string", description: "프로젝트 접두어 (예: DEV)" },
    sinceDays: { type: "number", description: "최근 활동 판정 기준 일수 (기본 7)" },
  },
  required: ["projectPrefix"],
  additionalProperties: false,
};

exports.validate = (params) => {
  if (!params.projectPrefix) throw badRequest("projectPrefix 필수");
  const sinceDays = params.sinceDays !== undefined ? Number(params.sinceDays) : 7;
  if (!Number.isFinite(sinceDays) || sinceDays < 0) throw badRequest("sinceDays는 0 이상");
  return { projectPrefix: String(params.projectPrefix), sinceDays };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  // Scoped to the caller's organization. Without it the prefix is matched against every project
  // the deployment has, and a prefix is not unique across organizations — two customers can both
  // have DEV, and this would summarize whichever came back first.
  const projects = await issueSvc.getProjects(req?.activeOrgId);
  const proj = projects.find(p => p.prefix === v.projectPrefix);
  if (!proj) throw badRequest(`projectPrefix '${v.projectPrefix}' 미존재`);

  const issues = await issueSvc.getIssuesByProject(proj.id);
  const since = new Date(Date.now() - v.sinceDays * 86400000).toISOString();
  const today = new Date().toISOString().slice(0, 10);

  const byPriority = {}, byStatus = {};
  const atRisk = [], dueSoon = [], recentlyDone = [];

  for (const i of issues) {
    if (i.priority) byPriority[i.priority] = (byPriority[i.priority] || 0) + 1;
    if (i.status) byStatus[i.status] = (byStatus[i.status] || 0) + 1;

    if (i.status !== "done" && i.endDate) {
      const due = String(i.endDate).slice(0, 10);
      if (due < today) atRisk.push({ code: i.code, title: i.title, endDate: i.endDate, assigneeId: i.assigneeId });
      else if (due <= addDaysISO(today, 3)) dueSoon.push({ code: i.code, title: i.title, endDate: i.endDate, assigneeId: i.assigneeId });
    }
    if (i.status === "done" && i.updatedAt && i.updatedAt >= since) {
      recentlyDone.push({ code: i.code, title: i.title, updatedAt: i.updatedAt });
    }
  }

  return {
    project: { id: proj.id, prefix: proj.prefix, name: proj.name },
    totals: { issues: issues.length, atRisk: atRisk.length, dueSoon: dueSoon.length, recentlyDone: recentlyDone.length },
    byPriority,
    byStatus,
    atRisk: atRisk.slice(0, 20),
    dueSoon: dueSoon.slice(0, 20),
    recentlyDone: recentlyDone.slice(0, 20),
  };
};

function addDaysISO(iso, days) {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function badRequest(msg) {
  const e = new Error(msg); e.statusCode = 400; e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}
