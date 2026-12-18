// First-registrant bootstrap: when the very first user signs up (installation
// admin), we provision their Org (V2 multi-tenant) using the organization info
// they entered — left empty — and the hidden system org (systemOrgService), which
// gets the sample project / release / how-to guide issues and the doc guide pages
// (seedGuideDocs) plus the public policy docs — a guided tour in the issues, a
// reference manual in the docs.
//
// Called from authService.signup() only when isFirstUser === true.
// Errors are swallowed by the caller so a failure here never blocks signup.
//
// Standalone is the exception to "the user's own org stays empty": its first start calls
// seedStarterProjects to put the guide and an empty project with one sample issue there instead.

const orgService = require("./orgService");
const issueSvc = require("./issueManagerService");
const { contentLang, SUPPORTED: UI_LANGS } = require("../i18n");

const SAMPLE_PROJECT = {
  name: "시작하기",
  prefix: "GUIDE",
  color: "#336dfc",
};

// The project name in each org language. SAMPLE_PROJECT.name stays the Korean one; code that
// recognises the sample by name goes through isSampleProject so both names match.
const SAMPLE_PROJECT_NAMES = { ko: SAMPLE_PROJECT.name, en: "Getting started" };

function isSampleProject(p) {
  return !!p && (p.prefix === SAMPLE_PROJECT.prefix || Object.values(SAMPLE_PROJECT_NAMES).includes(p.name));
}

const RELEASES = [
  { code: "v1.0", title: { ko: "첫 배포", en: "First release" }, offsetDays: 14 },
  { code: "v1.1", title: { ko: "다음 마일스톤", en: "Next milestone" }, offsetDays: 45 },
];

