const issueSvc = require("../services/issueManagerService");
const { t, resolveRequestLocale } = require("../i18n");

// Phase 10-4: allow agents to receive domain context in one call.
// guide is static markdown, prompts is the standard set, context is dynamic (based on current user/project).

const GUIDE_KO = `# Issue Tracker 에이전트 가이드

## 워크플로
1. **Triage**: 무할당 신규 이슈는 \`status=triage\` 인박스로 모인다. 우선순위/태그/담당자 제안은 Suggestion API로.
2. **In Progress**: 담당자가 잡으면 \`in_progress\`. \`isBlocked=true\`인 이슈는 자동 스킵.
3. **Review/Done**: 완료 후 \`done\` 전이. \`done\`되면 자기가 blocks하던 이슈가 자동 unblock.

## 문서 (조직 문서 / 프로젝트 문서)
- 문서는 **프로젝트** 단위로 묶인다: \`spaceId=<projectId>\`(프로젝트) 또는 \`spaceId='org'\`(조직 전체 공용).
- 문서는 **문서코드**(예: \`DEV-1\`, 조직 문서는 \`ORG-1\`)로 지목할 수 있다 — spaceId/docId 를 몰라도 된다.
- 읽기는 \`get_doc_by_code\` → 없으면 \`search_docs\`. 프로젝트 전체 훑기는 \`list_docs\`(메타만).
- 쓰기 전에 \`get_doc\` 으로 현재 본문을 확인할 것 — \`update_doc\` 은 본문 전체 교체이며, 제목/본문이 바뀌면 이전 내용이 버전으로 자동 스냅샷된다.
- 본문에서 \`[[FON-123]]\` 은 이슈로, \`@이름\` 은 사용자로 자동 링크된다. 검토 의견은 본문을 고치지 말고 \`add_doc_comment\` 로.
- 공개범위는 \`org\`(기본) / \`team\`(teamIds 필요) / \`private\`. 못 보는 문서는 목록·검색에서 아예 빠진다.

## 안전 규칙
- 직접 변경 금지. **Suggestion API**로만 제안하고 사람 승인을 기다림.
- \`isBlocked=true\`, \`isDeferred=true\` 이슈는 작업 큐에서 제외.
- 멱등성이 필요한 호출(이슈/댓글 생성)에는 \`Idempotency-Key\` 헤더 사용.
- 변경 추적은 \`/api/manage/projects/<id>/activity?since=<iso>\`로 증분 동기화.

## 주요 엔드포인트
- 이슈 검색: \`GET /api/manage/issues/search?q=status:open assignee:me priority:high&fields=code,status,assigneeId\`
- Suggestion: \`POST /api/manage/issues/<projectId>/<issueId>/suggestions\` body \`{ targetField, proposedValue, rationale }\`
- 활동 이력: \`GET /api/manage/issues/<projectId>/<issueId>/activity\`
- Webhook 등록: \`POST /api/manage/webhooks\` (master 전용)
- 문서 검색: \`GET /api/documents/docs/search?keyword=<kw>\` / 문서코드 조회: \`GET /api/documents/code/<CODE>\`
- 문서 목록: \`GET /api/documents/docs?spaceId=org|<projectId>\`, 생성: \`POST /api/documents/docs\`, 수정: \`PATCH /api/documents/docs/<spaceId>/<docId>\`
`;

