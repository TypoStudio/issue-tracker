// Guide documents seeded into the sample ("시작하기" / "Getting started") project.
//
// The sample project's issues are a guided tour read top-to-bottom; these docs are the
// reference manual that sits next to it — one page per area, linked from a home page.
// Created by seedSampleProject() right after the project itself, so a brand-new org has
// a usable set of docs from the first login. Deleting the sample project removes them too.
//
// Bodies are markdown (bodyFormat: "markdown"); the doc renderer handles GFM tables.
//
// The pages here are the Korean ones. seedGuideDocsEn.js holds the same pages in English, which
// an English org gets (seedGuideDocs's lang).

const HOME = `여기는 **시작하기(GUIDE) 프로젝트의 문서**입니다. 트래커를 쓰면서 필요한 사용법을
주제별로 정리해 두었습니다. 왼쪽 문서 트리에서 원하는 항목을 고르거나, 아래 목록에서 바로 이동하세요.

### 처음이라면
1. **5분 안에 익히기** — 프로젝트 만들기부터 첫 이슈 완료까지
2. **이슈 관리** — 코드 체계·상태·분류·링크·첨부
3. **빠른 검색(Cmd+K)** — 어디든 3초 만에 이동하기

### 계속 보게 될 것
- **화면 읽는 법** — 대시보드·타임라인·배포관리·팀 워크로드·캘린더
- **문서관리 사용법** — 지금 보고 있는 이 기능
- **AI 에이전트** — 자연어로 묻고 맡기기, 승인 우선 원칙
- **알림과 자동화** — 트리거·웹훅·개인 알림 채널
- **조직·팀·권한** — 멤버 초대와 접근 범위
- **API·MCP 연동** — 외부 도구 붙이기
- **설치와 운영** — 셀프호스팅 운영자용

### 이 문서들을 우리 팀 것으로
- 그대로 고쳐 쓰면 됩니다. 편집한 내용은 버전으로 남아 언제든 되돌릴 수 있습니다
- 필요 없어지면 시작하기 프로젝트를 통째로 삭제하세요 — 이 문서들도 함께 정리됩니다`;

const QUICKSTART = `트래커의 기본 흐름은 **프로젝트 → 이슈 → 상태 이동 → 현황 확인** 네 단계입니다.

### 1. 프로젝트 만들기
설정 > 프로젝트 설정에서 이름과 **prefix**(예: \`APP\`)를 정합니다. prefix 는 이슈 코드 앞부분이 되고
(\`APP-1\`, \`APP-2\` …) 나중에 바꾸기 번거로우니 짧고 명확하게 정하세요.

### 2. 이슈 등록
우측 상단 **+ 새 이슈** 또는 빠른 검색(\`Cmd/Ctrl + K\`)에서 \`> 새 이슈 등록\`.

- 제목만 있어도 등록됩니다. 나머지는 나중에 채워도 됩니다
- 본문은 마크다운 — 에디터에서 Rich / MD / HTML 모드를 오갈 수 있습니다
- \`[[APP-1]]\` 처럼 쓰면 다른 이슈로 가는 링크가 되고, 대상 이슈에서도 역방향으로 보입니다

### 3. 담당자와 일정 채우기
담당자·시작일·종료일을 채워야 타임라인과 대시보드가 의미 있는 값을 보여줍니다. 최소한
**담당자 + 종료일** 두 가지는 채우는 걸 권합니다.

### 4. 상태 이동
목록에서 상태 칩을 눌러 **진행 중**(\`in_progress\`) → **완료**(\`done\`)로 옮깁니다. 변경 이력은 활동 로그에
자동으로 쌓이므로 따로 기록할 필요가 없습니다.

### 5. 현황 보기
- **대시보드** — 우선순위·상태·담당자별 집계, 임박/지연 이슈
- **타임라인** — 기간이 있는 이슈를 월 단위 막대로
- **팀 워크로드** — 멤버별 작업량

### 팀에 권하는 최소 규칙
- 마감이 있는 이슈는 **종료일**을 반드시 채운다
- 남이 볼 이슈는 제목에 결과를 쓴다 (\`로그인 오류\` 보다 \`로그인 시 500 오류 수정\`)
- 막히면 상태를 **블로커**(\`blocked\`)로 두고 이유를 댓글로 남긴다`;

