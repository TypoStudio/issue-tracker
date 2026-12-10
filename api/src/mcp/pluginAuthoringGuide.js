// Plugin authoring guide (IST-60, docs/design-org-plugins.md §9). Served to agents through the MCP
// prompt `convert-to-plugin` and `/api/agent/prompts`, so the rules an agent converts by are the
// rules the host enforces. Keep in sync with web/src/plugins-host (SDK) and pluginService (limits).
"use strict";

const PLUGIN_AUTHORING_GUIDE = `# 조직 확장기능 작성 가이드

확장기능 = **manifest.json 1개 + 페이지 HTML N개**. 페이지는 잠긴 iframe(\`srcdoc\` + sandbox, 같은 출처 아님)에서 돈다.
네트워크·쿠키·localStorage 가 없고, 모든 데이터는 전역 \`it\` SDK 로만 주고받는다.

## manifest.json
\`\`\`json
{
  "id": "design-request",              // 소문자·숫자·하이픈 2~64자, 조직 안에서 유일
  "name": "디자인 작업 요청",
  "version": "1.0.0",
  "pages": [
    { "key": "form", "title": "작업 요청", "file": "form.html", "menu": true },
    { "key": "calendar", "title": "작업 캘린더", "file": "calendar.html", "menu": true }
  ],
  "permissions": ["issues:read", "issues:create", "issues:assign", "comments:write", "pluginData"],
  "updateFields": ["title", "description", "startDate", "endDate", "status"],
  "issueBadges": [{ "field": "mode", "equals": "insert", "label": "끼워넣기" }]
}
\`\`\`
- 필요한 권한만 적는다. 관리자가 설치 화면에서 하나씩 읽고 승인한다. 새 버전에서 권한이 늘면 다시 승인받는다.
- \`updateFields\` 는 \`it.issues.update\` 로 고칠 수 있는 필드(title·description·startDate·endDate·status·priority·tags·type).
  담당자(assigneeId·assigneeIds)는 넣을 수 없다 — \`it.issues.assign\`(운영자만)으로.
- \`issueBadges\`(선택, 최대 5개) — 이 확장기능의 pluginData 최상위 필드 하나가 값과 같으면 앱 화면(타임라인 달력의
  이슈 목록)에 라벨(20자 이하)을 붙인다. 예: 요청 폼이 \`pluginData.mode = "insert"\` 를 저장하면 "끼워넣기" 배지.
- 페이지는 **단일 HTML 파일**(CSS·JS 인라인), 2MB 이하, 최대 20개.

## SDK (\`window.it\`, 모두 Promise)
| 호출 | 권한 | 비고 |
|---|---|---|
| \`it.me()\`, \`it.context()\` | — | 사용자, 역할 \`{audience, operator}\`, 대상 프로젝트, 조직 언어, openPage 로 받은 \`params\` |
| \`it.users.list()\`, \`it.teams.list()\`, \`it.projects.list()\` | issues:read | 대상 프로젝트 기준 |
| \`it.issues.search(q)\`, \`it.issues.get(code)\` | issues:read | 대상 프로젝트 밖은 거부. 이슈의 \`pluginData\` 는 이 확장기능 몫만 |
| \`it.issues.create({ projectId, title, description, startDate?, endDate?, pluginData? })\` | issues:create | 담당자는 지정할 수 없다 — 운영자가 나중에 지정 |
| \`it.issues.update(id, patch)\` | updateFields | 선언한 필드만 |
| \`it.issues.assign(id, { assigneeIds, startDate?, endDate? })\` | issues:assign | 운영자만. 그 이슈 하나만 바뀌는 확정 |
| \`it.comments.add(id, body)\` | comments:write | |
| \`it.pluginData.get(issueId)\`, \`it.pluginData.set(issueId, obj)\` | pluginData | 이슈당 8KB, 화면에는 안 보인다(manifest \`issueBadges\` 로 정한 라벨만 보인다) |
| \`it.ui.openPage(pageKey, params)\`, \`it.ui.toast(msg)\` | — | 다른 페이지를 모달로 연다 |
| \`it.ui.openIssue(code)\` | issues:read | 이슈트래커의 이슈 보기를 연다. 등록 결과는 확장기능이 팝업으로 따로 그리지 말고 이것으로 보여 준다 |
| \`it.ui.openCalendar()\` | issues:read | 이슈트래커의 일정 달력을 연다 — 대상 프로젝트의 이슈 전부 + 설치 설정의 대상 팀원이 맡은 이슈(어느 프로젝트든). 달력은 확장기능이 따로 그리지 말고 이것으로 보여 준다 |

**하루 할당량 검사.** \`it.issues.update\`·\`it.issues.assign\` 이 일정·담당자·상태·우선순위를 바꾸면 이슈트래커가 저장 전에
자기 확인창("하루 할당량 초과")을 띄운다. 사용자가 확인하면 그 이슈의 날짜가 바뀌어 저장될 수 있고(응답의 날짜를 다시 그릴 것),
밀려난 다른 이슈들도 함께 옮겨진다. 취소하면 호출이 \`CANCELLED\` 오류로 끝나고 아무것도 저장되지 않는다 — 실패로 다루지 말고
화면을 원래 값으로 되돌리면 된다.

## 데이터를 어디에 둘까
- **사람이 읽는 요청 내용 → 이슈 본문 마크다운.** 확장기능마다 커스텀 필드를 늘리지 않는다. 섹션은 \`## 제목\`, 항목은 \`- 목록\` 또는 표.
- **확장기능이 다시 읽어야 하는 구조화 값 → \`pluginData\`**(예: 요청 채널, 사이즈 목록).
- **이슈에 속하지 않는 데이터는 저장하지 않는다.** 확장기능은 이슈트래커의 기존 데이터(이슈·사용자·팀·프로젝트)를 활용하는 확장 기능이다.

## 변환 절차 (아티팩트 → 확장기능)
1. 여러 파일(css/js/html)을 페이지당 **하나의 HTML** 로 인라인한다.
2. 샘플 데이터·\`localStorage\`·\`fetch\` 를 SDK 호출로 바꾼다. 이슈 목록은 \`it.issues.search\`, 저장은 \`it.issues.create\` + \`it.pluginData.set\`.
3. 하드코딩된 사용자·날짜·프로젝트를 지운다 — \`it.me()\`, \`it.context().projects\`, 오늘 날짜로 대체.
4. 외부 폰트·CDN·이미지 URL 을 지운다(CSP 가 막는다). 이미지는 data: URI 로.
5. 문자열을 DOM 에 넣을 때 \`textContent\` 를 쓰거나 이스케이프한다 — 이스케이프 없는 \`innerHTML\` 금지.
6. 올리기:
   - 확장기능 제작 세션(조직 관리 > 확장기능의 '에이전트와 만들기')에서는 MCP \`save_plugin_draft(manifest, pages)\` 로 **초안**을 올린다.
     작업 디렉터리(저장소)에는 파일을 쓰지 않는다 — 확장기능은 따로 설치되는 파일이다.
     같은 id 로 다시 부르면 교체된다. 관리자가 조직 관리 > 확장기능 > 초안에서 미리보기하고 직접 설치한다.
     기존 확장기능을 고칠 때는 먼저 \`get_plugin_source(pluginId)\` 로 현재 파일을 받는다.
   - \`config:admin\` 토큰이 있으면 \`install_plugin(manifest, pages)\` 로 바로 **대기 설치**를 만들 수도 있다 — 관리자가
     사용 대상·대상 프로젝트를 정하고 승인해야 켜진다.
   - 어느 쪽이든 응답의 \`warnings\` 를 확인해 고친다.
7. \`<form>\` 은 submit 이벤트에서 \`preventDefault()\` 하고 SDK 로 저장한다(실제 폼 전송은 CSP 가 막는다).

## 금지
- 외부 URL(스크립트·스타일·폰트·이미지·API), \`fetch\`/XHR/WebSocket, \`localStorage\`/\`sessionStorage\`/쿠키
- 이스케이프 없는 \`innerHTML\`, \`eval\`
`;