const PROMPTS = [
  {
    id: "triage-issue",
    title: "이슈 트리아지",
    description: "신규 무할당 이슈에 우선순위·태그·담당자 제안",
    role: "user",
    body: "다음 이슈를 트리아지해주세요. 우선순위(urgent~low)와 적절한 담당자, 분류 태그를 제안해주세요. 직접 변경 X — Suggestion API로만.",
    requiredScopes: ["issues:read", "issues:write"],
    mcpPromptName: "triage-issue",
  },
  {
    id: "release-notes",
    title: "릴리즈 노트",
    description: "릴리즈에 포함된 이슈 목록으로 사용자 친화 릴리즈 노트 생성",
    role: "user",
    body: "릴리즈에 포함된 이슈들을 사용자 관점에서 그룹핑해 릴리즈 노트를 작성해주세요.",
    requiredScopes: ["issues:read"],
    mcpPromptName: "release-notes",
  },
  {
    id: "summarize-thread",
    title: "댓글 스레드 요약",
    description: "이슈 댓글 스레드를 요약해 핵심 결정·의문점·다음 액션 추출",
    role: "user",
    body: "이슈 댓글 스레드를 요약해주세요. 결정 사항, 미해결 의문, 제안된 다음 액션을 분리해 표시.",
    requiredScopes: ["issues:read"],
    mcpPromptName: "summarize-thread",
  },
  {
    id: "summarize-doc",
    title: "문서 요약",
    description: "문서 본문과 댓글을 핵심·미결 논점·후속 작업으로 분리해 요약",
    role: "user",
    body: "문서 본문과 댓글을 요약해주세요. 핵심 내용, 미결 논점, 후속 작업을 분리해 표시.",
    requiredScopes: ["issues:read"],
    mcpPromptName: "summarize-doc",
  },
  {
    id: "review-doc",
    title: "문서 검토",
    description: "문서의 사실오류·누락·구조 문제를 지적하고 댓글로 의견 등록",
    role: "user",
    body: "문서를 검토해 사실오류, 빠진 내용, 구조·가독성 문제를 지적해주세요. 본문 직접 수정 X — 댓글로만.",
    requiredScopes: ["issues:read", "comments:write"],
    mcpPromptName: "review-doc",
  },
  {
    id: "issue-to-doc",
    title: "이슈 → 문서화",
    description: "이슈와 댓글 스레드에서 남길 내용을 추려 문서 초안 작성",
    role: "user",
    body: "이슈와 댓글 스레드를 읽고 배경·결정 사항·구현 메모·남은 과제로 정리한 문서 초안을 만들어주세요.",
    requiredScopes: ["issues:read"],
    mcpPromptName: "issue-to-doc",
  },
  {
    id: "build-plugin",
    title: "확장기능 제작",
    description: "조직 확장기능 제작 전용 세션 — 저장소에 파일을 쓰지 않고 save_plugin_draft 로 초안만 올림",
    role: "user",
    body: "조직 확장기능을 만들어 주세요. 저장소에는 아무것도 쓰지 말고, 결과는 save_plugin_draft 로 초안으로만 올려 주세요.",
    requiredScopes: ["issues:write"],
    mcpPromptName: "build-plugin",
  },
  {
    id: "convert-to-plugin",
    title: "아티팩트 → 확장기능 변환",
    description: "HTML 샘플 페이지를 조직 확장기능(매니페스트 + 단일 HTML 페이지)으로 바꿔 대기 설치로 올림",
    role: "user",
    body: "HTML 아티팩트를 조직 확장기능으로 변환해 install_plugin 으로 올려주세요. 외부 URL·localStorage·fetch 는 SDK 호출로 바꾸고, 요청 내용은 이슈 본문 마크다운으로.",
    requiredScopes: ["config:admin"],
    mcpPromptName: "convert-to-plugin",
  },
  {
    id: "find-blockers",
    title: "블로커 추적",
    description: "isBlocked=true인 이슈와 차단 원인을 식별",
    role: "user",
    body: "현재 차단된 이슈들과 각각의 차단 원인(blocking issue 또는 외부 의존)을 정리해주세요.",
    requiredScopes: ["issues:read"],
  },
];

exports.getGuide = async (req, res) => {
  res.type("text/markdown").send(GUIDE_KO);
};

exports.getPrompts = async (req, res) => {
  res.json({ success: true, data: PROMPTS });
};

exports.getManifest = async (req, res, next) => {
  try {
    const { buildManifest } = require("../services/manifestService");
    const manifest = buildManifest(req);
    res.set("Cache-Control", "public, max-age=86400");
    res.json({ success: true, data: manifest });
  } catch (e) { next(e); }
};