const ISSUES = `### 이슈 코드
- 최상위 이슈: \`<prefix>-<번호>\` (예: \`APP-12\`)
- 하위 이슈: \`<부모코드>-<번호>\` (예: \`APP-12-1\`)
- 번호는 조직 전체에서 유일하게 채번되며, 삭제로 생긴 **번호 공백은 정상**입니다
- 코드는 어디서나 검색·링크의 열쇠입니다 — 빠른 검색에 코드를 입력하면 바로 그 이슈로 갑니다

### 상태와 워크플로우
기본 흐름은 다음과 같습니다.

**트리아지**(\`triage\`) → **백로그**(\`backlog\`) → **계획됨**(\`planned\`) →
**진행 중**(\`in_progress\`) → **리뷰 중**(\`review\`) → **완료**(\`done\`)

- 외부 의존 때문에 진행할 수 없으면 **블로커**(\`blocked\`)
- 상태 옵션(이름·색·순서)은 **프로젝트 설정 > 상태값 관리**에서 조직에 맞게 바꿀 수 있습니다
- 상태는 카테고리(할 일 / 진행 중 / 완료)로 묶여 대시보드 집계에 쓰입니다

### 분류 필드
| 필드 | 값 | 쓰임 |
|---|---|---|
| 담당자 | 여러 명 지정 가능 | 팀 워크로드 화면·개인 알림 |
| 보고자 | 등록한 사람 | 필터·비밀 프로젝트 열람 범위 |
| 우선순위 | 초긴급 · 긴급 · 높음 · 보통 · 낮음 | 대시보드 집계·정렬 |
| 유형 | 버그 · 기능 · 작업 · 개선 · 리서치 · 하위작업 · 문의 | 필터·통계 |
| 태그 | 자유 라벨 | 필터·태그 목록 화면 |

### 하위 이슈
큰 작업은 하위 이슈로 쪼갭니다. 부모 이슈 상세에서 바로 추가할 수 있고, 목록에서
'하위 포함' 을 켜면 함께 보입니다. 나중에 다른 부모로 옮기거나 최상위로 분리할 수 있습니다.

### 워처
담당자가 아니어도 이슈를 **구독**해 두면 변경 알림을 받습니다. 리뷰어나 이해관계자를
담당자로 넣지 말고 워처로 두세요 — 워크로드 집계는 담당자 기준입니다.

### 보류(스누즈)와 트리아지 인박스
- **보류** — 지금 볼 필요 없는 이슈를 접어 두고, 정한 시점이 되면 다시 목록에 나타나게 합니다.
  \`deferred:true\` 로 보류 중인 것만 모아 볼 수 있습니다
- **트리아지 인박스** — 아직 분류되지 않은 이슈(\`triage\`)만 모아 담당자·우선순위를 한 번에 정리합니다.
  들어오는 요청을 받는 입구로 쓰세요

### 변경 제안
직접 고치는 대신 **"이렇게 바꾸자"를 제안으로 남길 수 있습니다**. 제안은 승인 전까지 이슈를
바꾸지 않으며, 승인하면 그때 반영되고 거부하면 아무 일도 일어나지 않습니다.
AI 에이전트가 만드는 변경도 전부 이 경로로만 들어옵니다.

### 다른 프로젝트로 이동
이슈를 다른 프로젝트로 옮기면 하위 이슈도 함께 이동하고, 코드는 대상 프로젝트의 prefix 로
다시 부여됩니다. (\`APP-12\` → \`WEB-30\`)

### 커스텀 필드
기본 필드로 부족하면 **프로젝트 설정**에서 우리 팀에 필요한 항목을 추가할 수 있습니다.

### 본문 쓰기
- 에디터는 Rich / MD / HTML 모드를 오갑니다
- **Markdown 을 그대로 붙여넣으면** 제목·목록·표·링크·코드 블록으로 자동 변환됩니다
- Jira 위키 마크업(\`h2.\`, \`{code}\`, \`||표||\` 등)이 든 본문도 그대로 붙여넣으면 렌더링됩니다

### 이슈 링크
- \`blocks\` — 이 이슈가 다른 이슈를 막고 있음
- \`duplicates\` — 중복
- \`relates\` — 관련

\`blocks\` 관계는 대시보드에서 따로 표시되어 "무엇 때문에 멈춰 있는지" 를 바로 볼 수 있습니다.

### 첨부파일
- 이슈·댓글 모두 드래그앤드롭으로 업로드
- 이미지는 본문에 바로 붙여넣기(\`Ctrl/Cmd + V\`) 가능
- 프로젝트별로 파일 크기 상한을 설정할 수 있습니다

### 댓글과 멘션
- 댓글은 1단계 답글까지 지원합니다
- \`@이름\` 으로 사람을, \`[[코드]]\` 로 다른 이슈를 멘션합니다
- 멘션된 사람에게는 인앱 알림과 (설정했다면) 개인 채널 알림이 갑니다`;

const PALETTE = `**\`Cmd + K\`** (윈도우·리눅스는 **\`Ctrl + K\`**) 로 어디서든 **빠른 검색**을 엽니다.
사이드바 위쪽의 **빠른 검색** 버튼도 같은 창을 엽니다.

이슈 · 문서 · 프로젝트 · 배포 · 구성원 · 메뉴 · 실행 명령을 **한 입력창에서 동시에** 찾습니다.

### 키
| 키 | 동작 |
|---|---|
| \`Cmd/Ctrl + K\` | 열기 / 닫기 |
| \`↑\` \`↓\` | 결과 이동 |
| \`Enter\` | 선택 항목 열기·실행 |
| \`Esc\` | 닫기 |

빈 상태로 열면 **최근에 연 항목**과 자주 쓰는 명령·메뉴가 먼저 보입니다.

### 입력 방식

**그냥 단어를 칩니다**
제목에 그 단어가 든 이슈와 문서, 이름이 맞는 프로젝트·배포·구성원이 그룹별로 나옵니다.

**이슈 코드를 칩니다 — \`APP-12\`**
서버를 기다리지 않고 즉시 '이슈 열기' 항목이 맨 위에 뜹니다. 대소문자는 가리지 않습니다.

**숫자만 칩니다 — \`12\`**
코드 번호가 정확히 \`-12\` 로 끝나는 이슈가 맨 위로 올라옵니다. prefix 를 몰라도,
기억나는 게 번호뿐이어도 찾을 수 있습니다.

**\`>\` 로 시작하면 명령 모드**
- **새 이슈 등록**
- **내 담당 이슈**
- **라이트 모드 / 다크 모드** 전환
- **조직 전환** (여러 조직에 속해 있을 때)

**\`d \` 로 시작하면 문서 검색**
문서만 제목·본문까지 뒤집니다. 예: \`d 배포 절차\`

**\`?\` 로 시작하면 AI 에이전트**
같은 입력창에서 자연어로 물어봅니다. 예: \`? 이번 주 마감인데 안 끝난 이슈 정리해줘\`.
\`?\` 없이 두 단어 이상의 문장을 써도 에이전트로 넘어갑니다. 백스페이스로 접두를 지우면
다시 일반 검색으로 돌아옵니다. 자세한 내용은 **AI 에이전트** 문서를 보세요.

### 검색 문법 (이슈 필터)
\`키:값\` 형태를 섞어 쓰면 그 조건으로 **이슈관리** 화면을 엽니다.

| 키 | 예 | 뜻 |
|---|---|---|
| \`status\` | \`status:in_progress\` | 상태 — 키로 입력 (쉼표로 여러 개) |
| \`assignee\` | \`assignee:me\` | 담당자 (\`me\` = 나) |
| \`priority\` | \`priority:urgent\` | 우선순위 — \`urgent\`(초긴급)·\`critical\`(긴급)·\`high\`·\`medium\`·\`low\` |
| \`type\` | \`type:bug\` | 유형 |
| \`tag\` | \`tag:온보딩\` | 태그 |
| \`release\` | \`release:v1.0\` | 배포 |
| \`created\` | \`created:>7d\` | 최근 7일 내 생성 |
| \`updated\` | \`updated:<30d\` | 30일 넘게 방치 |
| \`due\` | \`due:<2026-12-31\` | 마감 기준 |
| \`blocked\` | \`blocked:true\` | 막혀 있는 것만 |
| \`deferred\` | \`deferred:true\` | 보류(스누즈)해 둔 것만 |

- 날짜는 \`7d\` \`12h\` \`30m\` 같은 상대값 또는 \`2026-01-31\` 형식
- \`>\` 는 그 시점 이후(=최근), \`<\` 는 그 이전(=오래된)
- 키에 안 맞는 단어는 그냥 키워드로 취급되어 함께 걸립니다

**자주 쓰는 조합**
- \`assignee:me status:in_progress\` — 내가 지금 붙잡고 있는 것
- \`priority:urgent,critical blocked:true\` — 급한데 막혀 있는 것
- \`updated:<30d status:in_progress\` — 진행 중이라 해놓고 한 달째 안 움직인 것

### 참고
- 검색 대상은 **내가 접근 가능한 범위**로 서버에서 잘립니다 — 권한 밖 이슈·문서는 나오지 않습니다
- 최근 항목은 이 브라우저에만 저장됩니다 (최대 8개)
- 이슈관리 화면의 헤더 필터와 빠른 검색은 같은 조건을 씁니다 — 빠른 검색으로 연 뒤 화면에서 더 좁히면 됩니다`;