// How-to guide issues. Read top-to-bottom they double as a product intro / landing
// page for the tracker: what it is, why use it, every user-facing feature, and how
// to install. Delete this whole project once the team is comfortable. Status/type
// are varied so the board/list looks realistic. The text here is Korean; ISSUES_EN below holds
// the English title, description and tags of the same issues, in the same order.
const ISSUES = [
  { type: "task", priority: "high", status: "done",
    title: "👋 이슈트래커에 오신 걸 환영합니다",
    description: "이 프로젝트(GUIDE)는 **제품 소개 겸 사용 가이드**입니다. 위에서 아래로 이슈를 하나씩 열어보면 트래커의 모든 기능을 익힐 수 있습니다.\n\n> 더 자세한 사용법은 이 프로젝트의 문서(왼쪽 메뉴 > **문서관리** > 시작하기)에 `사용 설명서` 로 정리돼 있습니다.\n\n### 이게 무엇인가요\n팀의 이슈·작업·배포를 한곳에서 관리하는 **셀프호스팅 이슈 트래커**입니다. 계정 종속 없이 직접 설치해 운영할 수 있습니다.\n\n### 왜 쓰나요\n- **처음부터 끝까지 한 곳** — 이슈 등록 → 담당·일정 → 릴리스 → 대시보드·타임라인으로 현황\n- **자동화** — 트리거로 상태 변경·알림(Google Chat/Slack)까지\n- **연동** — REST API·MCP로 외부 도구와 AI 클라이언트가 트래커를 직접 제어\n- **AI 에이전트** — 자연어로 묻고 맡기되, 변경은 **사람이 승인해야** 반영\n- **공개 공유** — 프로젝트를 로그인 없이 읽기 전용으로 외부에 공개\n- **멀티테넌트** — 조직 단위로 팀·프로젝트·설정·알림이 서로 격리\n\n### 다음 할 일\n- 아래 **`3분 만에 시작하기`** 이슈부터 따라 해보세요\n- 사용법을 익힌 뒤에는 이 GUIDE 프로젝트를 통째로 삭제해도 됩니다",
    tags: ["온보딩"], estimatePoints: 1 },
  { type: "task", priority: "high", status: "in_progress",
    title: "3분 만에 시작하기",
    description: "핵심 흐름만 빠르게 체험해보세요.\n\n1. **프로젝트 만들기** — 설정 > 프로젝트 설정에서 이름·prefix(예: `APP`) 지정\n2. **이슈 등록** — 우측 상단 '새 이슈'\n3. **분류** — 담당자·우선순위·유형·태그 지정\n4. **상태 이동** — 목록에서 **진행 중** → **완료**로\n5. **현황 확인** — 대시보드와 타임라인에서 한눈에\n\n각 단계의 자세한 설명은 이어지는 이슈들에 있습니다.",
    tags: ["온보딩", "빠른시작"], estimatePoints: 1 },
  { type: "task", priority: "medium", status: "done",
    title: "이슈 만들기와 코드 체계",
    description: "우측 상단 '새 이슈'로 이슈를 만듭니다.\n\n- 코드는 프로젝트 prefix + 번호로 자동 부여됩니다 (예: `GUIDE-1`)\n- 하위 이슈는 '부모코드-번호' 형태로 생성됩니다\n- 삭제로 생긴 번호 공백은 정상입니다\n\n본문은 **Markdown**으로 자유롭게 꾸밀 수 있고(에디터의 Rich/MD/HTML 모드), `[[GUIDE-1]]`처럼 쓰면 다른 이슈로 바로 가는 링크가 됩니다.",
    tags: ["이슈", "온보딩"], estimatePoints: 1 },
  { type: "task", priority: "medium", status: "in_progress",
    title: "상태(Status)와 워크플로우",
    description: "이슈는 다음과 같은 워크플로우를 따릅니다:\n\n**트리아지**(`triage`) → **백로그**(`backlog`) → **계획됨**(`planned`) → **진행 중**(`in_progress`) → **리뷰 중**(`review`) → **완료**(`done`)\n\n- 외부 의존으로 막히면 **블로커**(`blocked`)로 둡니다\n- 목록/보드에서 상태를 바꿔 진행 상황을 추적하세요\n- 상태 옵션은 설정에서 조직에 맞게 바꿀 수 있습니다",
    tags: ["워크플로우", "온보딩"], estimatePoints: 2 },
  { type: "task", priority: "medium", status: "planned",
    title: "담당자·우선순위·유형·태그로 분류하기",
    description: "이슈를 분류하는 방법:\n\n- **담당자**: 여러 명 지정 가능\n- **우선순위**: 초긴급 · 긴급 · 높음 · 보통 · 낮음\n- **유형**: 버그 · 기능 · 작업 · 개선 · 리서치 · 하위작업 · 문의\n- **태그**: 자유로운 라벨\n\n이 값들은 필터와 검색, 대시보드 집계에 그대로 활용됩니다.",
    tags: ["분류", "온보딩"], estimatePoints: 2 },
  { type: "task", priority: "medium", status: "done",
    title: "댓글과 멘션으로 협업하기",
    description: "이슈 상세 화면에서 팀원과 논의할 수 있습니다.\n\n- **댓글**: 이슈마다 스레드로 기록 (1단계 답글 지원)\n- **멘션**: 다른 이슈 코드(`[[GUIDE-1]]`)를 적으면 양방향으로 연결·추적\n- **첨부**: 댓글에도 파일을 드래그앤드롭\n\n변경 이력은 활동 로그로 자동 기록됩니다.",
    tags: ["협업", "온보딩"], estimatePoints: 2 },
  { type: "task", priority: "low", status: "done",
    title: "활동 로그와 감사 기록",
    description: "무엇이 언제 누구에 의해 바뀌었는지는 자동으로 남습니다.\n\n- **이슈 활동 로그** — 상태·담당자·필드 변경, 댓글, 링크, 첨부가 이슈와 프로젝트 타임라인에 시간순으로 쌓입니다\n- **감사 로그** — 로그인, 사용자·조직·프로젝트·팀·설정 변경 같은 관리 이벤트를 행위자·IP·브라우저와 함께 기록합니다\n- 감사 로그는 **조직 단위로 격리**되어 다른 조직 이벤트는 보이지 않습니다\n- 필요하면 **CSV 로 내보낼 수 있습니다** (한 번에 최대 1,000건)\n\n따로 기록할 필요가 없으니, 이슈 본문에는 '무엇을 왜' 만 적으면 됩니다.",
    tags: ["활동로그", "감사", "온보딩"], estimatePoints: 2 },
  { type: "feature", priority: "medium", status: "backlog",
    title: "이슈 링크와 관계",
    description: "이슈끼리 관계로 연결할 수 있습니다.\n\n**링크 유형**:\n- `blocks` — 이 이슈가 다른 이슈를 차단\n- `duplicates` — 중복 이슈\n- `relates` — 관련 이슈\n\n차단(blocked) 관계는 대시보드에서 한눈에 보여, 무엇 때문에 막혀 있는지 바로 파악됩니다.",
    tags: ["링크", "온보딩"], estimatePoints: 3 },
  { type: "task", priority: "medium", status: "done",
    title: "첨부파일 올리기",
    description: "이슈와 댓글에 파일을 첨부할 수 있습니다.\n\n**웹에서**:\n- 드래그앤드롭으로 업로드\n\n**API에서**:\n- presigned URL 2단계 방식\n- multipart(form-data) 직접 업로드",
    tags: ["첨부", "온보딩"], estimatePoints: 2 },
  { type: "improvement", priority: "medium", status: "planned",
    title: "이슈를 더 잘 굴리는 기능들",
    description: "기본기를 익혔다면 다음 기능들이 일을 훨씬 수월하게 만들어 줍니다.\n\n- **하위 이슈** — 큰 작업을 쪼갭니다. 부모로 옮기거나 분리할 수 있고, 목록에서 '하위 포함'으로 함께 봅니다\n- **워처** — 담당자가 아니어도 구독해서 변경 알림을 받습니다\n- **보류(스누즈)** — 지금 볼 필요 없는 이슈를 잠시 접어 두고 정한 시점에 다시 꺼냅니다\n- **트리아지 인박스** — 아직 분류되지 않은(`triage`) 이슈만 모아 한 번에 정리합니다\n- **변경 제안** — 직접 고치는 대신 '이렇게 바꾸자'를 제안으로 남기고, 승인해야 반영됩니다 (AI 에이전트의 변경도 이 경로로만 들어옵니다)\n- **다른 프로젝트로 이동** — 하위 이슈까지 함께 옮겨지고 코드는 대상 프로젝트 prefix 로 다시 부여됩니다\n- **커스텀 필드** — 우리 팀에만 필요한 항목을 이슈에 추가합니다\n\n작성할 때는 리치 에디터에 **Markdown 을 그대로 붙여넣어도** 제목·목록·표·링크·코드 블록으로 자동 변환됩니다.",
    tags: ["이슈", "온보딩"], estimatePoints: 3 },
  { type: "feature", priority: "high", status: "planned",
    title: "릴리스(배포)로 이슈 묶기",
    description: "이슈를 릴리스에 연결해 배포 단위로 관리합니다.\n\n- 릴리스 화면에서 진행도를 확인할 수 있습니다\n- 잔여 작업(번다운)도 한눈에 볼 수 있습니다\n- 릴리스별로 **읽기 전용 공개**를 켜면 외부에 배포 노트를 공유할 수 있습니다\n- 이 이슈는 예시 릴리스 `v1.0`에 연결돼 있습니다",
    tags: ["릴리스", "온보딩"], estimatePoints: 3, releaseIdx: 0 },
  { type: "improvement", priority: "medium", status: "in_progress",
    title: "대시보드와 타임라인으로 현황 보기",
    description: "등록한 이슈는 여러 화면으로 자동 집계됩니다.\n\n- **대시보드**: 우선순위·상태·담당자별 집계, 임박/지연 이슈, 최근 활동\n- **타임라인**: 시작일~종료일이 있는 이슈를 기간 막대로 표시\n- **팀 워크로드**: 멤버별 담당 현황\n- **캘린더**: 마감일 기준 월별 배치\n- **내 프로필**: 내가 담당·보고·참여한 이슈와 내가 쓴 문서\n\n이슈에 시작일·종료일과 담당자를 채워두면 이 화면들이 풍성해집니다.",
    tags: ["대시보드", "타임라인", "온보딩"], estimatePoints: 2 },
  { type: "improvement", priority: "medium", status: "backlog",
    title: "검색으로 빠르게 찾기",
    description: "검색창과 필터로 원하는 이슈를 빠르게 찾을 수 있습니다.\n\n- 키워드 + **담당자 / 상태 / 우선순위 / 유형 / 태그 / 릴리스** 필터 조합\n- 전체 프로젝트를 가로질러 검색\n- 정렬(등록일·마감일 등)과 페이지네이션 지원\n\n> 어디서든 **`Cmd/Ctrl + K`** 를 누르면 빠른 검색이 열립니다 — 다음 이슈를 보세요.",
    tags: ["검색", "온보딩"], estimatePoints: 2 },
  { type: "feature", priority: "high", status: "in_progress",
    title: "빠른 검색(Cmd+K)으로 어디든 3초 만에 이동하기",
    description: "화면 어디서든 **`Cmd + K`**(윈도우·리눅스는 `Ctrl + K`)를 누르면 **빠른 검색**이 열립니다. 사이드바 위쪽의 **빠른 검색** 버튼도 같은 창을 엽니다.\n\n### 한 번에 다 찾습니다\n이슈 · 문서 · 프로젝트 · 배포 · 구성원 · 메뉴 · 실행 명령을 한 입력창에서 동시에 검색합니다.\n\n### 이렇게 입력하세요\n| 입력 | 결과 |\n|---|---|\n| `로그인` | 제목에 '로그인'이 든 이슈·문서를 한꺼번에 |\n| `GUIDE-3` | 그 이슈로 바로 이동 (네트워크 대기 없음) |\n| `12` | **숫자만 입력해도** 코드 번호가 일치하는 이슈가 맨 위로 |\n| `> ` | 명령 모드 — 새 이슈 등록, 내 담당 이슈, 다크 모드 전환, 조직 전환 |\n| `d 배포` | 문서만 검색 |\n| `status:in_progress assignee:me` | 이 조건으로 이슈관리 화면 열기 |\n| `? 이번 주 마감 이슈 정리해줘` | AI 에이전트에게 묻기 (`?` 없이 두 단어 이상 자연어를 써도 에이전트로 넘어갑니다) |\n\n### 키\n- `↑` `↓` 이동 · `Enter` 열기 · `Esc` 닫기\n- 최근에 연 항목은 다음에 창을 열면 맨 위에 그대로 있습니다 (이 브라우저에만, 최대 8개)\n\n> 자세한 검색 문법은 문서관리의 **'빠른 검색(Cmd+K)'** 문서에 정리돼 있습니다.",
    tags: ["검색", "온보딩"], estimatePoints: 2 },
  { type: "feature", priority: "medium", status: "planned",
    title: "트리거로 자동화하고 알림 받기",
    description: "트리거에서 반복 작업을 자동화합니다.\n\n- **이벤트**(이슈 생성, 상태 변경 등)가 **조건**에 맞으면 **액션** 실행\n- **발송 방식**: 웹훅(Google Chat · Slack · Discord · 직접 만든 웹훅) 또는 이메일(받는사람·참조·발송주소·제목·본문 지정)\n- 특정 프로젝트 또는 전체 프로젝트 대상으로 설정 가능\n- 발송 요청에 서명이 붙고 **전송 이력**이 남아 '왜 안 왔지'를 추적할 수 있습니다\n- 저장 전에 **테스트 발사**로 실제 도착을 확인하세요\n\n예: '`urgent` 이슈가 생성되면 팀 채널에 알림'.\n\n개인이 받는 알림은 따로입니다 — 인앱 알림함·이메일·개인 채널(Google Chat/Slack DM)을 프로필에서 항목별로 켜고 끕니다.",
    tags: ["자동화", "알림", "온보딩"], estimatePoints: 3 },
  { type: "task", priority: "high", status: "planned",
    title: "팀원 초대와 권한 구조",
    description: "사용자 관리에서 팀원을 초대하고 승인합니다.\n\n**초대 방법**\n- 이메일 초대 보내기\n- 조직 가입 링크(`/<조직>/signup`) 공유 — 가입 후 관리자 승인 필요\n- 이미 다른 조직에 있는 사용자를 멤버로 추가 (조직 owner)\n\n**권한 구조**\n- **조직 등급**: `master`(운영 전반) · `leader`(자기 팀·프로젝트 범위) · `user`(배정된 프로젝트)\n- **조직 역할**: `owner`(조직 정보·주소·멤버 역할 변경) · `member`\n- **플랫폼 역할**: `platform_admin` — 설치 전체, 조직 생성·관리\n\n등급은 **조직마다 따로** 부여됩니다. A 조직에서 master 여도 B 조직에서는 일반 멤버일 수 있습니다.\n볼 수 있는 프로젝트는 **내 팀이 가진 프로젝트 + 개별로 배정된 프로젝트**입니다.\n\n첫 가입자(당신)는 모두 보유합니다:\n- `master` · `owner` — 이 조직 운영\n- `platform_admin` — 조직 생성·관리 권한\n\n> 멤버를 '삭제'해도 그 사람이 남긴 이슈·댓글·기록은 지워지지 않습니다 — 자세한 내용은 문서관리의 **'조직·팀·권한'** 문서를 보세요.",
    tags: ["권한", "온보딩"], estimatePoints: 3, releaseIdx: 0 },
  { type: "feature", priority: "high", status: "backlog",
    title: "프로젝트를 외부에 공개하기 (읽기 전용)",
    description: "별도 소개 홈페이지 없이, 프로젝트 자체를 공개 페이지로 쓸 수 있습니다.\n\n- 설정 > 프로젝트 설정에서 **'익명 공개'** 를 켜면\n- 이 프로젝트의 **이슈·댓글·활동·첨부파일**이 **로그인 없이** 누구에게나 공개됩니다\n- 공유 주소는 짧은 형태 `/<조직>/<PREFIX>` 이며, 편집 화면에서 복사할 수 있습니다\n- 비로그인 방문자에게는 생성·편집·삭제·상태 변경 등 쓰기 UI가 숨겨집니다(읽기 전용)\n\n> 팁: 이 GUIDE 프로젝트를 공개하면 제품 소개 페이지로 그대로 활용할 수 있습니다.",
    tags: ["공개", "공유", "온보딩"], estimatePoints: 3 },
  { type: "improvement", priority: "low", status: "backlog",
    title: "테마와 아이콘 팩으로 꾸미기 (플러그인)",
    description: "프로필 > 설정 > 테마에서 화면 외관을 바꿀 수 있습니다.\n\n- **테마**: 색/여백/타이포 토큰을 통째로 교체\n- **라이트 / 다크 모드**\n- **아이콘 팩**: 아이콘 세트 교체\n\n선택은 계정에 저장되어 어느 기기에서 로그인해도 유지됩니다.",
    tags: ["테마", "온보딩"], estimatePoints: 2 },
  { type: "improvement", priority: "medium", status: "backlog",
    title: "API 토큰과 MCP 연동",
    description: "프로필에서 개인 API 토큰(`itk_...`)을 발급하면 외부 도구나 AI 클라이언트가 트래커를 제어할 수 있습니다.\n\n**토큰**\n- 원문은 **발급 직후 한 번만** 보입니다 — 그때 복사해 두세요\n- 만료는 30일·90일·1년·무기한 중에 고릅니다\n- 토큰마다 권한(스코프)을 제한할 수 있습니다 — 예: 읽기만, 댓글만\n- 사용법: `Authorization: Bearer itk_...` (+ 대상 조직을 지정하는 `X-Org-Id` 헤더)\n\n**MCP HTTP 연동으로 가능한 작업**\n- 이슈 조회·검색·생성·수정\n- 댓글 작성\n- 파일 첨부\n- 문서 조회·생성·수정, 문서 댓글\n\n**봇 계정**도 따로 만들 수 있어서, 자동화가 남긴 변경은 활동 로그에서 사람과 구분됩니다.\nREST API 전체 명세는 `/api/docs`(Swagger UI) 에서 확인하세요.",
    tags: ["api", "mcp", "온보딩"], estimatePoints: 5, releaseIdx: 1 },
  { type: "feature", priority: "high", status: "backlog",
    title: "AI 에이전트에게 묻고 맡기기 (승인 우선)",
    description: "트래커 안에서 자연어로 물어볼 수 있습니다. 화면 오른쪽 아래 **에이전트 버튼**, 이슈 화면, 또는 빠른 검색에 `?` 를 붙여(`? 이번 주 마감 이슈 정리해줘`) 여세요.\n\n### 물어볼 수 있는 것\n- 이슈·프로젝트·조직 현황 요약, 주간 보고\n- 의미로 찾기 — 비슷한 이슈·관련 이슈\n- 위험·블로커 점검, 트리아지 도와주기\n- 이슈 쪼개기 제안, 이슈 생성·필드 변경 제안\n\n### 안전 경계 — 승인 전에는 아무것도 바뀌지 않습니다\n1. 에이전트는 **활성 조직 안에서, 내가 볼 수 있는 범위만** 봅니다\n2. 일반 질문은 **읽기 전용**입니다. 화면·필터 이동을 제안할 수는 있지만 실제 이동은 사람이 수락해야 합니다\n3. 변경 요청은 실행되지 않고 **미리보기와 함께 제안으로 저장**됩니다\n4. 사람이 **승인**해야 반영되고, 활동 로그의 행위자는 승인한 사람으로 남습니다. 되돌리기도 먼저 미리보기합니다\n\n실행 이력(run)에는 계획·사용한 도구·결과가 남아 나중에 되짚어볼 수 있습니다.\n\n> 서버에 AI 모델이 설정돼 있지 않으면 이 진입점은 아예 보이지 않습니다.\n> 로컬 체크아웃에서 코딩 에이전트를 돌리는 **데스크톱 앱**은 선택 사항이며, 조직 owner 가 조직 관리에서 다운로드 링크를 등록한 경우에만 내려받을 수 있습니다.",
    tags: ["ai", "에이전트", "온보딩"], estimatePoints: 5, releaseIdx: 1 },
  { type: "task", priority: "medium", status: "done",
    title: "로그인 방법과 비밀번호 재설정",
    description: "**로그인 방법**\n- 이메일 + 비밀번호\n- **Google 로그인** (설치 시 Google 클라이언트를 설정한 경우)\n- **Slack 로그인** (설치 시 Slack 앱을 설정한 경우 — Slack DM 알림도 함께 연결됩니다)\n\n설정하지 않은 제공자의 버튼은 로그인 화면에 아예 나타나지 않습니다.\n\n**비밀번호 재설정**\n- 사용자: 로그인 화면의 '비밀번호 찾기' → 이메일로 재설정 링크 (비밀번호로 가입한 계정만)\n- 관리자: 사용자 관리에서 비밀번호 초기화\n\n**세션 관리**\n- 프로필에서 **모든 기기에서 로그아웃**할 수 있습니다\n- 비밀번호를 바꾸거나 재설정하면 기존에 발급된 토큰이 한꺼번에 무효화됩니다\n\n**개인 설정**\n- 프로필에서 이름·이메일·전화·언어(한국어/English)·시간대·프로필 사진을 바꿉니다\n- 화면과 알림 문구의 언어는 개인 설정이 조직 설정보다 우선합니다",
    tags: ["계정", "온보딩"], estimatePoints: 1 },
  { type: "task", priority: "low", status: "done",
    title: "설치와 시스템 구조",
    description: "직접 설치해 운영하는 방법과 전체 시스템 구조입니다.\n\n## 설치 방법\n\n### 도커로 한 번에 (권장)\n- 저장소 루트에서 `cp .env.example .env` 후 `docker compose up --build`\n- web·api·데이터베이스·스토리지·메일까지 전체 스택이 함께 뜹니다\n- `init` 컨테이너가 필요한 테이블·버킷을 자동 생성합니다\n- 기본 데이터베이스는 **DynamoDB Local** 입니다\n- 접속 주소: 웹 `http://localhost:5173` · API `http://localhost:4000/api` · API 문서 `/api/docs` · 파일 저장소 콘솔 `:9001` · 메일 확인(Mailpit) `:8025`\n- **최초 가입자가 자동으로 설치 관리자**가 되고, 이후 가입은 승인이 필요합니다\n\n### PostgreSQL 로 운영\n- `DB_BACKEND=postgres docker compose --profile postgres up --build`\n- 부팅 시 스키마가 자동 마이그레이션됩니다\n\n### 도커 없이\n- **api**: `npm install && npm run dev` (기본 :4000). DB·스토리지는 `api/.env` 엔드포인트로 연결\n- **web**: `yarn build` 산출물(`dist/`)을 정적 호스팅하고 `VITE_API_URL` 로 api 주소 지정\n\n### (옵션) AWS 배포\n- 루트 `deploy.sh` 로 Lambda·API Gateway·CloudFront·S3·DynamoDB 구성. 셀프호스팅에는 불필요\n\n## 시스템 구조\n\n**모노레포** — 프론트(`web`) + 백엔드(`api`)\n\n| 구성요소 | 역할 | 기술 |\n|---|---|---|\n| web | 사용자 UI | Vue 3 · Vite · TypeScript · Pinia |\n| api | REST API·인증·로직 | Node.js · Express |\n| 데이터베이스 | 이슈·조직·사용자 저장 | DynamoDB(기본) 또는 PostgreSQL |\n| 스토리지 | 첨부파일 | S3 호환(로컬은 Silo) |\n| 메일 | 초대·비밀번호 재설정 | SMTP(로컬은 Mailpit) |\n\n- **DB 추상화**: 리포지토리 계층으로 `DB_BACKEND` 하나만 바꿔 DynamoDB↔PostgreSQL 전환\n- **인증**: JWT + 개인 API 토큰(`itk_...`)\n- **멀티테넌시**: 조직(Org) 단위로 팀·프로젝트·설정·알림이 격리\n- **API 문서**: `/api/docs` (OpenAPI)",
    tags: ["설치", "구조", "온보딩"], estimatePoints: 3 },
  { type: "task", priority: "medium", status: "backlog",
    title: "자주 묻는 질문과 다음 단계",
    description: "**이 가이드를 다 봤다면?**\n- GUIDE 프로젝트는 언제든 통째로 삭제해도 됩니다\n\n**이제 해볼 것**:\n- 우리 팀의 **새 프로젝트** 만들기\n- **팀원 초대**하기\n- 자주 쓰는 흐름을 **트리거**로 자동화\n- **AI 에이전트**에게 현황 요약 시켜보기 (빠른 검색에서 `? 이번 주 현황 알려줘`)\n- 필요하면 프로젝트를 **공개**로 공유\n- 팀 전용 요청 화면이 필요하면 **확장기능**으로 설치 (조직 관리 > 확장기능)\n- **API 문서**(`/api/docs`)로 외부 연동\n\n막히는 부분이 있으면 이 이슈에 댓글로 남겨 팀과 공유하세요.",
    tags: ["faq", "온보딩"], estimatePoints: 1 },
];

