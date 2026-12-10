// start_issue_work: hand an issue to a local coding agent, in its own session.
//
// IST-2. The quick conversation (⌘I) could only talk. This is the tool that lets it act on the
// answer: "IST-2 작업 시작해줘" opens a fresh agent session on the checkout registered for that
// project and gives it the issue brief.
//
// WRITE by classification, and deliberately so. Nothing in the tracker changes here — the work
// happens in a checkout on the user's machine — but an agent that starts editing files is exactly
// the kind of act the approval gate exists for, and `issues:write` is what puts it there. The
// alternative (a read-scoped directive like navigate_to) would let a model launch a coding agent
// with no one asked.
//
// The server never starts anything. It resolves the issue and returns the brief material; the
// desktop client owns the runners, so it is the only side that can spawn one. Same split as
// agentLocalLoop: desktop owns the model, server owns the record.
//
// params: issueCode, instruction?, model?, permissionMode?
// Returns: { issueCode, issueId, projectId, projectPrefix, issue, parent, subIssues, siblings,
//            comments, instruction, model, permissionMode }

const issueSvc = require("../issueManagerService");

// Mirrors PERMISSION_MODES in web/src/stores/agentSessionStore.ts, minus the empty string that
// stands for "unset" there — omitting the parameter is how that is said here.
const PERMISSION_MODES = ["plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions"];

const SUB_ISSUE_LIMIT = 50;
const COMMENT_LIMIT = 30;

exports.intent = "start_issue_work";
exports.scope = "issues:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "이슈 하나를 로컬 코딩 에이전트에게 새 세션으로 맡긴다. 승인되면 창을 띄우지 않고 바로 시작한다",
  when:
    "사용자가 이슈 작업을 '시작'·'진행'·'맡겨'라고 지시할 때. 이슈를 새로 만들면서 함께 시작해 달라고 하면 " +
    "create_issue_with_setup 을 먼저 부르고, 그 미리보기가 알려준 wouldCreateCode 를 issueCode 로 이어서 부른다",
  returns: "{ issueCode, issue, parent, subIssues, siblings, comments, instruction, model, permissionMode }",
  pitfalls: [
    "실제 실행은 데스크탑 앱에서만 된다 — 브라우저에는 로컬 러너가 없다",
    "모델·권한·프롬프트는 사용자가 직접 말한 경우에만 채운다. 비워 두면 프로젝트/앱 기본 설정으로 나간다",
    "같은 승인에서 생성되는 이슈를 가리키면 미리보기 단계에서는 아직 존재하지 않아 pending 으로 표시된다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "작업을 맡길 이슈 코드 (예: IST-2)" },
    instruction: {
      type: "string",
      description: "표준 브리핑에 덧붙일 한 번짜리 지시. 사용자가 말한 것만 넣는다",
    },
    model: {
      type: "string",
      description: "사용자가 모델을 콕 집어 말했을 때만. 비우면 프로젝트/러너 기본 모델",
    },
    permissionMode: {
      type: "string",
      enum: PERMISSION_MODES,
      description: "사용자가 권한 수준을 말했을 때만. 비우면 앱 기본 설정",
    },
  },
  required: ["issueCode"],
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

function notFound(msg) {
  const e = new Error(msg);
  e.statusCode = 404;
  e.errorCode = "NOT_FOUND";
  return e;
}

exports.validate = (params = {}) => {
  if (!params.issueCode) throw badRequest("issueCode 필수");
  const mode = params.permissionMode ? String(params.permissionMode) : null;
  if (mode && !PERMISSION_MODES.includes(mode)) {
    throw badRequest(`permissionMode 는 ${PERMISSION_MODES.join("/")} 중 하나여야 합니다`);
  }
  // Blank collapses to null rather than to "". Null is what makes the client fall back to the
  // configured default; an empty string is a value, and the runner would be told to use it.
  const text = (v) => {
    const s = v === undefined || v === null ? "" : String(v).trim();
    return s || null;
  };
  return {
    issueCode: String(params.issueCode).trim().toUpperCase(),
    instruction: text(params.instruction),
    model: text(params.model),
    permissionMode: mode,
  };
};

function brief(i) {
  return { code: i.code, title: i.title, status: i.status || "", type: i.type || "" };
}

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;
  const found = await issueSvc.findIssueByCode(v.issueCode, orgId);

  if (dryRun) {
    // A code that does not resolve yet is not necessarily wrong: create_issue_with_setup hands the
    // model the code it *would* create, and starting work on it in the same breath is the flow
    // this tool exists for. The approval row says so rather than pretending the issue is there.
    if (!found) {
      return {
        dryRun: true,
        wouldStart: v.issueCode,
        pending: true,
        note: "아직 없는 이슈입니다 — 이 승인에서 함께 생성될 예정이면 그때 시작합니다",
        instruction: v.instruction,
        model: v.model,
        permissionMode: v.permissionMode,
      };
    }
    return {
      dryRun: true,
      wouldStart: found.issue.code,
      title: found.issue.title,
      projectPrefix: found.project.prefix || "",
      instruction: v.instruction,
      model: v.model,
      permissionMode: v.permissionMode,
    };
  }

  if (!found) throw notFound(`이슈 ${v.issueCode} 미존재`);
  const { issue, project } = found;

  // Everything the brief template names, gathered here rather than by the client. The desktop
  // already has to ask the server for all of it, and one call keeps the payload the client renders
  // and the payload the run recorded identical.
  const [siblingSource, comments] = await Promise.all([
    issueSvc.getIssuesByProject(project.id).catch(() => []),
    issueSvc.getComments(project.id, issue.id).catch(() => []),
  ]);
  const all = Array.isArray(siblingSource) ? siblingSource : [];

  const subIssues = all.filter((i) => i.parentId === issue.id).slice(0, SUB_ISSUE_LIMIT);
  const siblings = issue.parentId
    ? all.filter((i) => i.parentId === issue.parentId && i.id !== issue.id).slice(0, SUB_ISSUE_LIMIT)
    : [];
  const parent = issue.parentId ? all.find((i) => i.id === issue.parentId) || null : null;

  const commentList = (Array.isArray(comments) ? comments : comments?.items || []).slice(
    -COMMENT_LIMIT
  );

  return {
    issueCode: issue.code,
    issueId: issue.id,
    projectId: project.id,
    projectPrefix: project.prefix || "",
    issue: {
      code: issue.code,
      title: issue.title || "",
      description: issue.description || "",
      type: issue.type || "",
      status: issue.status || "",
    },
    parent: parent ? { code: parent.code, title: parent.title } : null,
    subIssues: subIssues.map(brief),
    siblings: siblings.map(brief),
    comments: commentList.map((c) => ({ author: c.userName || "", body: c.content || "" })),
    instruction: v.instruction,
    model: v.model,
    permissionMode: v.permissionMode,
  };
};

exports.PERMISSION_MODES = PERMISSION_MODES;