const SCREENS = `같은 이슈 데이터를 목적에 따라 다르게 보여주는 화면들입니다.

### 이슈관리
- 프로젝트 탭 + 헤더 필터(상태·담당자·유형·우선순위·태그·기간)
- 정렬과 페이지 이동은 서버에서 처리되어 이슈가 많아도 느려지지 않습니다
- 행을 클릭하면 오른쪽에 미리보기, 한 번 더 누르면 전체 화면
- 미리보기 패널 폭은 드래그로 조절되고 그대로 기억됩니다
- 필터를 건 상태의 주소를 그대로 공유하면 상대도 같은 화면을 봅니다

### 대시보드
- 총계 / 우선순위별 / 상태별 / 담당자별 집계
- **임박·지연** 이슈와 최근 활동
- 숫자를 클릭하면 그 조건의 목록으로 이동합니다

### 타임라인
- 시작일~종료일이 있는 이슈를 월 단위 기간 막대로 표시
- 기간이 비어 있는 이슈는 나오지 않습니다 — 일정 관리를 하려면 날짜를 채우세요

### 배포관리
- 이슈를 릴리스(배포) 단위로 묶어 진행도와 잔여 작업을 봅니다
- 릴리스별로 읽기 전용 공개를 켜면 외부에 배포 노트를 공유할 수 있습니다

### 팀 워크로드
- 멤버별 담당 현황과 작업량
- 특정 멤버를 눌러 그 사람의 이슈만 볼 수 있습니다

### 캘린더 / 내 프로필
- 캘린더는 마감일 기준으로 이슈를 월별 배치
- 프로필에서는 내가 담당·보고·참여한 이슈와 내가 쓴 문서를 모아 봅니다

### 문서관리
- 오래 가는 정보(규칙·절차·설계 메모)를 문서로 정리합니다 — 지금 보고 있는 이 화면입니다

### 에이전트 작업 관리
- AI 에이전트에게 맡긴 작업의 진행 상황과 결과, 승인 대기 중인 제안을 모아 봅니다`;

const DOCS_GUIDE = `지금 보고 있는 이 기능입니다. 이슈로 남기기엔 오래 가는 정보 — 규칙·절차·설계 메모 —
를 문서로 정리합니다.

### 문서가 놓이는 곳
문서는 **프로젝트** 단위로 나뉩니다.
- **조직 문서** — 조직 전체 공용 문서
- **프로젝트 문서** — 프로젝트에 딸린 문서 (지금 이 문서들처럼)

화면 상단의 선택기로 **전체 문서**(볼 수 있는 프로젝트 전부) · 조직 문서 · 개별 프로젝트를 오갑니다.
사이드바의 프로젝트 목록도 문서관리 화면에서는 문서 모드로 바뀌어 프로젝트별 문서 수를
보여주고, 누르면 그 프로젝트의 문서로 이동합니다.

### 문서 트리
- 문서는 상하 관계를 가질 수 있습니다 (부모 문서 아래 하위 문서)
- 목록에서 **드래그**로 순서를 바꾸고, 다른 행의 **가운데에 떨어뜨리면 그 문서의 하위**가 됩니다
- 편집 화면에서 프로젝트를 바꾸면 하위 트리째 그 프로젝트로 옮겨집니다

### 공개 범위
| 범위 | 볼 수 있는 사람 |
|---|---|
| 조직 전체 | 조직의 모든 멤버 |
| 특정 팀 | 지정한 팀(복수 지정 가능) 멤버 |
| 나만 보기 | 작성자와 관리자 |

### 버전 이력과 복원
제목이나 본문이 바뀔 때마다 이전 내용이 스냅샷으로 남습니다. 문서 상세의 **버전 이력**에서
**현재와 비교**로 내용을 확인하고 **이 버전으로 복원**할 수 있습니다.

### 문서끼리 연결
본문에서 다른 문서를 링크하면, 링크된 문서 쪽에 **백링크**(이 문서를 가리키는 문서 목록)가
자동으로 쌓입니다. 어떤 문서가 어디서 참조되는지 따로 관리할 필요가 없습니다.

### 문서 코드와 공유
- 문서마다 \`GUIDE-1\` 같은 코드가 붙습니다 (프로젝트 문서는 프로젝트 prefix 사용)
- 공유 주소는 \`/<조직>/docs/<코드>\` — 문서를 옮겨도 코드로 접근됩니다

### 읽고 쓰기
- 본문은 마크다운, 이미지 붙여넣기와 파일 첨부 지원 (문서당 10개)
- 문서 아래에 **이 문서가 도움이 되었나요?** 좋아요/싫어요와 **댓글**이 있습니다
- 댓글에서도 \`@이름\` 멘션과 첨부가 됩니다 — 멘션되면 알림이 갑니다
- 목록에서 현재 필터·정렬 상태 그대로 CSV 로 내보낼 수 있습니다

### 검색
- 빠른 검색(\`Cmd/Ctrl + K\`)에서 \`d \` 를 앞에 붙이면 문서만 검색합니다
- 그냥 단어만 쳐도 이슈와 함께 문서가 결과에 나옵니다`;