// English text of ISSUES, index for index. Feature names follow the en screen labels
// (web/src/i18n/locales/en.json): Issues, Timeline, Releases, Team workload, Documents,
// Quick search, Triggers, Extensions.
const ISSUES_EN = [
  { title: "👋 Welcome to the issue tracker",
    description: "This project (GUIDE) is a **product tour and user guide in one**. Open the issues from top to bottom and you will have seen every feature of the tracker.\n\n> A fuller manual is in this project's documents (left menu > **Documents** > Getting started), as the `User manual`.\n\n### What is this\nA **self-hosted issue tracker** that keeps a team's issues, work and releases in one place. You install and run it yourself, with no account lock-in.\n\n### Why use it\n- **One place from start to finish** — file an issue → assignee and dates → release → status on the dashboard and timeline\n- **Automation** — triggers change statuses and send notifications (Google Chat/Slack)\n- **Integration** — external tools and AI clients drive the tracker through the REST API and MCP\n- **AI agent** — ask and delegate in plain language; changes apply **only after a person approves**\n- **Public sharing** — open a project to the outside as read-only, no sign-in needed\n- **Multi-tenant** — teams, projects, settings and notifications are isolated per organization\n\n### Next\n- Start with the **`Get started in 3 minutes`** issue below\n- Once you know your way around, you can delete this whole GUIDE project",
    tags: ["onboarding"] },
  { title: "Get started in 3 minutes",
    description: "Try the core flow quickly.\n\n1. **Create a project** — Settings > Project settings: set a name and prefix (e.g. `APP`)\n2. **File an issue** — 'New issue' at the top right\n3. **Classify** — set assignee, priority, type and tags\n4. **Move the status** — in the list, to **In progress** → **Done**\n5. **Check status** — at a glance on the dashboard and timeline\n\nThe issues that follow explain each step in detail.",
    tags: ["onboarding", "quickstart"] },
  { title: "Creating issues and issue codes",
    description: "Create an issue with 'New issue' at the top right.\n\n- The code is assigned automatically as project prefix + number (e.g. `GUIDE-1`)\n- A sub-issue gets 'parent code-number'\n- Gaps in numbering after deletes are normal\n\nWrite the body freely in **Markdown** (the editor has Rich/MD/HTML modes); writing `[[GUIDE-1]]` makes a link straight to another issue.",
    tags: ["issues", "onboarding"] },
  { title: "Status and workflow",
    description: "Issues follow this workflow:\n\n**Triage** (`triage`) → **Backlog** (`backlog`) → **Planned** (`planned`) → **In progress** (`in_progress`) → **In review** (`review`) → **Done** (`done`)\n\n- When an outside dependency holds it up, set it to **Blocked** (`blocked`)\n- Change the status in the list or board to track progress\n- Status options can be changed in Settings to fit your organization",
    tags: ["workflow", "onboarding"] },
  { title: "Classify with assignee, priority, type and tags",
    description: "How to classify an issue:\n\n- **Assignee**: more than one is allowed\n- **Priority**: Urgent · Critical · High · Medium · Low\n- **Type**: Bug · Feature · Task · Improvement · Research · Subtask · Question\n- **Tags**: free-form labels\n\nThese values feed filters, search and the dashboard counts as they are.",
    tags: ["classification", "onboarding"] },
  { title: "Collaborate with comments and mentions",
    description: "Discuss with teammates on the issue detail screen.\n\n- **Comments**: kept as a thread per issue (one level of replies)\n- **Mentions**: write another issue's code (`[[GUIDE-1]]`) and the two are linked and tracked both ways\n- **Attachments**: drag and drop files onto comments too\n\nChanges are recorded automatically in the activity log.",
    tags: ["collaboration", "onboarding"] },
  { title: "Activity log and audit records",
    description: "What changed, when and by whom is recorded automatically.\n\n- **Issue activity log** — status, assignee and field changes, comments, links and attachments pile up in time order on the issue and project timeline\n- **Audit log** — administrative events such as sign-ins and changes to users, organizations, projects, teams and settings, recorded with the actor, IP and browser\n- The audit log is **isolated per organization**; other organizations' events are not visible\n- It can be **exported as CSV** when needed (up to 1,000 rows at a time)\n\nNothing needs to be logged by hand, so the issue body only has to say 'what and why'.",
    tags: ["activity-log", "audit", "onboarding"] },
  { title: "Issue links and relations",
    description: "Issues can be connected to each other by a relation.\n\n**Link types**:\n- `blocks` — this issue blocks another\n- `duplicates` — a duplicate issue\n- `relates` — a related issue\n\nBlocked relations show on the dashboard, so you can see at once what is holding things up.",
    tags: ["links", "onboarding"] },
  { title: "Uploading attachments",
    description: "Files can be attached to issues and comments.\n\n**On the web**:\n- Upload by drag and drop\n\n**Through the API**:\n- Two steps with a presigned URL\n- Direct multipart (form-data) upload",
    tags: ["attachments", "onboarding"] },
  { title: "Features that keep issues moving",
    description: "Once you have the basics, these make the work much easier.\n\n- **Sub-issues** — split a big piece of work. They can be moved under a parent or detached, and the list's 'Sub-issues' option shows them together\n- **Watchers** — subscribe to change notifications without being an assignee\n- **Defer (snooze)** — put away an issue you don't need to see now and bring it back at a set time\n- **Triage inbox** — collects only unclassified (`triage`) issues so you can sort them in one go\n- **Suggestions** — instead of editing directly, leave a 'change it like this' suggestion that applies only once approved (an AI agent's changes come in only this way)\n- **Move to another project** — sub-issues move along and codes are reassigned with the target project's prefix\n- **Custom fields** — add fields only your team needs to issues\n\nWhen writing, **pasting Markdown as it is** into the rich editor converts it to headings, lists, tables, links and code blocks.",
    tags: ["issues", "onboarding"] },
  { title: "Group issues into a release",
    description: "Connect issues to a release to manage them as a deployment unit.\n\n- The Releases screen shows progress\n- Remaining work (burndown) is visible at a glance\n- Turn on **read-only public access** per release to share release notes outside\n- This issue is connected to the example release `v1.0`",
    tags: ["releases", "onboarding"] },
  { title: "See status on the dashboard and timeline",
    description: "The issues you file are aggregated into several screens automatically.\n\n- **Dashboard**: counts by priority, status and assignee, issues due soon or overdue, recent activity\n- **Timeline**: issues with a start and end date shown as bars over time\n- **Team workload**: what each member is working on\n- **Calendar**: laid out by month on the due date\n- **My profile**: issues I am assigned to, reported or took part in, and documents I wrote\n\nFill in start and end dates and assignees on issues and these screens fill up.",
    tags: ["dashboard", "timeline", "onboarding"] },
  { title: "Find things fast with search",
    description: "The search box and filters find the issue you want quickly.\n\n- Combine a keyword with **assignee / status / priority / type / tag / release** filters\n- Search across all projects\n- Sorting (created date, due date and so on) and pagination\n\n> Press **`Cmd/Ctrl + K`** anywhere to open quick search — see the next issue.",
    tags: ["search", "onboarding"] },
  { title: "Go anywhere in 3 seconds with quick search (Cmd+K)",
    description: "Press **`Cmd + K`** (`Ctrl + K` on Windows and Linux) anywhere to open **Quick search**. The **Quick search** button at the top of the sidebar opens the same window.\n\n### Everything in one search\nIssues · documents · projects · releases · members · menus · commands are all searched from one input.\n\n### What to type\n| Input | Result |\n|---|---|\n| `login` | Issues and documents with 'login' in the title, together |\n| `GUIDE-3` | Straight to that issue (no network wait) |\n| `12` | **Digits alone** put issues whose code number matches at the top |\n| `> ` | Command mode — new issue, my assigned issues, dark mode, switch organization |\n| `d release` | Search documents only |\n| `status:in_progress assignee:me` | Open the Issues screen with these conditions |\n| `? sort out the issues due this week` | Ask the AI agent (natural language of two or more words goes to the agent even without `?`) |\n\n### Keys\n- `↑` `↓` move · `Enter` open · `Esc` close\n- Recently opened items stay at the top the next time you open it (this browser only, up to 8)\n\n> The full search syntax is in the **'Quick search (Cmd+K)'** document under Documents.",
    tags: ["search", "onboarding"] },
  { title: "Automate with triggers and get notified",
    description: "Triggers automate repeated work.\n\n- When an **event** (issue created, status changed and so on) matches a **condition**, an **action** runs\n- **Delivery**: a webhook (Google Chat · Slack · Discord · your own webhook) or email (set recipients, cc, sender address, subject and body)\n- Can target one project or all projects\n- Requests are signed and a **delivery history** is kept, so you can trace 'why didn't it arrive'\n- Before saving, check that it really arrives with **Test fire**\n\nExample: 'notify the team channel when an `urgent` issue is created'.\n\nNotifications to individuals are separate — the in-app inbox, email and personal channels (Google Chat/Slack DM) are switched on and off per item in your profile.",
    tags: ["automation", "notifications", "onboarding"] },
  { title: "Inviting teammates and how permissions work",
    description: "Invite and approve teammates in User management.\n\n**Ways to invite**\n- Send an email invitation\n- Share the organization sign-up link (`/<org>/signup`) — an admin approves after sign-up\n- Add a user who is already in another organization as a member (organization owner)\n\n**Permission structure**\n- **Organization grade**: `master` (runs everything) · `leader` (own team and projects) · `user` (assigned projects)\n- **Organization role**: `owner` (organization info, address, member roles) · `member`\n- **Platform role**: `platform_admin` — the whole installation, creating and managing organizations\n\nGrades are given **per organization**. A master in organization A can be an ordinary member in B.\nThe projects you can see are **the projects your team has + the ones assigned to you individually**.\n\nThe first person to sign up (you) holds all of them:\n- `master` · `owner` — run this organization\n- `platform_admin` — create and manage organizations\n\n> 'Deleting' a member does not erase the issues, comments and records they left — see the **'Organizations, teams and permissions'** document under Documents for details.",
    tags: ["permissions", "onboarding"] },
  { title: "Open a project to the outside (read-only)",
    description: "A project itself can serve as a public page, with no separate website.\n\n- Turn on **'Public access'** in Settings > Project settings and\n- this project's **issues, comments, activity and attachments** are open to anyone **without sign-in**\n- The share address is the short form `/<org>/<PREFIX>`, which you can copy on the edit screen\n- Visitors who are not signed in do not see the write UI — create, edit, delete, status change (read-only)\n\n> Tip: make this GUIDE project public and it works as a product introduction page as it is.",
    tags: ["public", "sharing", "onboarding"] },
  { title: "Dress it up with themes and icon packs (plugins)",
    description: "Change how the screen looks in Profile > Settings > Theme.\n\n- **Theme**: swaps the color, spacing and typography tokens as a set\n- **Light / dark mode**\n- **Icon pack**: swaps the icon set\n\nThe choice is saved to your account and stays on any device you sign in from.",
    tags: ["theme", "onboarding"] },
  { title: "API tokens and MCP integration",
    description: "Issue a personal API token (`itk_...`) in your profile and external tools or AI clients can drive the tracker.\n\n**Tokens**\n- The raw token is shown **only once, right after it is issued** — copy it then\n- Expiry is 30 days, 90 days, 1 year or never\n- Each token's permissions (scopes) can be limited — e.g. read only, comments only\n- Usage: `Authorization: Bearer itk_...` (+ the `X-Org-Id` header to name the target organization)\n\n**What the MCP HTTP integration can do**\n- Read, search, create and update issues\n- Write comments\n- Attach files\n- Read, create and update documents, and comment on them\n\n**Bot accounts** can be created separately, so changes made by automation are told apart from people's in the activity log.\nThe full REST API reference is at `/api/docs` (Swagger UI).",
    tags: ["api", "mcp", "onboarding"] },
  { title: "Ask and delegate to the AI agent (approval first)",
    description: "You can ask in plain language inside the tracker. Open it from the **agent button** at the bottom right, from an issue screen, or by prefixing `?` in quick search (`? sort out the issues due this week`).\n\n### What you can ask\n- Summaries of issues, projects and the organization, weekly reports\n- Search by meaning — similar and related issues\n- Risk and blocker checks, help with triage\n- Suggestions to split an issue, create issues or change fields\n\n### Safety boundary — nothing changes before approval\n1. The agent sees **only what I can see, inside the active organization**\n2. Ordinary questions are **read-only**. It may suggest moving to a screen or filter, but a person has to accept the move\n3. A change request is not executed; it is **saved as a suggestion with a preview**\n4. It applies only when a person **approves**, and the activity log records the approver as the actor. Undo is previewed first too\n\nThe run history keeps the plan, tools used and results, so you can retrace it later.\n\n> If no AI model is configured on the server, these entry points do not appear at all.\n> The **desktop app**, which runs coding agents in a local checkout, is optional and can be downloaded only if the organization owner registered a download link in Organization.",
    tags: ["ai", "agent", "onboarding"] },
  { title: "Sign-in methods and password reset",
    description: "**Sign-in methods**\n- Email + password\n- **Google sign-in** (if a Google client was configured at install)\n- **Slack sign-in** (if a Slack app was configured at install — Slack DM notifications are connected too)\n\nButtons for providers that are not configured do not appear on the sign-in screen at all.\n\n**Password reset**\n- Users: 'Forgot password' on the sign-in screen → a reset link by email (accounts that signed up with a password only)\n- Admins: reset a password in User management\n\n**Sessions**\n- You can **sign out of all devices** from your profile\n- Changing or resetting the password invalidates all previously issued tokens at once\n\n**Personal settings**\n- Change name, email, phone, language (Korean/English), time zone and profile photo in your profile\n- For the language of screens and notifications, the personal setting takes priority over the organization setting",
    tags: ["account", "onboarding"] },
  { title: "Installation and system architecture",
    description: "How to install and run it yourself, and the overall system architecture.\n\n## Installation\n\n### All at once with Docker (recommended)\n- At the repository root: `cp .env.example .env`, then `docker compose up --build`\n- The whole stack comes up together: web, api, database, storage and mail\n- The `init` container creates the tables and buckets it needs\n- The default database is **DynamoDB Local**\n- Addresses: web `http://localhost:5173` · API `http://localhost:4000/api` · API docs `/api/docs` · file storage console `:9001` · mail viewer (Mailpit) `:8025`\n- **The first person to sign up becomes the installation admin**; later sign-ups need approval\n\n### Running on PostgreSQL\n- `DB_BACKEND=postgres docker compose --profile postgres up --build`\n- The schema is migrated automatically at boot\n\n### Without Docker\n- **api**: `npm install && npm run dev` (default :4000). The database and storage are reached through the endpoints in `api/.env`\n- **web**: host the `yarn build` output (`dist/`) statically and point `VITE_API_URL` at the api\n\n### (Optional) AWS deployment\n- The root `deploy.sh` sets up Lambda, API Gateway, CloudFront, S3 and DynamoDB. Not needed for self-hosting\n\n## System architecture\n\n**Monorepo** — frontend (`web`) + backend (`api`)\n\n| Component | Role | Technology |\n|---|---|---|\n| web | User interface | Vue 3 · Vite · TypeScript · Pinia |\n| api | REST API, auth, logic | Node.js · Express |\n| Database | Issues, organizations, users | DynamoDB (default) or PostgreSQL |\n| Storage | Attachments | S3-compatible (Silo locally) |\n| Mail | Invitations, password reset | SMTP (Mailpit locally) |\n\n- **DB abstraction**: a repository layer switches DynamoDB↔PostgreSQL by changing `DB_BACKEND` alone\n- **Auth**: JWT + personal API tokens (`itk_...`)\n- **Multi-tenancy**: teams, projects, settings and notifications are isolated per organization (Org)\n- **API docs**: `/api/docs` (OpenAPI)",
    tags: ["install", "architecture", "onboarding"] },
  { title: "FAQ and next steps",
    description: "**Finished this guide?**\n- You can delete the GUIDE project whenever you like\n\n**Things to try now**:\n- Create a **new project** for your team\n- **Invite teammates**\n- Automate a flow you repeat with a **trigger**\n- Have the **AI agent** summarize status (in quick search, `? how are things this week`)\n- Share a project as **public** if needed\n- Install an **extension** if you need a request screen just for your team (Organization > Extensions)\n- Integrate through the **API docs** (`/api/docs`)\n\nIf you get stuck, leave a comment on this issue to share it with the team.",
    tags: ["faq", "onboarding"] },
];

