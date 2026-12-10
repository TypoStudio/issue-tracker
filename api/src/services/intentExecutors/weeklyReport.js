// weekly_report: the raw material for a weekly summary, with counted facts kept separate from
// anything requiring interpretation.
//
// READ-ONLY. Returns numbers and the issues behind them; the model writes the prose. The split is
// structural rather than a convention — `facts` holds what was counted and `signals` holds what a
// deterministic rule flagged, and neither can be quietly upgraded into a claim the reader cannot
// check.
//
// params: projectId?, days?
// Returns: { period, facts, signals, thresholds }

const issueSvc = require("../issueManagerService");
const riskRules = require("../riskRules");

exports.intent = "weekly_report";
exports.scope = "issues:read";
exports.costClass = "expensive";
exports.dryRunSupported = true;
exports.description = {
  what: "주간 보고서용 집계 — 기간 내 완료·신규·리스크를 근거 이슈와 함께 반환",
  when: "'이번 주 정리', '주간 보고서', 관리자 보고가 필요할 때",
  returns: "{ period, facts: { completed, created, stillOpen }, signals: { atRisk }, thresholds }",
  pitfalls: [
    "facts 는 집계값이고 signals 는 규칙 판정이다 — 보고서에서 둘을 구분해 쓸 것",
    "해석과 추천은 이 도구가 하지 않는다 — 호출자가 쓴다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    projectId: { type: "string", description: "이 프로젝트로 한정. 생략하면 조직 전체" },
    days: { type: "number", description: "집계 기간(일). 1~90, 기본 7" },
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
  const days = params.days !== undefined ? Number(params.days) : 7;
  if (!Number.isFinite(days) || days < 1 || days > 90) throw badRequest("days는 1~90");
  return { projectId: params.projectId || undefined, days };
};

// Only what a summary actually cites. Returning whole issues would multiply the tokens the
// caller pays to read this by an order of magnitude for no added meaning.
function slim(i) {
  return {
    code: i.code,
    title: i.title,
    status: i.status,
    priority: i.priority,
    assigneeId: i.assigneeId || null,
  };
}

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;
  const since = new Date(Date.now() - v.days * 86400000).toISOString();

  const common = { orgId, projectId: v.projectId, pageSize: 100, page: 1 };

  const [done, created, open] = await Promise.all([
    issueSvc.searchIssues({ ...common, status: "done", since, sortBy: "updatedAt", sortOrder: "desc" }),
    issueSvc.searchIssues({ ...common, createdAfter: since, sortBy: "createdAt", sortOrder: "desc" }),
    issueSvc.searchIssues({
      ...common,
      status: [...riskRules.OPEN_STATUSES].join(","),
      sortBy: "updatedAt",
      sortOrder: "asc",
    }),
  ]);

  const atRisk = riskRules.evaluateAll(open.items || []);

  return {
    period: { since, days: v.days, projectId: v.projectId || null },

    // Counted. Every number here can be reproduced by re-running the same filter.
    facts: {
      completed: { count: done.total ?? (done.items || []).length, items: (done.items || []).slice(0, 20).map(slim) },
      created: { count: created.total ?? (created.items || []).length, items: (created.items || []).slice(0, 20).map(slim) },
      stillOpen: { count: open.total ?? (open.items || []).length },
    },

    // Rule output. Deterministic, but a judgment about what matters — kept apart from the counts
    // so a report can attribute each correctly.
    signals: {
      atRisk: {
        count: atRisk.length,
        items: atRisk.slice(0, 20),
      },
    },

    thresholds: riskRules.THRESHOLDS,
  };
};