const AUTOMATION = `사람이 매번 챙기지 않아도 되게 만드는 부분입니다.

### 알림 받는 방법
- **인앱 알림함** — 담당·보고·구독(워처) 중인 이슈의 변경, 멘션, 댓글, 배포 완료
- **이메일** — 프로필 설정에서 켜고 끕니다
- **개인 채널** — Google Chat / Slack DM / Chatto 로 나에게 직접
- **개인 웹훅** — 내 계정에 URL 을 등록하면 나와 관련된 이벤트를 그쪽으로 보냅니다
- 어떤 이벤트를 받을지는 프로필 > **알림 받을 이벤트**에서 항목별로 고를 수 있습니다

### 트리거
설정 > 트리거에서 **이벤트 → 조건 → 액션** 규칙을 만듭니다.

- 이벤트: 이슈 생성, 상태 변경, 담당자 변경, 댓글 등
- 조건: 프로젝트·우선순위·유형·태그 등으로 좁히기
- 액션: 채널 알림 발송, 상태 변경 등

예시
- **초긴급**(\`urgent\`) 이슈가 생성되면 팀 채널에 카드 알림
- **리뷰 중**(\`review\`)으로 바뀌면 리뷰어 채널에 알림
- 특정 태그가 붙으면 담당자 자동 지정

보내는 방식은 **웹훅**(Google Chat · Slack · Discord · 직접 만든 웹훅)과 **이메일** 중에 고릅니다.
이메일은 받는사람·참조·발송 메일주소·제목·본문(HTML/텍스트)을 트리거마다 지정하고, 제목·본문에
\`{{code}}\` \`{{title}}\` \`{{link}}\` 같은 변수를 쓰면 발송 시점의 값으로 치환됩니다. 트리거는 전체
프로젝트 또는 특정 프로젝트를 대상으로 걸 수 있고, 저장 전에 **테스트 발사**로 실제 도착을
확인할 수 있습니다. 발송 요청에는 시크릿 서명이 붙고 **전송 이력**이 남아 "왜 안 왔지" 를
추적할 수 있습니다.

### 프로젝트 웹훅
프로젝트별로 외부 URL 을 등록하면 이슈 변경을 JSON 으로 보냅니다. 사내 시스템 연동에 씁니다.
보내는 이벤트: 이슈 생성·수정·삭제, 댓글 추가, 배포 완료, 이슈 링크·해제·차단 해소,
첨부 추가·삭제. 받는 쪽에서 서명을 검증해 위조를 막으세요.

### 언어
알림 문구의 언어는 **받는 사람의 개인 설정 > 조직 설정** 순으로 정해집니다. 채널로 나가는
알림은 개인 설정이 없으므로 조직 언어를 씁니다.`;

const ORG = `### 조직
모든 데이터(팀·프로젝트·이슈·문서·설정·알림)는 **조직** 단위로 격리됩니다. 여러 조직에
속해 있으면 사이드바의 조직 전환기 또는 빠른 검색(\`> 조직 전환\`)으로 오갑니다.

### 권한
| 등급 | 할 수 있는 일 |
|---|---|
| \`master\` | 조직 운영 전반 — 설정·멤버·프로젝트 |
| \`leader\` | 자신이 속한 팀·프로젝트 범위 |
| \`user\` | 배정된 프로젝트 |
| \`owner\` | 조직 정보·주소(slug)·멤버 역할 변경 (조직 역할, 마지막 owner 는 강등 불가) |
| \`platform_admin\` | 설치 전체 — 조직 생성·보관·삭제 |

등급은 **조직마다 따로** 부여됩니다. A 조직에서 master 여도 B 조직에서는 일반 멤버일 수 있습니다.
다른 조직에 새로 합류하면 지정하기 전까지는 \`user\` 입니다 — 등급은 조직을 넘어 상속되지 않습니다.

### 볼 수 있는 프로젝트
**내 팀이 가진 프로젝트 + 개별로 배정된 프로젝트**의 합집합입니다. 목록·검색·통계 어디서도
이 범위 밖의 이슈는 나오지 않습니다. master 와 platform_admin 은 제한이 없습니다.

### 멤버 초대
**사용자 관리**에서 세 가지 방법이 있습니다.
- 이메일로 초대장 보내기
- 조직 가입 링크(\`/<조직>/signup\`) 공유 — 스스로 가입
- 이미 다른 조직에 있는 사용자를 멤버로 추가 (owner)

가입 후에는 관리자 **승인**이 있어야 로그인할 수 있습니다.

### 조직별 프로필
표시 이름·색·아바타를 **조직마다 다르게** 둘 수 있습니다. 지정하지 않으면 전역 프로필을 씁니다.

### 멤버 내보내기 = 보관, 삭제가 아님
멤버를 '삭제' 해도 그 사람이 만든 이슈·댓글·활동 기록은 **지워지지 않습니다**. 멤버십이
보관(withdrawn) 상태가 되어 로그인과 담당자 선택에서만 빠집니다.

- 담당자 이름은 계속 정상적으로 표시됩니다 ("탈퇴한 회원" 으로 표기)
- **조직 관리 > 멤버 > 보관됨**에서 되돌릴 수 있습니다
- 작업 흔적이 하나도 없는 계정만 완전 삭제가 가능합니다

### 비밀 프로젝트
프로젝트를 비밀로 지정하면 작성자·팀 리더·관리자만 그 안의 이슈를 볼 수 있습니다.
목록·검색·통계 어디서도 권한 밖 이슈는 노출되지 않습니다.

### 외부 공개 (읽기 전용)
프로젝트 편집에서 '익명 공개' 를 켜면 로그인 없이 누구나 그 프로젝트의 이슈를 읽을 수
있습니다. 공유 주소는 \`/<조직>/<PREFIX>\`. 비로그인 방문자에게 쓰기 UI 는 보이지 않습니다.

### 감사 로그
로그인, 사용자·조직·프로젝트·팀·설정 변경 같은 관리 이벤트가 행위자·IP·브라우저와 함께
기록됩니다. 조직 단위로 격리되어 다른 조직의 이벤트는 보이지 않고, 필요하면 CSV 로
내보낼 수 있습니다(한 번에 최대 1,000건).

### 조직 관리
- 조직 주소(slug)는 owner 가 바꿀 수 있고, 옛 주소는 일정 기간 자동으로 새 주소로 넘어갑니다
- 조직을 **보관**하면 되돌릴 수 있고, **완전삭제**는 그 조직의 데이터를 모두 지웁니다(되돌릴 수 없음)
- 프로젝트도 같은 방식으로 보관(가역) 후 완전삭제할 수 있습니다

### 확장기능
- **조직 관리 > 확장기능**(소유자·관리자)에서 HTML 페이지 묶음을 확장기능으로 설치하고, 사용 대상(팀·사용자)·
  대상 프로젝트를 정합니다. 대상자에게는 사이드바의 **확장기능** 섹션에 메뉴가 생깁니다
- 확장기능 페이지는 잠긴 창 안에서 돌고, 정해 둔 대상 프로젝트의 이슈만 만들고 읽을 수 있습니다
- 에이전트가 올린 확장기능은 대기 상태로 들어오며, 관리자가 권한을 확인하고 승인해야 켜집니다`;