// orgName → slug candidate matching orgService.validateSlug (lowercase
// alphanumeric + hyphen, 1~30 chars, ends alphanumeric). Returns "" if nothing
// usable survives (e.g. a Korean-only name) so the caller can fall back.
function slugify(s) {
  const base = String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(base) ? base : "";
}

function isoOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// Creates the "getting started" sample project plus a release and the guide issues. With an orgId
// the project belongs to that org (orgIds=[orgId]); without one it is created as a global (legacy)
// project. Reused both by the org-creation option and by the first-install flow.
//
// The text is stored, so it is written in the org language: lang ("ko" | "en") when the caller
// knows it (an org being created), otherwise the org's emailLang as it is now — read from the org,
// not from the cached value, so a language changed a moment ago counts. The guide docs follow it too.
async function seedSampleProject({ orgId, userId, displayName, lang }) {
  const actor = { userId, type: "human" };
  const who = displayName || userId;
  const locale = UI_LANGS.includes(lang) ? contentLang(lang) : await issueSvc.resolveOrgLang(orgId, { fresh: true });

  let project;
  try {
    project = await issueSvc.createProject({
      name: SAMPLE_PROJECT_NAMES[locale],
      prefix: SAMPLE_PROJECT.prefix,
      color: SAMPLE_PROJECT.color,
      teamId: "",
      webhookUrl: "",
      orgId: orgId || undefined,
    });
  } catch (err) {
    console.warn("[seedSample] createProject failed:", err?.message || err);
    return null;
  }

  const releases = [];
  for (const r of RELEASES) {
    try {
      const created = await issueSvc.createRelease(
        project.id,
        { code: r.code, title: r.title[locale], scheduledDate: isoOffset(r.offsetDays) },
        actor,
      );
      releases.push(created);
    } catch (err) {
      console.warn(`[seedSample] createRelease ${r.code} failed:`, err?.message || err);
    }
  }

  // Guide issues filed as done need a resolution: createIssue rejects a blank one whenever the org
  // has resolution options. Prefer the default "done" key; an org with custom options gets its first.
  let doneResolution;
  try {
    const opts = (await issueSvc.getResolutionOptions(orgId)) || [];
    doneResolution = (opts.find((r) => r && r.key === "done") || opts[0] || {}).key;
  } catch { /* no options: createIssue does not require one */ }

  for (let i = 0; i < ISSUES.length; i++) {
    const data = ISSUES[i];
    const text = locale === "en" ? ISSUES_EN[i] : data;
    const releaseId = (data.releaseIdx != null && releases[data.releaseIdx])
      ? releases[data.releaseIdx].id
      : undefined;
    const payload = {
      code: `${SAMPLE_PROJECT.prefix}-${i + 1}`,
      title: text.title,
      description: text.description,
      type: data.type,
      status: data.status,
      resolution: data.status === "done" ? doneResolution : undefined,
      priority: data.priority,
      assigneeId: userId,
      assigneeIds: [userId],
      releaseId,
      tags: text.tags,
      estimatePoints: data.estimatePoints,
    };
    try {
      await issueSvc.createIssue(project.id, payload, who, actor);
    } catch (err) {
      console.warn(`[seedSample] createIssue #${i + 1} failed:`, err?.message || err);
    }
  }

  // Reference manual in the project's doc space, alongside the guided-tour issues.
  let docs = 0;
  try {
    docs = await require("./seedGuideDocs").seedGuideDocs({ orgId, project, userId, displayName, lang: locale });
  } catch (err) {
    console.warn("[seedSample] seedGuideDocs failed:", err?.message || err);
  }

  console.log(`[seedSample] project=${SAMPLE_PROJECT.prefix} org=${orgId || "(legacy)"} lang=${locale} releases=${releases.length} issues=${ISSUES.length} docs=${docs}`);
  return project;
}

