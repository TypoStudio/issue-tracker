// find_related_issues: candidate duplicates and neighbours for an issue (or a draft title).
//
// READ-ONLY. Scoring is deterministic — shared tags, title token overlap, same project, recency —
// and every result carries the reasons that produced it. That matters more than raw accuracy
// here: a duplicate warning the user cannot check is one they will learn to dismiss.
//
// No embeddings in this pass. Token overlap is weak on synonyms, which is the known limitation to
// revisit; it is not weak on the case this actually serves, where two people file the same bug in
// nearly the same words a week apart.

const issueSvc = require("../issueManagerService");

exports.intent = "find_related_issues";
exports.scope = "issues:read";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "유사·중복 가능성이 있는 이슈를 근거와 함께 반환",
  when: "이슈를 새로 만들기 직전, 또는 '중복 이슈 찾아줘' 요청을 받았을 때",
  returns: "{ candidates: [{ code, title, score, reasons: [] }], basis }",
  pitfalls: [
    "키워드·태그 기반이라 표현이 다른 중복은 놓칠 수 있다",
    "score 는 상대값이며 임계값이 아니다 — 판단은 사람이 한다",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "기준 이슈. title 과 택일" },
    title: { type: "string", description: "아직 만들지 않은 이슈의 제목. issueCode 와 택일" },
    tags: { type: "array", items: { type: "string" }, description: "title 과 함께 쓸 태그" },
    projectId: { type: "string", description: "이 프로젝트로 한정" },
    limit: { type: "number", description: "1~20 (기본 5)" },
  },
  additionalProperties: false,
};

function badRequest(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}

// Korean has no spaces to rely on for stemming, so this stays deliberately crude: split on
// non-word characters, drop very short tokens. Good enough to catch "결제 실패" against
// "결제가 실패함"; not good enough to catch a synonym, which is the documented limitation.
function tokenize(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(t => t.length >= 2)
  );
}

function overlap(a, b) {
  let n = 0;
  for (const t of a) if (b.has(t)) n += 1;
  return n;
}

exports.validate = (params = {}) => {
  if (!params.issueCode && !params.title) throw badRequest("issueCode 또는 title 중 하나는 필수");
  const limit = params.limit !== undefined ? Number(params.limit) : 5;
  if (!Number.isFinite(limit) || limit < 1 || limit > 20) throw badRequest("limit은 1~20");
  return {
    issueCode: params.issueCode ? String(params.issueCode) : null,
    title: params.title ? String(params.title) : null,
    tags: Array.isArray(params.tags) ? params.tags.map(String) : [],
    projectId: params.projectId || null,
    limit,
  };
};

exports.run = async ({ params, req }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  let basis = { title: v.title, tags: v.tags, projectId: v.projectId, excludeId: null };
  if (v.issueCode) {
    const found = await issueSvc.findIssueByCode(v.issueCode, orgId);
    if (!found) throw badRequest(`이슈 ${v.issueCode} 미존재`);
    basis = {
      title: found.issue.title,
      tags: found.issue.tags || [],
      projectId: v.projectId || found.project.id,
      excludeId: found.issue.id,
    };
  }

  const basisTokens = tokenize(basis.title);
  const basisTags = new Set((basis.tags || []).map(t => String(t).toLowerCase()));

  // Search the whole organization, not just the basis project: cross-project duplicates are the
  // ones people miss, since they are the ones nobody was looking at.
  const res = await issueSvc.searchIssues({
    orgId,
    projectId: v.projectId || undefined,
    pageSize: 100,
    page: 1,
    sortBy: "updatedAt",
    sortOrder: "desc",
  });

  const scored = [];
  for (const it of res.items || []) {
    if (basis.excludeId && it.id === basis.excludeId) continue;

    const reasons = [];
    let score = 0;

    const tagHits = (it.tags || []).filter(t => basisTags.has(String(t).toLowerCase()));
    if (tagHits.length) {
      score += tagHits.length * 3;
      reasons.push(`공통 태그: ${tagHits.join(", ")}`);
    }

    const titleHits = overlap(basisTokens, tokenize(it.title));
    if (titleHits) {
      score += titleHits * 2;
      reasons.push(`제목 공통 단어 ${titleHits}개`);
    }

    if (basis.projectId && it.projectId === basis.projectId) {
      score += 1;
      reasons.push("같은 프로젝트");
    }

    if (!score) continue;
    scored.push({
      code: it.code,
      title: it.title,
      status: it.status,
      priority: it.priority,
      projectId: it.projectId,
      updatedAt: it.updatedAt,
      score,
      reasons,
    });
  }

  scored.sort((a, b) => b.score - a.score || String(b.updatedAt).localeCompare(String(a.updatedAt)));

  return {
    basis: { title: basis.title, tags: basis.tags, projectId: basis.projectId },
    candidates: scored.slice(0, v.limit),
    scanned: (res.items || []).length,
  };
};