const INTEGRATION = `### 개인 API 토큰
프로필 > API 토큰에서 \`itk_...\` 형태의 토큰을 발급합니다.

- **토큰 원문은 발급 직후 한 번만** 보입니다 — 그때 복사해 두세요
- 만료는 30일·90일·1년·무기한 또는 직접 지정한 날짜
- **권한(스코프)을 제한**할 수 있습니다 — 이슈 읽기/쓰기/삭제, 댓글 쓰기, 제안 쓰기,
  웹훅·에이전트·설정 관리. 기본 삭제는 보관(soft)이고 완전삭제는 별도 권한이 필요합니다
- 사용법: \`Authorization: Bearer itk_...\` 헤더
- 자동화 전용이라면 사람 계정 대신 **봇(에이전트) 계정**을 만들어 쓰세요 — 활동 로그에서 구분됩니다

\`\`\`bash
curl -H "Authorization: Bearer itk_xxx" \\
     -H "X-Org-Id: <조직ID>" \\
     https://<호스트>/api/manage/issues/search?keyword=로그인
\`\`\`

### REST API
전체 명세는 \`/api/docs\` (OpenAPI) 에서 확인합니다. 화면에서 하는 거의 모든 일 — 이슈
CRUD·검색·댓글·첨부·릴리스·문서 — 을 API 로 할 수 있습니다.

### MCP (AI 에이전트 연동)
MCP HTTP 엔드포인트를 붙이면 AI 클라이언트가 트래커를 직접 다룹니다.

- 이슈 조회·검색·생성·수정
- 댓글 작성
- 파일 첨부
- 문서 생성·수정·조회, 문서 댓글

이슈·프로젝트를 **리소스**로 읽어가고, 트리아지·배포 노트·스레드 요약 같은 **프롬프트**도
함께 제공합니다. "어제 등록된 버그 정리해서 담당자 배정해 줘" 같은 요청을 사람 대신 처리하게
만들 수 있습니다.

> 트래커 안에 내장된 에이전트는 별도입니다 — **AI 에이전트** 문서를 보세요.
> 호출량에는 분당 한도가 있고, 월별 호출량은 관리자 화면에서 확인할 수 있습니다.

### 웹훅
프로젝트별 웹훅으로 이슈 변경을 외부 시스템에 밀어 넣습니다. 받는 쪽에서 서명을 검증해
위조를 막으세요.`;

const ADMIN = `셀프호스팅 운영자를 위한 요약입니다. 자세한 내용은 저장소의 \`README.md\` 를 보세요.

### 설치
\`\`\`bash
cp .env.example .env
docker compose up --build
\`\`\`
web · api · 데이터베이스 · 스토리지 · 메일까지 한 번에 뜹니다. \`init\` 컨테이너가 필요한
테이블과 버킷을 처음 부팅 때 만듭니다.

| 주소 | 용도 |
|---|---|
| \`localhost:5173\` | 웹 화면 |
| \`localhost:4000/api\` | API (\`/api/docs\` 는 Swagger UI) |
| \`localhost:9001\` | 오브젝트 스토리지 콘솔 |
| \`localhost:8025\` | 발송 메일 확인(Mailpit) |

### 데이터베이스 선택
- 기본: DynamoDB (로컬은 DynamoDB Local)
- PostgreSQL: \`DB_BACKEND=postgres docker compose --profile postgres up --build\`
  — 부팅 시 스키마가 자동 마이그레이션됩니다

### 백업할 것
| 대상 | 내용 |
|---|---|
| 데이터베이스 | 이슈·조직·사용자·문서 전체 |
| 오브젝트 스토리지 | 첨부파일 |
| JWT 시크릿 | 바뀌면 전 사용자 로그아웃 |

### 운영 메모
- 첫 가입자가 설치 관리자(\`master\` + \`owner\` + \`platform_admin\`)가 되고, 이후 가입은 승인이 필요합니다
- 메일(초대·비밀번호 재설정)은 SMTP 또는 SES 설정이 있어야 나갑니다
- Google · Slack 로그인은 각각의 클라이언트 정보를 설정했을 때만 로그인 화면에 나타납니다
- 첨부 용량은 설치 전체 상한(기본 50MB) 안에서 프로젝트마다 따로 정할 수 있습니다
- 데스크톱 앱(Simple Issue Tracker) 다운로드 링크는 조직 owner 가 **조직 관리**에서 등록합니다
- API 명세는 \`/api/docs\`, 헬스 체크는 \`/health\`
- 이 시작하기 프로젝트는 팀이 익숙해지면 통째로 삭제해도 됩니다

### (선택) AWS 배포
관리형 호스팅을 원하면 저장소의 배포 스크립트로 Lambda · API Gateway · CloudFront · S3 ·
DynamoDB 구성을 한 번에 올릴 수 있습니다. 셀프호스팅에는 필요 없습니다.`;

// The agent install section. Also backfilled into orgs seeded before it existed
// (ensureAgentInstallGuide), so this is its one copy. Changing the text means a new version:
// add the shipped text to AGENT_INSTALL_SHIPPED so older untouched copies can be refreshed.
const AGENT_INSTALL = `### 에이전트 설치
**자동 탐지**에 아무것도 나오지 않으면 이 컴퓨터에 AI 에이전트가 아직 없는 것입니다. 아래에서 하나를 설치한 뒤
**자동 탐지**의 새로고침 버튼을 누르세요. 트래커가 대신 설치하거나 실행하는 것은 없습니다.

- **Claude Code** — [설치 안내](https://code.claude.com/docs/en/setup)
- **OpenAI Codex CLI** — [설치 안내](https://learn.chatgpt.com/docs/codex/cli). Node.js 가 있으면 \`npm install -g @openai/codex\` 로도 설치됩니다
- **Antigravity (\`agy\`)** — [설치 안내](https://antigravity.google/docs/getting-started/)
- **Ollama** — 계정 없이 이 컴퓨터에서 실행됩니다. [내려받기](https://ollama.com/download)

Claude Code·Antigravity·Ollama 는 운영체제마다 설치 명령이 달라 링크로 안내합니다.

그 밖에 지원하는 에이전트입니다.

**CLI 에이전트**

- **Cursor CLI** — Cursor 의 터미널 코딩 에이전트. Cursor 계정이 필요합니다. [설치 안내](https://cursor.com/docs/cli/installation)
- **Aider** — 터미널 AI 페어 프로그래밍 도구. 쓰려는 LLM 서비스의 API 키가 필요합니다. [설치 안내](https://aider.chat/docs/install.html)
- **Kiro CLI** (옛 Amazon Q Developer CLI) — AWS 의 터미널 AI 에이전트. Kiro 계정이 필요합니다. [설치 안내](https://kiro.dev/docs/getting-started/installation/)
- **goose** — 오픈소스 범용 AI 에이전트. 쓰려는 LLM 서비스 설정이 필요합니다. [설치 안내](https://goose-docs.ai/docs/getting-started/installation)
- **gptme** — 터미널 개인 AI 에이전트. Ollama 로 이 컴퓨터의 모델만 쓸 수도 있습니다. Windows 는 WSL 에서 씁니다. [설치 안내](https://gptme.org/docs/getting-started.html)
- **OpenHands CLI** — 개발사가 더 이상 관리하지 않습니다. [설치 안내](https://docs.openhands.dev/openhands/usage/cli/installation)
- **Continue CLI** — 저장소가 읽기 전용으로 바뀌어 더 이상 관리되지 않습니다. [설치 안내](https://docs.continue.dev/cli/quickstart)

**로컬 LLM 서버** — 계정 없이 이 컴퓨터에서 실행합니다. 자동 탐지는 서버가 켜져 있을 때만 찾을 수 있습니다.

- **LM Studio** — 로컬 LLM 데스크톱 앱. 앱에서 서버를 켜야 합니다. [내려받기](https://lmstudio.ai/download)
- **llama.cpp** (\`llama-server\`) — C/C++ 로컬 추론 엔진과 서버. [설치 안내](https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md)
- **Jan** — 오픈소스 로컬 AI 데스크톱 앱. 설정에서 로컬 API 서버를 켜야 합니다. [API 서버 안내](https://docs.jan.ai/desktop/api-server)
- **LocalAI** — OpenAI 호환 로컬 AI 서버. [설치 안내](https://localai.io/docs/installation/)
- **vLLM** — 고처리량 LLM 서빙 엔진(주로 Linux 와 GPU). [빠른 시작](https://docs.vllm.ai/en/latest/getting_started/quickstart/)
- **llamafile** — 실행 파일 하나로 도는 LLM. [GitHub](https://github.com/mozilla-ai/llamafile)
- **KoboldCpp** — 실행 파일 하나로 도는 GGUF 추론 서버. [안내](https://github.com/LostRuins/koboldcpp/wiki)
- **MLX LM** — Apple silicon Mac 용 MLX 기반 LLM 실행 도구. [GitHub](https://github.com/ml-explore/mlx-lm)
- **TextGen** (옛 text-generation-webui) — 로컬 LLM 데스크톱 앱. API 를 켜야 합니다(\`--api\`). [GitHub](https://github.com/oobabooga/textgen)`;

