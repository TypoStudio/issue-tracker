// MCP Tools — calls the site API. Kept in sync with tool definitions in /api/agent/intents.

const { t } = require("../i18n");
const attachmentRefs = require("../services/agentAttachmentRefs");
const intentRunner = require("../services/intentRunner");
const toolScope = require("../services/toolScopeService");
const { PERMISSIONS: PLUGIN_PERMISSIONS, UPDATABLE_FIELDS: PLUGIN_UPDATE_FIELDS } = require("../services/pluginService");

// Every inputSchema below stays inside the JSON Schema subset of Ari Base's tool gate (the app
// leaves a tool out of a conversation when its schema is outside it): every object closed with
// additionalProperties:false, no `default` (say it in the description; the handler applies it),
// no free-form objects. test/mcpToolSchemas.test.js holds the rule.

function describe({ what, when, returns, pitfalls = [], costClass = "cheap" }) {
  const lines = [
    `WHAT: ${what}`,
    `WHEN: ${when}`,
    `RETURNS: ${returns}`,
    pitfalls.length ? `PITFALLS: ${pitfalls.join(" | ")}` : null,
    `COST_CLASS: ${costClass}`,
  ].filter(Boolean);
  return lines.join("\n");
}

// Quick-chat files named by a tool call (IST-53). Same ids and limits as the intent path (IST-17),
// but the description speaks to a runner: there is no approval step, the relay app uploads the
// files as soon as the tool answers.
const CHAT_ATTACHMENTS_SCHEMA = {
  ...attachmentRefs.schema,
  description:
    "빠른대화에 첨부된 파일 중 이 이슈에 등록할 것. 첨부 경로 맨 끝의 att_ 로 시작하는 id(경로째 넘겨도 된다). "
    + "사용자가 첨부하지 말라고 하지 않았으면 대화의 첨부를 모두 넣는다. "
    + `이 도구가 응답하면 대화를 실행 중인 앱이 파일을 이슈 첨부로 올린다. 최대 ${attachmentRefs.MAX_ATTACHMENTS}개`,
};
// The manifest as pluginService.validateManifest reads it.
const PLUGIN_MANIFEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "version", "pages"],
  description: "확장기능 manifest",
  properties: {
    id: { type: "string", description: "소문자·숫자·하이픈 2~64자" },
    name: { type: "string" },
    version: { type: "string" },
    pages: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "title", "file"],
        properties: {
          key: { type: "string", description: "소문자·숫자·_- 1~40자" },
          title: { type: "string" },
          file: { type: "string", description: "pages 인자의 file 과 같은 이름" },
          menu: { type: "boolean", description: "메뉴에 보일지. 생략하면 true" },
        },
      },
    },
    permissions: { type: "array", items: { type: "string", enum: PLUGIN_PERMISSIONS } },
    updateFields: { type: "array", items: { type: "string", enum: PLUGIN_UPDATE_FIELDS } },
    issueBadges: {
      type: "array",
      description: "이슈의 pluginData 한 필드가 equals 와 같으면 붙는 라벨. 최대 5개",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "equals", "label"],
        properties: {
          field: { type: "string" },
          equals: { type: ["string", "number", "boolean"] },
          label: { type: "string" },
        },
      },
    },
  },
};
// Listed as [{ file, html }]: a map keyed by file name cannot be written in the gate's subset.
// pluginPages() turns it into the map the REST API takes, and passes an older client's map as is.
const PLUGIN_PAGES_SCHEMA = {
  type: "array",
  description: "manifest.pages[].file 마다 하나. 페이지당 2MB 이하",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["file", "html"],
    properties: {
      file: { type: "string" },
      html: { type: "string", description: "단일 HTML 문서 전체(CSS·JS 인라인)" },
    },
  },
};
function pluginPages(pages) {
  if (!Array.isArray(pages)) return pages;
  return Object.fromEntries(pages.filter((p) => p && typeof p.file === "string").map((p) => [p.file, p.html]));
}
const STRING_LIST = { type: "array", items: { type: "string" } };

const LABEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { ko: { type: "string" }, en: { type: "string" } },
};
// A taxonomy item at `depth` (1–3, configController.validateTaxItems), written out level by level:
// the subset has no references, so the tree cannot point back at itself.
function taxonomyItemSchema(depth) {
  const properties = {
    key: { type: "string" },
    label: LABEL_SCHEMA,
    isFault: { type: "boolean", description: "접수유형: 장애로 집계" },
    isTransfer: { type: "boolean", description: "처리방법: 이관으로 집계" },
    slaFirstResponseMin: { type: "number", description: "접수유형: 첫 응답 목표(분)" },
    slaResolveMin: { type: "number", description: "접수유형: 해결 목표(분)" },
  };
  if (depth < 3) properties.children = { type: "array", items: taxonomyItemSchema(depth + 1) };
  return { type: "object", additionalProperties: false, required: ["key", "label"], properties };
}

// apply_intent's params: the fields of every intent in one closed object. The subset has no oneOf,
// and a free-form object is not offered at all, so each field names the intents that read it and
// the intent itself still checks what it needs. A field two intents type differently keeps only its
// types (priority: an enum in one, a comma list in another).
function intentParamsSchema() {
  const fields = new Map();
  for (const { name, input_schema: schema } of intentRunner.getToolDefinitions()) {
    for (const [key, spec] of Object.entries(schema.properties || {})) {
      if (!fields.has(key)) fields.set(key, { intents: [], shapes: [] });
      const { description, ...shape } = spec;
      fields.get(key).intents.push(name);
      fields.get(key).shapes.push(shape);
    }
  }
  const properties = {};
  for (const [key, { intents, shapes }] of fields) {
    const same = shapes.every((x) => JSON.stringify(x) === JSON.stringify(shapes[0]));
    const shape = same ? shapes[0] : { type: [...new Set(shapes.flatMap((x) => [].concat(x.type)))] };
    properties[key] = { ...shape, description: intents.join(", ") };
  }
  return { type: "object", additionalProperties: false, description: "고른 intent 의 입력", properties };
}

const CHAT_ATTACHMENTS_PITFALL =
  "빠른대화에 파일이 첨부돼 있으면 attachments 에 그 att_ id 를 넣을 것 — 빼면 이슈에 파일이 붙지 않는다(이 대화의 첨부만 허용)";

