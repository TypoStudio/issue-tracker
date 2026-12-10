// start_issues_work: hand several issues to local coding agents at once, one session per issue.
//
// IST-19. start_issue_work takes one code, so "이 이슈들 다 진행시켜" meant one approval per issue.
// This is the same directive, resolved per code, behind a single approval.
//
// Every code goes through start_issue_work's own run, so the brief material and the defaults rule
// (model/permission/instruction only when the user named them) cannot drift between the two tools.
//
// One code failing must not fail the rest. agentRunService.approve stops at the first executor that
// throws, so this one never throws per issue: a code that does not resolve lands in `failed` and
// the others still start. Nothing here serialises the launches — the client starts each session,
// and the relay app's per-worktree lock is what queues two issues sharing one checkout.
//
// params: issueCodes[], instruction?, model?, permissionMode?
// Returns: { started: [<start_issue_work directive>...], failed: [{ issueCode, error }...] }

const single = require("./startIssueWork");

// Enough for "this release's issues", not enough to fan a whole backlog out by accident.
const MAX_ISSUES = 20;

exports.intent = "start_issues_work";
exports.scope = "issues:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "여러 이슈를 로컬 코딩 에이전트에게 한 번에 맡긴다. 이슈마다 세션을 하나씩 만들어 승인 한 번으로 모두 시작한다",
  when:
    "사용자가 이슈 두 개 이상을 한꺼번에 '시작'·'진행'·'맡겨'라고 지시할 때. 조건으로 말하면(예: '이번 릴리스 미완료 이슈 다') " +
    "search_issues 로 코드를 먼저 모은 뒤 부른다. 이슈가 하나면 start_issue_work 를 쓴다",
  returns: "{ started: [{ issueCode, issue, ... }], failed: [{ issueCode, error }] }",
  pitfalls: [
    "실제 실행은 데스크탑 앱·릴레이 앱에서만 된다 — 브라우저에는 로컬 러너가 없다",
    "모델·권한·추가 지시는 사용자가 직접 말한 경우에만 채운다. 비워 두면 프로젝트/앱 기본 설정으로 나간다. 값은 모든 이슈에 공통이다",
    `한 번에 최대 ${MAX_ISSUES}건. 일부 이슈가 없거나 볼 수 없어도 나머지는 시작되고 failed 에 건별로 남는다`,
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCodes: {
      type: "array",
      items: { type: "string" },
      maxItems: MAX_ISSUES,
      description: `작업을 맡길 이슈 코드 목록, 1~${MAX_ISSUES}개 (예: [\"IST-2\", \"IST-3\"])`,
    },
    instruction: single.inputSchema.properties.instruction,
    model: single.inputSchema.properties.model,
    permissionMode: single.inputSchema.properties.permissionMode,
  },
  required: ["issueCodes"],
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

exports.validate = (params = {}) => {
  if (!Array.isArray(params.issueCodes)) throw badRequest("issueCodes 필수");
  // Duplicates collapse: two sessions on one issue is the thing start_issue_work already avoids.
  const issueCodes = [
    ...new Set(params.issueCodes.map((c) => String(c ?? "").trim().toUpperCase()).filter(Boolean)),
  ];
  if (!issueCodes.length) throw badRequest("issueCodes 필수");
  if (issueCodes.length > MAX_ISSUES) throw badRequest(`issueCodes 는 최대 ${MAX_ISSUES}건입니다`);
  // The shared options are validated once, by the single tool's own rules.
  const { instruction, model, permissionMode } = single.validate({ ...params, issueCode: issueCodes[0] });
  return { issueCodes, instruction, model, permissionMode };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const results = await Promise.all(
    v.issueCodes.map((issueCode) =>
      single
        .run({
          params: { issueCode, instruction: v.instruction, model: v.model, permissionMode: v.permissionMode },
          req,
          dryRun,
        })
        .then((out) => ({ ok: true, out }))
        .catch((e) => ({ ok: false, issueCode, error: e?.message || String(e) }))
    )
  );
  const failed = results.filter((r) => !r.ok).map(({ issueCode, error }) => ({ issueCode, error }));
  const done = results.filter((r) => r.ok).map((r) => r.out);

  if (dryRun) {
    return {
      dryRun: true,
      count: done.length,
      wouldStart: done.map((d) => ({
        issueCode: d.wouldStart,
        title: d.title || "",
        projectPrefix: d.projectPrefix || "",
        ...(d.pending ? { pending: true } : {}),
      })),
      failed,
      instruction: v.instruction,
      model: v.model,
      permissionMode: v.permissionMode,
    };
  }
  return { started: done, failed };
};

exports.MAX_ISSUES = MAX_ISSUES;