// skipGuide: leave GUIDE out of the system org, for a caller that seeds it into the user's own
// org instead (Standalone's first start, seedStarterProjects).
async function seedFirstUserWorkspace({ userId, name, orgName, orgSlug, skipGuide = false }) {
  const displayName = name || userId;

  // V2 Org from the installation admin's input. Failure here is non-fatal —
  // proceed to the sample project seed so the dashboard still has content.
  const finalOrgName = (orgName && orgName.trim()) || `${displayName}의 조직`;
  let finalSlug = (orgSlug && orgSlug.trim()) ? slugify(orgSlug) : slugify(finalOrgName);
  if (!finalSlug) finalSlug = "workspace";
  let org = null;
  try {
    org = await orgService.createOrg({ slug: finalSlug, name: finalOrgName, ownerUserId: userId });
  } catch (err) {
    console.warn("[seedFirstUser] createOrg skipped:", err?.message || err);
  }

  // The user's own org stays empty; the guide and policy content live in the system org.
  try {
    await require("./systemOrgService").ensureSystemOrg({ actorUserId: userId, skipGuide });
  } catch (err) {
    console.warn("[seedFirstUser] system org seed failed:", err?.message || err);
  }
  console.log(`[seedFirstUser] seeded org=${org ? finalSlug : "(none)"}`);
}