// Every version as shipped, oldest first; index + 1 is the version number. Kept byte-exact:
// the backfill only replaces a copy that still matches one of these.
const AGENT_INSTALL_SHIPPED = [
  // v1 (IST-92, web 0.21.142 · Standalone 0.1.1)
  `### 에이전트 설치
**자동 탐지**에 아무것도 나오지 않으면 이 컴퓨터에 AI 에이전트가 아직 없는 것입니다. 아래에서 하나를 설치한 뒤
**자동 탐지**의 새로고침 버튼을 누르세요. 트래커가 대신 설치하거나 실행하는 것은 없습니다.

- **Claude Code** — [설치 안내](https://code.claude.com/docs/en/setup)
- **OpenAI Codex CLI** — [설치 안내](https://learn.chatgpt.com/docs/codex/cli). Node.js 가 있으면 \`npm install -g @openai/codex\` 로도 설치됩니다
- **Antigravity (\`agy\`)** — [설치 안내](https://antigravity.google/docs/getting-started/)
- **Ollama** — 계정 없이 이 컴퓨터에서 실행됩니다. [내려받기](https://ollama.com/download)

Claude Code·Antigravity·Ollama 는 운영체제마다 설치 명령이 달라 링크로 안내합니다.

그 밖에 지원하는 에이전트: Cursor Agent, Aider, Amazon Q Developer, Goose, Plandex, OpenHands, gptme, Continue, LM Studio, llama.cpp, Jan, LocalAI, vLLM, llamafile, KoboldCpp, MLX-LM, text-generation-webui`,
  AGENT_INSTALL,
];
const AGENT_INSTALL_VERSION = AGENT_INSTALL_SHIPPED.length;

const AGENT = `트래커 안에서 자연어로 묻고, 반복 작업을 맡길 수 있습니다. 핵심 원칙은 하나입니다 —
**사람이 승인하기 전에는 어떤 데이터도 바뀌지 않습니다.**

### 어디서 여나
- 화면 오른쪽 아래 **에이전트 버튼**
- 이슈 화면의 에이전트 진입점 (지금 보고 있는 이슈가 맥락으로 함께 전달됩니다)
- 빠른 검색(\`Cmd/Ctrl + K\`)에 \`?\` 를 붙여서 — \`? 이번 주 마감인데 안 끝난 이슈\`

서버에 AI 모델이 설정돼 있지 않으면 이 진입점은 나타나지 않습니다.

### 물어볼 수 있는 것
- 이슈·프로젝트·조직 현황 요약, 주간 보고
- 의미 기반 검색 — 비슷한 이슈, 관련 이슈 찾기
- 위험·블로커 점검, 트리아지 도와주기
- 이슈 쪼개기 제안, 이슈 생성·필드 변경 제안

### 안전 경계
1. **맥락과 권한** — 현재 화면·프로젝트·이슈에 활성 조직과 **내 권한**이 더해집니다.
   활성 조직 밖의 데이터는 검색되지 않습니다
2. **기본은 읽기 전용** — 화면·필터 이동을 제안할 수 있지만 실제 이동은 사람이 수락해야 합니다
3. **변경은 제안으로만** — 쓰기를 명시적으로 허용한 뒤에도 에이전트는 시험 실행만 하고,
   결과를 **미리보기와 함께 제안으로 저장**합니다. 모델에는 실제 쓰기 경로가 주어지지 않습니다
4. **사람이 결정하고 이력이 남습니다** — 승인은 저장된 제안 그대로만 적용하고, 거부는 아무것도
   적용하지 않습니다. 활동 로그의 행위자는 **승인한 사람**이며, 되돌리기도 먼저 미리보기합니다

트래커 밖으로 데이터를 내보낼 수 있는 도구는 권한 화면에서 따로 분류되고 별도 승인을 받습니다.

### 실행 이력
읽기만 한 요청도 실행(run)으로 남습니다 — 계획, 호출한 도구, 결과, 오류, 사용량까지.
**에이전트 작업 관리** 화면에서 지난 실행과 승인 대기 중인 제안을 모아 볼 수 있습니다.

### 예약 점검
정기 점검은 읽기 전용으로 돌면서 위험 감지·보고서 준비 트리거를 보낼 수 있습니다.
받는 곳은 일반 트리거와 같습니다 — **알림과 자동화** 문서를 보세요.

### 데스크톱 앱 Simple Issue Tracker (선택)
로컬 체크아웃에서 코딩 에이전트를 돌리려면 데스크톱 앱 **Simple Issue Tracker** 를 씁니다(**선택 사항**,
macOS·Windows). 앱에 이 서버 주소를 넣고 앱의 탭에서 같은 계정으로 로그인하면, 그 창은 페어링 없이 이
컴퓨터의 에이전트에 연결되고 완료된 작업과 승인 요청이 웹 화면에 나타납니다. 일반 브라우저에서는
**이 컴퓨터 연결**로 한 번 페어링하면 같은 에이전트를 쓸 수 있습니다. 다운로드 링크는 조직 owner 가
**조직 관리**에서 등록합니다.

${AGENT_INSTALL}`;

