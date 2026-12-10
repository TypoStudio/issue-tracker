// add_comment: leave a comment on an issue.
//
// WRITE. The most common thing anyone does to an issue that is not a field change, and the one
// the conversation could not do — asking the agent to "정리해서 이슈에 남겨줘" ended with the
// summary in a chat window nobody else can see.
//
// Irreversible by nature: revert inverts field changes, and a posted comment is not one. The
// approval screen says so before the click (toolScopeService), and the run records it after.
//
// params: issueCode, content
// Returns: { issueCode, commentId }

const issueSvc = require("../issueManagerService");

// Long enough for a real write-up, short enough that a runaway model cannot paste a transcript.
const MAX_CHARS = 5000;

exports.intent = "add_comment";
exports.scope = "comments:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "이슈에 댓글을 남긴다",
  when: "'이슈에 정리해서 남겨줘', 조사 결과나 결정 사항을 기록할 때",
  returns: "{ issueCode, commentId }",
  pitfalls: [
    "댓글은 되돌리기로 취소되지 않는다 — 승인 전에 내용을 확인할 것",
    "본문은 마크다운으로 렌더된다",
    "@이름 은 멘션으로 처리되어 상대에게 알림이 간다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "이슈 코드 (예: FON-123)" },
    content: { type: "string", description: `댓글 본문. 마크다운. 최대 ${MAX_CHARS}자` },
  },
  required: ["issueCode", "content"],
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

exports.validate = (params = {}) => {
  if (!params.issueCode) throw badRequest("issueCode 필수");
  const content = String(params.content || "").trim();
  if (!content) throw badRequest("content 필수");
  if (content.length > MAX_CHARS) throw badRequest(`content 는 ${MAX_CHARS}자 이하`);
  return { issueCode: String(params.issueCode), content };
};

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

  if (dryRun) {
    return {
      dryRun: true,
      issueCode: v.issueCode,
      issueTitle: issue.title,
      wouldComment: v.content,
      reversible: false,
    };
  }

  const out = await issueSvc.addComment(
    project.id,
    issue.id,
    {
      userId: req?.user?.sub || null,
      userName: req?.currentUser?.name || req?.user?.name || null,
      content: v.content,
    },
    req?.actor
  );
  return { issueCode: v.issueCode, commentId: out?.id || null, reversible: false };
};
