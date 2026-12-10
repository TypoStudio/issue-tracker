// update_issue_fields: applies a patch object to a single issue (If-Match optional)
//
// WRITE. params:
//   issueCode: string  (e.g., "FON-123")
//   patch: object — only allowed fields pass through
//   expectedVersion?: number
// Returns: { issue, applied }

const issueSvc = require("../issueManagerService");

const ALLOWED_FIELDS = new Set([
  "title", "description", "resolutionNote", "resolution", "type", "priority",
  "status", "assigneeId", "assigneeIds", "reporterId", "watcherIds",
  "tags", "startDate", "endDate", "estimatePoints", "workMinutes",
  "releaseId",
]);

// The types of the allowed fields, so `patch` is a closed object (the app's tool gate takes no
// free-form objects). null clears a field.
const STRING_LIST = { type: "array", items: { type: "string" } };
const PATCH_TYPES = {
  title: { type: "string" },
  description: { type: "string" },
  resolutionNote: { type: ["string", "null"] },
  resolution: { type: ["string", "null"] },
  type: { type: "string" },
  priority: { type: "string", enum: ["urgent", "critical", "high", "medium", "low"] },
  status: { type: "string" },
  assigneeId: { type: ["string", "null"] },
  assigneeIds: STRING_LIST,
  reporterId: { type: "string" },
  watcherIds: STRING_LIST,
  tags: STRING_LIST,
  startDate: { type: ["string", "null"], description: "YYYY-MM-DD" },
  endDate: { type: ["string", "null"], description: "YYYY-MM-DD" },
  estimatePoints: { type: ["number", "null"] },
  workMinutes: { type: ["number", "string", "null"], description: "분(정수) 또는 \"1d 4h\" 형식(하루=8h)" },
  releaseId: { type: ["string", "null"] },
};

exports.intent = "update_issue_fields";
exports.scope = "issues:write";
exports.costClass = "cheap";
exports.dryRunSupported = true;
exports.description = {
  what: "이슈 단건의 허용 필드를 patch로 갱신",
  when: "여러 단건 GET/PUT 대신 한 번에. assignee/priority/release 등 변경",
  returns: "{ issue, applied: [필드 목록] }",
  pitfalls: [
    "허용 필드: title, description, resolutionNote, resolution, type, priority, status, assigneeId, assigneeIds, reporterId, watcherIds, tags, startDate, endDate, estimatePoints, workMinutes, releaseId — 그 외는 무시됨",
    "status 를 완료(done 계열)로 바꾸려면 resolution(해결상태)을 같은 patch 에 넣을 것 — 없으면 400 RESOLUTION_REQUIRED",
    "처리 경과/완료 상세는 description 을 고쳐 쓰지 말고 resolutionNote 로 보낼 것 — 상세 화면에 별도 섹션으로 고정 렌더된다",
    "description/resolutionNote 는 구조화된 마크다운(GFM)으로 쓸 것 — 섹션은 ## 제목, 나열은 - 목록, 파일 경로·식별자·값은 백틱. " +
      "제목 없이 맨 줄로 섹션을 구분하면 상세 화면에서 통짜 문단으로 보인다. HTML 엔티티로 이스케이프하지 말 것",
    "assigneeIds/watcherIds/tags 는 JSON 배열로 넘길 것. 문자열로 넘기면 서버가 배열로 되돌리지만 값이 잘릴 수 있다",
    "expectedVersion(If-Match)와 함께 쓰면 동시 충돌 시 409 VERSION_CONFLICT",
  ],
};

exports.inputSchema = {
  type: "object",
  properties: {
    issueCode: { type: "string", description: "이슈 코드 (예: FON-123)" },
    patch: {
      type: "object",
      additionalProperties: false,
      properties: Object.fromEntries([...ALLOWED_FIELDS].map((k) => [k, PATCH_TYPES[k]])),
      description:
        `변경할 필드. 허용: ${[...ALLOWED_FIELDS].join(", ")}. ` +
        "description·resolutionNote 는 마크다운(GFM) 원문 — ## 제목으로 섹션을 나누고, 나열은 - 목록, " +
        "파일 경로·브랜치·식별자는 백틱으로 감싼다. 평문으로 쓰면 화면에서 구분 없이 한 덩어리가 된다.",
    },
    expectedVersion: { type: "number", description: "If-Match. 불일치 시 409" },
    workloadConfirm: {
      type: "string", enum: ["apply", "keep"],
      description: "하루 할당량 초과 확인(IST-65). 일정·담당자·상태·우선순위·작업시간을 바꿔 누군가의 하루가 넘치면 첫 요청은 " +
        "WORKLOAD_CONFIRM_REQUIRED 와 미루기 계획으로 거부된다. 사용자에게 계획을 보여 준 뒤 같은 요청에 " +
        "\"apply\"(계획대로 미루고 저장) 또는 \"keep\"(초과한 채 저장)을 붙여 다시 보낸다.",
    },
  },
  required: ["issueCode", "patch"],
  additionalProperties: false,
};

exports.validate = (params) => {
  if (!params.issueCode) throw badRequest("issueCode 필수");
  if (!params.patch || typeof params.patch !== "object") throw badRequest("patch 객체 필수");
  const cleaned = {};
  for (const k of Object.keys(params.patch)) {
    if (ALLOWED_FIELDS.has(k)) cleaned[k] = params.patch[k];
  }
  if (!Object.keys(cleaned).length) throw badRequest("patch에 허용 필드가 없습니다");
  const ev = params.expectedVersion;
  if (ev !== undefined && !Number.isFinite(Number(ev))) throw badRequest("expectedVersion은 숫자");
  return { issueCode: String(params.issueCode), patch: cleaned, expectedVersion: ev !== undefined ? Number(ev) : undefined, workloadConfirm: params.workloadConfirm };
};

exports.run = async ({ params, req, dryRun }) => {
  const v = exports.validate(params);
  const found = await issueSvc.findIssueByCode(v.issueCode, req?.activeOrgId);
  if (!found) throw notFound(`이슈 ${v.issueCode} 미존재`);
  const { issue, project } = found;
  const projectId = project.id;
  // IST-72: same edit rule as PATCH /manage/issues — the MCP path must not be a way around it.
  if (req) await require("../issueVisibility").assertCanEdit(req, issue);

  if (dryRun) {
    return {
      dryRun: true,
      issueCode: v.issueCode,
      currentVersion: issue.version || 0,
      wouldApply: v.patch,
      applied: [],
    };
  }

  const updatedBy = req?.currentUser?.name || req?.user?.name || null;
  const gate = await require("../workloadService").gateForApi({
    orgId: req?.activeOrgId, actor: req?.actor, draft: { ...issue, ...v.patch, id: issue.id, projectId },
    changedKeys: Object.keys(v.patch), confirm: v.workloadConfirm, actorName: updatedBy,
  });
  if (gate?.dates) Object.assign(v.patch, gate.dates);
  const out = await issueSvc.updateIssue(projectId, issue.id, v.patch, issue, updatedBy, req?.actor, {
    expectedVersion: v.expectedVersion,
  });
  await gate?.after({ issueId: issue.id, code: issue.code, title: out?.title || issue.title });
  return {
    issue: out,
    applied: Object.keys(v.patch),
    version: out?.version ?? null,
  };
};

function badRequest(msg) {
  const e = new Error(msg); e.statusCode = 400; e.errorCode = "BAD_INTENT_PARAMS";
  return e;
}
function notFound(msg) {
  const e = new Error(msg); e.statusCode = 404; e.errorCode = "NOT_FOUND";
  return e;
}