// The empty project a Standalone install starts with, holding one sample issue that shows how an
// issue looks and says what to do next. Text follows the org language (STANDALONE_ORG_LANG).
const STARTER_PROJECT = {
  ko: {
    name: "내 프로젝트",
    issue: {
      title: "첫 이슈를 열어 보세요",
      description: "이 프로젝트는 처음 설치할 때 함께 만들어진 **빈 프로젝트**입니다. 바로 여기에 내 일을 적어 나가면 됩니다.\n\n### 해 볼 것\n- 이 이슈의 **상태**를 `진행 중` → `완료`로 바꿔 보세요\n- 우측 상단 **새 이슈**로 내 첫 이슈를 등록해 보세요\n- 프로젝트 이름과 코드(`MY`)는 설정 > 프로젝트 설정에서 바꿀 수 있습니다\n\n기능을 하나씩 알아보려면 **시작하기** 프로젝트의 이슈를 위에서부터 열어 보세요. 다 봤다면 이 이슈는 지워도 됩니다.",
      tags: ["샘플"],
    },
  },
  en: {
    name: "My Project",
    issue: {
      title: "Open your first issue",
      description: "This is the **empty project** created when you installed. Start writing down your own work right here.\n\n### Things to try\n- Change this issue's **status** to `In progress`, then `Done`\n- Add your first issue with **New issue** at the top right\n- Rename the project or change its code (`MY`) in Settings > Project settings\n\nTo learn the features one by one, open the issues in the **시작하기** (Getting started) project from the top. Delete this issue once you are done with it.",
      tags: ["sample"],
    },
  },
  prefix: "MY",
  color: "#12b886",
};

