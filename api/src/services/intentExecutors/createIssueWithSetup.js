// create_issue_with_setup: creates an issue and (optionally) wires its links
// (blocks/duplicates/relates-to/...) to existing issues in the same call.
//
// WRITE. params:
//   projectPrefix: string
//   title: string
//   description/type/priority/assigneeId/assigneeIds/watcherIds/tags/
//     startDate/endDate/estimatePoints/workMinutes/releaseId?: ...
//   parentCode?: string — when given, the issue is created as a sub-issue
//   links?: [{ relation: 'blocks'|'blocked-by'|'duplicates'|'duplicated-by'|'relates-to', targetCode: string }]
//   attachments?: string[] — quick-chat `att_` ids; the approving browser uploads them (IST-17)
// Returns: { issue, links: [...], skipped: [...], attachments? }

const issueSvc = require("../issueManagerService");
const linkSvc = require("../issueLinkService");
const { generateIssueCode } = require("../issueCodeGen");
const attachmentRefs = require("../agentAttachmentRefs");

const RELATIONS = ["blocks", "blocked-by", "duplicates", "duplicated-by", "relates-to"];

exports.intent = "create_issue_with_setup";
exports.scope = "issues:write";
exports.costClass = "medium";
exports.dryRunSupported = true;
exports.description = {
  what: "이슈 생성 + 다른 이슈와의 링크(blocks 등) 설정을 한 번에 처리",
  when: "생성과 동시에 관계(blocks/duplicates 등)까지 걸어야 할 때. 단순 생성만 필요하면 MCP create_issue 도구가 더 가벼움",
  returns: "{ issue, links: [{ relation, targetCode }], skipped: [{ relation, targetCode, reason }], attachments? }",
  pitfalls: [
    "attachments 는 사용자가 이 대화에 올린 파일만 가리킨다 — 업로드는 승인한 브라우저가 하므로 다른 곳의 파일은 붙지 않는다",
    "customFields·자동 트리아지(autoTriage)·담당자 알림(notification/webhook 카드)은 적용되지 않음 — REST POST /api/manage/issues 전용 로직",
    "links의 targetCode 미존재 시 해당 링크는 건너뛰고 skipped 로 기록(전체 실패 아님)",
  ],
};

// Priority and status values must match the UI options exactly — there is no `normal`, and a
// model that invents one produces an issue nobody can filter for.
exports.inputSchema = {
  type: "object",
  properties: {
    projectPrefix: { type: "string", description: "프로젝트 접두어 (예: DEV)" },
    title: { type: "string", description: "이슈 제목 — 한 줄로 현상을 요약" },
    description: { type: "string", description: "본문. 현상·재현 방법·기대 결과를 나눠 쓴다" },
    type: { type: "string", description: "이슈 유형 키" },
    priority: {
      type: "string",
      enum: ["urgent", "critical", "high", "medium", "low"],
      description: "우선순위. 생략하면 프로젝트 기본값",
    },
    assigneeId: { type: "string", description: "담당자 userId" },
    assigneeIds: { type: "array", items: { type: "string" }, description: "보조 담당자 userId 목록" },
    watcherIds: { type: "array", items: { type: "string" }, description: "관찰자 userId 목록" },
    tags: { type: "array", items: { type: "string" }, description: "분류 태그" },
    startDate: { type: "string", description: "시작일 YYYY-MM-DD" },
    endDate: { type: "string", description: "마감일 YYYY-MM-DD" },
    estimatePoints: { type: "number", description: "예상 공수 포인트" },
    workMinutes: { type: ["number", "string"], description: "작업시간 — 분(정수) 또는 \"1d 4h\" 형식(하루=8h). 생략하면 1d" },
    workloadConfirm: {
      type: "string", enum: ["apply", "keep"],
      description: "하루 할당량 초과 확인(IST-65). 담당자의 하루가 넘치면 첫 요청은 WORKLOAD_CONFIRM_REQUIRED 와 미루기 계획으로 거부된다. " +
        "사용자에게 계획을 보여 준 뒤 같은 요청에 \"apply\"(계획대로 미루고 저장) 또는 \"keep\"(초과한 채 저장)을 붙여 다시 보낸다.",
    },
    releaseId: { type: "string", description: "묶을 배포(릴리스) id" },
    parentCode: { type: "string", description: "지정하면 하위 이슈로 생성 (예: FON-12)" },
    links: {
      type: "array",
      description: "기존 이슈와의 연결. 대상은 이미 존재해야 한다",
      items: {
        type: "object",
        properties: {
          relation: { type: "string", enum: RELATIONS, description: "연결 종류" },
          targetCode: { type: "string", description: "연결할 이슈 코드 (예: FON-9)" },
        },
        required: ["relation", "targetCode"],
        additionalProperties: false,
      },
    },
    attachments: attachmentRefs.schema,
  },
  required: ["projectPrefix", "title"],
  additionalProperties: false,
};

