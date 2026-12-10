// propose_breakdown: split an issue into sub-issues, as a proposal.
//
// WRITE-scoped so it runs as a dry run inside the agent loop and needs approval to apply — which
// matters more here than for a field edit. A breakdown creates several issues at once, and a
// wrong one leaves a mess that has to be cleaned up by hand: issue creation is not reversible
// through the revert path.
//
// The split itself comes from the caller (a model reading the issue), not from this executor.
// What this adds is validation, parent resolution, and a preview shaped exactly like what would
// be created — so what the user approves is what appears.

const issueSvc = require("../issueManagerService");

const MAX_CHILDREN = 12;
const PRIORITIES = ["urgent", "critical", "high", "medium", "low"];

exports.intent = "propose_breakdown";
exports.scope = "issues:write";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "이슈를 하위 이슈 여러 개로 쪼개는 안을 만든다",
  when: "'이거 쪼개줘', 큰 이슈를 작업 단위로 나눠야 할 때",
  returns: "{ parent, children: [...] } — dryRun 이면 생성 예정 목록, 승인 후 실제 생성",
  pitfalls: [
    "생성된 이슈는 되돌리기로 취소되지 않는다 — 승인 전에 목록을 확인할 것",
    "하위 이슈는 최대 12개",
    "담당자·기한은 비워 두는 편이 낫다 — 사람이 배정하는 편이 정확하다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    parentCode: { type: "string", description: "쪼갤 이슈 코드 (예: FON-12)" },
    children: {
      type: "array",
      description: "만들 하위 이슈 목록. 각 항목은 한 사람이 한 번에 끝낼 수 있는 크기로",
      items: {
        type: "object",
        properties: {
          title: { type: "string", description: "하위 이슈 제목" },
          description: { type: "string", description: "무엇을 하면 끝인지" },
          priority: { type: "string", enum: PRIORITIES, description: "생략하면 부모를 따른다" },
          estimatePoints: { type: "number", description: "예상 공수" },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
  },
  required: ["parentCode", "children"],
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

exports.validate = (params = {}) => {
  if (!params.parentCode) throw badRequest("parentCode 필수");
  const children = Array.isArray(params.children) ? params.children : null;
  if (!children || !children.length) throw badRequest("children 은 1개 이상이어야 합니다");
  if (children.length > MAX_CHILDREN) {
    throw badRequest(`하위 이슈는 최대 ${MAX_CHILDREN}개입니다 (요청: ${children.length})`);
  }

  const cleaned = children.map((c, i) => {
    if (!c || !c.title) throw badRequest(`children[${i}].title 필수`);
    if (c.priority && !PRIORITIES.includes(c.priority)) {
      throw badRequest(`children[${i}].priority='${c.priority}' 은(는) 없는 값입니다`);
    }
    return {
      title: String(c.title),
      description: c.description ? String(c.description) : undefined,
      priority: c.priority || undefined,
      estimatePoints: Number.isFinite(Number(c.estimatePoints))
        ? Number(c.estimatePoints)
        : undefined,
    };
  });

  // Duplicate titles under one parent are almost always the model repeating itself rather than a
  // real split, and they are tedious to clean up afterwards.
  const seen = new Set();
  for (const c of cleaned) {
    const key = c.title.trim().toLowerCase();
    if (seen.has(key)) throw badRequest(`하위 이슈 제목이 중복됩니다: ${c.title}`);
    seen.add(key);
  }

  return { parentCode: String(params.parentCode), children: cleaned };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const found = await issueSvc.findIssueByCode(v.parentCode, req?.activeOrgId);
  if (!found) {
    const e = new Error(`이슈 ${v.parentCode} 미존재`);
    e.statusCode = 404;
    e.errorCode = "NOT_FOUND";
    throw e;
  }
  const { issue: parent, project } = found;

  const planned = v.children.map((c) => ({
    title: c.title,
    description: c.description || null,
    priority: c.priority || parent.priority,
    estimatePoints: c.estimatePoints ?? null,
    parentCode: parent.code,
    projectPrefix: project.prefix,
  }));

  if (dryRun) {
    return {
      dryRun: true,
      parent: { code: parent.code, title: parent.title },
      wouldCreate: planned,
      count: planned.length,
      // Stated in the preview rather than only in the run panel: this is the moment the decision
      // is made, and creation is not undoable.
      reversible: false,
    };
  }

  const created = [];
  for (const p of planned) {
    const issue = await issueSvc.createIssue(
      project.id,
      {
        title: p.title,
        description: p.description || "",
        priority: p.priority,
        estimatePoints: p.estimatePoints ?? undefined,
        parentId: parent.id,
        status: "backlog",
      },
      req?.currentUser?.name || req?.user?.name || null,
      req?.actor
    );
    created.push({ code: issue.code, title: issue.title });
  }

  return {
    parent: { code: parent.code, title: parent.title },
    created,
    count: created.length,
    reversible: false,
  };
};