// Standalone's first start: the guide project (GUIDE, as seedSampleProject makes it) and an empty
// project with one sample issue, in the user's own org. Idempotent — creates only what is missing,
// so a start interrupted halfway can run it again. Projects are matched by prefix among all the
// org's projects, archived ones included. Deciding whether to run at all (once per install, never
// again after the user deletes them) is the caller's job: server/start.js keeps that in server.json.
// Returns the prefixes it created; throws only when a project could not be created.
async function seedStarterProjects({ orgId, userId, displayName, lang }) {
  if (!orgId) throw new Error("seedStarterProjects: orgId is required");
  const { getRepos } = require("../repositories");
  const locale = contentLang(lang);
  const text = STARTER_PROJECT[locale];
  const created = [];
  const existing = await getRepos().orgRepo.getProjectsByOrgId(orgId);
  const byPrefix = (prefix) => existing.find((p) => String(p.prefix || "").toUpperCase() === prefix);

  if (!byPrefix(SAMPLE_PROJECT.prefix)) {
    const guide = await seedSampleProject({ orgId, userId, displayName, lang: locale });
    if (!guide) throw new Error("seedStarterProjects: the guide project was not created");
    created.push(SAMPLE_PROJECT.prefix);
  }

  let project = byPrefix(STARTER_PROJECT.prefix);
  if (!project) {
    project = await issueSvc.createProject({
      name: text.name,
      prefix: STARTER_PROJECT.prefix,
      color: STARTER_PROJECT.color,
      teamId: "",
      webhookUrl: "",
      orgId,
      createdBy: userId,
      createdByName: displayName || userId,
    });
    created.push(STARTER_PROJECT.prefix);
  }
  // A project left without its issue by an interrupted run gets it now.
  const issues = await issueSvc.getIssuesByProject(project.id, { slim: true });
  if (!issues.length) {
    await issueSvc.createIssue(project.id, {
      code: `${STARTER_PROJECT.prefix}-1`,
      title: text.issue.title,
      description: text.issue.description,
      type: "task",
      status: "backlog",
      priority: "medium",
      assigneeId: userId,
      assigneeIds: [userId],
      tags: text.issue.tags,
      estimatePoints: 1,
    }, displayName || userId, { userId, type: "human" });
  }
  console.log(`[seedStarter] org=${orgId} created=${created.join(",") || "-"}`);
  return { created };
}

