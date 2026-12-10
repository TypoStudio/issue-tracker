// MCP Prompts — standard workflow templates. Kept in sync with /api/agent/prompts.

const { t } = require("../i18n");

const PROMPTS = [
  {
    name: "triage-issue",
    description: "신규 무할당 이슈에 우선순위·태그·담당자 제안 (Suggestion API로만)",
    arguments: [
      { name: "code", description: "이슈 코드 (예: FON-123)", required: true },
    ],
  },
  {
    name: "release-notes",
    description: "릴리즈에 포함된 이슈로 사용자 친화 노트 작성",
    arguments: [
      { name: "releaseId", description: "릴리즈 ID", required: true },
    ],
  },
  {
    name: "summarize-thread",
    description: "이슈 댓글 스레드 요약 (결정/의문/다음 액션 분리)",
    arguments: [
      { name: "code", description: "이슈 코드", required: true },
    ],
  },
  {
    name: "summarize-doc",
    description: "문서 본문 + 댓글을 요약 (핵심/미결 논점/후속 작업 분리)",
    arguments: [
      { name: "code", description: "문서코드 (예: DEV-1, ORG-3)", required: true },
    ],
  },
  {
    name: "review-doc",
    description: "문서 검토 — 사실오류·누락·구조 지적 후 add_doc_comment 로 의견 등록",
    arguments: [
      { name: "code", description: "문서코드", required: true },
    ],
  },
  {
    name: "issue-to-doc",
    description: "이슈와 댓글 스레드를 문서 초안으로 정리 (create_doc 로 등록)",
    arguments: [
      { name: "code", description: "이슈 코드 (예: FON-123)", required: true },
      { name: "spaceId", description: "저장 위치 — 'org'(조직 문서) 또는 projectId (미지정 시 이슈의 프로젝트)", required: false },
    ],
  },
  {
    name: "build-plugin",
    description: "조직 확장기능 제작 전용 세션의 시작 지시 — 저장소에 파일을 쓰지 않고 save_plugin_draft 로 초안만 올린다",
    arguments: [
      { name: "pluginId", description: "확장기능 id (소문자·숫자·하이픈)", required: true },
      { name: "name", description: "확장기능 이름 (새로 만들 때)", required: false },
      { name: "installedVersion", description: "고칠 때 설치된 버전", required: false },
      { name: "draftVersion", description: "저장된 초안을 이어서 고칠 때 그 초안의 버전", required: false },
      { name: "request", description: "만들거나 고칠 내용", required: false },
    ],
  },
  {
    name: "convert-to-plugin",
    description: "HTML 아티팩트(샘플 페이지)를 조직 확장기능으로 변환해 install_plugin 으로 올리기 (작성 가이드 포함)",
    arguments: [
      { name: "goal", description: "확장기능이 할 일 한 줄 (예: 디자인 작업 요청 접수 + 캘린더)", required: false },
    ],
  },
];

// Doc code → { doc, comments }. Comment failures must not hide the body.
async function fetchDocBundle(client, code) {
  const doc = await client.get(`/api/documents/code/${encodeURIComponent(code)}`);
  if (!doc) throw new Error(t("errors.mcp.doc_not_found_code", undefined, { code }));
  const comments = await client
    .get(`/api/documents/docs/${encodeURIComponent(doc.spaceId)}/${encodeURIComponent(doc.id)}/comments`)
    .catch(() => []);
  return { doc, comments };
}

