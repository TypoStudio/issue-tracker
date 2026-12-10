// summarize_space: doc inventory of one space (org or project) + maintenance signals
//
// READ-ONLY. params:
//   spaceId?: string       — 'org' (default) or a projectId
//   projectPrefix?: string — project prefix, used when spaceId is omitted
//   staleDays?: number = 90
//   limit?: number = 20

const docSvc = require("../documentService");

exports.intent = "summarize_space";
exports.scope = "issues:read";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "프로젝트(또는 조직 문서)의 문서 현황과 정리 대상을 요약",
  when: "문서 정리·인수인계 전에 무엇이 있고 무엇이 오래됐는지 파악할 때",
  returns: "{ space, totals, byTag, stale: [], untagged: [], recentlyUpdated: [] }",
  pitfalls: ["뷰어가 볼 수 있는 문서만 집계 — 공개범위 team/private 은 빠질 수 있음", "본문은 포함하지 않음 — get_doc 으로 별도 조회"],
};

exports.inputSchema = {
  type: "object",
  properties: {
    spaceId: { type: "string", description: "'org' 또는 projectId. projectPrefix 와 택일" },
    projectPrefix: { type: "string", description: "프로젝트 접두어. spaceId 생략 시 사용" },
    staleDays: { type: "number", description: "이 일수 이상 방치된 문서를 stale 로 (기본 90)" },
    limit: { type: "number", description: "1~100 (기본 20)" },
  },
  additionalProperties: false,
};

exports.validate = (params) => {
  const staleDays = params.staleDays !== undefined ? Number(params.staleDays) : 90;
  const limit = params.limit !== undefined ? Number(params.limit) : 20;
  if (!Number.isFinite(staleDays) || staleDays < 0) throw badRequest("staleDays는 0 이상 숫자여야 합니다");
  if (!Number.isFinite(limit) || limit < 1 || limit > 100) throw badRequest("limit은 1~100");
  return {
    staleDays, limit,
    spaceId: params.spaceId ? String(params.spaceId) : null,
    projectPrefix: params.projectPrefix ? String(params.projectPrefix) : null,
  };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const orgId = req.activeOrgId;
  if (!orgId) throw badRequest("활성 조직이 없습니다 (X-Org-Id)");

  let spaceId = v.spaceId;
  if (!spaceId && v.projectPrefix) {
    const issueSvc = require("../issueManagerService");
    const projects = await issueSvc.getProjects(orgId);
    const proj = (projects || []).find(p => p.prefix === v.projectPrefix);
    if (!proj) throw badRequest(`projectPrefix '${v.projectPrefix}' 미존재`);
    spaceId = proj.id;
  }
  if (!spaceId) spaceId = docSvc.ORG_SPACE;

  const viewer = docSvc.buildDocViewer(req);
  const docs = await docSvc.listDocs(orgId, spaceId, viewer);

  const staleBefore = new Date(Date.now() - v.staleDays * 86400000).toISOString();
  const byTag = {};
  const stale = [], untagged = [];

  for (const d of docs) {
    const tags = d.tags || [];
    for (const tag of tags) byTag[tag] = (byTag[tag] || 0) + 1;
    if (!tags.length) untagged.push(brief(d));
    const touchedAt = d.updatedAt || d.createdAt;
    if (touchedAt && touchedAt < staleBefore) stale.push(brief(d));
  }

  const recentlyUpdated = [...docs]
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
    .slice(0, v.limit)
    .map(brief);

  return {
    space: { spaceId, isOrgSpace: spaceId === docSvc.ORG_SPACE },
    totals: {
      docs: docs.length,
      stale: stale.length,
      untagged: untagged.length,
      roots: docs.filter(d => !d.parentId).length,
      tags: Object.keys(byTag).length,
    },
    byTag,
    stale: stale.slice(0, v.limit),
    untagged: untagged.slice(0, v.limit),
    recentlyUpdated,
    note: `stale 기준: ${v.staleDays}일 이상 미수정`,
  };
};

function brief(d) {
  return {
    id: d.id, code: d.code || null, title: d.title,
    tags: d.tags || [], visibility: d.visibility || "org",
    updatedAt: d.updatedAt || d.createdAt || null,
  };
}

function badRequest(msg) {
  const e = new Error(msg); e.statusCode = 400; e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}