// key/parent build the page tree; order is the sibling order in the tree.
const GUIDE_DOCS = [
  { key: "home", title: "사용 설명서", tags: ["가이드"], summary: "시작하기 프로젝트 문서의 목차. 주제별 사용법 문서로 이어집니다.", body: HOME },
  { key: "quickstart", parent: "home", title: "5분 안에 익히기", tags: ["가이드", "빠른시작"], summary: "프로젝트 생성부터 첫 이슈 완료까지, 기본 흐름 네 단계.", body: QUICKSTART },
  { key: "issues", parent: "home", title: "이슈 관리", tags: ["가이드", "이슈"], summary: "이슈 코드 체계·상태 흐름·분류 필드·하위 이슈·링크·첨부·댓글.", body: ISSUES },
  { key: "palette", parent: "home", title: "빠른 검색(Cmd+K)", tags: ["가이드", "검색"], summary: "Cmd/Ctrl+K 빠른 검색 사용법과 status:·assignee: 같은 검색 문법 전체.", body: PALETTE },
  { key: "screens", parent: "home", title: "화면 읽는 법", tags: ["가이드", "대시보드"], summary: "이슈관리·대시보드·타임라인·배포관리·팀 워크로드·캘린더 화면이 각각 답하는 질문.", body: SCREENS },
  { key: "docs", parent: "home", title: "문서관리 사용법", tags: ["가이드", "문서"], summary: "문서가 놓이는 곳·문서 트리·공개 범위·버전 이력·백링크·문서 코드.", body: DOCS_GUIDE },
  { key: "agent", parent: "home", title: "AI 에이전트", tags: ["가이드", "ai", "에이전트"], summary: "자연어로 묻고 맡기기 — 진입점·할 수 있는 일·승인 우선 안전 경계·실행 이력.", body: AGENT },
  { key: "automation", parent: "home", title: "알림과 자동화", tags: ["가이드", "알림", "자동화"], summary: "인앱·이메일·개인 채널 알림과 트리거로 반복 작업 줄이기.", body: AUTOMATION },
  { key: "org", parent: "home", title: "조직·팀·권한", tags: ["가이드", "권한"], summary: "조직 격리·등급별 권한·멤버 초대와 보관·비밀 프로젝트·외부 공개.", body: ORG },
  { key: "integration", parent: "home", title: "API·MCP 연동", tags: ["가이드", "api", "mcp"], summary: "개인 API 토큰 발급과 REST·MCP·웹훅으로 외부 도구를 붙이는 방법.", body: INTEGRATION },
  { key: "admin", parent: "home", title: "설치와 운영", tags: ["가이드", "운영"], summary: "도커 설치·데이터베이스 선택·백업 대상 등 셀프호스팅 운영 요약.", body: ADMIN },
];

const { GUIDE_DOCS_EN, AGENT_INSTALL_EN } = require("./seedGuideDocsEn");
const { contentLang } = require("../i18n");
const guideDocsFor = (lang) => (contentLang(lang) === "en" ? GUIDE_DOCS_EN : GUIDE_DOCS);

// Creates the guide pages in the sample project. Requires an org (documents
// are org-scoped), so legacy global sample projects are skipped. Never throws — a failed
// page is logged and the rest continue, exactly like the issue seed. lang ("ko" | "en") is the
// language the sample project was written in; anything else means Korean.
async function seedGuideDocs({ orgId, project, userId, displayName, lang }) {
  if (!orgId || !project || !project.id) return 0;
  const pages = guideDocsFor(lang);
  const docSvc = require("./documentService");
  const viewer = { userId, userName: displayName || userId, isManager: true, teamId: "" };
  const idByKey = new Map();
  let created = 0;

  for (let i = 0; i < pages.length; i++) {
    const d = pages[i];
    try {
      const doc = await docSvc.createDoc(orgId, viewer, {
        spaceId: project.id,
        title: d.title,
        summary: d.summary,
        bodyHtml: d.body,
        bodyFormat: "markdown",
        parentId: d.parent ? idByKey.get(d.parent) || null : null,
        order: i,
        visibility: "org",
        tags: d.tags,
      });
      idByKey.set(d.key, doc.id);
      created++;
    } catch (err) {
      console.warn(`[seedGuideDocs] "${d.title}" failed:`, err?.message || err);
    }
  }
  // This org already has the install section; the backfill must not add it again later.
  if (idByKey.has("agent")) {
    await markAgentInstallGuide(orgId, "seeded").catch((err) => console.warn("[seedGuideDocs] flag failed:", err?.message || err));
  }
  return created;
}