async function getPrompt(client, name, args) {
  switch (name) {
    case "triage-issue": {
      if (!args.code) throw new Error(t("errors.mcp.code_required"));
      const issue = await client.get(`/api/issues/${encodeURIComponent(args.code)}`);
      const full = issue ? await client.get(`/api/manage/issues/${issue.projectId}/${issue.id}`) : null;
      return {
        description: `${args.code} 트리아지`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "다음 이슈를 트리아지해주세요.",
                "직접 변경하지 말고, Suggestion API(create_suggestion 툴)로 우선순위·담당자·태그를 제안해주세요.",
                "",
                `이슈 ${args.code}:`,
                "```json",
                JSON.stringify(full || issue || { code: args.code, error: "이슈 정보를 가져오지 못함" }, null, 2),
                "```",
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "release-notes": {
      if (!args.releaseId) throw new Error(t("errors.mcp.releaseId_required"));
      const releases = await client.get(`/api/manage/releases`);
      const release = (releases || []).find(r => r.id === args.releaseId);
      if (!release) throw new Error(t("errors.mcp.release_not_found", undefined, { releaseId: args.releaseId }));
      const issues = await client.get(`/api/manage/issues/search?releaseId=${encodeURIComponent(args.releaseId)}&pageSize=100&fields=code,title,type,priority,status`);
      return {
        description: `릴리즈 ${release.code} 노트`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `릴리즈 ${release.code} (${release.title})에 포함된 이슈를 사용자 관점에서 그룹핑하고 한국어 릴리즈 노트를 작성해주세요.`,
                "그룹: 새 기능 / 개선 / 버그 수정 / 내부 변경 — 각 항목은 1-2줄.",
                "",
                "포함 이슈:",
                "```json",
                JSON.stringify(issues.items || issues, null, 2),
                "```",
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "summarize-thread": {
      if (!args.code) throw new Error(t("errors.mcp.code_required"));
      const issue = await client.get(`/api/issues/${encodeURIComponent(args.code)}`);
      if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
      const comments = await client.get(`/api/manage/issues/${issue.projectId}/${issue.id}/comments?threaded=true`);
      return {
        description: `${args.code} 스레드 요약`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `이슈 ${args.code}의 댓글 스레드를 요약해주세요. 결정 사항 / 미해결 의문 / 제안된 다음 액션을 분리해서 한국어로.`,
                "",
                "스레드:",
                "```json",
                JSON.stringify(comments, null, 2),
                "```",
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "summarize-doc": {
      if (!args.code) throw new Error(t("errors.mcp.code_required"));
      const { doc, comments } = await fetchDocBundle(client, args.code);
      return {
        description: `문서 ${doc.code || args.code} 요약`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `문서 ${doc.code || args.code} (${doc.title})를 요약해주세요.`,
                "핵심 내용 / 미결 논점 / 후속 작업을 분리해서 한국어로.",
                "",
                "문서:",
                "```json",
                JSON.stringify({ doc, comments }, null, 2),
                "```",
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "review-doc": {
      if (!args.code) throw new Error(t("errors.mcp.code_required"));
      const { doc, comments } = await fetchDocBundle(client, args.code);
      return {
        description: `문서 ${doc.code || args.code} 검토`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `문서 ${doc.code || args.code} (${doc.title})를 검토해주세요.`,
                "사실오류 / 빠진 내용 / 구조·가독성 문제를 각각 지적하고, 근거가 되는 문장을 인용해주세요.",
                `본문은 직접 고치지 말고, 검토 의견은 add_doc_comment (spaceId='${doc.spaceId}', docId='${doc.id}') 로 남겨주세요.`,
                "이미 달린 댓글과 중복되는 지적은 제외.",
                "",
                "문서:",
                "```json",
                JSON.stringify({ doc, comments }, null, 2),
                "```",
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "issue-to-doc": {
      if (!args.code) throw new Error(t("errors.mcp.code_required"));
      const issue = await client.get(`/api/issues/${encodeURIComponent(args.code)}`);
      if (!issue) throw new Error(t("errors.mcp.issue_not_found_code", undefined, { code: args.code }));
      const full = await client.get(`/api/manage/issues/${issue.projectId}/${issue.id}`);
      const spaceId = args.spaceId || issue.projectId;
      return {
        description: `${args.code} → 문서 초안`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `이슈 ${args.code}와 댓글 스레드를 읽고, 남길 가치가 있는 내용을 문서 초안으로 정리해주세요.`,
                "구성: 배경 / 결정 사항과 근거 / 구현·운영 메모 / 남은 과제. 시간순 대화 나열은 하지 말 것.",
                `초안이 정리되면 create_doc (spaceId='${spaceId}', bodyFormat='markdown') 로 등록하고, summary 와 tags 도 채워주세요.`,
                `문서 본문 안에서 이슈는 [[${args.code}]] 형식으로 참조하면 자동 링크됩니다.`,
                "",
                `이슈 ${args.code}:`,
                "```json",
                JSON.stringify(full || issue, null, 2),
                "```",
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "build-plugin": {
      const { buildPluginBuilderPrompt } = require("./pluginAuthoringGuide");
      return {
        description: "조직 확장기능 제작",
        messages: [{ role: "user", content: { type: "text", text: buildPluginBuilderPrompt(args) } }],
      };
    }

    case "convert-to-plugin": {
      const { PLUGIN_AUTHORING_GUIDE } = require("./pluginAuthoringGuide");
      return {
        description: "아티팩트 → 조직 확장기능 변환",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "대화에 첨부된 HTML 아티팩트(또는 지정한 파일들)를 아래 가이드에 맞춰 조직 확장기능으로 변환하고 install_plugin 으로 올려주세요.",
                args.goal ? `확장기능 목표: ${args.goal}` : "",
                "올린 뒤 응답의 warnings 를 확인해 고치고, 관리자가 승인해야 켜진다는 점을 알려주세요.",
                "",
                PLUGIN_AUTHORING_GUIDE,
              ].filter(Boolean).join("\n"),
            },
          },
        ],
      };
    }

    default:
      throw new Error(t("errors.mcp.unknown_prompt", undefined, { name }));
  }
}

module.exports = { PROMPTS, getPrompt };
