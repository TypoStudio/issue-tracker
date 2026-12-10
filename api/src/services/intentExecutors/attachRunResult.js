// attach_run_result: record the outcome of a local run (tests, a script, a build) on an issue.
//
// WRITE. This is the seam between the desktop's local agent and the issue history: a job that
// ran on someone's machine leaves no trace anywhere the rest of the team can see, and "it passed
// on mine" is exactly the claim that needs evidence attached to it.
//
// The log is trimmed rather than uploaded whole. A full test log is mostly noise, costs tokens
// every time the issue is read afterwards, and the part anyone needs is the tail — where the
// failure is.
//
// params: issueCode, kind, exitCode?, summary?, log?, command?, durationMs?
// Returns: { issueCode, commentId }

const issueSvc = require("../issueManagerService");

const KINDS = ["test", "build", "script", "lint", "other"];

// Enough to hold a stack trace and the assertions around it; short enough that an issue with
// several attached runs stays readable.
const LOG_TAIL_CHARS = 4000;

exports.intent = "attach_run_result";
exports.scope = "comments:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "로컬 실행 결과(테스트·빌드·스크립트)를 이슈에 댓글로 기록",
  when: "데스크탑에서 테스트나 스크립트를 돌린 뒤. 결과를 대화에만 남기지 말고 이슈에 붙인다",
  returns: "{ issueCode, commentId }",
  pitfalls: [
    "로그는 뒤에서 4000자만 남는다 — 실패 원인은 보통 끝에 있다",
    "댓글은 되돌릴 수 없다 — 잘못 붙였으면 직접 삭제해야 한다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "이슈 코드 (예: FON-123)" },
    kind: { type: "string", enum: KINDS, description: "실행 종류" },
    command: { type: "string", description: "실제로 실행한 명령" },
    exitCode: { type: "number", description: "종료 코드. 0 이면 성공" },
    summary: { type: "string", description: "한 줄 요약. 없으면 exitCode 로 생성" },
    log: { type: "string", description: "표준 출력/에러. 뒤에서 4000자만 보존된다" },
    durationMs: { type: "number", description: "소요 시간(ms)" },
  },
  required: ["issueCode", "kind"],
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

// AIW-5-8 — pull the failing test names out of the log.
//
// Deterministic extraction rather than a model summary: the names are right there in the output,
// and a model asked to summarize a 4000-character log will sometimes paraphrase a test name into
// something that does not exist. A wrong test name is worse than no summary, because someone will
// go looking for it.
const FAILURE_PATTERNS = [
  // node:test / tap
  /^not ok \d+ - (.+)$/gm,
  // jest / vitest
  /^\s*[×✕✗]\s+(.+?)(?:\s+\d+\s*ms)?$/gm,
  // pytest
  /^FAILED\s+(\S+)/gm,
  // cargo
  /^\s*(\S+)\s+\.\.\.\s+FAILED$/gm,
  // go
  /^\s*--- FAIL:\s+(\S+)/gm,
];

function extractFailures(log) {
  const out = [];
  const seen = new Set();
  for (const re of FAILURE_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(log)) !== null) {
      const name = (m[1] || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
      // A run with hundreds of failures usually has one cause; listing them all buries it.
      if (out.length >= 20) return out;
    }
  }
  return out;
}

function tailOf(log) {
  const s = String(log || "");
  if (s.length <= LOG_TAIL_CHARS) return { text: s, truncated: false };
  return { text: s.slice(-LOG_TAIL_CHARS), truncated: true };
}

exports.validate = (params = {}) => {
  if (!params.issueCode) throw badRequest("issueCode 필수");
  const kind = String(params.kind || "");
  if (!KINDS.includes(kind)) {
    throw badRequest(`kind 는 ${KINDS.join(", ")} 중 하나여야 합니다`);
  }
  const exitCode =
    params.exitCode !== undefined && params.exitCode !== null ? Number(params.exitCode) : null;
  if (exitCode !== null && !Number.isFinite(exitCode)) throw badRequest("exitCode 는 숫자");

  return {
    issueCode: String(params.issueCode),
    kind,
    command: params.command ? String(params.command) : null,
    exitCode,
    summary: params.summary ? String(params.summary) : null,
    log: params.log ? String(params.log) : null,
    durationMs: Number.isFinite(Number(params.durationMs)) ? Number(params.durationMs) : null,
  };
};

function buildBody(v) {
  const passed = v.exitCode === 0;
  const head =
    v.summary ||
    (v.exitCode === null
      ? `${v.kind} 실행 결과`
      : passed
        ? `${v.kind} 통과`
        : `${v.kind} 실패 (exit ${v.exitCode})`);

  const lines = [`**${head}**`];
  const meta = [];
  if (v.command) meta.push(`명령: \`${v.command}\``);
  if (v.durationMs !== null) meta.push(`소요: ${(v.durationMs / 1000).toFixed(1)}s`);
  if (meta.length) lines.push(meta.join(" · "));

  // Named failures go above the log, so the reader does not have to scan for them.
  const failures = v.log && !passed ? extractFailures(v.log) : [];
  if (failures.length) {
    lines.push(
      `실패한 테스트 ${failures.length}건:\n` + failures.map(f => `- \`${f}\``).join("\n")
    );
  }

  if (v.log) {
    const { text, truncated } = tailOf(v.log);
    if (truncated) lines.push(`_로그가 길어 마지막 ${LOG_TAIL_CHARS}자만 표시합니다._`);
    lines.push("```\n" + text + "\n```");
  }
  return lines.join("\n\n");
}

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const found = await issueSvc.findIssueByCode(v.issueCode, req?.activeOrgId);
  if (!found) {
    const e = new Error(`이슈 ${v.issueCode} 미존재`);
    e.statusCode = 404;
    e.errorCode = "NOT_FOUND";
    throw e;
  }
  const { issue, project } = found;
  const body = buildBody(v);

  if (dryRun) {
    return {
      dryRun: true,
      issueCode: v.issueCode,
      wouldComment: body,
      failures: v.log && v.exitCode !== 0 ? extractFailures(v.log) : [],
      logTruncated: v.log ? tailOf(v.log).truncated : false,
    };
  }

  const out = await issueSvc.addComment(
    project.id,
    issue.id,
    {
      userId: req?.user?.sub || null,
      userName: req?.currentUser?.name || req?.user?.name || null,
      content: body,
    },
    req?.actor
  );

  return {
    issueCode: v.issueCode,
    commentId: out?.id || null,
    // Surfaced so the run panel can label this event irreversible without a lookup table.
    reversible: false,
  };
};

// Exported for the failure-extraction tests.
exports._internals = { extractFailures };