const TOOLS = [
  {
    name: "get_issue",
    category: "primary",
    description: describe({
      what: "이슈 코드(예: FON-123)로 단건 조회 (links + isBlocked 동봉).",
      when: "이슈 본문/첨부/링크 컨텍스트가 필요할 때. 댓글은 별도(get_issue 응답에 comments 포함).",
      returns: "{ id, code, title, status, priority, assigneeId, links: [], isBlocked, comments: [] }",
      pitfalls: ["전체 이슈 일람 대신 사용 X — search_issues 권장"],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code"],
      properties: { code: { type: "string", description: "이슈 코드 (예: FON-123)" } },
    },
  },
  {
    name: "list_project_issues",
    category: "primary",
    description: describe({
      what: "프로젝트 prefix로 이슈 목록 (page-based).",
      when: "특정 프로젝트의 페이지 단위 탐색. 검색 필터가 필요하면 search_issues 권장.",
      returns: "{ items: [...], page, pageSize, total, totalPages }",
      pitfalls: ["pageSize 미지정 시 20", "all=true는 사람용 — 큰 프로젝트에서 토큰 폭발"],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prefix"],
      properties: {
        prefix: { type: "string" },
        page: { type: "integer", description: "생략하면 1" },
        pageSize: { type: "integer", description: "생략하면 20" },
        status: { type: "string" },
        assigneeId: { type: "string" },
        fields: { type: "string", description: "예: 'id,code,title,status' (응답 projection)" },
      },
    },
  },
  {
    name: "search_issues",
    category: "primary",
    description: describe({
      what: "DSL 검색 (status:open AND assignee:me priority:high updated:>7d 등).",
      when: "필드/조합 필터가 필요한 경우. 가장 강력한 검색 도구.",
      returns: "{ items, total, nextCursor }",
      pitfalls: ["기본 pageSize 20", "큰 결과는 cursor 사용", "fields로 응답 필드 제한"],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        q: { type: "string", description: "DSL 식 (예: 'status:open assignee:me priority:high')" },
        projectId: { type: "string" },
        pageSize: { type: "integer", description: "생략하면 20" },
        cursor: { type: "string" },
        fields: { type: "string" },
      },
    },
  },
  {
    name: "list_projects",
    category: "primary",
    description: describe({
      what: "프로젝트 목록 (id, prefix, name).",
      when: "사람이 prefix만 알고 있을 때 id 매핑 필요할 때 1회.",
      returns: "[{ id, prefix, name }]",
    }),
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "list_releases",
    category: "advanced",
    description: describe({
      what: "릴리즈 목록 (전체 또는 프로젝트별).",
      when: "릴리즈노트 작성, 릴리즈 진행도 확인.",
      returns: "[{ id, code, projectId, dueDate, status }] — status 는 planned·in_progress·released",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { projectId: { type: "string" } },
    },
  },
  {
    name: "add_comment",
    category: "primary",
    description: describe({
      what: "이슈에 댓글 추가.",
      when: "이슈 변경을 직접 하지 않고 사람과 의사소통할 때. agentVisible=false면 사람 전용.",
      returns: "{ id, createdAt }",
      pitfalls: [
        "회신은 parentCommentId 지정 (1단계 깊이까지만)",
        "content 는 마크다운(GFM) 원문 — 직접 HTML 로 렌더해 넣지 말 것",
        "HTML 엔티티(&lt; &gt; &amp;)로 이스케이프하지 말 것 — 태그가 글자 그대로 화면에 노출된다",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code", "content"],
      properties: {
        code: { type: "string" },
        content: {
          type: "string",
          description:
            "댓글 본문. 마크다운(GFM) 원문으로 작성한다 — 서버가 저장값을 그대로 렌더하므로 " +
            "HTML 로 미리 변환하거나 엔티티 이스케이프하면 안 된다. 줄바꿈은 그대로 보존된다.",
        },
        parentCommentId: { type: "string", description: "스레드 응답일 때" },
        agentVisible: { type: "boolean", description: "false면 사람만 보임" },
      },
    },
  },
  {
    name: "create_issue",
    category: "primary",
    description: describe({
      what: "새 이슈 생성 (단건, 코드 자동 채번).",
      when: "표준 필드로 이슈 하나를 바로 등록할 때. 생성과 동시에 다른 이슈와 링크(blocks 등)까지 걸어야 하면 apply_intent(create_issue_with_setup) 사용.",
      returns: "{ id, code, ...issue }",
      pitfalls: [
        "projectPrefix 오탈자 시 404",
        "parentCode 지정 시 하위 이슈로 생성(부모가 이미 하위 이슈면 에러)",
        "status 가 완료(done 계열)면 resolution 필수 — 미지정 시 400 RESOLUTION_REQUIRED",
        "담당자의 하루 할당량을 넘기면 저장되지 않고 WORKLOAD_CONFIRM_REQUIRED(미루기 계획 포함) — 사용자 확인 후 workloadConfirm 을 붙여 다시 호출",
        CHAT_ATTACHMENTS_PITFALL,
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectPrefix", "title"],
      properties: {
        projectPrefix: { type: "string" },
        title: { type: "string" },
        description: {
          type: "string",
          description:
            "이슈 본문. 마크다운(GFM) 원문 또는 HTML. 어느 쪽이든 HTML 엔티티로 이스케이프하지 말 것 " +
            "— 태그가 글자 그대로 화면에 노출된다. 구조를 살려 쓸 것: 섹션은 ## 제목, 나열은 - 목록, " +
            "파일 경로·브랜치·식별자·값은 백틱. 제목 없이 맨 줄로 섹션을 나누면 화면에서 통짜 문단이 된다.",
        },
        resolutionNote: {
          type: "string",
          description:
            "처리 결과(진행 상황·최종 완료 상세). description 과 같은 마크다운/HTML 규칙 — 원인·변경·검증 같은 " +
            "섹션은 ## 제목으로 나눈다. 본문과 분리 저장되어 상세 화면에 고정 렌더되므로, 처리 경과는 " +
            "본문 수정 대신 이 필드에 쓸 것.",
        },
        resolution: { type: "string", description: "해결상태 key (list_resolutions 참조). 완료(done 계열) 상태로 생성할 때 필수" },
        type: { type: "string" },
        priority: { type: "string" },
        assigneeId: { type: "string" },
        assigneeIds: { type: "array", items: { type: "string" } },
        watcherIds: { type: "array", items: { type: "string" } },
        tags: { type: "array", items: { type: "string" } },
        startDate: { type: "string" },
        endDate: { type: "string" },
        estimatePoints: { type: "number" },
        workMinutes: { type: ["number", "string"], description: "작업시간. 분(정수) 또는 \"1d 4h\"·\"0.5h\"·\"30m\" 형식(하루=8h). 생성 시 생략하면 1d" },
        releaseId: { type: "string" },
        parentCode: { type: "string", description: "지정 시 하위 이슈로 생성 (예: FON-100)" },
        attachments: CHAT_ATTACHMENTS_SCHEMA,
        workloadConfirm: {
          type: "string", enum: ["apply", "keep"],
          description: "하루 할당량 초과 확인(IST-65). 담당자의 하루가 넘치면 첫 요청은 WORKLOAD_CONFIRM_REQUIRED 와 미루기 계획으로 거부된다. " +
            "사용자에게 계획을 보여 준 뒤 같은 요청에 \"apply\"(계획대로 미루고 저장) 또는 \"keep\"(초과한 채 저장)을 붙여 다시 보낸다.",
        },
      },
    },
  },
  {
    name: "create_suggestion",
    category: "primary",
    description: describe({
      what: "이슈 변경 제안 (사람 승인 필요).",
      when: "에이전트가 직접 변경하지 말고 사람 검토를 거치게 할 때 디폴트 경로.",
      returns: "{ id, status: 'pending' }",
      pitfalls: [
        "targetField 화이트리스트: status, priority, assigneeId(s), type, title, description, resolutionNote, resolution, releaseId, startDate, endDate, estimatePoints, workMinutes, tags, parentId",
        "description/resolutionNote 를 제안할 때 proposedValue 는 구조화된 마크다운(GFM) — ## 제목·- 목록·백틱",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code", "targetField", "proposedValue"],
      properties: {
        code: { type: "string" },
        targetField: { type: "string" },
        proposedValue: {},
        rationale: { type: "string" },
      },
    },
  },
  {
    name: "list_blocked_issues",
    category: "advanced",
    description: describe({
      what: "isBlocked=true 이슈 목록.",
      when: "차단 원인 조사, unblock 가능성 평가 전 1회.",
      returns: "[{ id, code, title, blockedBy: [...] }]",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: { projectId: { type: "string" } },
    },
  },
  {
    name: "list_triage_inbox",
    category: "advanced",
    description: describe({
      what: "트리아지 큐 (status=triage). 사람용 raw 도구 — 추천이 함께 필요하면 triage_inbox 사용.",
      when: "원시 트리아지 큐만 필요할 때.",
      returns: "[{ id, code, title, createdAt }]",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: { projectId: { type: "string" } },
    },
  },
  {
    name: "get_dashboard_stats",
    category: "advanced",
    description: describe({
      what: "전체 대시보드 통계.",
      when: "summarize_project 보다 가벼운 단일 카운트가 필요할 때.",
      returns: "{ totals, byPriority, byProjectStatus, byAssignee, byReleaseCount, urgent, recent }",
    }),
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "get_workload",
    category: "primary",
    description: describe({
      what: "담당자별 미완료 업무량(워크로드). userIds 또는 팀(teamId/teamName)을 주면 팀원 전원의 워크로드를 돌려준다.",
      when: "담당자 배정 전 누가 여유 있는지 비교할 때, 팀(예: 디자인팀) 구성원의 부하를 한 번에 볼 때.",
      returns: "{ team: { id, name } | null, users: [{ userId, name, open, inProgress, overdue, dueSoon, byPriority, overlapping, overlappingItems, inProgressItems }] } — 이슈 항목은 [{ id, code, title, projectId, status, priority, startDate, endDate }]",
      pitfalls: [
        "userIds·teamId·teamName 중 하나는 필수, 대상은 최대 50명",
        "overlapping·overlappingItems 는 from/to 를 줬을 때만 값이 있다(아니면 null) — 새 이슈 일정과 겹치는 업무를 보려면 그 기간을 넣을 것",
        "최상위 이슈만 센다(하위 이슈 제외)",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userIds: { type: "array", items: { type: "string" }, description: "대상 userId 목록" },
        teamId: { type: "string", description: "팀 id — 보관되지 않은 팀원 전원" },
        teamName: { type: "string", description: "팀 이름(대소문자 무시) — teamId 를 모를 때" },
        from: { type: "string", description: "기간 시작 YYYY-MM-DD (overlapping 계산)" },
        to: { type: "string", description: "기간 끝 YYYY-MM-DD (overlapping 계산)" },
      },
    },
  },
  {
    name: "download_attachment",
    category: "advanced",
    description: describe({
      what: "이슈 첨부파일 다운로드. 이미지면 base64 inline, 텍스트면 본문, 그 외 메타.",
      when: "첨부 내용을 LLM에 직접 보여줘야 할 때.",
      returns: "{ content: [{ type, data|text, mimeType, ... }] }",
      pitfalls: ["크기 큰 이미지는 토큰 폭발 — 미리 size 확인"],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code", "attachmentId"],
      properties: {
        code: { type: "string" },
        attachmentId: { type: "string" },
      },
    },
  },

  {
    name: "attach_file",
    category: "advanced",
    description: describe({
      what: "파일을 기존 이슈에 첨부 — MCP 서버 디스크의 파일(filePath) 또는 빠른대화 첨부(attachments).",
      when: "디스크의 파일이나 빠른대화에 첨부된 파일을 이미 있는 이슈의 첨부로 올릴 때.",
      returns: "[{ id, fileName, fileSize, contentType, s3Key, uploadedBy, uploadedAt }] (filePath) / 앱 업로드 대기 목록 (attachments)",
      pitfalls: [
        "filePath는 MCP 서버가 읽을 수 있는 경로 — 빠른대화 첨부 경로는 서버가 못 읽으므로 attachments 로 넘길 것",
        "filePath·attachments 중 하나는 필수",
        "이슈당 최대 10개",
        "프로젝트별 파일 크기 한도 적용",
      ],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code"],
      properties: {
        code: { type: "string", description: "이슈 코드 (예: FON-123)" },
        filePath: { type: "string", description: "로컬 파일 경로" },
        attachments: CHAT_ATTACHMENTS_SCHEMA,
      },
    },
  },

  {
    name: "get_password_reset_link",
    category: "advanced",
    description: describe({
      what: "본인 계정의 비밀번호 재설정 링크 생성·반환.",
      when: "비밀번호를 바꿀 수 있는 링크가 필요할 때. API 토큰 소유자 본인에게만 발급(타인 불가).",
      returns: "{ link, expiresAt }",
      pitfalls: ["링크 자체가 비번 변경 권한 — 노출 주의", "30분 만료·일회성(재발급 시 이전 링크 무효)"],
    }),
    inputSchema: { type: "object", additionalProperties: false },
  },

  // ── Organization settings (owner / master) ──
  {
    name: "set_desktop_app",
    category: "advanced",
    description: describe({
      what: "다운로드 화면에 나오는 데스크탑 앱 안내(버전·macOS/Windows 내려받기 주소·릴리스 노트) 설정.",
      when: "새 데스크탑 앱을 빌드해 올린 뒤 다운로드 화면의 버전을 갱신할 때.",
      returns: "{ orgId, desktopApp: { version, macUrl, winUrl, releaseNotesUrl } }",
      pitfalls: [
        "조직 owner 또는 master 만 가능 — 그 외에는 403",
        "전달한 필드만 바뀌고 나머지는 기존 값 유지. 지우려면 빈 문자열을 넣는다",
        "orgId 생략 시 권한 있는 조직이 정확히 하나일 때만 자동 선택",
        "주소는 http(s) 절대 URL 만 허용(2048자 이하)",
      ],
      costClass: "cheap",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        version: { type: "string", description: "표시할 버전 (예: 0.2.44). 40자 이하" },
        macUrl: { type: "string", description: "macOS 내려받기 주소(dmg)" },
        winUrl: { type: "string", description: "Windows 내려받기 주소" },
        releaseNotesUrl: { type: "string", description: "릴리스 노트 주소" },
        orgId: { type: "string", description: "대상 조직. 생략 시 권한 있는 조직이 하나면 자동 선택" },
      },
    },
  },

  // ── org plugins (IST-60, docs/design-org-plugins.md §9) ──
  {
    name: "install_plugin",
    category: "advanced",
    description: describe({
      what: "HTML+JS 페이지 묶음을 조직 확장기능으로 올린다. 결과는 항상 **대기 설치** — 조직 관리자가 조직 관리 > 확장기능 화면에서 권한을 보고 승인해야 켜진다.",
      when: "아티팩트(HTML 샘플)를 확장기능으로 변환한 뒤 설치할 때. 변환 규칙은 프롬프트 convert-to-plugin 참고.",
      returns: "{ id, name, version, status: 'pending', addedPermissions, warnings }",
      pitfalls: [
        "페이지는 단일 HTML 파일(CSS·JS 인라인)이어야 한다. 외부 URL·fetch·localStorage 는 CSP/sandbox 가 막는다 — warnings 로 알려 준다",
        "manifest.id 는 소문자·숫자·하이픈(2~64자). 같은 id 가 이미 있으면 409 — update_plugin_bundle 사용",
        "updateFields 에 assigneeId(s) 불가. 담당자 지정은 issues:assign(운영자만)으로",
        "config:admin 범위 토큰 + 조직 소유자·관리자 계정만 가능",
      ],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["manifest", "pages"],
      properties: {
        manifest: PLUGIN_MANIFEST_SCHEMA,
        pages: PLUGIN_PAGES_SCHEMA,
        settings: {
          type: "object",
          additionalProperties: false,
          description: "선택 — 비워 두면 관리자가 승인 화면에서 지정",
          properties: {
            audience: {
              type: "object",
              additionalProperties: false,
              properties: { all: { type: "boolean" }, teamIds: STRING_LIST, userIds: STRING_LIST },
            },
            projectIds: STRING_LIST,
            teamIds: { ...STRING_LIST, description: "달력에 일정을 보여 줄 팀" },
          },
        },
      },
    },
  },
  {
    name: "update_plugin_bundle",
    category: "advanced",
    description: describe({
      what: "설치된 확장기능의 페이지 묶음을 새 버전으로 교체. 에이전트가 올린 묶음은 다시 **대기** 상태가 되어 관리자 승인 후 켜진다.",
      when: "확장기능 페이지를 고쳐 새 버전을 올릴 때.",
      returns: "{ id, version, status, addedPermissions, warnings }",
      pitfalls: ["manifest.id 는 설치된 id 와 같아야 한다", "승인 전까지 사용자는 그 확장기능을 열 수 없다"],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["manifest", "pages"],
      properties: {
        manifest: { ...PLUGIN_MANIFEST_SCHEMA, description: "install_plugin 과 같은 형식. id 는 설치된 id" },
        pages: PLUGIN_PAGES_SCHEMA,
      },
    },
  },
  {
    name: "save_plugin_draft",
    category: "advanced",
    description: describe({
      what: "만든 확장기능을 **초안**으로 저장한다. 초안은 아무도 실행할 수 없고, 조직 관리자가 조직 관리 > 확장기능 > 초안에서 미리보기한 뒤 직접 설치·반영한다.",
      when: "확장기능 제작 세션(프롬프트 build-plugin)에서 한 버전이 준비될 때마다. 같은 manifest.id 로 다시 부르면 초안이 교체되고 관리자 화면에 바로 반영된다. 결과는 이 툴로만 전달하고 작업 디렉터리(저장소)에는 파일을 쓰지 않는다.",
      returns: "{ id, version, warnings, installed, addedPermissions }",
      pitfalls: [
        "작성 규칙은 프롬프트 convert-to-plugin 과 같다 — 페이지는 단일 HTML(CSS·JS 인라인), 외부 URL·fetch·localStorage 금지, 데이터는 window.it SDK 로만",
        "<form> 은 submit 이벤트에서 preventDefault 하고 SDK 로 저장한다",
        "install_plugin 은 이 토큰으로 호출할 수 없다 — 설치는 사람이 한다",
        "조직 소유자·관리자 계정의 토큰만 가능",
      ],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["manifest", "pages"],
      properties: {
        manifest: { ...PLUGIN_MANIFEST_SCHEMA, description: "install_plugin 과 같은 형식. id 가 초안 키가 된다" },
        pages: PLUGIN_PAGES_SCHEMA,
        issueCode: { type: "string", description: "선택. 관련 이슈가 있으면 그 코드 — 관리자 화면에 링크로 보인다" },
      },
    },
  },
  {
    name: "get_plugin_source",
    category: "advanced",
    description: describe({
      what: "설치된 확장기능(draft: true 면 저장된 초안)의 현재 manifest 와 페이지 HTML 을 그대로 가져온다.",
      when: "기존 확장기능이나 초안을 고칠 때 — 받은 파일을 수정한 뒤 save_plugin_draft 로 올린다.",
      returns: "{ manifest, pages: { \"<file>\": \"<html>\" } }",
      pitfalls: ["조직 소유자·관리자 계정의 토큰만 가능"],
      costClass: "cheap",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["pluginId"],
      properties: {
        pluginId: { type: "string" },
        draft: { type: "boolean", description: "true 면 설치본 대신 저장된 초안을 가져온다" },
      },
    },
  },

  // ── CRM (customer support tickets) ──
  {
    name: "list_accounts",
    category: "advanced",
    description: describe({
      what: "CRM 회사(Account) 목록. keyword 로 회사명 부분검색.",
      when: "티켓의 회사 참조를 찾거나 고객사 목록이 필요할 때.",
      returns: "[{ id, name, memo, serviceTypes }]",
      pitfalls: ["담당자(contacts)는 목록에 미포함 — get_account 로 상세 조회(개인정보는 마스킹됨)"],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { keyword: { type: "string", description: "회사명 부분일치" } },
    },
  },
  {
    name: "get_account",
    category: "advanced",
    description: describe({
      what: "CRM 회사 상세 + 담당자(Contact) 목록. 담당자의 이름·연락처·이메일은 개인정보라 마스킹된 값으로 온다(masked: true).",
      when: "특정 회사에 어떤 담당자가 있는지 훑을 때.",
      returns: "{ id, name, memo, serviceTypes, contactsMasked: true, contacts: [{ id, name: '홍*동', phone: '***-****-5678', email: 'gi*****@example.com', masked: true }] }",
      pitfalls: [
        "마스킹된 값을 실제 연락처로 쓰지 말 것 — 원문이 필요하면 get_contact 로 한 명씩 조회",
        "목록 전체의 원문은 사유 기록이 필요한 감사 대상이라 MCP 로는 노출하지 않는다",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: { id: { type: "string", description: "회사(Account) id" } },
    },
  },
  {
    name: "get_contact",
    category: "advanced",
    description: describe({
      what: "담당자(Contact) 단건 상세 — 이름·연락처·이메일 원문.",
      when: "특정 담당자 한 명의 실제 연락처가 필요할 때.",
      returns: "{ id, accountId, name, phone, phones, email, memo }",
      pitfalls: ["여러 명이 필요해도 한 명씩 조회할 것 — 대량 조회는 개인정보 정책상 막혀 있다"],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["accountId", "contactId"],
      properties: {
        accountId: { type: "string", description: "회사(Account) id" },
        contactId: { type: "string", description: "담당자(Contact) id — get_account 의 contacts[].id" },
      },
    },
  },
  {
    name: "list_taxonomies",
    category: "advanced",
    description: describe({
      what: "CRM 분류체계(채널/접수유형/서비스유형/해결방법/카테고리) 정의 목록.",
      when: "티켓의 crm.* 필드에 넣을 항목 key 를 확인할 때(값은 분류 항목 key).",
      returns: "[{ key, label, levels, items: [{ key, label }] }]",
    }),
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "list_resolutions",
    category: "advanced",
    description: describe({
      what: "해결상태(resolution) 옵션 목록. 활성 조직 스코프.",
      when: "이슈를 완료 상태로 바꾸기 전, resolution 에 넣을 유효 key 확인.",
      returns: "[{ key, label, color, order }]",
      pitfalls: ["status(워크플로 단계)와 별개 축 — 완료로 전이하려면 둘 다 필요"],
    }),
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "list_statuses",
    category: "advanced",
    description: describe({
      what: "이슈/티켓 상태(status) 옵션 목록. 활성 조직 스코프.",
      when: "create_ticket/create_issue 의 status 값에 넣을 유효 key 확인, 또는 create_status 전 중복 확인.",
      returns: "[{ key, label, color, order, category }]",
    }),
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "get_crm_stats",
    category: "advanced",
    description: describe({
      what: "CRM KPI 집계(월 기준). 접수/해결/장애/이관 등.",
      when: "고객지원 대시보드/월간 리포트용 집계가 필요할 때.",
      returns: "{ totals, byChannel, byReceptionType, byAccount, ... }",
      pitfalls: ["receivedAt(폴백 createdAt) 이 month 내인 티켓 기준", "장애/이관 판정은 taxonomy semantic 플래그(isFault/isTransfer)"],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectPrefix"],
      properties: {
        projectPrefix: { type: "string", description: "CRM 프로젝트 prefix (예: CS)" },
        month: { type: "string", description: "YYYY-MM. 미지정 시 당월" },
      },
    },
  },
  {
    name: "create_ticket",
    category: "advanced",
    description: describe({
      what: "CRM 티켓(고객지원 이슈) 생성. 회사/담당자/접수정보(crm.*) 포함.",
      when: "template=crm 프로젝트에 고객 문의 티켓을 등록할 때. 일반 이슈는 create_issue 사용.",
      returns: "{ id, code, ...issue }",
      pitfalls: [
        "projectPrefix 는 CRM(template=crm) 프로젝트여야 함",
        "accountId 필수 — 고객사가 없으면 create_account 로 먼저 등록할 것(미지정/미등록 id 는 400)",
        "crm.* 및 accountId 값은 list_accounts / list_taxonomies 의 실제 id·key 여야 함(잘못된 crm 키는 400)",
        "crm 허용 키: receivedAt, channel, serviceType, category{major,mid,request}, receptionType, cause, resolutionMethod, resolutionNote, handlerName, misjudgedFault, contactPhone",
        "description 은 일반 텍스트 개행(\\n)이 그대로 보존된다 — 항목마다 줄바꿈으로 구분할 것",
        CHAT_ATTACHMENTS_PITFALL,
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectPrefix", "title", "accountId"],
      properties: {
        projectPrefix: { type: "string" },
        title: { type: "string" },
        description: { type: "string", description: "접수내용. 항목 구분은 개행(\\n)으로." },
        accountId: { type: "string", description: "회사(Account) id — get_account/list_accounts 참조. 필수." },
        contactId: { type: "string", description: "담당자(Contact) id" },
        assigneeId: { type: "string" },
        priority: { type: "string" },
        status: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        crm: {
          type: "object",
          additionalProperties: false,
          description: "CRM 확장 필드. 값(channel 등)은 list_taxonomies 항목 key.",
          properties: {
            receivedAt: { type: "string", description: "접수 일시(ISO). 미지정 시 createdAt" },
            channel: { type: "string" },
            serviceType: { type: "string" },
            receptionType: { type: "string" },
            resolutionMethod: { type: "string" },
            category: {
              type: "object",
              additionalProperties: false,
              properties: { major: { type: "string" }, mid: { type: "string" }, request: { type: "string" } },
            },
            cause: { type: "string" },
            resolutionNote: { type: "string" },
            handlerName: { type: "string" },
            misjudgedFault: { type: "boolean" },
            contactPhone: { type: "string", description: "이 티켓 접수에 사용된 담당자 연락처(담당자의 여러 번호 중 하나)" },
          },
        },
        attachments: CHAT_ATTACHMENTS_SCHEMA,
      },
    },
  },
  {
    name: "create_account",
    category: "advanced",
    description: describe({
      what: "CRM 회사(Account) 등록.",
      when: "티켓을 연결할 고객사가 아직 없을 때. 등록 전 list_accounts 로 중복 확인 권장.",
      returns: "{ id, name, memo, serviceTypes }",
      pitfalls: [
        "name 중복(대소문자 무시) 시 409",
        "serviceTypes 는 list_taxonomies 의 service_type 항목 key 배열",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        name: { type: "string", description: "회사명(필수, 조직 내 유일)" },
        memo: { type: "string" },
        serviceTypes: { type: "array", items: { type: "string" }, description: "서비스종류 taxonomy 항목 key 배열" },
      },
    },
  },
  {
    name: "create_contact",
    category: "advanced",
    description: describe({
      what: "CRM 회사의 담당자(Contact) 등록. 전화·이메일 등 개인정보(PII)를 포함할 수 있음.",
      when: "특정 고객사에 연락 담당자를 추가할 때.",
      returns: "{ id, accountId, name, phone, phones, email, memo }",
      pitfalls: [
        "accountId 는 list_accounts/create_account 의 실제 회사 id (없으면 404)",
        "phone·email 은 개인정보 — 필요한 최소한만 수집하고 취급 정책을 준수할 것",
        "번호가 여러 개면 phones 배열로 전달(phone 은 대표번호 = phones[0] 로 자동 세팅)",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["accountId", "name"],
      properties: {
        accountId: { type: "string", description: "회사(Account) id" },
        name: { type: "string", description: "담당자 이름(필수)" },
        phone: { type: "string", description: "대표 연락처(개인정보). phones 를 주면 생략 가능" },
        phones: { type: "array", items: { type: "string" }, description: "연락처 목록(복수 번호). 첫 번째가 대표번호" },
        email: { type: "string", description: "이메일(개인정보)" },
        memo: { type: "string" },
      },
    },
  },
  {
    name: "create_taxonomy",
    category: "advanced",
    description: describe({
      what: "CRM 분류체계(taxonomy) 등록/수정(upsert). 서비스종류(service_type)·채널·접수유형·카테고리 등.",
      when: "CRM 티켓의 crm.* 값으로 쓸 분류 항목을 새로 정의하거나 갱신할 때.",
      returns: "{ key, label, levels, items }",
      pitfalls: [
        "master 권한 토큰 필요(아니면 403)",
        "key 형식: ^[a-z][a-z0-9_]{1,32}$",
        "items 트리 깊이 ≤ 3, 각 노드 key·label 필수",
        "동일 key 재등록 시 기존 정의를 통째로 덮어씀(upsert)",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["key", "label"],
      properties: {
        key: { type: "string", description: "분류 key (^[a-z][a-z0-9_]{1,32}$). 예: service_type, channel" },
        label: { ...LABEL_SCHEMA, type: ["object", "string"], description: "표시명 { ko, en }. 문자열로 주면 양쪽에 동일 적용." },
        levels: { type: "number", description: "분류 단계 수(1 또는 3). 기본 1" },
        items: {
          type: "array",
          description: "분류 항목 트리. 각 노드 { key, label{ko,en}, children? }, 깊이 3까지",
          items: taxonomyItemSchema(1),
        },
      },
    },
  },
  {
    name: "create_status",
    category: "advanced",
    description: describe({
      what: "이슈/티켓 상태(status) 옵션 등록/수정(upsert).",
      when: "CRM/프로젝트에 새 진행 상태를 추가하거나 색·순서를 바꿀 때.",
      returns: "{ key, label, color, order, category }",
      pitfalls: [
        "master 권한 토큰 필요(아니면 403)",
        "category 는 보드 컬럼 구분: todo | doing | done",
        "동일 key 재등록 시 덮어씀(upsert)",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["key", "label"],
      properties: {
        key: { type: "string", description: "상태 key. 예: crm_received" },
        label: { ...LABEL_SCHEMA, type: ["object", "string"], description: "표시명 { ko, en }. 문자열로 주면 양쪽에 동일 적용." },
        color: { type: "string", description: "HEX 색상. 기본 #8490a5" },
        order: { type: "number", description: "정렬 순서" },
        category: { type: "string", description: "todo | doing | done" },
      },
    },
  },

  // ── Documents (org-wide and per-project) ──
  {
    name: "list_docs",
    category: "advanced",
    description: describe({
      what: "문서 목록 (메타만, 본문 미포함). spaceId='org'(조직 공용) 또는 projectId.",
      when: "문서 트리 구조 파악, 문서 id 확인이 필요할 때 1회.",
      returns: "[{ id, spaceId, title, parentId, visibility, updatedAt }]",
      pitfalls: ["본문은 get_doc 으로 단건 조회"],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        spaceId: { type: "string", description: "'org'(기본) 또는 projectId. projectPrefix 를 주면 자동 해석" },
        projectPrefix: { type: "string", description: "프로젝트 prefix (예: FON) — spaceId 대신 사용 가능" },
      },
    },
  },
  {
    name: "search_docs",
    category: "advanced",
    description: describe({
      what: "조직 전체 문서 검색 (제목+본문, 스니펫 동봉).",
      when: "어느 프로젝트에 있는지 모르는 문서를 찾을 때.",
      returns: "[{ id, spaceId, title, snippet, updatedAt }]",
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["keyword"],
      properties: { keyword: { type: "string" } },
    },
  },
  {
    name: "get_doc",
    category: "advanced",
    description: describe({
      what: "문서 단건 조회 (본문 HTML 포함).",
      when: "문서 내용을 읽어야 할 때.",
      returns: "{ id, spaceId, code, title, summary, bodyHtml, parentId, visibility, teamIds, tags, updatedAt }",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["spaceId", "docId"],
      properties: {
        spaceId: { type: "string", description: "'org' 또는 projectId (list/search 응답의 spaceId)" },
        docId: { type: "string" },
      },
    },
  },
  {
    name: "get_doc_by_code",
    category: "advanced",
    description: describe({
      what: "문서코드(예: DEV-1, ORG-3)로 문서 단건 조회 (본문 포함).",
      when: "사용자가 문서 코드를 언급했을 때 — spaceId/docId 를 몰라도 됨.",
      returns: "{ id, spaceId, code, title, bodyHtml, ... }",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code"],
      properties: { code: { type: "string", description: "문서코드 (예: DEV-1)" } },
    },
  },
  {
    name: "create_doc",
    category: "advanced",
    description: describe({
      what: "문서 생성.",
      when: "회의록·설계 문서 등 새 페이지를 만들 때.",
      returns: "{ id, spaceId, title }",
      pitfalls: [
        "bodyHtml 은 HTML — 마크다운이면 bodyFormat='markdown' 지정",
        "HTML 엔티티(&lt; 등)로 이스케이프하지 말 것",
        "spaceId 미지정 시 'org'(조직 공용)",
      ],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title"],
      properties: {
        spaceId: { type: "string", description: "'org'(기본) 또는 projectId" },
        projectPrefix: { type: "string", description: "프로젝트 prefix — spaceId 대신 사용 가능" },
        title: { type: "string" },
        summary: { type: "string", description: "요약 (최대 300자, 목록/검색에 노출)" },
        bodyHtml: { type: "string", description: "본문 (HTML 또는 마크다운 원문)" },
        bodyFormat: { type: "string", enum: ["html", "markdown"] },
        parentId: { type: "string", description: "상위 문서 id (트리)" },
        visibility: { type: "string", enum: ["org", "team", "private"], description: "공개범위. 기본 org" },
        teamIds: { type: "array", items: { type: "string" }, description: "visibility='team' 일 때 공개할 팀 id 목록" },
        tags: { type: "array", items: { type: "string" }, description: "태그 (최대 20개)" },
      },
    },
  },
  {
    name: "update_doc",
    category: "advanced",
    description: describe({
      what: "문서 수정. 제목/본문 변경 시 이전 내용이 버전으로 자동 스냅샷.",
      when: "기존 페이지 내용을 갱신할 때.",
      returns: "{ id, title, updatedAt }",
      pitfalls: ["부분 수정 — 주는 필드만 반영", "본문 전체 교체이므로 먼저 get_doc 으로 현재 본문 확인"],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["spaceId", "docId"],
      properties: {
        spaceId: { type: "string" },
        docId: { type: "string" },
        title: { type: "string" },
        summary: { type: "string", description: "요약 (최대 300자)" },
        bodyHtml: { type: "string" },
        bodyFormat: { type: "string", enum: ["html", "markdown"] },
        parentId: { type: "string" },
        visibility: { type: "string", enum: ["org", "team", "private"] },
        teamIds: { type: "array", items: { type: "string" }, description: "visibility='team' 일 때 공개할 팀 id 목록" },
        tags: { type: "array", items: { type: "string" }, description: "태그 (전체 교체)" },
      },
    },
  },
  {
    name: "list_doc_comments",
    category: "advanced",
    description: describe({
      what: "문서 댓글 목록.",
      when: "문서에 달린 피드백/논의를 읽을 때.",
      returns: "[{ id, authorName, body, ts, updatedAt }]",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["spaceId", "docId"],
      properties: { spaceId: { type: "string" }, docId: { type: "string" } },
    },
  },
  {
    name: "add_doc_comment",
    category: "advanced",
    description: describe({
      what: "문서에 댓글 작성 (plain text, 최대 5000자).",
      when: "문서에 검토 의견·보충 설명을 남길 때.",
      returns: "{ id, ts }",
      pitfalls: ["@이름 멘션 시 해당 사용자에게 알림 발송"],
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["spaceId", "docId", "body"],
      properties: {
        spaceId: { type: "string" },
        docId: { type: "string" },
        body: { type: "string", description: "댓글 내용 (plain text)" },
      },
    },
  },

  // ── Domain intent tools (task-oriented; agent §7) ──
  {
    name: "triage_inbox",
    category: "primary",
    description: describe({
      what: "미할당 이슈 + 휴리스틱 추천(우선순위/태그). intent endpoint 우선, 미가용이면 list_triage_inbox 폴백.",
      when: "트리아지 시작 시 1회. 결과는 Suggestion으로 제출 권장.",
      returns: "{ items: [{ issue, suggested }], total }",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        projectPrefix: { type: "string" },
        ageDays: { type: "integer", description: "생략하면 7" },
        limit: { type: "integer", description: "생략하면 20" },
      },
    },
  },
  {
    name: "summarize_project",
    category: "primary",
    description: describe({
      what: "프로젝트 통계 + 위험(오버듀)/임박/최근 완료.",
      when: "주간 정리, 보고서 작성 시.",
      returns: "{ project, totals, byPriority, byStatus, atRisk, dueSoon, recentlyDone }",
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectPrefix"],
      properties: {
        projectPrefix: { type: "string" },
        sinceDays: { type: "integer", description: "생략하면 7" },
      },
    },
  },
  {
    name: "propose_status_transition",
    category: "advanced",
    description: describe({
      what: "이슈의 다음 status 후보 + 근거 (휴리스틱) — 직접 변경 X.",
      when: "리뷰가 끝났는지/done으로 갈 수 있는지 사람에게 제안할 때.",
      returns: "{ current, candidates: [{ status, reason }] }",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["code"],
      properties: { code: { type: "string" } },
    },
  },
  {
    name: "find_my_overdue_issues",
    category: "primary",
    description: describe({
      what: "오늘 기준 마감 경과 + 미완료 이슈 목록.",
      when: "스탠드업 / 일일 정리.",
      returns: "[{ code, title, endDate, daysOverdue }]",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        scope: { type: "string", enum: ["assigned", "reported", "watching"], description: "생략하면 assigned" },
      },
    },
  },
  {
    name: "apply_intent",
    category: "primary",
    description: describe({
      what: "/api/agent/intents 의도 디스패처 passthrough.",
      when: "한 번에 여러 변경(create_issue_with_setup / update_issue_fields / triage_inbox / summarize_project)을 요청할 때.",
      returns: "{ result }",
      pitfalls: [
        "intent별 scope/dryRun 가능 여부 다름 — 카탈로그(GET /api/agent/intents) 1회 확인 권장",
        "params 에는 고른 intent 가 읽는 필드만 넣는다 — 각 필드 설명에 그 필드를 읽는 intent 가 적혀 있다",
      ],
      costClass: "medium",
    }),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["intent"],
      properties: {
        intent: { type: "string", enum: intentRunner.getToolDefinitions().map((d) => d.name) },
        params: intentParamsSchema(),
        dryRun: { type: "boolean", description: "생략하면 false" },
      },
    },
  },
];

// IST-123 — tools that can never change anything, sent with MCP `annotations.readOnlyHint: true`.
// The Simple Issue Tracker app runs these in a conversation without asking (a tool without the
// hint is a write and waits for approval: app/src-tauri/src/base/runtime/toolhost/mcp_http/types.rs),
// and other MCP clients read the hint the same way. A tool belongs here only if its handler makes
// GET requests alone, or posts a fixed `issues:read` intent. Anything that creates, updates, sends,
// attaches or mints a credential stays out (get_password_reset_link is a GET, and still a write);
// so does apply_intent, whose intent the caller picks. test/mcpToolSchemas.test.js holds the list.
const READ_ONLY_TOOLS = new Set([
  "get_issue", "list_project_issues", "search_issues", "list_projects", "list_releases",
  "list_blocked_issues", "list_triage_inbox", "get_dashboard_stats", "get_workload", "download_attachment",
  "get_plugin_source", "list_accounts", "get_account", "get_contact", "list_taxonomies", "list_resolutions",
  "list_statuses", "get_crm_stats", "list_docs", "search_docs", "get_doc", "get_doc_by_code",
  "list_doc_comments", "triage_inbox", "summarize_project", "propose_status_transition",
  "find_my_overdue_issues",
]);
for (const tool of TOOLS) if (READ_ONLY_TOOLS.has(tool.name)) tool.annotations = { readOnlyHint: true };

// The risk of each tool's call, in `_meta.risk`, for the desktop app's "자동 판단" conversations: a
// write listed `low` runs there without a 허용/거부 prompt, every other write still asks. Decided
// here and in toolScopeService alone — the app believes the listing, never a caller's arguments.
// A read-only tool is low; a write is low only when it is routine issue work (create_issue,
// add_comment: toolScopeService.toolRisk, behind its never-low guard); every other tool here is
// high, except that apply_intent's call takes the
// level of the intent it names (`_meta.risk.intents`, toolScopeService.intentRisk): an intent missing
// from that map is high. test/toolRisk.test.js holds the classification.
for (const tool of TOOLS) {
  const level = READ_ONLY_TOOLS.has(tool.name) ? "low" : toolScope.toolRisk(tool.name).level;
  tool._meta = { risk: tool.name === "apply_intent" ? { level, intents: toolScope.intentRisks() } : { level } };
}

// What an agent needs back from a plugin upload: whether a person still has to approve it, and
// what the static checks found.
function pluginSummary(p) {
  return {
    id: p.id, name: p.name, version: p.version, status: p.status,
    addedPermissions: p.addedPermissions || [], warnings: p.warnings || [],
    next: p.status === "pending" ? "조직 관리 > 확장기능 화면에서 관리자가 권한을 확인하고 승인해야 켜집니다" : null,
  };
}

function ok(text) {
  return { content: [{ type: "text", text }] };
}

// Minimal extension → MIME map so attachments preview correctly (image inline,
// text inline). Unknown types fall back to octet-stream. The server has the final
// say: it picks the stored type from the file extension (fileService.uploadContentType).
const MIME_BY_EXT = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", json: "application/json", txt: "text/plain", md: "text/markdown",
  csv: "text/csv", log: "text/plain", yaml: "text/yaml", yml: "text/yaml", zip: "application/zip",
};
function guessMime(fileName) {
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

// IST-53 — the line the relay app reads off a tool result to upload a quick chat's files.
//
// The bytes are on the user's computer, not here, so this only checks the ids' shape and count and
// says which issue they belong to. Whether an id is really *this* conversation's is decided by the
// app, which is the only side that knows its conversations.
const CHAT_ATTACHMENTS_MARKER = "[chat-attachments]";

function chatAttachmentIds(args) {
  return attachmentRefs.normalize(args.attachments, (msg) => new Error(msg));
}

function withChatAttachments(text, issue, ids) {
  if (!ids) return ok(text);
  const pending = { issueId: issue.id, projectId: issue.projectId, code: issue.code, attachments: ids };
  return ok(
    // First line: the app reads a clipped copy of the result, and the marker must survive the cut.
    `${CHAT_ATTACHMENTS_MARKER} ${JSON.stringify(pending)}\n${text}\n`
    + `대화 첨부 ${ids.length}개는 대화를 실행 중인 앱이 이 이슈에 올린다 — 같은 파일을 다시 첨부하지 말 것.`,
  );
}

async function findIssueByCode(client, code) {
  const data = await client.get(`/api/issues/${encodeURIComponent(code)}`);
  return data;
}

async function callTool(client, name, args) {
  try {
    switch (name) {
      case "get_issue": {
        const issue = await findIssueByCode(client, args.code);
        if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
        const full = await client.get(`/api/manage/issues/${issue.projectId}/${issue.id}`);
        return ok(JSON.stringify(full, null, 2));
      }

      case "list_project_issues": {
        const proj = await client.get(`/api/projects/${encodeURIComponent(args.prefix)}`);
        if (!proj) throw new Error(t("errors.mcp.project_not_found_prefix", undefined, { prefix: args.prefix }));
        const params = new URLSearchParams();
        if (args.page) params.set("page", args.page);
        if (args.pageSize) params.set("pageSize", args.pageSize);
        if (args.status) params.set("status", args.status);
        if (args.assigneeId) params.set("assigneeId", args.assigneeId);
        if (args.fields) params.set("fields", args.fields);
        const qs = params.toString();
        const data = await client.get(`/api/manage/issues/project/${proj.id}${qs ? "?" + qs : ""}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "search_issues": {
        // AIW-2-2: delegates to the search_issues intent, which is now the single definition of
        // this tool — the web agent and MCP were otherwise two implementations under one name,
        // free to drift apart on which filters exist and which enum values are legal.
        // The intent accepts `q` as a superset, so existing MCP callers are unaffected.
        return await tryIntentThenFallback(client, {
          intent: "search_issues",
          params: {
            q: args.q,
            projectId: args.projectId,
            pageSize: args.pageSize,
          },
          fallback: async () => {
            const params = new URLSearchParams();
            for (const k of ["q", "projectId", "pageSize", "cursor", "fields"]) if (args[k] !== undefined) params.set(k, args[k]);
            return await client.get(`/api/manage/issues/search?${params.toString()}`);
          },
        });
      }

      case "list_projects": {
        const data = await client.get(`/api/manage/projects`);
        return ok(JSON.stringify(data.map(p => ({ id: p.id, prefix: p.prefix, name: p.name })), null, 2));
      }

      case "list_releases": {
        const path = args.projectId
          ? `/api/manage/releases/project/${args.projectId}`
          : `/api/manage/releases`;
        const data = await client.get(path);
        return ok(JSON.stringify(data, null, 2));
      }

      case "add_comment": {
        const issue = await findIssueByCode(client, args.code);
        if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
        const created = await client.post(`/api/manage/issues/${issue.projectId}/${issue.id}/comments`, {
          content: args.content,
          parentCommentId: args.parentCommentId || null,
          ...(args.agentVisible !== undefined ? { agentVisible: args.agentVisible } : {}),
        });
        return ok(`댓글 등록 완료 (id=${created.id})`);
      }

      case "create_issue": {
        const chatIds = chatAttachmentIds(args);
        const proj = await client.get(`/api/projects/${encodeURIComponent(args.projectPrefix)}`);
        if (!proj) throw new Error(t("errors.mcp.project_not_found_prefix", undefined, { prefix: args.projectPrefix }));
        let parentId;
        if (args.parentCode) {
          const parent = await findIssueByCode(client, args.parentCode);
          if (!parent) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.parentCode }));
          parentId = parent.id;
        }
        const body = {
          projectId: proj.id,
          title: args.title,
          description: args.description,
          resolutionNote: args.resolutionNote,
          resolution: args.resolution,
          type: args.type,
          priority: args.priority,
          category: args.category,
          assigneeId: args.assigneeId,
          assigneeIds: args.assigneeIds,
          watcherIds: args.watcherIds,
          tags: args.tags,
          startDate: args.startDate,
          endDate: args.endDate,
          estimatePoints: args.estimatePoints,
          workMinutes: args.workMinutes,
          releaseId: args.releaseId,
          parentId,
          workloadConfirm: args.workloadConfirm,
        };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.post(`/api/manage/issues`, body);
        return withChatAttachments(
          `이슈 생성 완료 (code=${created.code}, id=${created.id})`,
          { ...created, projectId: created.projectId || proj.id },
          chatIds,
        );
      }

      case "create_suggestion": {
        const issue = await findIssueByCode(client, args.code);
        if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
        const created = await client.post(`/api/manage/issues/${issue.projectId}/${issue.id}/suggestions`, {
          targetField: args.targetField,
          proposedValue: args.proposedValue,
          rationale: args.rationale || null,
        });
        return ok(`제안 등록 완료 (id=${created.id}, 사람 승인 대기)`);
      }

      case "list_blocked_issues": {
        const data = await client.get(`/api/manage/issues/blocked?projectId=${encodeURIComponent(args.projectId)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "list_triage_inbox": {
        const data = await client.get(`/api/manage/triage?projectId=${encodeURIComponent(args.projectId)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "get_dashboard_stats": {
        const data = await client.get(`/api/manage/stats/dashboard`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "get_workload": {
        const params = new URLSearchParams();
        if (Array.isArray(args.userIds) && args.userIds.length) params.set("userIds", args.userIds.join(","));
        for (const k of ["teamId", "teamName", "from", "to"]) if (args[k]) params.set(k, args[k]);
        const data = await client.get(`/api/manage/stats/workload?${params.toString()}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "download_attachment": {
        const issue = await findIssueByCode(client, args.code);
        if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
        const meta = (issue.attachments || []).find(a => a.id === args.attachmentId);
        const urlRes = await client.get(`/api/manage/issues/${issue.projectId}/${issue.id}/attachments/${args.attachmentId}/url`);
        const presignedUrl = urlRes.url || urlRes;
        const { buf, contentType } = await client.fetchBinary(presignedUrl);
        if (contentType.startsWith("image/")) {
          return { content: [{ type: "image", data: buf.toString("base64"), mimeType: contentType }] };
        }
        if (contentType.startsWith("text/") || /^application\/(json|xml|yaml|x-yaml)/.test(contentType)) {
          return ok(buf.toString("utf8"));
        }
        return ok(JSON.stringify({ id: args.attachmentId, contentType, sizeBytes: buf.length, fileName: meta?.fileName || null }, null, 2));
      }

      case "attach_file": {
        const fs = require("fs");
        const path = require("path");
        const chatIds = chatAttachmentIds(args);
        if (!args.filePath && !chatIds) throw new Error("filePath 또는 attachments 중 하나가 필요합니다");
        const issue = await findIssueByCode(client, args.code);
        if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
        if (!args.filePath) return withChatAttachments(`첨부 대기 (code=${issue.code})`, issue, chatIds);
        let buf;
        try { buf = fs.readFileSync(args.filePath); }
        catch (e) { throw new Error(t("errors.mcp.attachment_read_failed", undefined, { path: args.filePath, reason: e.code || e.message })); }
        const fileName = path.basename(args.filePath);
        const form = new FormData();
        form.append("files", new Blob([buf], { type: guessMime(fileName) }), fileName);
        const data = await client.postForm(`/api/manage/issues/${issue.projectId}/${issue.id}/attachments`, form);
        return withChatAttachments(JSON.stringify(data, null, 2), issue, chatIds);
      }

      case "get_password_reset_link": {
        const data = await client.get(`/api/auth/me/password-reset-link`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "install_plugin": {
        const out = await client.post(`/api/plugins`, { manifest: args.manifest, pages: pluginPages(args.pages), settings: args.settings });
        return ok(JSON.stringify(pluginSummary(out), null, 2));
      }

      case "update_plugin_bundle": {
        const id = args.manifest && args.manifest.id;
        if (!id) throw new Error(t("errors.plugin.invalid_manifest", undefined, { detail: "id" }));
        const out = await client.put(`/api/plugins/${encodeURIComponent(id)}/bundle`, { manifest: args.manifest, pages: pluginPages(args.pages) });
        return ok(JSON.stringify(pluginSummary(out), null, 2));
      }

      case "save_plugin_draft": {
        const id = args.manifest && args.manifest.id;
        if (!id) throw new Error(t("errors.plugin.invalid_manifest", undefined, { detail: "id" }));
        const d = await client.put(`/api/plugins/drafts/${encodeURIComponent(id)}`, { manifest: args.manifest, pages: pluginPages(args.pages), issueCode: args.issueCode });
        return ok(JSON.stringify({
          id: d.id, version: d.version, warnings: d.warnings || [], installed: d.installed, addedPermissions: d.addedPermissions || [],
          next: "조직 관리 > 확장기능 > 초안에서 관리자가 미리보기하고 설치(또는 반영)합니다",
        }, null, 2));
      }

      case "get_plugin_source": {
        const src = await client.get(`/api/plugins/${encodeURIComponent(args.pluginId)}/source${args.draft ? "?draft=1" : ""}`);
        return ok(JSON.stringify(src, null, 2));
      }

      case "set_desktop_app": {
        const FIELDS = ["version", "macUrl", "winUrl", "releaseNotesUrl"];
        if (!FIELDS.some((k) => args[k] !== undefined)) {
          throw new Error(t("errors.mcp.desktop_app_fields_required"));
        }
        // The org routes authorize by membership on the caller's own record, so the
        // caller's memberships are also the list of orgs worth offering here.
        const memberships = await client.get(`/api/orgs/me`);
        const manageable = (Array.isArray(memberships) ? memberships : [])
          .filter((m) => m.orgRole === "owner" || m.orgRole === "admin" || m.userRole === "master");
        let target;
        if (args.orgId) {
          target = manageable.find((m) => m.orgId === args.orgId);
          if (!target) throw new Error(t("errors.mcp.desktop_app_org_forbidden", undefined, { orgId: args.orgId }));
        } else if (manageable.length === 1) {
          target = manageable[0];
        } else if (manageable.length === 0) {
          throw new Error(t("errors.mcp.desktop_app_no_org"));
        } else {
          throw new Error(t("errors.mcp.desktop_app_org_ambiguous", undefined, {
            orgIds: manageable.map((m) => m.orgId).join(", "),
          }));
        }
        // updateOrg replaces desktopApp wholesale, so an unmentioned field has to be
        // carried over here or setting just the version would drop the download links.
        const next = { ...(target.desktopApp || {}) };
        for (const k of FIELDS) if (args[k] !== undefined) next[k] = String(args[k]).trim() || null;
        const updated = await client.patch(`/api/orgs/${encodeURIComponent(target.orgId)}`, { desktopApp: next });
        return ok(JSON.stringify({ orgId: target.orgId, desktopApp: (updated && updated.desktopApp) || null }, null, 2));
      }

      // ── CRM ──
      case "list_accounts": {
        const qs = args.keyword ? `?keyword=${encodeURIComponent(args.keyword)}` : "";
        const data = await client.get(`/api/manage/accounts${qs}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "get_account": {
        const data = await client.get(`/api/manage/accounts/${encodeURIComponent(args.id)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "get_contact": {
        const data = await client.get(
          `/api/manage/accounts/${encodeURIComponent(args.accountId)}/contacts/${encodeURIComponent(args.contactId)}`,
        );
        return ok(JSON.stringify(data, null, 2));
      }

      case "list_taxonomies": {
        const data = await client.get(`/api/manage/config/taxonomies`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "list_statuses": {
        const data = await client.get(`/api/manage/config/statuses`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "list_resolutions": {
        const data = await client.get(`/api/manage/config/resolutions`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "get_crm_stats": {
        const proj = await client.get(`/api/projects/${encodeURIComponent(args.projectPrefix)}`);
        if (!proj) throw new Error(t("errors.mcp.project_not_found_prefix", undefined, { prefix: args.projectPrefix }));
        const params = new URLSearchParams({ projectId: proj.id });
        if (args.month) params.set("month", args.month);
        const data = await client.get(`/api/manage/stats/crm?${params.toString()}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "create_ticket": {
        const chatIds = chatAttachmentIds(args);
        const proj = await client.get(`/api/projects/${encodeURIComponent(args.projectPrefix)}`);
        if (!proj) throw new Error(t("errors.mcp.project_not_found_prefix", undefined, { prefix: args.projectPrefix }));
        const body = {
          projectId: proj.id,
          title: args.title,
          description: args.description,
          accountId: args.accountId,
          contactId: args.contactId,
          assigneeId: args.assigneeId,
          priority: args.priority,
          status: args.status,
          tags: args.tags,
          crm: args.crm,
        };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.post(`/api/manage/issues`, body);
        return withChatAttachments(
          `티켓 생성 완료 (code=${created.code}, id=${created.id})`,
          { ...created, projectId: created.projectId || proj.id },
          chatIds,
        );
      }

      case "create_account": {
        const body = { name: args.name, memo: args.memo, serviceTypes: args.serviceTypes };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.post(`/api/manage/accounts`, body);
        return ok(`고객사 등록 완료 (id=${created?.id}, name=${created?.name})`);
      }

      case "create_contact": {
        const body = { name: args.name, phone: args.phone, phones: args.phones, email: args.email, memo: args.memo };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.post(`/api/manage/accounts/${encodeURIComponent(args.accountId)}/contacts`, body);
        return ok(`담당자 등록 완료 (id=${created?.id}, name=${created?.name})`);
      }

      case "create_taxonomy": {
        const label = typeof args.label === "string" ? { ko: args.label, en: args.label } : args.label;
        const body = { key: args.key, label, levels: args.levels, items: args.items };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.put(`/api/manage/config/taxonomies`, body);
        return ok(`분류체계 등록 완료 (key=${created?.key ?? args.key})`);
      }

      case "create_status": {
        const label = typeof args.label === "string" ? { ko: args.label, en: args.label } : args.label;
        const body = { key: args.key, label, color: args.color, order: args.order, category: args.category };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.put(`/api/manage/config/statuses`, body);
        return ok(`상태 등록 완료 (key=${created?.key ?? args.key})`);
      }

      // ── Documents ──
      case "list_docs": {
        const spaceId = await resolveDocSpaceId(client, args);
        const data = await client.get(`/api/documents/docs?spaceId=${encodeURIComponent(spaceId)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "search_docs": {
        const data = await client.get(`/api/documents/docs/search?keyword=${encodeURIComponent(args.keyword)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "get_doc": {
        const data = await client.get(`/api/documents/docs/${encodeURIComponent(args.spaceId)}/${encodeURIComponent(args.docId)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "create_doc": {
        const spaceId = await resolveDocSpaceId(client, args);
        const body = {
          spaceId,
          title: args.title,
          summary: args.summary,
          bodyHtml: args.bodyHtml,
          bodyFormat: args.bodyFormat,
          parentId: args.parentId,
          visibility: args.visibility,
          teamIds: args.teamIds,
          tags: args.tags,
        };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const created = await client.post(`/api/documents/docs`, body);
        return ok(`문서 생성 완료 (id=${created.id}, spaceId=${created.spaceId}, code=${created.code || ""})`);
      }

      case "update_doc": {
        const body = {
          title: args.title, summary: args.summary, bodyHtml: args.bodyHtml, bodyFormat: args.bodyFormat,
          parentId: args.parentId, visibility: args.visibility, teamIds: args.teamIds, tags: args.tags,
        };
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        const updated = await client.patch(`/api/documents/docs/${encodeURIComponent(args.spaceId)}/${encodeURIComponent(args.docId)}`, body);
        return ok(`문서 수정 완료 (id=${updated.id}, updatedAt=${updated.updatedAt})`);
      }

      case "get_doc_by_code": {
        const data = await client.get(`/api/documents/code/${encodeURIComponent(args.code)}`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "list_doc_comments": {
        const data = await client.get(`/api/documents/docs/${encodeURIComponent(args.spaceId)}/${encodeURIComponent(args.docId)}/comments`);
        return ok(JSON.stringify(data, null, 2));
      }

      case "add_doc_comment": {
        const created = await client.post(`/api/documents/docs/${encodeURIComponent(args.spaceId)}/${encodeURIComponent(args.docId)}/comments`, { body: args.body });
        return ok(`문서 댓글 작성 완료 (id=${created.id})`);
      }

      // ── Domain intent tools ──
      case "triage_inbox": {
        return await tryIntentThenFallback(client, {
          intent: "triage_inbox",
          params: { projectPrefix: args.projectPrefix, ageDays: args.ageDays, limit: args.limit },
          fallback: async () => {
            if (args.projectPrefix) {
              const proj = await client.get(`/api/projects/${encodeURIComponent(args.projectPrefix)}`);
              if (!proj) throw new Error(t("errors.mcp.project_prefix_not_found", undefined, { prefix: args.projectPrefix }));
              return await client.get(`/api/manage/triage?projectId=${proj.id}`);
            }
            return [];
          },
        });
      }

      case "summarize_project": {
        return await tryIntentThenFallback(client, {
          intent: "summarize_project",
          params: { projectPrefix: args.projectPrefix, sinceDays: args.sinceDays },
          fallback: async () => {
            return await client.get(`/api/manage/stats/dashboard`);
          },
        });
      }

      case "propose_status_transition": {
        const issue = await findIssueByCode(client, args.code);
        if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
        const current = issue.status || "unknown";
        const candidates = nextStatusCandidates(issue);
        return ok(JSON.stringify({ current, candidates, hint: "직접 변경 X — Suggestion 또는 update_issue_fields(인텐트)로 사람 검토 후 적용" }, null, 2));
      }

      case "find_my_overdue_issues": {
        const scope = args.scope || "assigned";
        const me = await client.get(`/api/auth/me`).catch(() => null);
        // GET /api/auth/me answers { user }.
        const user = me?.user || me;
        const userId = user?.userId || user?.UserID || user?.id;
        if (!userId) throw new Error(t("errors.mcp.me_failed"));
        const today = new Date().toISOString().slice(0, 10);
        const params = new URLSearchParams({
          status: "backlog,planned,in_progress,review",
          endBefore: today,
          pageSize: "50",
        });
        if (scope === "assigned") params.set("assigneeId", userId);
        else if (scope === "reported") params.set("reporterId", userId);
        const data = await client.get(`/api/manage/issues/search?${params.toString()}`);
        const items = (data.items || []).map(i => {
          const due = String(i.endDate || "").slice(0, 10);
          const days = due ? Math.floor((Date.parse(today) - Date.parse(due)) / 86400000) : null;
          return { code: i.code, title: i.title, endDate: i.endDate, status: i.status, daysOverdue: days };
        });
        return ok(JSON.stringify({ scope, items, total: data.total ?? items.length }, null, 2));
      }

      case "apply_intent": {
        const body = { intent: args.intent, params: args.params || {}, dryRun: !!args.dryRun };
        const result = await client.post(`/api/agent/intents`, body);
        return ok(JSON.stringify(result, null, 2));
      }

      default:
        throw new Error(t("errors.mcp.unknown_tool", undefined, { name }));
    }
  } catch (err) {
    return { content: [{ type: "text", text: `에러: ${err.message}` }], isError: true };
  }
}

// spaceId wins; without it, projectPrefix resolves to a projectId; with neither, it is 'org'.
async function resolveDocSpaceId(client, args) {
  if (args.spaceId) return args.spaceId;
  if (args.projectPrefix) {
    const proj = await client.get(`/api/projects/${encodeURIComponent(args.projectPrefix)}`);
    if (!proj) throw new Error(t("errors.mcp.project_not_found_prefix", undefined, { prefix: args.projectPrefix }));
    return proj.id;
  }
  return "org";
}

async function tryIntentThenFallback(client, { intent, params, fallback }) {
  try {
    const data = await client.post(`/api/agent/intents`, { intent, params });
    return ok(JSON.stringify(data, null, 2));
  } catch (err) {
    if (err?.status && err.status !== 404 && err.status !== 400) {
      throw err;
    }
    const fb = await fallback();
    return ok(JSON.stringify(fb, null, 2));
  }
}

function nextStatusCandidates(issue) {
  const s = issue.status || "backlog";
  const map = {
    triage: [
      { status: "backlog", reason: "분류 후 백로그로" },
      { status: "planned", reason: "즉시 일정 잡힘" },
    ],
    backlog: [{ status: "planned", reason: "일정 확정 시" }],
    planned: [{ status: "in_progress", reason: "착수" }],
    in_progress: [{ status: "review", reason: "구현 완료, 리뷰 대기" }, { status: "blocked", reason: "외부 의존 대기" }],
    review: [{ status: "done", reason: "리뷰 OK" }, { status: "in_progress", reason: "수정 필요" }],
    blocked: [{ status: "in_progress", reason: "차단 해제" }],
    done: [],
  };
  return map[s] || [];
}

module.exports = { TOOLS, callTool, CHAT_ATTACHMENTS_MARKER };
