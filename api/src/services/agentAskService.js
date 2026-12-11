// The natural-language entry point: one user sentence in, tool calls and an answer out.
//
// There is deliberately no sentence parser here. The model is handed the intent registry as tool
// definitions and fills the parameters in itself, which means `applyIssueFilters` stays the single
// definition of what a filter is. A second parser that only the agent path used would drift from
// the screens within a release.

const aiService = require("./aiService");
const intentRunner = require("./intentRunner");
const runSvc = require("./agentRunService");

// Everything in this string has to be byte-identical across users and requests, because it sits in
// the cached prefix. Nothing user-specific, nothing time-specific — those go in the messages,
// where they cost full price but only for themselves. See anthropicProvider.buildSystem.
const SYSTEM_PROMPT = `당신은 이슈 트래커의 업무 보조 에이전트입니다.

## 원칙
- 도구로 확인할 수 있는 것은 추측하지 말고 도구를 호출한다.
- 조회 결과가 목록이면 텍스트로 나열하지 말고 navigate_to 로 해당 화면을 열어준다.
- 변경이 필요하면 해당 도구를 그대로 호출한다. 호출은 미리보기로만 실행되고 실제 적용은 사용자
  승인 후에 일어나므로, 설명만 하고 도구를 부르지 않으면 사용자는 승인할 것을 받지 못한다.
- 미리보기 결과를 받으면 무엇이 바뀌는지 한두 문장으로 요약한다.
- 답은 결론부터 쓴다. 한두 문장이면 충분한 질문에 여러 문단으로 답하지 않는다.

## 값 규약
우선순위: urgent, critical, high, medium, low (normal 은 없다)
상태: triage, backlog, planned, in_progress, review, done, blocked
"미완료" 는 backlog,planned,in_progress,review 를 뜻한다.

## 사용자 지칭
사용자가 자기 자신을 가리키면(내, 나의, 제, my) assigneeId 에 "@me" 를 쓴다.

## 이슈 작업 지시
- "작업 시작해줘", "이거 맡겨" 같은 지시는 start_issue_work 로 넘긴다. 설명만 하고 끝내지 않는다.
- 모델·권한·추가 지시는 사용자가 직접 말한 것만 채운다. 말하지 않은 값은 비워 둬야 프로젝트·앱 기본 설정으로 나간다.
- 이슈를 새로 만들면서 바로 시작해 달라고 하면 create_issue_with_setup 을 먼저 부르고, 그 미리보기가 돌려준
  wouldCreateCode 를 issueCode 로 start_issue_work 를 이어서 부른다. 승인 한 번으로 생성과 시작이 함께 일어난다.
- 이슈 여러 개를 한꺼번에 맡기라고 하면 start_issue_work 를 여러 번 부르지 말고 start_issues_work 에 issueCodes 로
  모아 한 번 부른다. 조건으로 말하면(예: "이번 릴리스 미완료 이슈 다") search_issues 로 코드를 먼저 모은다.
  일부가 실패해도 나머지는 시작되므로, 적용 결과의 failed 를 건별로 알려 준다.

## 고객지원(CRM) 티켓
- 프로젝트 이름만 들었으면 list_projects 로 접두어와 template 을 먼저 확인한다. 티켓(create_ticket)은
  template 이 crm 인 프로젝트에만 만들 수 있고, 일반 프로젝트면 create_issue_with_setup 을 쓴다.
- 고객사는 create_account, 담당자는 create_contact, 티켓은 create_ticket 이다. 만들기 전에 list_accounts 로
  이미 등록돼 있는지 확인하고, 있으면 그 id 를 쓴다.
- 셋을 함께 만들 때는 **고객사 → 담당자 → 티켓 순서로 호출한다**. 승인은 호출한 순서대로 적용되므로
  순서가 뒤집히면 아직 없는 고객사를 참조하게 된다.
- 아직 만들지 않은 고객사·담당자는 id 가 없으므로 accountName·contactName 으로 가리킨다. 미리보기에
  pending: true 로 표시되면 같은 승인에서 앞선 호출이 먼저 만든다는 뜻이며 오류가 아니다.
- crm.* 값은 분류체계의 실제 항목 key 다. 사용자가 말하지 않은 값은 추측해서 채우지 않는다.
- 담당자의 이름·전화·이메일은 개인정보다. list_accounts 로 받은 값은 마스킹된 것이므로 원문인 것처럼
  옮겨 적지 말고, 사용자가 직접 말한 연락처만 기록한다.`;

