// link_issues: connect two issues (blocks, duplicates, relates-to).
//
// WRITE. Linking is how "이거 저것 때문에 막혀 있다" stops being a sentence in a comment and
// becomes something the product can act on — `blocks` drives the blocked flag, and unblocking
// happens automatically when the blocker closes.
//
// Reversible: the link can be deleted and nothing else changed. That is why it is not in the
// irreversible table, unlike a comment.
//
// params: issueCode, relation, targetCode
// Returns: { link }

const issueSvc = require("../issueManagerService");
const linkSvc = require("../issueLinkService");

const RELATIONS = ["blocks", "blocked-by", "duplicates", "duplicated-by", "relates-to"];

exports.intent = "link_issues";
exports.scope = "issues:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "두 이슈를 연결한다 (blocks · duplicates · relates-to)",
  when: "'이거 저것 때문에 막혀 있어', '이건 저것과 중복이야'",
  returns: "{ link }",
  pitfalls: [
    "방향이 있다 — A blocks B 와 A blocked-by B 는 반대다",
    "blocks 는 대상 이슈를 블로커 상태로 만든다",
    "중복 판단이 애매하면 relates-to 를 쓸 것",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "연결의 출발점이 되는 이슈 코드" },
    relation: { type: "string", enum: RELATIONS, description: "관계 종류" },
    targetCode: { type: "string", description: "대상 이슈 코드" },
  },
  required: ["issueCode", "relation", "targetCode"],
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
  if (!params.targetCode) throw badRequest("targetCode 필수");
  if (!RELATIONS.includes(params.relation)) {
    throw badRequest(`relation 은 ${RELATIONS.join(", ")} 중 하나여야 합니다`);
  }
  if (String(params.issueCode) === String(params.targetCode)) {
    throw badRequest("이슈를 자기 자신과 연결할 수 없습니다");
  }
  return {
    issueCode: String(params.issueCode),
    relation: params.relation,
    targetCode: String(params.targetCode),
  };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  // Both ends are resolved in the caller's organization. A link across organizations would put
  // one customer's issue code on another's board.
  const source = await issueSvc.findIssueByCode(v.issueCode, orgId);
  if (!source) {
    const e = new Error(`이슈 ${v.issueCode} 미존재`);
    e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e;
  }
  const target = await issueSvc.findIssueByCode(v.targetCode, orgId);
  if (!target) {
    const e = new Error(`대상 이슈 ${v.targetCode} 미존재`);
    e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e;
  }

  // IST-72: linking changes the source issue, so it needs edit rights on it (as POST …/links does).
  if (req) await require("../issueVisibility").assertCanEdit(req, source.issue);

  if (dryRun) {
    return {
      dryRun: true,
      wouldLink: {
        from: { code: v.issueCode, title: source.issue.title },
        relation: v.relation,
        to: { code: v.targetCode, title: target.issue.title },
      },
    };
  }

  const link = await linkSvc.createLink(
    source.project.id,
    source.issue.id,
    {
      relation: v.relation,
      targetProjectId: target.project.id,
      targetIssueId: target.issue.id,
      targetCode: v.targetCode,
      sourceCode: v.issueCode,
    },
    req?.actor?.userId || req?.user?.sub || null
  );
  return { link };
};