// The opening message of a plugin build session (IST-60). A plugin is installed separately — it is
// not source of the project whose folder the runner happens to start in — so nothing may be written
// there: the bundle travels only through save_plugin_draft. No issue backs this conversation either.
function buildPluginBuilderPrompt({ pluginId, name, installedVersion, draftVersion, request } = {}) {
  const editing = !!installedVersion;
  const id = String(pluginId || "").trim();
  // A saved draft is picked up where it was left: its files, not the installed ones, and its version
  // stays (it was already raised when the draft was made, or it is a new plugin).
  const target = draftVersion
    ? `- 저장된 초안 v${draftVersion} 을(를) 이어서 고친다. 먼저 MCP \`get_plugin_source\` 를 \`{ "pluginId": "${id}", "draft": true }\` 로 호출해 초안 파일을 받는다. version 은 그대로 둔다.`
    : editing
      ? `- 설치된 v${installedVersion} 을(를) 고친다. 먼저 MCP \`get_plugin_source\` 를 \`{ "pluginId": "${id}" }\` 로 호출해 현재 파일을 받고, version 을 올린다.`
      : `- 새로 만든다. manifest 의 id 는 \`${id}\`${name ? `, name 은 \`${name}\`` : ""} 로 한다.`;
  const lines = [
    "# 조직 확장기능 제작",
    "",
    "이 대화는 이슈 작업이 아니라 **조직 확장기능을 만드는 전용 세션**이다. 사용자와 대화하며 확장기능을 만들고 고친다.",
    "",
    "## 대상",
    `- 확장기능 id: \`${id}\`${name ? ` · 이름: ${name}` : ""}`,
    target,
    "",
    "## 지킬 것",
    "- **작업 디렉터리(저장소)에 파일을 만들거나 고치지 않는다.** 확장기능은 따로 설치되는 파일이라 이 프로젝트 소스가 아니다. git 명령도 쓰지 않는다.",
    "- 결과물은 **MCP `save_plugin_draft`** 로만 전달한다 — `{ manifest, pages }`, pages 는 `[{ \"file\": \"<파일명>\", \"html\": \"<html 전체>\" }]` — manifest.pages[].file 마다 하나.",
    "  여러 번 불러도 된다. 부를 때마다 초안이 통째로 바뀌고 관리자 화면(조직 관리 > 확장기능 > 초안)에 바로 보인다.",
    "- 긴 HTML 을 나눠 다듬어야 해서 파일이 꼭 필요하면 OS 임시 폴더(예: `$TMPDIR/sitk-plugins/" + id + "/`)만 쓴다.",
    "- `install_plugin` 은 부르지 않는다. 설치는 관리자가 초안을 미리보기한 뒤 직접 한다.",
    "- 저장한 뒤에는 사용자에게 \"대화창 옆 미리보기(또는 조직 관리 > 확장기능 > 초안의 미리보기)로 확인하세요\" 라고 알리고, 응답의 `warnings` 가 있으면 고쳐서 다시 저장한다.",
    "",
  ];
  if (request && String(request).trim()) lines.push("## 요청", String(request).trim(), "");
  lines.push(PLUGIN_AUTHORING_GUIDE);
  // "에이전트로 고치기" puts this prompt in the conversation's input without sending it, and the user
  // types the change after it — so the request section comes last, right where the typing starts.
  if (!(request && String(request).trim()) && (editing || draftVersion)) {
    lines.push(
      "",
      "## 요청",
      "(이 아래에 적은 내용. 비어 있으면 파일을 받은 뒤 지금 구성(페이지·하는 일)을 짧게 정리해 보여 주고, 무엇을 고칠지 사용자에게 묻는다. 답을 받기 전에는 고치지 않는다.)",
      "",
    );
  }
  return lines.join("\n");
}

module.exports = { PLUGIN_AUTHORING_GUIDE, buildPluginBuilderPrompt };
