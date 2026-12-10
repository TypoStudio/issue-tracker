// summarize_issue: collect everything needed to summarize one issue.
//
// READ-ONLY. Deliberately returns the raw material — issue fields, the comment thread, recent
// activity — rather than a written summary. The caller is already a model; having this executor
// make its own model call would double the token cost, hide that spend from the run's budget, and
// give the caller a summary it cannot adjust to what the user actually asked.
//
// params: issueCode, commentLimit?, activityLimit?
// Returns: { issue, comments, activity, counts }

const issueSvc = require("../issueManagerService");

exports.intent = "summarize_issue";
exports.scope = "issues:read";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "이슈 본문·댓글 스레드·최근 활동을 한 번에 반환",
  when: "이슈를 요약하거나, 결정 사항·미해결 논점을 정리해 달라는 요청을 받았을 때",
  returns: "{ issue, comments: [], activity: [], counts }",
  pitfalls: [
    "요약문이 아니라 원본을 반환한다 — 요약은 호출자가 한다",
    "댓글이 많으면 최신 순으로 잘린다 (commentLimit)",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "이슈 코드 (예: FON-123)" },
    commentLimit: { type: "number", description: "가져올 댓글 수, 최신순 (기본 50, 최대 200)" },
    activityLimit: { type: "number", description: "가져올 활동 수 (기본 20, 최대 100)" },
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

function clamp(v, def, min, max) {
  const n = v !== undefined ? Number(v) : def;
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
}

exports.validate = (params = {}) => {
  if (!params.issueCode) throw badRequest("issueCode 필수");
  return {
    issueCode: String(params.issueCode),
    commentLimit: clamp(params.commentLimit, 50, 1, 200),
    activityLimit: clamp(params.activityLimit, 20, 1, 100),
  };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const found = await issueSvc.findIssueByCode(v.issueCode, req?.activeOrgId);
  if (!found) {
    const e = new Error(`이슈 ${v.issueCode} 미존재`);
    e.statusCode = 404;
    e.errorCode = "NOT_FOUND";
    throw e;
  }
  const { issue, project } = found;

  const [comments, activity] = await Promise.all([
    issueSvc.getComments(project.id, issue.id).catch(() => []),
    issueSvc
      .getIssueActivity(project.id, issue.id, { limit: v.activityLimit })
      .catch(() => ({ items: [] })),
  ]);

  const allComments = Array.isArray(comments) ? comments : (comments?.items || []);
  const activityItems = Array.isArray(activity) ? activity : (activity?.items || []);

  return {
    issue: {
      code: issue.code,
      title: issue.title,
      description: issue.description || "",
      status: issue.status,
      priority: issue.priority,
      type: issue.type,
      assigneeId: issue.assigneeId,
      tags: issue.tags || [],
      startDate: issue.startDate || null,
      endDate: issue.endDate || null,
      isBlocked: !!issue.isBlocked,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      projectId: project.id,
      projectName: project.name,
    },
    // Newest first, then trimmed: a long thread's recent turns carry the current state, and the
    // opening comment is usually restated in the description anyway.
    comments: allComments.slice(-v.commentLimit).map(c => ({
      id: c.id,
      authorId: c.userId || c.authorId || null,
      authorName: c.userName || c.authorName || null,
      body: c.content || c.body || "",
      createdAt: c.createdAt,
    })),
    activity: activityItems.slice(0, v.activityLimit).map(a => ({
      eventType: a.eventType,
      actorId: a.actorId || null,
      createdAt: a.createdAt,
    })),
    counts: {
      comments: allComments.length,
      activity: activityItems.length,
    },
  };
};