// A source install (the app's 소스 설치, STANDALONE_SOURCE_RUN=1) gets one more project: the
// product's own (IST), where the user writes down what they want changed and a personal trigger
// hands it to an agent working in the source folder. Its workflow needs statuses the defaults lack;
// statuses are org-wide, so they are added to the org, and only when the key is not there yet.
const SOURCE_PROJECT = {
  prefix: "IST",
  color: "#7048e8",
  name: { ko: "이슈트래커", en: "Issue Tracker" },
  // planned (할 일) → agent_work → review (검토) → share_wait → shared → applied
  statuses: [
    { key: "agent_work", label: { ko: "에이전트 작업", en: "Agent working" }, color: "#8e44ad", category: "doing" },
    { key: "share_wait", label: { ko: "공유 대기", en: "Ready to share" }, color: "#0ca678", category: "doing" },
    { key: "shared", label: { ko: "공유됨", en: "Shared" }, color: "#15aabf", category: "doing" },
    { key: "applied", label: { ko: "반영됨", en: "Applied" }, color: "#2b8a3e", category: "done" },
  ],
  issue: {
    ko: {
      title: "바꾸고 싶은 기능을 이슈로 적어 보세요",
      description: "이 프로젝트(IST)는 **이 앱 자체의 소스**를 고치는 곳입니다. 소스 설치로 실행 중이라, 여기 적은 이슈를 에이전트가 이 컴퓨터의 소스 폴더에서 직접 고칩니다.\n\n### 이렇게 씁니다\n1. 바꾸고 싶은 점을 **새 이슈**로 적습니다 (무엇을, 왜). 담당자는 나로 둡니다\n2. 상태를 **에이전트 작업**으로 옮기면 에이전트가 작업을 시작합니다\n3. 에이전트가 커밋하고 **리뷰 중**으로 옮기면, 바뀐 화면을 확인합니다\n4. 다른 사람과 나누고 싶으면 **공유 대기** → **공유됨**, 공식 저장소에 들어가면 **반영됨**\n\n### 알아 둘 것\n- 작업은 소스 폴더의 작업 브랜치에 커밋으로 남고, 어디에도 올리지(push) 않습니다\n- 에이전트가 일하기 전마다 데이터를 백업합니다. 단독버전 화면의 소스 실행 카드에서 되돌릴 수 있습니다\n- 공식 저장소의 새 내용은 같은 카드의 **소스 업데이트**로 받습니다",
      tags: ["소스 설치"],
    },
    en: {
      title: "Write down a feature you want changed",
      description: "This project (IST) is where **this app's own source** gets changed. You are running from a source install, so an agent fixes the issues written here in the source folder on this computer.\n\n### How to use it\n1. Write what you want changed as a **new issue** (what, and why). Keep yourself as the assignee\n2. Move it to **Agent working** and an agent starts on it\n3. When the agent has committed and moved it to **Review**, check the changed screens\n4. To share it with others, **Ready to share** → **Shared**; once it is in the official repository, **Applied**\n\n### Good to know\n- The work stays as commits on the source folder's work branch and is never pushed anywhere\n- The data is backed up before every agent job; the source run card on the Standalone page can put it back\n- New work from the official repository comes in with **Update source** on the same card",
      tags: ["source install"],
    },
  },
};

// Idempotent: adds the statuses that are missing, finds IST among the org's projects (archived
// included) or makes it, and gives a project with no issues its guide issue, assigned to the user
// (personal triggers fire only on issues assigned to their owner). Whether to run at all — once per
// data folder, never again after the user deletes the project — is server/start.js's decision.
async function seedSourceProject({ orgId, userId, displayName, lang }) {
  if (!orgId) throw new Error("seedSourceProject: orgId is required");
  const { getRepos } = require("../repositories");
  const configSvc = require("./configService");
  const locale = contentLang(lang);
  const created = [];
  const statusesAdded = [];

  const statuses = await configSvc.getStatuses(orgId);
  let order = statuses.reduce((max, s) => Math.max(max, Number(s.order) || 0), 0);
  for (const st of SOURCE_PROJECT.statuses) {
    if (statuses.some((s) => s.key === st.key)) continue;
    order += 1;
    await configSvc.putStatus(orgId, { key: st.key, label: st.label[locale], color: st.color, order, category: st.category });
    statusesAdded.push(st.key);
  }

  const existing = await getRepos().orgRepo.getProjectsByOrgId(orgId);
  let project = existing.find((p) => String(p.prefix || "").toUpperCase() === SOURCE_PROJECT.prefix);
  if (!project) {
    project = await issueSvc.createProject({
      name: SOURCE_PROJECT.name[locale],
      prefix: SOURCE_PROJECT.prefix,
      color: SOURCE_PROJECT.color,
      teamId: "",
      webhookUrl: "",
      orgId,
      createdBy: userId,
      createdByName: displayName || userId,
    });
    created.push(SOURCE_PROJECT.prefix);
  }
  const issues = await issueSvc.getIssuesByProject(project.id, { slim: true });
  if (!issues.length) {
    const text = SOURCE_PROJECT.issue[locale];
    await issueSvc.createIssue(project.id, {
      code: `${SOURCE_PROJECT.prefix}-1`,
      title: text.title,
      description: text.description,
      type: "task",
      status: "planned",
      priority: "medium",
      assigneeId: userId,
      assigneeIds: [userId],
      tags: text.tags,
      estimatePoints: 1,
    }, displayName || userId, { userId, type: "human" });
  }
  console.log(`[seedSource] org=${orgId} created=${created.join(",") || "-"} statuses=${statusesAdded.join(",") || "-"}`);
  return { created, statusesAdded, projectId: project.id };
}

module.exports = {
  seedFirstUserWorkspace,
  seedSampleProject,
  seedStarterProjects,
  seedSourceProject,
  SOURCE_PROJECT,
  isSampleProject,
  SAMPLE_PROJECT,
  SAMPLE_PROJECT_NAMES,
  STARTER_PROJECT,
};