exports.getQuota = async (req, res, next) => {
  try {
    const { getQuota } = require("../services/quotaService");
    const data = await getQuota(req.actor);
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// AI model usage for the current month, in tokens.
//
// Distinct from /quota, which reports API *call* counts for rate limiting. Call count says nothing
// about model cost, so this is the number a self-host operator needs to answer "how much did the
// agent spend on my API key this month".
exports.getUsage = async (req, res, next) => {
  try {
    const provider = require("../services/modelProvider");
    const aiUsage = require("../services/aiUsageService");
    const data = await aiUsage.getUsage({
      orgId: req.activeOrgId,
      userId: req.user?.sub,
    });
    res.json({
      success: true,
      data: {
        ...data,
        configured: provider.isConfigured(),
        // Credit balance belongs to the SaaS deployment; self-host runs on the customer's own key.
        billingEnabled: process.env.BILLING_ENABLED === "true",
      },
    });
  } catch (e) { next(e); }
};

exports.runIntent = async (req, res, next) => {
  try {
    const { intent, dryRun, runId } = req.body || {};
    if (!intent) {
      const e = new Error(t("errors.agent.intent_required", resolveRequestLocale(req))); e.statusCode = 400; e.errorCode = "BAD_REQUEST";
      throw e;
    }
    const runner = require("../services/intentRunner");
    // Resolve "@me" now so the stored proposal carries the requester's id, not the approver's.
    const params = runner.resolveSelfRefs((req.body || {}).params, req);

    // A client-driven loop (the desktop path, where the model runs in a local CLI) reports its
    // run id here. Recording the call is what lets the server bound a loop it does not run —
    // recordToolCall throws once the run passes its ceiling.
    //
    // It is also where the approval gate is enforced for that loop. A write arriving with a run id
    // is ALWAYS executed as a dry run, whatever the request body says: the client sending the flag
    // is the same client running the model, so trusting it would mean the gate holds only while
    // the loop behaves. The proposal is stored on the run and applied later by /runs/:id/approve,
    // which the model cannot call.
    const isWrite = String(runner.getCatalog().find(c => c.intent === intent)?.scope || "")
      .includes(":write");
    const gated = !!runId && isWrite;
    const effectiveDryRun = gated ? true : !!dryRun;

    if (runId && req.activeOrgId) {
      const agentRunService = require("../services/agentRunService");
      await agentRunService.recordToolCall(req.activeOrgId, runId, {
        name: intent,
        input: params || {},
        dryRun: effectiveDryRun,
      });
    }

    const result = await runner.dispatch(intent, params || {}, { req, dryRun: effectiveDryRun });

    if (gated && req.activeOrgId) {
      const agentRunService = require("../services/agentRunService");
      await agentRunService.appendProposal(req.activeOrgId, runId, {
        tool: intent,
        input: params || {},
        preview: result,
      });
    }

    res.json({
      success: true,
      data: { intent, dryRun: effectiveDryRun, awaitingApproval: gated, result },
    });
  } catch (e) { next(e); }
};

// AIW-4-1: natural language in, tool calls + answer out.
//
// Read-only unless the caller explicitly opts in — and the write path still stops at a proposal,
// because "nothing changes before approval" is only true if the model has no way to skip it.
exports.ask = async (req, res, next) => {
  try {
    const { question, context, history, allowWrites } = req.body || {};
    const agentAsk = require("../services/agentAskService");
    const data = await agentAsk.ask({
      question,
      req,
      context: context || {},
      history: Array.isArray(history) ? history : [],
      allowWrites: allowWrites === true,
    });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// AIW-7-1 / 7-6: what each tool can reach, for the permissions screen.
//
// Answers the question a scope string cannot: not "which endpoint does this check" but "can this
// agent change my data, and can anything leave the building".
exports.getToolPermissions = async (req, res, next) => {
  try {
    const svc = require("../services/toolScopeService");
    // For a JWT the answer is "everything the user may do", so no scope filter applies. An API
    // token carries its own scopes and sees them reflected here.
    const grantedScopes = req.user?.authType === "api_token" ? (req.tokenScopes || []) : null;
    res.json({
      success: true,
      data: {
        scopes: svc.describeScopes({ grantedScopes }),
        tools: svc.describeTools({ grantedScopes }),
        scoped: grantedScopes !== null,
      },
    });
  } catch (e) { next(e); }
};

// AIW-6-7: the entry point a scheduler calls.
//
// There is no timer in this codebase and adding one is a deployment decision, not a code one:
// Lambda has EventBridge, a self-host has cron. This endpoint is the seam both plug into — it
// runs the periodic checks once and fires the configured triggers, so the scheduler only has to
// know how to make an authenticated POST.
//
// Deliberately does not change anything. A scheduled job that could write would apply changes
// while nobody is watching, which is the one situation where "the user approves first" cannot
// hold.
exports.runScheduled = async (req, res, next) => {
  try {
    const runner = require("../services/intentRunner");
    const { projectId, checks } = req.body || {};
    const wanted = Array.isArray(checks) && checks.length ? checks : ["find_risks"];

    const ALLOWED = new Set(["find_risks", "weekly_report", "triage_inbox"]);
    const invalid = wanted.filter(c => !ALLOWED.has(c));
    if (invalid.length) {
      const e = new Error(`예약 실행할 수 없는 검사: ${invalid.join(", ")}`);
      e.statusCode = 400; e.errorCode = "BAD_REQUEST";
      throw e;
    }

    const results = {};
    for (const check of wanted) {
      try {
        results[check] = await runner.dispatch(check, { projectId }, { req });
      } catch (err) {
        // One failing check must not cancel the rest — a scheduled sweep that stops at the first
        // bad project reports nothing for the good ones.
        results[check] = { error: err?.message || String(err) };
      }
    }
    res.json({ success: true, data: { ranAt: new Date().toISOString(), projectId: projectId || null, results } });
  } catch (e) { next(e); }
};

// Open a run for a client-driven loop.
//
// The desktop runs the model on a local CLI, so the loop is not ours — but the run is. This hands
// back the system prompt and tool schemas the client should use, so both paths speak from the same
// definitions rather than the client keeping its own copy that drifts.
exports.openRun = async (req, res, next) => {
  try {
    const { question, context } = req.body || {};
    if (!question || !String(question).trim()) {
      const e = new Error("question 필수"); e.statusCode = 400; e.errorCode = "BAD_REQUEST";
      throw e;
    }
    const runSvc = require("../services/agentRunService");
    const intentRunner = require("../services/intentRunner");
    const agentAsk = require("../services/agentAskService");

    const run = await runSvc.start({
      orgId: req.activeOrgId,
      actor: req.actor,
      question: String(question),
    });
    await runSvc.transition(req.activeOrgId, run.runId, runSvc.STATUS.PLANNING);

    res.json({
      success: true,
      data: {
        runId: run.runId,
        systemPrompt: agentAsk.SYSTEM_PROMPT,
        // Read-only, same as the server path. A write tool reaching a client-driven loop would
        // have no approval gate in front of it at all.
        // Writes included. They cannot be applied from this path: /agent/intents forces a dry
        // run for any write carrying a run id and stores it as a proposal instead, so offering
        // the tool lets the model draft a change without being able to make one.
        tools: intentRunner.getToolDefinitions(),
        maxToolCalls: runSvc.MAX_TOOL_CALLS_PER_RUN,
        context: context || {},
      },
    });
  } catch (e) { next(e); }
};

// Close a client-driven run. The server decides the terminal state — the client cannot be trusted
// to report "nothing needs approval" about a loop it ran itself.
exports.closeRun = async (req, res, next) => {
  try {
    const { answer, stoppedBy } = req.body || {};
    const runSvc = require("../services/agentRunService");
    const orgId = req.activeOrgId;
    const { runId } = req.params;

    const run = await runSvc.get(orgId, runId);
    const proposals = run.proposals || [];

    await runSvc.recordResult(orgId, runId, {
      // The model's answer is conversation content. Kept only when the deployment asked for it
      // (AGENT_RUN_CONTENT=full) — see agentRunService's note on why the default is not that.
      summary: runSvc.KEEPS_CONTENT && answer ? String(answer).slice(0, 500) : null,
      changes: [],
      reversible: proposals.length ? null : true,
    });

    if (proposals.length) {
      await runSvc.transition(orgId, runId, runSvc.STATUS.AWAITING_APPROVAL);
    } else if (stoppedBy === "interrupted") {
      // The user ended the turn from the conversation. Not a failure, and not a completion either.
      await runSvc.transition(orgId, runId, runSvc.STATUS.CANCELLED, { reason: stoppedBy });
    } else if (stoppedBy === "server_limit" || stoppedBy === "max_steps") {
      await runSvc.transition(orgId, runId, runSvc.STATUS.FAILED, { reason: stoppedBy });
    } else {
      await runSvc.transition(orgId, runId, runSvc.STATUS.COMPLETED);
    }

    res.json({ success: true, data: { runId, proposals } });
  } catch (e) { next(e); }
};

exports.getIntents = async (req, res, next) => {
  try {
    const runner = require("../services/intentRunner");
    res.json({ success: true, data: runner.getCatalog() });
  } catch (e) { next(e); }
};

exports.getRun = async (req, res, next) => {
  try {
    const { runId } = req.params;
    const runSvc = require("../services/runService");
    const data = await runSvc.getRunDetail(req.activeOrgId, runId);
    if (!data) { const e = new Error(t("errors.agent.run_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// AIW-4-7: apply what the user approved.
//
// The request carries no changes — only the run id. Everything applied comes from the proposals
// stored when the preview was shown, so the approved change and the applied change cannot differ.
exports.approveRun = async (req, res, next) => {
  try {
    const agentRunService = require("../services/agentRunService");
    const intentRunner = require("../services/intentRunner");
    // AIW-4-6: stamp the run onto the actor before applying, so every activity event written
    // during application carries it. The activity log already has a place for this
    // (`actorRunId`); without setting it, an approved agent change is indistinguishable from a
    // person editing the issue by hand, and the issue's history loses the fact that a run
    // produced it.
    //
    // `type` deliberately stays the approver's. A human made the decision — recording the actor
    // as an agent would move the accountability to the thing that only proposed.
    req.actor = { ...(req.actor || {}), runId: req.params.runId };

    const data = await agentRunService.approve(req.activeOrgId, req.params.runId, {
      approverId: req.user?.sub,
      apply: (proposal) =>
        intentRunner.dispatch(proposal.tool, proposal.input, { req, dryRun: false }),
    });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.rejectRun = async (req, res, next) => {
  try {
    const agentRunService = require("../services/agentRunService");
    const data = await agentRunService.reject(req.activeOrgId, req.params.runId, {
      approverId: req.user?.sub,
      reason: req.body?.reason || null,
    });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// AIW-3-3: the list the run panel opens on.
exports.listRuns = async (req, res, next) => {
  try {
    const agentRunService = require("../services/agentRunService");
    const { limit, cursor, mine } = req.query;
    const data = await agentRunService.list(req.activeOrgId, {
      limit: limit ? Number(limit) : 20,
      cursor: cursor || undefined,
      actorId: mine === "true" ? req.user?.sub : undefined,
    });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.revertRun = async (req, res, next) => {
  try {
    const { runId } = req.params;
    const dryRun = !(req.query.dryRun === "false" || req.body?.dryRun === false);
    const runSvc = require("../services/runService");
    const data = await runSvc.revertRun(runId, { dryRun, actor: req.actor });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.getContext = async (req, res, next) => {
  try {
    const { projectId } = req.query;
    const userId = req.user?.sub;

    const out = {
      requesterUserId: userId,
      requesterActorType: req.actor?.type || "human",
      requesterLocale: req.currentUser?.locale || "ko",
      now: new Date().toISOString(),
      activeProjectId: projectId || null,
    };

    out.activeOrgId = req.activeOrgId || null;

    // Number of open issues assigned to the user, within the active organization.
    // AIW-2-3: this used to omit orgId, so a member of two organizations saw both counted here.
    const myOpen = await issueSvc.searchIssues({
      orgId: req.activeOrgId,
      assigneeId: userId, status: "backlog,planned,in_progress,review",
      pageSize: 1, page: 1,
    });
    out.myOpenCount = myOpen.total;

    // project context
    if (projectId) {
      const triage = await issueSvc.getTriageIssues(projectId);
      out.triageQueueSize = triage.length;
    }
    res.json({ success: true, data: out });
  } catch (e) { next(e); }
};