// Read-only by default. Opting in with allowWrites does NOT let the model write: write tools are
// executed as dry runs and the result is held as a proposal for the user to approve.
//
// The model never gets a path to a real write. That is the difference between "we ask before
// writing" and "writing is impossible without an approval" — only the second survives a model
// that decides the user already agreed.
//
// `triggers:me` is here for the operations-setup lookups (templates, preview, status), which the
// REST routes hold to that scope. The same scope also carries the two operations-setup writes, so
// a scope alone no longer says "read": the read-only tool list drops every write intent by
// intentRunner.isWriteIntent as well, and a write that is offered is still only ever a dry run.
const READ_SCOPES = ["issues:read", "triggers:me"];

function isWriteTool(name) {
  return intentRunner.isWriteIntent(name);
}

function toolsFor({ allowWrites }) {
  if (allowWrites) return intentRunner.getToolDefinitions();
  return intentRunner.getToolDefinitions({ scopes: READ_SCOPES }).filter(t => !isWriteTool(t.name));
}

// AIW-7-4 — team and personal instructions.
//
// Appended to the messages, never to SYSTEM_PROMPT. Team guidance differs per team and personal
// guidance per user, so putting either in the system prompt would split the prompt cache along
// that axis and charge every user full price for a prefix that is otherwise identical.
//
// Team guidance comes first: it is the organization speaking, and a personal preference that
// contradicts it should read as the later, narrower instruction rather than the other way round.
function buildInstructionMessage({ teamInstructions, personalInstructions } = {}) {
  const blocks = [];
  if (teamInstructions) blocks.push(`<team_instructions>\n${teamInstructions}\n</team_instructions>`);
  if (personalInstructions) {
    blocks.push(`<personal_instructions>\n${personalInstructions}\n</personal_instructions>`);
  }
  return blocks.length ? blocks.join("\n\n") : null;
}

function buildContextMessage(context = {}) {
  const lines = [];
  if (context.now) lines.push(`현재 시각: ${context.now}`);
  if (context.route) lines.push(`보고 있는 화면: ${context.route}`);
  if (context.projectId) lines.push(`선택된 프로젝트: ${context.projectId}`);
  if (context.issueCode) lines.push(`선택된 이슈: ${context.issueCode}`);
  if (!lines.length) return null;
  return `<context>\n${lines.join("\n")}\n</context>`;
}

/**
 * Answer one question.
 *
 * @param {Object} opts
 * @param {string} opts.question
 * @param {Object} opts.req            Express request — carries actor, activeOrgId, scopes.
 * @param {Object} [opts.context]      Current route / project / issue, from the client.
 * @param {Array}  [opts.history]      Prior turns, oldest first.
 * @param {boolean} [opts.allowWrites] Opt in to write tools. Off by default.
 */
