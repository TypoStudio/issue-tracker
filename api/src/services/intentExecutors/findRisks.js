// find_risks: issues that a deterministic rule flags as at risk.
//
// READ-ONLY. The findings come from riskRules.js — arithmetic on dates, status and assignment —
// and every one carries the rule that produced it and the evidence behind it. The model's job is
// to explain and prioritize them, not to decide which issues are late.
//
// That separation is the point (AIW-6-4). A report where the reader cannot tell the counted parts
// from the guessed parts is one where a single wrong count discredits the whole thing.

const issueSvc = require("../issueManagerService");
const riskRules = require("../riskRules");

exports.intent = "find_risks";
exports.scope = "issues:read";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "지연·블로커·방치·무담당 긴급 이슈를 규칙으로 판정해 근거와 함께 반환",
  when: "'뭐가 위험해', '지연될 것 같은 거', 주간 점검처럼 리스크를 물을 때",
  returns: "{ thresholds, items: [{ code, findings: [{ rule, severity, message, evidence }] }], counts }",
  pitfalls: [
    "판정은 결정적 규칙이다 — AI 추론이 아니므로 근거를 그대로 인용해도 된다",
    "완료된 이슈는 대상이 아니다",
    "임계값(thresholds)을 응답에 같이 담아 보고서에 명시할 것",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    projectId: { type: "string", description: "이 프로젝트로 한정. 생략하면 조직 전체" },
    assigneeId: { type: "string", description: "담당자 userId. '@me' 는 요청자 본인" },
    limit: { type: "number", description: "1~100 (기본 30)" },
  },
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

exports.validate = (params = {}) => {
  const limit = params.limit !== undefined ? Number(params.limit) : 30;
  if (!Number.isFinite(limit) || limit < 1 || limit > 100) throw badRequest("limit은 1~100");
  return {
    projectId: params.projectId || undefined,
    assigneeId: params.assigneeId || undefined,
    limit,
  };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const assigneeId = v.assigneeId === "@me" ? req?.user?.sub : v.assigneeId;

  // Open statuses only — a done issue cannot be at risk, and scanning them wastes the page budget.
  const res = await issueSvc.searchIssues({
    orgId: req?.activeOrgId,
    projectId: v.projectId,
    assigneeId,
    status: [...riskRules.OPEN_STATUSES].join(","),
    pageSize: 100,
    page: 1,
    sortBy: "updatedAt",
    sortOrder: "asc",
  });

  const evaluated = riskRules.evaluateAll(res.items || []);
  const counts = { high: 0, medium: 0, low: 0, byRule: {} };
  for (const item of evaluated) {
    counts[item.topSeverity] += 1;
    for (const f of item.findings) {
      counts.byRule[f.rule] = (counts.byRule[f.rule] || 0) + 1;
    }
  }

  // AIW-6-7: fan out through the trigger machinery the team already configured, so a risk report
  // arrives on the same channels with the same filters as everything else. Only when something is
  // actually serious — a notification that fires on every scan is one people mute.
  //
  // Fire-and-forget: a channel being down must not fail the caller's request.
  if (counts.high > 0 && v.projectId && req?.activeOrgId) {
    try {
      const triggerSvc = require("../triggerService");
      await triggerSvc.dispatch(req.activeOrgId, v.projectId, "agent.risk_detected", {
        high: counts.high,
        medium: counts.medium,
        byRule: counts.byRule,
        thresholds: riskRules.THRESHOLDS,
        top: evaluated.slice(0, 5).map(i => ({ code: i.code, title: i.title, findings: i.findings })),
      }, req.actor);
    } catch (err) {
      console.error("risk trigger dispatch 실패(무시):", err?.message || err);
    }
  }

  return {
    // Included so a report can state what "at risk" meant when it was generated rather than
    // leaving the reader to assume.
    thresholds: riskRules.THRESHOLDS,
    scanned: (res.items || []).length,
    counts,
    items: evaluated.slice(0, v.limit),
  };
};