exports.validate = (params) => {
  if (!params.projectPrefix) throw badRequest("projectPrefix 필수");
  if (!params.title) throw badRequest("title 필수");
  const links = Array.isArray(params.links) ? params.links : [];
  for (const l of links) {
    if (!l || !RELATIONS.includes(l.relation) || !l.targetCode) {
      throw badRequest(`links[].relation은 ${RELATIONS.join("/")} 중 하나, targetCode 필수`);
    }
  }
  return {
    projectPrefix: String(params.projectPrefix),
    title: String(params.title),
    description: params.description ?? undefined,
    type: params.type ?? undefined,
    priority: params.priority ?? undefined,
    assigneeId: params.assigneeId ?? undefined,
    assigneeIds: Array.isArray(params.assigneeIds) ? params.assigneeIds : undefined,
    watcherIds: Array.isArray(params.watcherIds) ? params.watcherIds : undefined,
    tags: Array.isArray(params.tags) ? params.tags : undefined,
    startDate: params.startDate ?? undefined,
    endDate: params.endDate ?? undefined,
    estimatePoints: params.estimatePoints !== undefined ? Number(params.estimatePoints) : undefined,
    workMinutes: params.workMinutes ?? undefined,
    workloadConfirm: params.workloadConfirm,
    releaseId: params.releaseId ?? undefined,
    parentCode: params.parentCode ? String(params.parentCode) : null,
    links,
    attachments: attachmentRefs.normalize(params.attachments, badRequest),
  };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const orgId = req?.activeOrgId;

  const project = await issueSvc.getProjectByPrefix(v.projectPrefix, orgId);
  if (!project) throw notFound(`projectPrefix '${v.projectPrefix}' 미존재`);

  let parent = null;
  if (v.parentCode) {
    const found = await issueSvc.findIssueByCode(v.parentCode, orgId);
    if (!found) throw notFound(`부모 이슈 ${v.parentCode} 미존재`);
    if (found.issue.parentId) throw badRequest("부모 이슈가 이미 하위 이슈입니다(2단계 depth 불가)");
    parent = found.issue;
  }

  const resolvedLinks = [];
  for (const l of v.links) {
    const found = await issueSvc.findIssueByCode(l.targetCode, orgId);
    resolvedLinks.push({ relation: l.relation, targetCode: l.targetCode, target: found });
  }

  const [existingIssues, orgCodes] = await Promise.all([
    issueSvc.getIssuesByProject(project.id),
    issueSvc.getOrgIssueCodeSet(orgId),
  ]);
  const code = generateIssueCode(existingIssues, { prefix: project.prefix || "OPS", parent, orgCodes });

  if (dryRun) {
    return {
      dryRun: true,
      projectId: project.id,
      wouldCreateCode: code,
      // The title lets the approving browser confirm that the issue it finds under the predicted
      // code is this one before uploading files to it.
      title: v.title,
      ...(v.attachments ? { attachments: v.attachments } : {}),
      links: resolvedLinks.map(l => ({ relation: l.relation, targetCode: l.targetCode, resolvable: !!l.target })),
    };
  }

  const createdBy = req?.currentUser?.name || req?.user?.name || null;
  const senderId = req?.user?.sub || null;
  const issueData = {
    code, title: v.title, description: v.description, type: v.type, priority: v.priority,
    assigneeId: v.assigneeId, assigneeIds: v.assigneeIds, watcherIds: v.watcherIds, tags: v.tags,
    startDate: v.startDate, endDate: v.endDate, estimatePoints: v.estimatePoints, workMinutes: v.workMinutes, releaseId: v.releaseId,
    parentId: parent ? parent.id : undefined,
    reporterId: senderId || undefined,
  };
  for (const k of Object.keys(issueData)) if (issueData[k] === undefined) delete issueData[k];

  // IST-65: a daily-quota overflow is confirmed by sending the same intent again with workloadConfirm.
  const gate = await require("../workloadService").gateForApi({
    orgId: req?.activeOrgId, actor: req?.actor, draft: { ...issueData, projectId: project.id, workMinutes: issueData.workMinutes ?? 480 },
    confirm: v.workloadConfirm, actorName: createdBy,
  });
  if (gate?.dates) Object.assign(issueData, gate.dates);
  const issue = await issueSvc.createIssue(project.id, issueData, createdBy, req?.actor);
  await gate?.after({ issueId: issue.id, code: issue.code, title: issue.title });

  const links = [];
  const skipped = [];
  for (const l of resolvedLinks) {
    if (!l.target) { skipped.push({ relation: l.relation, targetCode: l.targetCode, reason: "target not found" }); continue; }
    await linkSvc.createLink(project.id, issue.id, {
      relation: l.relation,
      targetProjectId: l.target.project.id,
      targetIssueId: l.target.issue.id,
      targetCode: l.target.issue.code,
      sourceCode: issue.code,
    }, createdBy);
    links.push({ relation: l.relation, targetCode: l.targetCode });
  }

  return { issue, links, skipped, ...(v.attachments ? { attachments: v.attachments } : {}) };
};

function badRequest(msg) {
  const e = new Error(msg); e.statusCode = 400; e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}
function notFound(msg) {
  const e = new Error(msg); e.statusCode = 404; e.errorCode = "NOT_FOUND";
  return e;
}