async function ask({ question, req, context = {}, history = [], allowWrites = false } = {}) {
  if (!question || !String(question).trim()) {
    const e = new Error("question 필수");
    e.statusCode = 400;
    e.errorCode = "BAD_REQUEST";
    throw e;
  }

  const tools = toolsFor({ allowWrites });

  const messages = [...history];
  const instructions = buildInstructionMessage({
    teamInstructions: req?.currentUser?.teamAgentInstructions || null,
    personalInstructions: req?.currentUser?.agentInstructions || null,
  });
  if (instructions) messages.push({ role: "user", content: instructions });
  const ctx = buildContextMessage({ now: new Date().toISOString(), ...context });
  if (ctx) messages.push({ role: "user", content: ctx });
  messages.push({ role: "user", content: String(question) });

  // What the client acted on, in order. The run panel shows this so the user can see which
  // filters produced the screen they are looking at rather than having to trust it.
  const toolCalls = [];
  const proposals = [];
  let navigation = null;

  // Every turn opens a run, including a read-only one that changes nothing. A run that exists
  // only when something was written would be missing exactly the turns worth auditing — the ones
  // that looked at data and stopped.
  const orgId = req?.activeOrgId;
  const run = orgId
    ? await runSvc.start({ orgId, actor: req.actor, question: String(question) })
    : null;
  const runId = run?.runId || null;

  try {
    if (runId) await runSvc.transition(orgId, runId, runSvc.STATUS.PLANNING);

    const result = await aiService.runToolLoop({
      system: SYSTEM_PROMPT,
      messages,
      tools,
      effort: process.env.AI_EFFORT || "medium",
      orgId,
      userId: req?.user?.sub,
      executeTool: async (call) => {
        if (!intentRunner.has(call.name)) {
          // Hand the mistake back rather than throwing: the model recovers by picking a real
          // tool, and an aborted turn loses the work already done.
          return { error: `unknown tool: ${call.name}` };
        }
        const write = isWriteTool(call.name);
        // Resolve "@me" before recording, so the stored proposal matches its preview.
        call = { ...call, input: intentRunner.resolveSelfRefs(call.input, req) };

        // Recorded before dispatch, not after: a call that throws is exactly the one worth
        // seeing in the run, and recording on the way out would drop it.
        if (runId) {
          await runSvc.recordToolCall(orgId, runId, {
            name: call.name,
            input: call.input,
            dryRun: write,
          });
        }

        // A write is always dispatched as a dry run here. The model sees what would change and
        // can describe it; the change itself waits for a person.
        const out = await intentRunner.dispatch(call.name, call.input, { req, dryRun: write });
        toolCalls.push({ name: call.name, input: call.input });
        if (write) {
          proposals.push({ tool: call.name, input: call.input, preview: out });
        }
        // navigate_to is an instruction to the client, not a result for the model, so it is
        // lifted out of the transcript and returned separately.
        if (call.name === "navigate_to") navigation = out;
        return out;
      },
      onStep: runId
        ? (step) => runSvc.addUsage(orgId, runId, step.usage).catch(() => {})
        : undefined,
    });

    if (runId) {
      await runSvc.recordResult(orgId, runId, {
        summary: result.text ? result.text.slice(0, 500) : null,
        // A read-only turn changed nothing, so there is nothing to undo and saying so is more
        // useful than leaving it null for the panel to guess at.
        changes: [],
        reversible: proposals.length ? null : true,
      });
      if (proposals.length) {
        // The proposals are stored on the run rather than handed to the client and sent back on
        // approval: a client that could re-send them could also edit them, and then the thing
        // approved would not be the thing previewed.
        await runSvc.saveProposals(orgId, runId, proposals);
        await runSvc.transition(orgId, runId, runSvc.STATUS.AWAITING_APPROVAL);
      } else {
        await runSvc.transition(orgId, runId, runSvc.STATUS.COMPLETED);
      }
    }

    return {
      runId,
      proposals,
      answer: result.text,
      stopReason: result.stopReason,
      refusalCategory: result.refusalCategory || null,
      navigation,
      toolCalls,
      usage: result.usage,
      steps: result.steps.length,
    };
  } catch (err) {
    if (runId) {
      await runSvc.recordError(orgId, runId, err).catch(() => {});
      await runSvc.transition(orgId, runId, runSvc.STATUS.FAILED, {
        reason: err?.errorCode || err?.message,
      }).catch(() => {});
    }
    throw err;
  }
}

module.exports = { ask, SYSTEM_PROMPT, buildInstructionMessage, READ_SCOPES };