// ── Agent install guide backfill (IST-92) ──────────────────────────────────────────────────────
// Orgs seeded before the install section existed get it once: appended to their seeded "AI 에이전트"
// page, or, when that page is gone, as one org document. The org record keeps the version applied,
// so a user who deletes the result does not get it back. A newer version replaces an older copy only
// while that copy is still byte-identical to what was shipped; an edited copy is left alone.
const AGENT_INSTALL_FLAG = "agentInstallGuide"; // { version, at, result }
// The section, and the org document made from it, in each language. Only the Korean text has older
// shipped versions; an English copy is either the current text or one the user changed.
const INSTALL_TEXT = {
  ko: {
    section: AGENT_INSTALL,
    title: "에이전트 설치",
    summary: "자동 탐지에 에이전트가 없을 때 — Claude Code·Codex·Antigravity·Ollama 설치 안내.",
    tags: ["가이드", "ai", "에이전트"],
  },
  en: {
    section: AGENT_INSTALL_EN,
    title: "Installing an agent",
    summary: "When Auto-detect finds no agent — installing Claude Code, Codex, Antigravity or Ollama.",
    tags: ["guide", "ai", "agent"],
  },
};
const INSTALL_TITLES = Object.values(INSTALL_TEXT).map((x) => x.title);
const INSTALL_HEADING = new RegExp(INSTALL_TITLES.map((x) => `(^|\\n)#{1,6}[ \\t]*${x}|<h[1-6][^>]*>\\s*${x}`).join("|"));
// Title of the seeded agent page per language; it also tells which language a found page is in.
const agentPageTitle = (lang) => guideDocsFor(lang).find((d) => d.key === "agent").title;
// The org document carries the section without its heading; the title already says it.
const asOrgDocBody = (section) => section.replace(/^### .*\n/, "");

async function markAgentInstallGuide(orgId, result) {
  await require("../repositories").getRepos().orgRepo.updateOrgMeta(orgId, {
    [AGENT_INSTALL_FLAG]: { version: AGENT_INSTALL_VERSION, at: new Date().toISOString(), result },
  });
}

// The seeded page: titled as seeded, inside the sample project (matched by its seeded prefix or
// name, since either can be renamed). No seed key is stored on documents.
async function findSeededAgentPage(orgId) {
  const { isSampleProject } = require("./seedFirstUserService");
  const issueSvc = require("./issueManagerService");
  const { documentRepo } = require("../repositories").getRepos();
  const titles = [agentPageTitle("ko"), agentPageTitle("en")];
  const projects = ((await issueSvc.getProjects(orgId)) || []).filter(isSampleProject);
  for (const p of projects) {
    const page = (await documentRepo.listBySpace(orgId, p.id)).find((d) => titles.includes(d.title));
    if (page) return { ...page, spaceId: p.id };
  }
  return null;
}

// What a document holds of the section: "current", "old" (an untouched older version, with its
// text and version), "edited" (a section, but not one we shipped) or "none".
function sectionState(doc, asText) {
  const body = String(doc.bodyHtml || "");
  if (Object.values(INSTALL_TEXT).some((x) => body.includes(asText(x.section)))) return { state: "current" };
  for (let v = AGENT_INSTALL_VERSION - 1; v >= 1; v--) {
    const text = asText(AGENT_INSTALL_SHIPPED[v - 1]);
    if (body.includes(text)) return { state: "old", text, version: v };
  }
  return { state: INSTALL_HEADING.test(body) ? "edited" : "none" };
}

// Returns { orgId, action, ... } where action is one of
//   skip     — this version already ran (or nothing to write it with; reason says which)
//   present  — the current text is already there; only the version is recorded
//   refresh  — an untouched older copy was replaced by the current text
//   edited   — a copy the user changed; left alone and recorded
//   removed  — an earlier run's result is gone (deleted doc or section); not brought back
//   append   — added to the end of the seeded page
//   create   — created as an org document
// dryRun reports the action without writing anything.
async function ensureAgentInstallGuide(orgId, { dryRun = false } = {}) {
  const { orgRepo, documentRepo, userRepo } = require("../repositories").getRepos();
  const docSvc = require("./documentService");
  const org = await orgRepo.getOrg(orgId);
  if (!org || org.deleted) return { orgId, action: "skip", reason: "org-not-found" };
  const applied = (org[AGENT_INSTALL_FLAG] && org[AGENT_INSTALL_FLAG].version) || 0;
  if (applied >= AGENT_INSTALL_VERSION) return { orgId, action: "skip", reason: "already-ran", version: applied };

  const page = await findSeededAgentPage(orgId);
  const orgDoc = (await documentRepo.listBySpace(orgId, docSvc.ORG_SPACE))
    .filter((d) => INSTALL_TITLES.includes(d.title)).map((d) => ({ ...d, spaceId: docSvc.ORG_SPACE }))[0] || null;
  const info = (d) => ({ spaceId: d.spaceId, docId: d.id, code: d.code || null });
  // Edited as the document's author, the identity the seed or an earlier run wrote it with.
  const authorOf = (d) => ({ userId: d.createdBy, userName: d.createdByName || d.createdBy, isManager: true, teamId: "" });

  let result = null;
  for (const [doc, asText] of [[page, (t) => t], [orgDoc, asOrgDocBody]]) {
    if (!doc) continue;
    const found = sectionState(doc, asText);
    // A page without the section is the user's own text; the org document is ours whatever it holds.
    if (found.state === "none" && doc === page) continue;
    if (found.state === "current") result = { orgId, action: "present", ...info(doc) };
    else if (found.state !== "old") result = { orgId, action: "edited", ...info(doc) };
    else {
      result = { orgId, action: "refresh", from: found.version, ...info(doc) };
      if (!dryRun) {
        await docSvc.updateDoc(orgId, doc.spaceId, doc.id, authorOf(doc), {
          bodyHtml: doc.bodyHtml.replace(found.text, () => asText(AGENT_INSTALL)),
        });
      }
    }
    break;
  }

  if (!result && applied > 0) {
    // An earlier version was written and the user removed it.
    result = { orgId, action: "removed" };
  } else if (!result && page && page.bodyFormat === "markdown") {
    // Appended as-is, in the page's language; everything the user wrote stays where it was.
    // updateDoc snapshots the old body as a version, as any edit does.
    const text = INSTALL_TEXT[page.title === agentPageTitle("en") ? "en" : "ko"];
    result = { orgId, action: "append", ...info(page) };
    if (!dryRun) {
      await docSvc.updateDoc(orgId, page.spaceId, page.id, authorOf(page), {
        bodyHtml: `${String(page.bodyHtml || "").trimEnd()}\n\n${text.section}`,
      });
    }
  } else if (!result) {
    // No seeded page, or one the web editor saved as HTML (the section is markdown and the api
    // has no converter): a separate org document in the org language, which the settings page's
    // docs search finds by its body.
    // Same author as the seed: the installing user, who owns the org. Orgs made without an owner
    // record (platform-created) fall back to one of their managers.
    const authorId = org.ownerUserId || ((await require("./orgService").getOrgManagers(orgId))[0] || {}).userId;
    if (!authorId) return { orgId, action: "skip", reason: "no-author" };
    result = { orgId, action: "create", spaceId: docSvc.ORG_SPACE, ...(page ? { htmlPage: page.code || page.id } : {}) };
    if (!dryRun) {
      const author = await userRepo.getById(authorId).catch(() => null);
      const viewer = { userId: authorId, userName: (author && author.name) || authorId, isManager: true, teamId: "" };
      const text = INSTALL_TEXT[org.emailLang === "en" ? "en" : "ko"];
      const doc = await docSvc.createDoc(orgId, viewer, {
        spaceId: docSvc.ORG_SPACE,
        title: text.title,
        summary: text.summary,
        bodyHtml: asOrgDocBody(text.section),
        bodyFormat: "markdown",
        visibility: "org",
        tags: text.tags,
      });
      Object.assign(result, { docId: doc.id, code: doc.code });
    }
  }
  if (!dryRun) await markAgentInstallGuide(orgId, result.action);
  return result;
}

module.exports = { seedGuideDocs, ensureAgentInstallGuide, GUIDE_DOCS, GUIDE_DOCS_EN, AGENT_INSTALL, AGENT_INSTALL_EN, AGENT_INSTALL_SHIPPED, AGENT_INSTALL_VERSION, AGENT_INSTALL_FLAG };
