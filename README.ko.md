<p align="center">
  <img src="web/public/logo.svg" width="64" height="64" alt="Simple Issue Tracker 로고">
</p>

<h1 align="center">Simple Issue Tracker</h1>

<p align="center"><b>팀과 AI 에이전트가 나란히 일하는 자체 호스팅 이슈 트래커.</b></p>

<p align="center">이슈·배포·문서·고객지원을 한곳에서 다룹니다. 내장 MCP 서버로 Claude Code, Codex 같은 에이전트가 이슈를 읽고 고칩니다. 에이전트가 쓸 수 있는 범위는 토큰으로 정하고, 바뀐 내용은 모두 이슈 기록에 남습니다.</p>

<p align="center">
  <a href="#빠른-시작"><b>빠른 시작</b></a> ·
  <a href="https://demo.sitk.app/_/GUIDE"><b>라이브 데모</b></a> ·
  <a href="https://github.com/TypoStudio/issue-tracker-desktop/releases/latest"><b>앱 다운로드</b></a> ·
  <a href="https://sitk.app/ko/">sitk.app</a> ·
  <a href="#주요-기능">주요 기능</a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <a href="#라이선스"><img src="https://img.shields.io/badge/license-AGPL--3.0-555" alt="라이선스: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/Docker-compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose">
  <img src="https://img.shields.io/badge/MCP-server-555" alt="MCP server">
  <img src="https://img.shields.io/badge/app-macOS%20%7C%20Windows-555" alt="macOS·Windows 데스크톱 앱">
  <a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives" height="20"></a>
</p>

<p align="center">
  <img src="guides/images/demo.ko.gif" alt="데스크톱 앱의 에이전트, 대시보드, 이슈관리, 빠른 검색, 타임라인" width="900">
</p>

## 빠른 시작

**서버에서, Docker 로.** 저장소를 받거나 빌드하지 않습니다. 이미지는 ghcr.io 에서 받습니다.

```bash
curl -fsSLO https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker-compose.prod.yml
printf 'APP_URL=http://localhost\nPOSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' $(openssl rand -hex 24) $(openssl rand -hex 32) > .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

http://localhost 를 열고 가입하세요. 처음 가입한 계정이 마스터가 되고, 예제 프로젝트와 안내 문서가 함께 만들어집니다. 80번 포트를 이미 쓰고 있으면 `.env.prod` 에 `HTTP_PORT=8080` 을 넣고 `APP_URL` 도 `http://localhost:8080` 으로 바꾸세요. 도메인·HTTPS·백업은 [운영 배포](#운영-배포-docker-coolify-railway)에 있습니다.

**서버 없이 내 컴퓨터에서.** macOS·Windows 용 [데스크톱 앱을 받아](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest) 앱에서 **단독버전**을 설치하세요(Apple Silicon Mac 또는 Windows x64). 서버도 가입도 로그인도 필요 없고, 이슈는 이 컴퓨터에만 남습니다. 그다음 [AI 에이전트를 연결](#ai-에이전트-연결)하세요.

**라이선스 요약:** [AGPL-3.0](#라이선스) 오픈소스입니다. 개인이든 회사든 어떤 목적으로든 쓰고, 직접 설치하고, 고치고, 재배포할 수 있습니다. 다만 배포하거나 수정한 버전을 네트워크로 남에게 서비스하면 그 소스 코드를 같은 라이선스로 공개해야 합니다.

## 무엇이 들어 있나

Jira 식의 익숙한 흐름은 유지하되 덩치는 키우지 않았습니다.

- **단독설치:** `docker compose up` 한 번이면 전체 스택이 뜹니다. DynamoDB 또는 PostgreSQL, S3 또는 Silo(MinIO 호환). 클라우드 계정 불필요.
- **집중된 워크플로:** 프로젝트·이슈·하위 이슈·배포·팀·타임라인, 그리고 검색 DSL 을 갖춘 `Cmd+K` 빠른 검색. 읽기 전용 공개 프로젝트와 비밀 프로젝트.
- **에이전트 친화:** 내장 MCP 서버, 사용자별 API 토큰, OAuth 디바이스 플로와 원격 MCP 커넥터용 OAuth 2.1(PKCE), 웹훅과 트리거. 에이전트 실행의 쓰기는 사람이 승인해야 반영되고, MCP·API 로 직접 쓰는 것은 토큰 범위와 프로젝트 접근 권한 안에서만 됩니다.
- **멀티테넌트:** 조직별 권한, 팀 범위 프로젝트 접근, 조직 격리 감사 로그, 고객 담당자 개인정보 마스킹.
- **기본 탑재:** 버전·백링크가 있는 문서관리, 고객지원(고객사·담당자·티켓·SLA), Slack·Google Chat·Chatto·메일 알림, 플러그인 테마·아이콘 팩, 한국어·영어·일본어 UI.
- **Git 연동과 데이터 이동:** GitHub·GitLab 등 7개 Git 서비스의 PR·커밋·브랜치를 이슈에 연결하고, `.itk` 파일로 이슈·프로젝트·문서·조직 단위를 내보내고 가져옵니다.
- **선택적 AWS 배포:** 관리형 호스팅이 필요하면 스크립트 한 번으로 Lambda·API Gateway·CloudFront·S3·DynamoDB 를 올립니다.

전체 기능 카탈로그는 아래 [주요 기능](#주요-기능) 절에 있습니다. 서버 없이 혼자 쓰거나 내 컴퓨터의 AI 에이전트를 연결하려면 [데스크톱 앱과 단독버전](#데스크톱-앱과-단독버전)을 보세요.

## 시작하기

### Docker (권장)

아래는 소스에서 빌드하는 개발용 스택입니다. 저장소를 받거나 빌드하지 않고 공개 이미지로 바로 띄우려면 [운영 배포](#운영-배포-docker-coolify-railway)를 보세요.

```bash
git clone https://github.com/TypoStudio/issue-tracker.git
cd issue-tracker
cp .env.example .env
docker compose up --build
```

`init` 컨테이너가 최초 부팅 때 테이블과 버킷을 만들고 종료합니다. `api` 와 `web` 이 준비되면:

| 서비스 | URL |
|---|---|
| 웹 앱 | http://localhost:5173 |
| API + Swagger UI | http://localhost:4000/api/docs |
| Mailpit (발신 메일 캡처) | http://localhost:8025 |
| Silo 콘솔 | http://localhost:9001 |

처음 가입하는 계정이 마스터가 되며 자동 승인됩니다. 샘플 프로젝트·샘플 배포와 프로젝트 문서로 작성된 11페이지 안내서가 함께 생성됩니다.

DynamoDB Local 대신 PostgreSQL 을 쓰려면 `.env` 에 `DB_BACKEND=postgres` 를 두고 프로파일과 함께 띄웁니다:

```bash
docker compose --profile postgres up --build
```

`docker compose down` 으로 내립니다 (`-v` 를 붙이면 데이터 볼륨도 삭제).

### 도커 없이

백엔드 서비스만 도커로 띄우고 API 와 web 은 직접 실행합니다:

```bash
docker compose up dynamodb-local silo init

cd api && npm install && cp .env.example .env && npm run dev   # http://localhost:4000
cd web && yarn && yarn dev                                     # http://localhost:5173
```

`api/.env.example` 은 더미 자격증명으로 DynamoDB Local·Silo 를 가리키므로 실제 AWS 계정에 닿지 않습니다. 관리형 DynamoDB·S3 를 쓰려면 `api/.env` 의 엔드포인트와 자격증명을 바꿉니다.

### 운영 배포: Docker, Coolify, Railway

위 스택은 개발용입니다. 실제 운영에는 컨테이너 세 개(web, api, PostgreSQL)를 주소 하나로 띄우고, 업로드 파일은 볼륨에 둡니다. web 과 api 이미지는 ghcr.io 에 공개되어 있어 로그인 없이 받을 수 있습니다:

| 이미지 | 내용 |
|---|---|
| [`ghcr.io/typostudio/issue-tracker-web`](https://github.com/TypoStudio/issue-tracker/pkgs/container/issue-tracker-web) | 빌드된 웹 앱과 Caddy |
| [`ghcr.io/typostudio/issue-tracker-api`](https://github.com/TypoStudio/issue-tracker/pkgs/container/issue-tracker-api) | API 서버 |

둘 다 `linux/amd64` 와 `linux/arm64` 용으로 빌드됩니다. 태그는 `latest` 이거나, 두 이미지에 같이 붙는 배포 날짜(예: `2026.12.11`)입니다.

서버에는 파일 두 개만 있으면 되고 저장소를 받을 필요가 없습니다:

```bash
mkdir issue-tracker && cd issue-tracker
curl -fsSLO https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker-compose.prod.yml
curl -fsSL -o .env.prod https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker/env.example
# .env.prod 에 APP_URL, POSTGRES_PASSWORD, JWT_SECRET 을 설정한 뒤:
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

스택은 80번 포트에서 열리고, 처음 가입하는 계정이 마스터가 됩니다. 저장소를 받아 둔 경우에는 두 파일을 내려받는 대신 `cp docker/env.example .env.prod` 를 씁니다. 이미지를 저장소에서 직접 빌드하려면 `-f docker-compose.build.yml` 과 `--build` 를 추가합니다. Coolify 는 `docker-compose.coolify.yml`(공개 이미지) 또는 `docker-compose.coolify.build.yml`(포크에서 빌드)을 쓰고, Railway 도 같은 이미지 두 개를 실행할 수 있습니다. 절차·설정·백업은 [docs/public/deploy-docker.md](docs/public/deploy-docker.md) 에 있습니다.

### AWS Lambda (선택)

```bash
cp deploy.example.sh deploy.sh
cp deploy.example.env deploy.acme.env   # AWS_PROFILE, 리전, 스테이지 기입
./deploy.sh deploy.acme.env
```

스크립트는 멱등이며 Secrets Manager 의 JWT 시크릿까지 전부 만듭니다. 사전 준비·설정 항목·커스텀 도메인·롤백은 아래 [AWS Lambda 배포](#선택-aws-lambda-배포) 절을 참고하세요.

## 데스크톱 앱과 단독버전

설치 파일과 패키지는 이 저장소가 아니라 아래 두 저장소의 릴리스에서 배포합니다. 소스는 모두 이 저장소에 있습니다.

| | 설명 | 받는 곳 | 소스 |
|---|---|---|---|
| **Simple Issue Tracker**<br>(데스크톱 앱) | macOS·Windows 앱. 이슈트래커 서버 여러 개를 등록해 열고, 이 컴퓨터에 설치된 코딩 에이전트와 로컬 모델을 이슈트래커에 연결합니다. | [issue-tracker-desktop 릴리스](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest) | `app/` |
| **단독버전**<br>(Standalone) | 데스크톱 앱의 추가기능. API·내장 PostgreSQL·웹을 `127.0.0.1` 에서 실행해 서버·가입·로그인 없이 혼자 씁니다. 이슈·문서·첨부는 이 컴퓨터에만 저장됩니다. | 데스크톱 앱의 **단독버전 관리**에서 설치합니다. 앱이 [issue-tracker-standalone](https://github.com/TypoStudio/issue-tracker-standalone) 릴리스에서 받아 서명을 확인합니다. | `server/` |

- 지원 환경: 데스크톱 앱은 macOS 10.15 이상(Apple Silicon·Intel)과 Windows x64, 단독버전은 macOS(Apple Silicon)와 Windows x64.
- 설치한 뒤에는 앱이 업데이트를 확인하고, 내려받은 파일의 서명을 확인한 뒤 설치합니다.
- 기능과 설치 방법은 각 저장소의 README([데스크톱 앱](https://github.com/TypoStudio/issue-tracker-desktop#readme), [단독버전](https://github.com/TypoStudio/issue-tracker-standalone#readme))와 [Windows 설치 안내](guides/install-windows.ko.md)에 있습니다. 서버 버전과 비교해 단독버전에 없는 기능도 단독버전 README 에 적혀 있습니다.
- 직접 빌드하고 배포하는 절차는 `app/README-release.md`(앱)와 `server/README.md`(단독버전 패키지)에 있습니다.
- 개발 환경 없이 릴리스 앱에서 기능을 고치려면 앱의 단독버전 화면에서 **기능 수정 가능하게 설치**를 쓰세요(앱 0.3.16 이상). 앱이 이 저장소를 받고 Node·yarn·git 을 설치해 빌드한 뒤, 내 사본을 단독버전으로 실행합니다. 고칠 내용을 IST 프로젝트에 이슈로 올리면 이 컴퓨터의 코딩 에이전트가 고칩니다.
- 데스크톱 앱은 [Ari Base](https://github.com/TypoStudio/ari-base)의 포크이고, 에이전트 관련 기능은 Ari Base 소스를 가져와 반영한 것입니다. 앱을 빌드하거나 고치기 전에 [데스크톱 앱과 Ari Base](#데스크톱-앱과-ari-base)를 읽으세요.

## AI 에이전트 연결

모든 설치본은 `/.well-known/issue-tracker-agent.json` 에 디스커버리 매니페스트를 공개하고 온보딩 CLI 를 직접 호스팅합니다. Claude Code(또는 아무 MCP 클라이언트)를 내 인스턴스에 연결하려면:

```bash
# 한 줄: 브라우저에서 디바이스 플로 로그인 → `claude mcp add` 명령을 출력해 준다
npx -y https://issues.example.com/agent/cli.tgz connect https://issues.example.com

# 또는 설정 > 에이전트 에서 받은 토큰으로 직접 등록
claude mcp add issue-tracker --transport http https://issues.example.com/api/mcp \
  --header "Authorization: Bearer $IT_TOKEN"
```

토큰은 승인 화면에서 사용자가 체크한 스코프(`issues:read`, `issues:write`, `comments:write`, …)만 가지며 **설정 > 에이전트** 에서 언제든 회수할 수 있습니다.

MCP 서버는 45개 툴과 리소스 템플릿 4개, 프롬프트 8개를 제공합니다:

- **이슈:** `search_issues`, `get_issue`, `list_project_issues`, `create_issue`, `add_comment`, `create_suggestion`, `list_triage_inbox`, `list_blocked_issues`, `find_my_overdue_issues`, `attach_file`, `download_attachment`
- **프로젝트·배포:** `list_projects`, `list_releases`, `get_dashboard_stats`, `get_workload`, `summarize_project`
- **문서:** `list_docs`, `search_docs`, `get_doc`, `get_doc_by_code`, `create_doc`, `update_doc`, `list_doc_comments`, `add_doc_comment`
- **고객지원:** 조회 `list_accounts`, `get_account`, `get_contact`, `list_taxonomies`, `list_resolutions`, `list_statuses`, `get_crm_stats` · 쓰기 `create_ticket`, `create_account`, `create_contact`, `create_taxonomy`, `create_status`
- **확장기능:** `install_plugin`, `update_plugin_bundle`, `save_plugin_draft`, `get_plugin_source`
- **계정·앱 설정:** `get_password_reset_link`, `set_desktop_app`
- **업무 인텐트:** `triage_inbox`, `propose_status_transition`, `apply_intent` — 쓰기는 제안으로 저장되고 웹 앱에서 사람이 승인해야 적용됩니다
- **리소스 템플릿:** `issue-tracker://issue/{code}`, `issue-tracker://project/{prefix}`, `issue-tracker://doc/{code}`, `issue-tracker://space/{spaceId}`
- **프롬프트:** `triage-issue`, `release-notes`, `summarize-thread`, `summarize-doc`, `review-doc`, `issue-to-doc`, `build-plugin`, `convert-to-plugin`

Claude Desktop 같은 원격 MCP 커넥터는 OAuth 2.1 인가 코드 + PKCE 로 연결할 수 있습니다(동적 클라이언트 등록 `POST /api/oauth/register`, 동의 화면 `/oauth/authorize`, 토큰 `POST /api/oauth/token`).

에이전트의 쓰기 작업은 실제 쓰기 경로에 직접 닿지 않습니다. 실행마다 계획·툴 호출·결과·승인자가 기록되고, 적용된 실행은 드라이런 미리보기 후 되돌릴 수 있습니다.

## API

웹 앱이 하는 모든 일은 `/api` 아래 REST API 를 통합니다. Swagger UI 는 `/api/docs` 에 있습니다.

```bash
# 프로필 > API 토큰 에서 발급한 사용자 토큰 (itk_...)
export IT_TOKEN=itk_xxxxxxxx_yyyyyyyy

# 코드로 이슈 조회
curl -H "Authorization: Bearer $IT_TOKEN" https://issues.example.com/api/issues/APP-12

# 프로젝트 횡단 검색, 서버 페이징
curl -H "Authorization: Bearer $IT_TOKEN" \
  "https://issues.example.com/api/manage/issues/search?status=in_progress&priority=high&pageSize=20"
```

응답은 하나의 봉투 `{ success, data?, message?, error?: { code } }` 를 씁니다. 프로젝트 웹훅과 멀티프로젝트 트리거가 `issue.*`, `comment.added`, `release.completed` 이벤트를 Slack·Discord·Google Chat·Chatto 또는 서명된 시크릿을 붙인 커스텀 엔드포인트로 보냅니다.

## 주요 기능

공개 코드베이스(`api/src/routes`·`controllers`·`services`,
`web/src/views`·`components`·`stores`)를
근거로 정리한 전체 기능 카탈로그입니다. 운영 경로는 `/api/manage` 라우터이며
`X-Org-Id` 헤더로 조직 스코프를 지정합니다.

### 인증 / 세션
- 자체 ID/비밀번호 회원가입·로그인 (`POST /api/auth/signup`, `/login`). 최초 가입자는
  자동 master + 자동 승인, 이후 가입자는 관리자 승인(`approved`) 전까지 로그인 제한
- Google OAuth (`POST /api/auth/google`), Slack OAuth/OpenID (`POST /api/auth/slack`,
  `SLACK_CLIENT_ID/_SECRET` 설정 시 활성, `slackUserId`/`slackTeamId` 연동)
- JWT (`{ sub, name, email, tokenVersion }`), `tokenVersion` 기반 강제 로그아웃 —
  단건(`/logout`)·전체 기기(`/logout-all`). 비밀번호 변경·재설정 시 `tokenVersion`
  증가로 기존 토큰 일괄 무효화
- 사용자별 API 토큰(`itk_<tokenId>_<secret>`) 발급/조회/취소
  (`/api/auth/me/tokens`); 만료 `never`/`30d`/`90d`/`1y`/custom ISO; sha256 저장,
  `Authorization: Bearer itk_...` 인증
- 비밀번호 재설정(요청/확인), 인증 사용자용 셀프 재설정 링크(MCP에서 사용)
- 메일 발송 추상화(`emailService`) — SES 또는 SMTP(nodemailer; MailHog/Mailpit/Gmail)
- OAuth 2.0 Device Authorization Grant (RFC 8628) — CLI·데스크톱 온보딩용, 웹에서
  승인/거부(`/oauth/device`)
- OAuth 2.1 인가 코드 + PKCE, 동적 클라이언트 등록 — 원격 MCP 커넥터용
  (`POST /api/oauth/register`·`/authorize`·`/token`, 동의 화면 `/oauth/authorize`).
  `/api/mcp` 가 인증 없는 요청에 `.well-known/oauth-protected-resource` 위치를 알려 준다

#### 서드파티 앱 연결

CLI·AI 클라이언트는 사용자의 비밀번호를 받거나 토큰을 직접 복사하게 하지 않고 연결할 수
있습니다. 클라이언트가 먼저 짧은 유효기간의 device code를 요청하고 이슈 트래커를 브라우저로
엽니다. 사용자가 로그인하면 승인 화면이 요청한 앱의 이름·게시자·검증 여부와 요청한 권한을
모두 보여 줍니다. 이 값들은 요청이 시작될 때 서버가 기록해 둔 스냅샷이며, URL 로 넘어온 값을
되비추지 않습니다. 사용자는 허용할 권한을 골라 승인하거나 거부합니다.

승인은 동의를 기록할 뿐입니다. 토큰은 클라이언트가 device code 를 교환할 때 발급되며, 사용자가
고른 권한만 담고, 단 한 번만 반환되며, 유한한 기간 뒤 만료됩니다.

클라이언트는 서버에 등록되어 있습니다. 배포가 공유 시크릿을 설정한 클라이언트는 **검증된 앱**
으로 매 호출마다 자신을 증명해야 하고, 그 외에는 승인 화면에 **검증되지 않은 앱**으로 표시되며
높은 권한 스코프(`issues:delete`·`webhooks:admin`·`triggers:admin`·`agents:admin`·
`config:admin`·`widget:admin`·`triggers:me`)는 요청 자체가 거부됩니다. `agents:jobs:update` 는 서버가 작업마다 발급하는 토큰 전용이라 사용자나 클라이언트가 요청할 수 없습니다. 알려진 `client_id` 문자열을 사칭해 관리 권한을 몰래
얻을 수 없습니다.

클라이언트에는 필요한 최소 권한만 부여하세요. 예를 들어 읽기 전용 보조 도구에는
`issues:read`, 댓글을 남기는 도구에는 `issues:read comments:write`를 사용합니다. 원본 토큰은
발급 시 클라이언트에만 한 번 전달되므로 OS 키체인이나 안전한 환경 변수에 보관하고 소스 코드에
넣지 마세요. device flow 로 발급된 토큰은 어느 클라이언트가 언제 동의를 받아 가져갔는지 함께
기록되며, 사용자는 언제든 **에이전트 관리**에서 회수할 수 있고 즉시 접근이 끊깁니다. 포함된
온보딩 CLI는 실제 device-flow 엔드포인트와 지원 클라이언트 연결 명령을 안내합니다.

### 사용자 / 프로필
- 본인 프로필 조회/수정 (`GET/PATCH /api/auth/me`): 이름·이메일·전화·로케일
  (`ko`/`en`/`ja`)·타임존·개인 웹훅·Slack DM 토글
- 비밀번호 변경(`/me/password`), 계정 삭제(`DELETE /me`)
- 프로필 사진 업로드 (S3 presigned PUT/GET)
- per-user 테마/모드/아이콘(`themeId`/`themeMode`/`iconId`), 변경 시 silent PATCH 동기화
- 프로필 > 설정: 로그인 후 첫 화면(대시보드·프로필·내 할 일·내 진행 중·이슈관리), 이슈 열기
  방식(자동·모달·페이지), 근무일
- PWA 설치 안내(`PwaInstallPrompt.vue`, 브라우저의 `beforeinstallprompt` 이벤트 기반)
- 마스터 권한: 사용자 목록/상세, 계정 생성·승인·비활성, 역할 변경, 팀 배정, 비밀번호
  강제 재설정
- **멤버 삭제 = 조직 내보내기/탈퇴(보관), 데이터 비파괴** — "삭제"는 계정 하드삭제가 아니라
  조직 멤버십을 보관(withdrawn) 처리한다. 담당/작성 이슈·댓글·활동로그는 보존되고,
  탈퇴 회원도 이슈 화면에서 "탈퇴한 회원"으로 이름이 표시·검색된다(아바타로 구분).
  여러 조직 소속이면 현재 조직에서만 내보내고, 마지막 조직이면 계정 로그인이 차단된다.
  복구·완전삭제(작업 기록이 0일 때만)는 **조직 설정 > 멤버 > 보관됨**에서.
  권한은 **master·owner 또는 platform_admin** 만(일반/리더 불가).
  엔드포인트: `DELETE /api/orgs/:orgId/members/:userId`(보관),
  `POST .../restore`(복구), `DELETE .../purge`(완전삭제, 흔적 0일 때만).

### 권한 / 역할
- 조직별 등급 `userRole`(master/leader/user) — 멤버십에 저장. 리더는 자기 프로젝트
  범위로 스코프, master는 조직 내 무제한
- 플랫폼 등급 `platformRole`(platform_admin/platform_user) — 조직 생성·보관·삭제 등.
  `platform_admin`만 부여 가능(master 불가)
- 조직 등급 `orgRole`(owner/member) — 조직 정보·slug·멤버 역할 변경은 owner, 마지막
  owner 강등 차단
- 미들웨어 가드: `requireRole`, `requireProjectAccess`, `requireScope`
- API 토큰 스코프(`api/src/config/scopes.js`): `issues:read|write|delete`, `comments:write`,
  `webhooks:admin`, `triggers:admin`, `agents:admin`, `config:admin`, `widget:admin`,
  `triggers:me`, `agents:jobs:update` (soft-delete 기본, hard-delete는 `issues:delete` 필요).
  `triggers:me` 는 본인 PC 에서 프롬프트를 실행하는 개인 트리거를 만드는 권한이라
  `triggers:admin` 과 분리되어 있고, `agents:jobs:update` 는 서버가 에이전트 작업 하나마다
  발급하는 단기 토큰이 갖는 권한으로 그 작업의 진행 보고만 허용한다

### 조직 (멀티테넌트)
- 생성(platform_admin) / 수정(이름·아바타 색·이미지) / 보관(가역) / 완전삭제
  (cascade, 배치 진행률 + S3 백업)
- slug 변경(owner) — 옛 slug 일정 기간 redirect
- 초대 — 메일(`/api/auth/invite`), slug 가입 링크(`/<slug>/signup`), slug 셀프 가입,
  owner의 기존 사용자 멤버 추가
- 내 멤버십(`/api/orgs/me`), 모든 `/api/manage` 요청에 `X-Org-Id` 헤더로 조직 전환
- **조직별 멤버 프로필** — 표시 이름·색·아바타를 조직마다 저장, 미설정 시 전역 프로필 폴백
- **조직별 등급** — `userRole`을 멤버십에 저장. 타 조직 가입 시 미지정이면
  `user`(전역 등급 비상속)
- **접근 모델 C** — 유효 접근 프로젝트 = (내 팀 소유 프로젝트) ∪ (명시 `projectIds`).
  `softOrgContext`가 사용자 `projectIds`를 이 합집합으로 확장. master/platform_admin 무제한

### 이슈
- 이슈 CRUD, 1단계 하위이슈(부모로 이동/분리), 댓글, 첨부, 태그
- 자동 코드: 최상위 `<PREFIX>-<n>`, 하위 `<부모코드>-<m>`; 삭제로 인한 번호 gap은 정상
- 다중 담당자, 단일 보고자, 워처, 시작/종료일, 우선순위, 상태, 유형, 카테고리, 추정 포인트
- 사용자 정의 상태/유형 옵션(색·정렬·완료 카테고리), 커스텀 필드 정의/검증
- 이슈 이동(다른 프로젝트로): PK 이동 + 하위이슈 동반 + 코드 prefix 재생성
- 링크/관계(blocks/duplicates 등) 역방향 조회(GSI1)·차단 목록, 멘션(`[[FON-123]]`)
  정/역방향 동기화
- 변경 제안(에이전트/사람이 직접 수정 대신 제안 → 승인/거부), 댓글 반응
- Defer/Resume(스누즈), Triage 인박스(`status=triage`)
- Jira 위키 마크업 → HTML, 인라인 이미지 업로드 리치 에디터. 편집기 모드 Rich / Markdown / Jira / HTML 전환
- 이슈 변경 이력과 시점 복원(`GET /issues/:projectId/:issueId/history`, `POST .../revert`)
- 리치 에디터에 Markdown을 붙여넣으면 제목·목록·표·링크·코드 블록을 서식 있는 내용으로 자동 변환
- 멱등성(`Idempotency-Key`), 낙관적 동시성(`ETag`/`If-Match`), 필드 프로젝션(`?fields=`),
  커서 페이지네이션
- 검색 DSL — `keyword` 안에서 `status:`, `assignee:`, 날짜 토큰 파싱

### 검색 / 통계 / 화면
- `GET /api/manage/issues/project/:projectId` — 프로젝트별 페이지 검색
  (`?all=true`로 전체 배열)
- `GET /api/manage/issues/search` — 크로스 프로젝트 페이지 검색
- 공통 쿼리 키: `keyword, assigneeId, type, priority, status, tag, sortBy,
  sortOrder, startBefore, endAfter, releaseId, parentId, includeSubIssues, …`
- `GET /api/manage/stats/dashboard` — 총계·우선순위별·프로젝트별 상태·담당자별·릴리스·긴급·최근
- `GET /api/manage/stats/sidebar` — 임박/지연/이번 주/미할당 + 담당자별 워크로드
- 태그: 목록·카운트 요약·삭제; 코드/약어 단축 조회(`/api/issues/:code`, `/api/projects/:prefix`)
- 빠른 검색 팔레트(`Cmd/Ctrl+K`, 사이드바 **빠른 검색** 버튼도 동일) — 이슈·문서·프로젝트·배포·구성원·
  메뉴·실행 명령을 한 입력창에서 검색. 이슈 코드(`APP-12`)는 네트워크 없이 즉시 이동,
  **숫자만**(`12`) 입력하면 코드 번호가 일치하는 이슈가 상위로, `>` 는 명령 모드(새 이슈·
  내 담당·라이트/다크·조직 전환), `d ` 는 문서 전용 검색, `키:값` 은 그 필터로 이슈관리 화면
  열기. 최근 항목은 브라우저별로 보관
- 검색 문법(빠른 검색·이슈관리 화면 공용): `status:`, `assignee:me`, `priority:`, `type:`,
  `tag:`, `release:`, `created:>7d`, `updated:<30d`, `due:<2026-12-31`,
  `blocked:true`, `deferred:true`
- 대시보드: 총계·이번 주 생성·마감 임박·지연·미할당·릴리스 카드, 프로젝트별 상태, 우선순위별
  미완료, 팀 워크로드, 오늘 진행 중, 마감 임박, 예정 릴리스, 최근 활동. 카드를 누르면 해당 이슈
  목록이 팝업으로 열린다
- 이슈관리(`/issues`): 서버 페이지 검색, 열 머리 필터(`HeaderFilter`), 이슈 상세는 모달 또는
  페이지(프로필 설정), 목록 아래 Excel(xlsx) 다운로드 — 이름이 들어가므로 사유를 받아 감사 로그에
  남긴다. 이슈 일괄 변경 API(`POST /issues/bulk`)는 있으나 웹 목록에는 일괄 변경 화면이 없다
- 타임라인(`/gantt`): 타임라인·달력 모드, 담당자별 묶기, 지연 이슈만 보기, 릴리스 막대(한 줄로
  접기/프로젝트별 펼치기), 공휴일·주말 표시, 막대 드래그로 일정 변경
- 배포관리(`/releases`): 전체·예정·진행 중·완료 탭, 카드별 lazy 로드, 배포별 공개 여부 설정
- 팀 워크로드(`/team`): 멤버별 이슈. 공개 화면에서는 잠금 안내만 보인다
- 에이전트 작업 관리(`/agents`), 알림 인박스(헤더 벨: 미읽음 표시·읽음 처리), 문서관리,
  사용자 프로필, 데스크톱 앱 다운로드(`/downloads`)

### 문서관리
- 조직 전체 공간(`org`)과 프로젝트별 공간. 공간 안에서 트리로 정리하고 드래그로 순서·부모를
  바꾼다(`POST /api/documents/docs/reorder`). 공간 사이 이동(`.../move`)
- 문서 코드(`DEV-1`, `ORG-3` 형식)로 공유 링크를 만든다(`GET /api/documents/code/:code`)
- 저장할 때마다 버전이 남고, 버전 목록·본문 보기·변경 diff·복원(`/versions`, `/restore`).
  백링크 조회(`/backlinks`)
- 댓글(수정·삭제), `@이름` 멘션 알림, 댓글 첨부, 문서 첨부. 문서에 좋아요/싫어요 반응
- 공개 범위 `org`/`team`/`private`(`team` 은 팀 선택), 태그, 문서 검색(`/docs/search`)
- 공개 프로젝트의 `org` 공개 문서는 로그인 없이 읽기 전용으로 열린다. 조직 공간은 공개되지
  않는다
- MCP 문서 툴·리소스·프롬프트로 에이전트가 읽고 쓸 수 있다
  (`list_docs`, `get_doc`, `create_doc`, `update_doc`, `list_doc_comments`, `add_doc_comment` 등)
- 문서 공간 단위 `.itk` 내보내기·가져오기는 [가져오기 / 내보내기](#가져오기--내보내기) 참고

### 일정 / 하루 할당량
- 이슈마다 작업시간(`workMinutes`, `1d` = 8h)이 있다. 담당자의 하루 작업시간 합이 조직의 **하루 할당량**
  (기본 8h, **조직 관리 › 근무일·공휴일**)을 넘으면 후순위 일정을 뒤로 미루고, 저장 전에 무엇이 어디로
  옮겨지는지 확인창으로 보여 준다
- 하루 용량은 사람마다 다르다: **프로필 › 설정 › 근무일**에서 근무 요일과 날짜별 휴무(전일·반일·반반일) /
  특근을 정하고, 마스터·리더·조직 관리자는 **사용자 관리**에서 멤버 것을 대신 지정한다. 조직 공휴일은
  [Nager.Date](https://nagerholidays.com/) 에서 연도별로 가져와 편집할 수 있다
- 미루는 순서는 우선순위가 낮은 것부터, 같으면 먼저 할당된 것부터. 진행 중·리뷰 중은 미루지 않는다.
  그날 여유가 있으면 시작일은 두고 종료일만 늘리고, 작업시간 총량은 그대로이며, 밀린 날도 넘치면 연쇄로
  미룬다. 밀린 이슈는 **타임라인**에 빨간 `+1d` 칩이 붙고 이력에 원인 이슈가 남는다
- 일정이 바뀌는 곳 어디서나 검사한다: 이슈 폼, 나에게 할당, **이슈관리** 담당자 메뉴, **타임라인** 막대
  드래그, **확장기능**(이슈트래커가 확인창을 띄운다)
- API: `POST /api/manage/workload/plan` 미리보기, `POST /api/manage/workload/apply` 적용. API 토큰
  요청(REST·MCP·트리거)이 하루를 넘기면 저장하지 않고 `409 WORKLOAD_CONFIRM_REQUIRED` 와 계획을 돌려준다.
  같은 요청에 `workloadConfirm: "apply"`(계획대로 미루고 저장) 또는 `"keep"`(초과한 채 저장)을 붙여
  다시 보내면 반영된다

```bash
# 첫 요청: 계획과 함께 거부
curl -X POST -H "Authorization: Bearer $IT_TOKEN" -H "Content-Type: application/json" \
  -d '{"projectId":"<id>","title":"긴급 수정","priority":"urgent","assigneeIds":["<user>"],
       "startDate":"2026-12-14","endDate":"2026-12-14","workMinutes":240}' \
  https://issues.example.com/api/manage/issues
# → 409 { error: { code: "WORKLOAD_CONFIRM_REQUIRED" }, data: { workload: { moves: [...] } } }

# 두 번째 요청: 같은 본문 + "workloadConfirm": "apply" → 201, 다른 이슈들이 밀린다
```

### 프로젝트 / 팀 / 릴리스
- 팀 CRUD·순서변경, 사용자-팀 매핑, 팀별 색상. **팀은 단일 조직 소속, 프로젝트는
  팀의 조직을 상속**
- 프로젝트 CRUD·순서변경(이름·약어·색·`webhookUrl`·업로드 한도·소속 팀), 생성자/변경자 기록
- 프로젝트 보관(soft, 가역) + 완전삭제(purge preview·배치 purge)
- 릴리스 CRUD, 이슈 묶음, 완료(`/complete`)
- **공개 프로젝트** — 프로젝트 설정의 `isPublicReadable` 를 켜면 로그인 없이 읽기 전용으로
  열린다: 이슈(`/<조직 slug>/public/<약어>`), 대시보드, 타임라인, 배포, 문서.
  `/api/public/*` 이 제공하며 비공개·없는 프로젝트는 똑같이 404. 배포는 `isPublic` 으로 표시한 것만,
  문서는 `org` 공개 범위인 것만 보이고, 익명 조회에는 담당자·보고자 필터가 없다. 팀 워크로드는
  잠금 안내만 나온다
- **비밀 프로젝트** — 프로젝트 설정의 `confidential` 를 켜면 서버가 이슈를 행 단위로 거른다
  (`issueVisibility.js`). master·platform_admin·조직 owner/admin 은 전부, 리더는 같은 팀 멤버가
  보고한 이슈, 그 외는 본인이 보고한 이슈만 본다. 보고자는 자기 이슈를 고칠 수 있고, 삭제는 프로젝트
  팀만 할 수 있다. 끄면 필터는 적용되지 않는다

### 고객지원 (CRM)
- 프로젝트 템플릿 `crm` — 티켓은 고객사(account) 없이 만들 수 없다. 처음 만들 때 분류와 상태를
  채우고, 이미 있는 것은 덮어쓰지 않는다
- 고객사·담당자 CRUD(`/api/manage/accounts`, 삭제는 master 만, 이슈가 참조하면 409),
  접수 화면의 연락처 역조회(전화번호·이름·이메일, `/api/manage/contacts/lookup`)
- 분류(taxonomy): 문의 채널·서비스 종류·접수유형·처리방법·원인. 조직이 편집하고(master),
  접수유형에 장애 집계(`isFault`), 처리방법에 이관 집계(`isTransfer`) 플래그를 둔다
- SLA: 접수유형별 첫 응답·해결 목표(분). `pausesSla` 가 켜진 보류 상태에서는 시계가 멈추고,
  완료에서 다시 열면 재오픈 횟수가 오른다. SLA 기록은 서버만 쓴다(`crmSla.js`)
- CRM 대시보드(`/api/manage/stats/crm`): 접수·해결·미해결·이관·장애율·평균 해결 시간·첫 응답과
  해결 SLA 준수율·재오픈율, 채널·서비스·고객사·대분류별 집계. 월별 CSV 내려받기
- 개발 이슈로 에스컬레이션(`POST /issues/:projectId/:issueId/escalate`): 담당자 이름·전화·이메일은
  개발 이슈에 넘어가지 않고 고객사 이름과 티켓 코드로만 식별한다. 티켓 본문은 `includeDescription`
  을 선택해야 복사한다. 티켓은 이관 상태가 되어 개발 이슈에 `blocks` 로 묶이고, 개발 이슈가 완료되면
  연결된 티켓 쪽에 알림이 간다
- 개인정보 마스킹: 목록 응답에는 담당자 이름·전화·이메일이 마스킹된 채(`홍*동`,
  `010-****-5678`, `gi*****@example.com`) 서버에서 내려간다. 단건 상세 조회, 마스킹 해제
  (`?reveal=1&reason=`), 내보내기는 사유가 필수이고 감사 로그에 남는다(`privacyAudit.js`)
- CRM 프로젝트의 `.itk` 내보내기·가져오기에는 고객사·담당자·SLA 기록이 함께 들어간다

### Git 연동
- 서비스 7종: GitHub, GitLab, Gitea, Gogs, Gitee, Bitbucket, Azure DevOps(`gitIntegration/providers/`).
  설정의 Git 연동 화면(`/settings/git`)에서 저장소·시크릿·토큰·대상 프로젝트를 등록한다(master)
- 웹훅 수신 `POST /api/git/:provider/webhook` 은 서명·토큰을 검증한다: GitHub·Bitbucket 은 HMAC
  `X-Hub-Signature-256`, Gitea·Gogs 는 HMAC 서명 헤더, GitLab·Gitee 는 시크릿 토큰 헤더,
  Azure DevOps 는 Basic 인증. 시크릿이 없으면 거부한다
- PR·MR, 커밋 메시지, 브랜치 이름에 이슈 코드(`APP-12`)가 있으면 이슈에 연결하고 활동 로그에 남긴다
  (`GET /api/git/refs`)
- `close/closes/closed`, `fix/fixes/fixed`, `resolve/resolves/resolved` + 이슈 코드가 있으면 상태 매핑에
  따라 이슈를 옮긴다. 매핑 키는 PR 열림·PR 병합·PR 닫힘·커밋 네 가지이고 비워 두면 옮기지 않는다
- 브랜치 이름 템플릿(`{code}`·`{slug}`·`{type}`, 기본 `{code}-{slug}`)과 이슈에서의 브랜치 생성
  (`POST /api/git/integrations/:id/branch`). 토큰이 필요하다. Azure DevOps 를 뺀 6종이 구현하고
  Azure DevOps 는 지원하지 않는다. 설정한 상태로 바뀔 때 자동으로 만들게 할 수도 있다(`autoBranchStatus`)
- 토큰을 등록하면 연결한 PR 에 "Linked to issue …" 댓글을 남긴다(제공자별 best-effort)
- 이슈 화면에 연결된 PR·커밋·브랜치(`GitRefSection`)가 보이고, 데스크톱 앱에 연결하면 로컬 저장소의
  브랜치 상태와 Git 그래프·diff 를 볼 수 있다
- DynamoDB·PostgreSQL 저장소 모두에서 동작한다. 단독버전(Standalone)에서는 화면이 숨겨진다

### 가져오기 / 내보내기
- `.itk` 는 브라우저가 만들고 여는 zip 파일이다(`manifest.json` + `data/*.json` + `files/`). 파일 내용은
  API 본문 한도를 피해 조각으로 올린다
- 네 단위: 이슈 한 건(`GET /issues/:projectId/:issueId/export`), 프로젝트(이슈·배포·설정, CRM 포함),
  문서 공간, 조직 전체(`/api/manage/transfer/{issues,projects,docs,org}/*`). 프로젝트·문서 공간은 master·리더,
  조직은 master 이면서 조직 owner/admin
- 가져오기 전에 미리보기로 검증 결과를 보여 주고, 파일 속 사람은 현재 구성원과 짝짓고(`mapping.users`),
  상태·유형·우선순위·해결상태·커스텀 필드 값은 이쪽 값으로 매핑한다
- 프로젝트·문서 공간 가져오기는 조각 단위로 진행하다 멈춰도 이어서 할 수 있고(`resume`), 프로젝트·문서 공간·조직
  가져오기는 이번 가져오기로 만든 것만 되돌릴 수 있다(`abort`, 화면의 "되돌리기")
- 내보낼 때 개인정보는 이름만·이름+이메일·익명 중에서 고르고, 사유가 감사 로그에 남는다
- 이슈 한 건은 `.itk` 외에 PDF 로 내보낼 수 있고, 이슈 목록은 Excel(xlsx)로 내려받는다
- 다른 이슈 트래커의 파일을 읽는 가져오기는 없다. `.itk` 만 가져온다

### 상태 / 유형 / 커스텀 필드 설정
- 상태 옵션 CRUD·순서변경(`/config/statuses`) — 색·정렬·완료 카테고리
- 이슈종류 옵션 CRUD·순서변경(`/config/types`)
- 커스텀 필드 정의 CRUD(`/config/custom-fields`)
- 업로드 한도 메타(`/config/upload-limit`), 관리자 사용량(`/admin/usage`)

### 감사 / 활동 로그
- 사용자·조직·프로젝트·팀·상태·이슈종류 이벤트 기록, 각 이벤트에
  `orgId`·`actor`·`ip`·`userAgent` 포함
- 이슈 단위 활동 로그(이벤트 소싱) — 이슈/프로젝트 타임라인
- **조직 격리** — `orgId` 기준 해당 조직 이벤트만 노출, 조직 비귀속 이벤트(로그인 등)는
  멤버 기준 표시
- 조회 API: 전역(master), 조직별(owner/platform_admin), 사용자별, 본인
- CSV 내보내기 — 로컬타임, 최대 1,000건

### 알림
- 인앱 큐 — 이슈 생성/수정/배정/상태/워처/릴리스, 댓글, 멘션; 목록 / 미읽음 수 / 읽음
- Google Chat 웹훅 — 프로젝트별(`webhookUrl`) 카드 푸시
- Slack DM — `SLACK_BOT_TOKEN` + 사용자 `slackUserId` 연동 시, `slackNotifyEnabled`로 토글
- 개인 웹훅 — 사용자 `webhookUrl`로 본인 관련 이벤트 푸시
- Chatto 개인 알림 — 프로필에 서버 주소·봇 토큰·방 ID 를 넣으면 ConnectRPC `CreateMessage`
  로 한 줄 텍스트를 보낸다(`chattoNotifyEnabled` 로 토글, 토큰은 서버에만 보관)
- 메일 — 이메일 템플릿 24종(가입·승인·비밀번호 재설정·초대, 이슈 생성/수정/삭제/배정/멘션/댓글/링크,
  문서 댓글/멘션, 배포, 첨부, 에이전트 점검·보고)을 이메일 템플릿 설정 화면(`/settings/email-templates`, 조직 owner)에서 조직별·언어별
  (ko/en)로 고치고, 템플릿별 사용 여부를 끄고, 미리보기와 테스트 발송을 한다
  (`/api/manage/config/email-templates`). 조직 언어(`emailLang`)로 발송 언어가 정해진다
- 메일 전송은 SES 또는 SMTP 중 런타임에 고른다. 플랫폼 관리자가 전송 방식과 SMTP 접속 정보를 저장하며
  (`/api/manage/config/mail-transport`, SMTP 비밀번호는 암호화 저장), 저장값이 없으면 `MAIL_TRANSPORT`·`SMTP_*` 환경변수를
  따르고 둘 다 없으면 발송하지 않고 로그만 남긴다. 조직별 SMTP 설정은 없다

### 프로젝트 웹훅 / 트리거
- 프로젝트 웹훅(`webhookService`) — 프로젝트 단위 등록/삭제; 이벤트:
  `issue.created/updated/deleted`, `comment.added`, `release.completed`,
  `issue.linked/unlinked/unblocked`
- 트리거(`triggerService`, master) — 멀티 프로젝트, 시크릿 서명, 전송 이력, 테스트
  발사. 이벤트는 웹훅 이벤트에 `release.created/updated/deleted`, `attachment.added/removed`,
  `agent.risk_detected`, `agent.report_ready` 가 더해진다. 필터 조건(예: `attachment.mime`)을 둘 수 있다
- 트리거 전달 방식: 웹훅(출력 어댑터 `tracker-v1`, `slack`, `discord`, `google-chat`, `chatto`,
  `custom`), 이메일(수신·참조·제목·본문, `{{변수}}` 치환), 에이전트(아래 개인 트리거)
- 요청 호스트 검사와 분당 전송 한도(`TRIGGER_RATE_LIMIT_PER_MIN`, 기본 60)가 적용된다

### 개인 트리거
- 사용자가 자기 규칙을 만든다(`/api/manage/triggers/me`, 토큰 스코프 `triggers:me`, 화면 `PersonalTriggerPanel`).
  이슈·배포 같은 이벤트가 필터에 맞으면 서버가 작업(job)을 소유자의 큐에 넣는다
- 서버는 사용자의 PC 에 접근할 수 없으므로 데스크톱 앱이 작업을 가져가(`claim`) 로컬 에이전트로 실행하고
  진행을 보고한다(`PATCH /triggers/me/jobs/:id`)
- 안전 장치: 소유자의 현재 역할·프로젝트 접근을 작업을 만들 때와 가져갈 때 두 번 확인하고, 가져간 작업은
  5분 임대를 갱신해야 유지되며, 보고가 끊기면 실패로 닫고 다시 실행하지 않는다. 에이전트의 쓰기가 다시
  트리거를 일으키는 연쇄는 깊이 3 으로 막고, 규칙별 쿨다운(기본 6시간)이 있다. 대기 작업은 7일 뒤 만료된다
- 프롬프트(최대 8000자), 실행기, 권한 모드, 모델, 같은 이슈의 기존 세션 이어가기를 규칙마다 정한다

### 확장기능
- **확장기능** — `조직 관리 > 확장기능`(소유자·관리자)에서 매니페스트 1개 + 단일 파일 HTML 페이지들을 설치한다.
  사용 대상(팀·사용자)·대상 프로젝트를 설치 설정에서 정하고, 대상자에게는 사이드바
  **확장기능** 섹션에 메뉴가 생긴다. 페이지는 `srcdoc` + sandbox iframe(같은 출처 아님, CSP 로 외부 호출 차단)에서 돌고
  API 는 본체가 브리지로 대신 호출한다(`/api/plugins/*`).
- 에이전트는 MCP 프롬프트 `convert-to-plugin` 으로 HTML 아티팩트를 변환하고 `install_plugin` 으로 올린다 — 결과는
  대기 설치이고 관리자가 승인해야 켜진다. 샘플은 `조직 관리 > 확장기능` 화면의 "샘플과 매니페스트 형식"에서 받는다(소스 `web/src/plugins-host/samples/design-request/`).

### 사이트 위젯
고객사 관리페이지에 **스크립트 한 줄**을 넣으면 그 화면에서 바로 이슈를 접수받는다.
`widget.js` 는 **복사해 넣는 파일이 아니라 트래커가 서빙하는 주소**다 — 트래커를 업데이트하면
고객사 페이지의 위젯도 같이 최신이 된다.

**1) 위젯 발급** — `조직 관리 > 사이트 위젯`(소유자·관리자)에서 만든다.
- **프로젝트** — 이 위젯으로 들어온 이슈가 쌓일 곳 (하나)
- **허용 오리진** — 위젯을 심을 페이지의 오리진을 **정확히** 적는다. 와일드카드는 없다.
  `https://admin.example.com`, 개발 중이면 `http://localhost:3000` 처럼 포트까지.
  목록에 없는 사이트에는 토큰을 발급하지 않는다(키를 베껴 가도 소용없다).
- **기본 유형·우선순위·태그**, **URL 규칙**(쿼리 무시 / 경로의 ID 접기)
- 저장하면 키(`wk_…`)와 **설치 스니펫**이 나온다.

**2) 관리페이지에 설치** — `</body>` 앞에 붙인다.
```html
<script src="https://issue.example.com/widget.js" data-key="wk_..." async></script>
```
`src` 는 **이 트래커의 주소**다.
- 운영: `https://<트래커 도메인>/widget.js`
- 개발(`yarn dev` 또는 docker compose): `http://localhost:5173/widget.js`

**3) 사용** — 오른쪽 아래 버튼을 누르면
- 처음이면 트래커 동의 팝업으로 로그인한다(조직 멤버만, 권한은 이슈 읽기·등록·댓글, 30일).
- 이 페이지에 **내가 작성·담당·구독한 이슈가 없으면** 바로 등록 폼이 열린다. 제목·내용·우선순위·
  유형을 받고, 현재 URL·화면 제목·창 크기·브라우저는 자동으로 붙는다.
- **스크린샷은 눌러서 넣는다** — `영역 지정`(드래그로 범위 선택)이나 `전체 페이지`(스크롤 포함).
  `파일 첨부` 로 로그 같은 파일도 같이 올린다(하나에 5MB, 최대 5개). 넣은 스크린샷은 본문에도
  바로 들어가므로 그 아래에 설명을 이어 쓰면 된다.
- 있으면 목록이 먼저 뜬다(상태·해결상태·내 관계). 행을 누르면 상세 — 본문·첨부·**댓글 작성**.
- 다시 방문했을 때 내 이슈가 완료로 바뀌었으면 버튼에 표시가 붙고, 열면 안내가 보인다.
- 목록 아래에 지금 누구로 쓰고 있는지 나온다. **로그아웃**은 그 자리에서 — 브라우저에서 지우는
  것으로 끝내지 않고 발급된 토큰까지 폐기하므로, 공용 PC 에서 계정을 바꿔도 뒤가 남지 않는다.

**스크린샷에 표시하기.** 첨부 목록의 연필 아이콘을 누르면 편집기가 **창 전체로** 열린다. 어디가
문제인지 글로 적는 것보다 사각형 하나가 빠르다.
- 이미지 위를 **끌면 빨간 사각형**이 그려진다. 여러 개 그려도 된다.
- 사각형은 **끌어서 옮기고**, 오른쪽 아래 손잡이로 **크기를 조절**하고, 모서리의 × 로 지운다.
- 상단 아이콘은 **되돌리기**와 **모두 지우기**.
- **적용**하면 표시가 이미지에 그대로 구워진다 — 트래커·메일·내보내기 어디서 봐도 같은 그림이고,
  받는 쪽이 사각형을 따로 해석할 필요가 없다. 표시 없는 원본은 남지 않으며, 본문에 들어가 있던
  이미지도 표시된 것으로 바뀐다.

**가릴 것은 캡처 전에 가린다.** 화면에 개인정보가 있으면 그 요소에 `data-it-mask` 를 붙인다 —
스크린샷에서 통째로 빠진다.
```html
<td data-it-mask>010-1234-5678</td>
```

**호스트 페이지에서 다룰 수 있는 것** (`window.ItWidget`)
```js
ItWidget.open()                               // 버튼 없이 열기
ItWidget.open(myReportButton)                 // 우리 버튼 아래에 붙여서 열기
ItWidget.close()
ItWidget.setContext({ tenant: 'acme', build: '2026.09.1' })  // 모든 제보에 함께 기록
ItWidget.mask('.customer-phone, .ssn')        // 마크업을 못 고칠 때 선택자로 가리기
```

**데스크톱 앱에서** 이 관리페이지를 열었다면(`조직 관리 > 사이트 위젯`의 "데스크톱에서 열기"),
상세 화면의 **에이전트와 대화**로 페이지·이슈 컨텍스트를 로컬 에이전트 대화창에 채울 수 있다.
프롬프트는 채워지기만 하고 전송은 사용자가 한다.

**동작 메모**
- 패널은 트래커 오리진의 iframe이다 — 토큰이 고객사 페이지에 남지 않고, 그쪽 XSS 로 새지 않는다.
- 캡처는 `modern-screenshot`(SVG foreignObject). 교차 오리진 이미지·웹폰트는 안 그려질 수 있다.
  화면을 알아보는 용도이므로 등록 전 미리보기에서 확인하고 빼거나 다시 찍으면 된다.
- 위젯이 만든 이슈도 알림·활동로그·트리거가 평소와 똑같이 동작한다.
- DynamoDB·PostgreSQL 저장소 모두에서 동작한다. 단독버전(Standalone)에서는 숨겨진다.

### 첨부파일
- S3 presigned PUT/GET + multipart 직접 업로드, 에디터 인라인 이미지
- 파일별 메타, 파일 수 상한, 프로젝트별 크기 한도(기본 3MB ~ `MAX_UPLOAD_MB`, 기본 50MB)

### 에이전트 / MCP (AI 연동)
- 봇(에이전트) 계정 생성/목록/비활성(`/api/auth/agents`, master). 새 에이전트 토큰을 만들면 그 토큰으로
  에이전트를 연결하는 방법(MCP 주소, 헤더, OAuth)을 함께 보여 준다
- 에이전트 매니페스트·쿼터·가이드·프롬프트·컨텍스트(`/api/agent/*`)
- 인텐트 카탈로그 + 단일 디스패처(`/api/agent/intents`) — `summarizeProject`,
  `triageInbox`, `updateIssueFields`, 실행 추적(run) + 되돌리기
- 레이트 리밋(분당 human 600 / agent 300) + 월별 호출 미터
- MCP HTTP 전송(JSON-RPC 2.0, `POST /api/mcp`, Bearer 인증) — tools, resources
  (이슈·프로젝트), prompts(triage-issue, release-notes, summarize-thread)
- **AI 업무 운영 에이전트(AIW)** — 플로팅 에이전트 버튼·이슈 화면·빠른 검색에서 자연어로
  질문합니다. 현재 조직을 대상으로 검색·이동을 수행하고, 답변은 Markdown으로 렌더되며
  대화는 브라우저에 보관됩니다.
- **승인 우선 변경** — 에이전트의 쓰기 작업은 저장된 제안으로만 만들어집니다. 사람이
  승인·거부하기 전에는 데이터가 바뀌지 않습니다. 실행(run)은 계획·도구 호출·결과·승인자와
  활동 로그의 `actorRunId`를 남기고, 적용한 실행은 dry-run 되돌리기 미리보기를 지원합니다.
- 내장 업무 인텐트: 이슈·프로젝트·조직 요약, 의미 기반 이슈 검색·관련 이슈 찾기, 위험·블로커
  점검, 트리아지, 주간 보고, 작업 현황, 이슈 쪼개기 제안, 이슈 생성, 필드 변경. 예약 점검은
  읽기 전용이며 `agent.risk_detected` / `agent.report_ready` 트리거를 보낼 수 있습니다.
- API는 모델 사용량, 도구/스코프 권한, 실행 한도, 가이드·프롬프트·동적 컨텍스트를 제공합니다.
  로컬 코딩 에이전트 작업은 데스크톱 앱을 통해 이용할 수 있습니다.
- 서버 모델: `AI_PROVIDER=cloud`(기본, Anthropic API)에 `ANTHROPIC_API_KEY` 를 두면 켜지고, 모델·길이·
  추론 강도는 `AI_MODEL`·`AI_MAX_TOKENS`·`AI_EFFORT` 로 정한다(`services/modelProvider/`). 실행 한도는
  `AI_RUN_TOKEN_BUDGET`(기본 20만 토큰)·`AI_RUN_MAX_STEPS`(기본 12). 모델 설정이 없으면 AI 진입점이 숨겨진다
- 토큰 사용량은 호출마다 조직·사용자·월 단위로 집계한다(`aiUsageService`). 과금·크레딧 차감은 없다
- 도구 권한은 읽기 / 쓰기 / 외부 전송 세 종류로 분류해 권한 화면에 보여 주며(`toolScopeService`), 외부로
  데이터가 나가는 도구는 명시적 승인을 요구한다
- 데스크톱 앱의 로컬 에이전트와 서버 사이는 릴레이(`/api/agent/relay`, `RELAY_AGENT_ENABLED=true` 일 때만
  열림)를 거치고, 명령·이벤트는 AES-256-GCM 으로 암호화되어 서버는 내용을 복호화할 수 없다
  (`protocol/README.md`). 서버는 라우팅·권한 확인·용량 집계·30일 보관만 맡는다

#### AIW 동작 흐름과 안전 경계

1. **맥락을 포함해 질문합니다.** 플로팅 버튼·이슈·빠른 검색에서 에이전트를 열면 클라이언트는
   현재 화면·프로젝트·이슈 코드를 보내고, 서버는 활성 조직·호출자의 권한·팀 지침·개인 지침을
   더합니다. 활성 조직 밖의 데이터는 검색할 수 없습니다.
2. **조회하고 이동을 제안합니다.** 일반 질문은 읽기 전용입니다. 모델은 제품과 같은 인텐트
   카탈로그·이슈 필터 규칙을 사용하며 화면/필터 이동을 제안할 수 있지만, 실제 이동은 사람이
   수락해야 합니다. 읽기만 한 실행도 도구 호출·토큰 사용량·결과·오류를 포함한 run으로 남습니다.
3. **변경 요청은 미리보기로 만듭니다.** 사용자가 쓰기 작업을 명시적으로 허용하기 전에는
   쓰기 인텐트를 사용할 수 없습니다. 허용 뒤에도 AIW는 dry-run만 실행하고 미리보기와 함께
   수정 불가능한 제안을 저장합니다. 모델에는 실제 쓰기 경로가 주어지지 않습니다.
4. **사람이 결정하고 이력이 남습니다.** 승인은 저장된 제안 그대로만 적용하고, 거부는 아무것도
   적용하지 않습니다. 활동 로그의 행위자는 승인한 사람으로 유지되며 run id가 AIW 실행과 모든
   적용 이벤트를 연결합니다. 되돌리기도 먼저 미리보기합니다. 이슈 트래커 밖으로 데이터를 보낼
   수 있는 도구는 권한 화면에서 별도로 분류하고 명시적 승인을 요구합니다.

브라우저에서는 설정된 서버 모델이 이슈 트래커 데이터를 다룹니다. 선택 사항인 데스크톱 앱
**Simple Issue Tracker** 로 로컬 코딩 에이전트 작업을 이용할 수 있습니다. 서버 모델과
데스크톱 앱이 모두 없으면 AI 진입점은 제공하지 않습니다.

### 데스크톱 앱 — Simple Issue Tracker
- 선택 사항이며 macOS·Windows 를 지원합니다. 소스는 `app/`(Tauri v2 + Rust), 설치 파일과 업데이트는
  [`TypoStudio/issue-tracker-desktop` 릴리스](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest)에서 받습니다. 조직 owner가 **조직 관리**에 다운로드 링크를
  등록하면 다운로드 화면에도 보입니다.
- **Windows 설치 안내(처음 쓰는 분용, 화면 포함)**: [guides/install-windows.ko.md](guides/install-windows.ko.md) —
  설치, 서버 주소 추가, 단독버전 켜기와 Visual C++ 재배포 가능 패키지 설치까지 단계별로 설명합니다.
- 앱에 이 Issue Tracker 서버 주소를 추가하고 앱의 탭에서 로그인합니다. 앱 창은 페어링 없이 같은 컴퓨터의
  에이전트에 연결되므로, 로컬에 설정한 코딩 에이전트를 매핑한 체크아웃에서 돌릴 수 있고 완료 작업과 승인
  요청은 웹 앱에 표시됩니다. 일반 브라우저에서도 한 번 페어링("이 컴퓨터 연결")하면 이 컴퓨터의 에이전트를 씁니다.
  설치된 에이전트가 없으면 조직 문서의 **AI 에이전트 설치 안내**에서 설치 방법을 볼 수 있습니다.
- **단독버전(Standalone)** 은 서버 없이 쓰기 위한 앱의 추가기능입니다. 앱이 패키지(`server/`:
  API + 내장 Postgres + 웹)를 내려받아 `127.0.0.1` 에서 실행합니다. 로그인 화면이 없고, 이슈·문서·첨부는
  그 컴퓨터에만 저장됩니다.
- **직접 기능 고치기(소스 설치):** 단독버전 화면의 **기능 수정 가능하게 설치**는 릴리스 패키지 대신 이 저장소의
  체크아웃으로 단독버전을 빌드해 실행합니다. 앱이 저장소를 받아 전용 작업 브랜치를 만들거나, 이미 있는 폴더를
  연결합니다. 작업 브랜치 이름은 앱 0.3.17 부터 **고급**에서 정하고, 설치한 뒤에는 더보기의 **작업 브랜치 바꾸기**로 바꿉니다. IST 프로젝트를 만들어 두고, 그 프로젝트에서 **에이전트 작업** 상태로 옮긴 이슈는 그 체크아웃에서 일하는
  코딩 에이전트에게 넘어갑니다. 작업마다 먼저 데이터를 백업합니다. **소스 업데이트**는 공식 `main` 을 병합하고(고친
  내용은 원래 소스와 따로 저장되고, 업데이트는 되돌릴 수 있습니다), **패키지로 돌아가기**로 릴리스로 돌아갑니다
  (`app/src-tauri/src/base/standalone/source/`, `app/src-tauri/src/tracker/source.rs`)
- **에이전트 자동 탐지:** 설치된 코딩 에이전트 CLI(Claude Code, Codex CLI, Gemini CLI, Aider, Cursor Agent,
  GitHub Copilot CLI 등)와 로컬 모델 서버(Ollama, LM Studio, llama.cpp, Jan, LocalAI)를 찾아 실행기로
  등록한다(`app/src-tauri/src/base/runtime/runners.rs`). 직접 지정하는 실행기도 추가할 수 있다
- **내장 로컬 모델:** 카탈로그 또는 Hugging Face 의 GGUF 채팅 모델을 내려받아 앱이 로컬 서버로
  띄운다. 이 컴퓨터에 이미 있는 GGUF 파일도 쓸 수 있다(`base/localmodel/`). Hugging Face 전체에서 검색하고
  LoRA 어댑터를 쓸 수 있으며, 작업 폴더를 고른 대화에서는 대화의 권한 모드에 따라 그 폴더의 파일을 읽고 찾고
  고친다(`base/runtime/toolhost/folder.rs`)
- **승인 요청:** 에이전트가 도구 권한을 요청하면 앱이 요청을 저장해 두고 웹 앱에서 허용·거부한다.
  응답이 올 때까지 대기하며, 쓰기·실행 도구는 이 컴퓨터에서 먼저 허용하지 않으면 브라우저에서 승인할 수 없다
- **자동 판단 모드:** 대화 모드를 **자동 판단**·**묻지 않음**으로 두면 필드 변경·댓글·이슈 생성·작업 시작 같은
  일상적인 이슈 작업은 묻지 않고 실행한다. 서버가 도구와 인텐트마다 위험도를 표시하고(`_meta.risk`,
  `toolScopeService`), 삭제·계정·설정·외부 전송은 계속 묻는다(**묻지 않음**에서는 거부)
- **작업 폴더와 로컬 git:** 프로젝트를 로컬 체크아웃 폴더에 매핑해 그 폴더에서 에이전트를 실행하고,
  이슈별 브랜치 상태와 Git 그래프·diff 를 웹 앱에 보여 준다
- **단독버전에서 숨기는 화면:** 로그인·가입·비밀번호 재설정, 앱 다운로드, Git 연동·사이트 위젯·이메일 템플릿
  설정, 공개 프로젝트 화면. 메일이 필요한 기능과 여러 사용자를 전제로 한 기능도 가린다
  (`web/src/router/index.ts`, `server/README.md`)

### 테마 / 아이콘 (플러그인)
- 테마(`public/themes/<id>.css`)·아이콘 팩(`public/icons/<id>.json`) 카탈로그를
  `public/manifest.json`이 정의
- 서버는 per-user `themeId`/`themeMode`/`iconId`만 저장·검증, 프론트 우선순위:
  프로필 DB → localStorage → manifest 기본 → 하드 fallback; `bootstrapTheme`로
  깜빡임 없는 초기 적용

### 온보딩 / Swagger
- 최초 가입자 부트스트랩(`seedFirstUserService`) — 조직 + 샘플 프로젝트/릴리스/이슈.
  새 조직을 만들 때도 동일하게 시드됨
- 가이드 문서(`seedGuideDocs`) — 샘플 프로젝트의 문서로 사용 설명서 11쪽
  (목차·빠른 시작·이슈 관리·빠른 검색과 검색 문법·화면 읽는 법·문서관리·AI 에이전트·
  알림/자동화·조직/권한·API/MCP·설치와 운영) 생성. 샘플 프로젝트를 지우면 함께 정리됨
- Swagger UI `/api/docs`, 스펙 `/api/docs.json`(`src/docs/swagger.js`에 수기 정의)

## (선택) AWS Lambda 배포

단독설치에는 전혀 필요 없습니다. 관리형 AWS 호스팅을 원할 때만, 저장소가 제공하는
템플릿으로 Lambda + API Gateway + CloudFront + S3 + DynamoDB를 한 번에 올리는
cross-account 배포 스크립트를 씁니다.

### 사전 준비

- AWS CLI v2 (`aws --version`)
- Node.js 20 이상, `yarn`, `npm`
- Serverless Framework v4 (`npm i -g serverless` 또는 `npx serverless`)
- 배포할 AWS 계정 자격증명 — `aws configure --profile <name>`
- IAM 권한: `lambda:*`, `apigateway:*`, `cloudfront:*`, `dynamodb:*`, `s3:*`,
  `iam:PassRole` 및 `iam:CreateRole/PutRolePolicy`,
  `secretsmanager:CreateSecret/GetSecretValue/DescribeSecret`, `cloudformation:*`

### 한 번에 배포

```bash
cp deploy.example.sh  deploy.sh          # 스크립트 작업 사본
cp deploy.example.env deploy.acme.env    # 임의 이름
$EDITOR deploy.acme.env                  # 아래 항목 채우기
./deploy.sh deploy.acme.env
```

첫 배포는 약 10–15분(CloudFront 전파). 두 번째부터는 빠릅니다. 모두 idempotent —
재실행해도 안전합니다.

### config 항목

| 변수 | 필수 | 설명 |
|------|:--:|------|
| `AWS_PROFILE` | ✓ | AWS CLI 프로필명 |
| `AWS_REGION` | ✓ | 예: `us-east-1` |
| `STAGE` | ✓ | Serverless stage (`prod`, `staging` 등) |
| `AWS_ACCOUNT_ID` | 권장 | 다른 계정 실수 방지 가드. 다르면 abort. |
| `BUCKET` | – | 단일 S3 버킷. 미지정 시 `issue-tracker-<AWS_ACCOUNT_ID>`. 내부 폴더: `front/`(웹), `upload/`(파일) |
| `GOOGLE_CLIENT_ID` | – | 비우면 로그인 화면에서 Google 버튼/구분선 숨김 |
| `GOOGLE_CLIENT_SECRET` | – | 데스크탑 앱 로그인(인가 코드 교환)에만 필요. 웹 로그인과 동일한 OAuth 클라이언트. 비우면 데스크탑 앱에서만 Google 버튼 숨김 |
| `CLOUDFRONT_DISTRIBUTION_ID` | – | 기존 distribution 재사용 시 지정. 미지정 시 자동 생성 후 `.deploy-state/`에 캐시. |
| `FRONT_URL_OVERRIDE` | – | 커스텀 도메인 (ACM + CF alternate domain 직접 설정 후) |

### 배포 스크립트가 하는 일

1. `aws sts get-caller-identity`로 계정 확인 (가드)
2. `JWT_SECRET` 자동 생성 → AWS Secrets Manager `issue-tracker/<STAGE>/jwt-secret`에 저장 (재배포 시 재사용)
3. 필요한 DynamoDB 테이블 생성 + S3 단일 버킷 생성 (`front/`+`upload/` 폴더로 분리, 퍼블릭 차단)
4. API 1차 배포 (`FRONT_URL=*`) → API Gateway endpoint 추출
5. CloudFront distribution 생성(OAC, S3 + API GW origin, SPA fallback) 또는 재사용
6. 업로드 버킷 CORS = CloudFront 도메인
7. API 2차 배포 (`FRONT_URL=<cf>`)
8. `web/.env.production` 작성 → `yarn build` → S3 sync → CloudFront invalidation

### 커스텀 도메인 (선택)

CloudFront 자동 생성은 기본 인증서(`*.cloudfront.net`)를 씁니다. 커스텀 도메인은:

1. ACM (us-east-1)에서 인증서 발급
2. CloudFront에 alternate domain + 인증서 연결
3. Route 53/DNS에 CNAME 추가
4. `deploy.<acme>.env`에 `FRONT_URL_OVERRIDE=https://issues.example.com` 추가
5. `./deploy.sh deploy.<acme>.env` 재실행 → API CORS, 업로드 CORS, 프론트 빌드가 새 도메인으로 갱신

### 롤백 / 운영 메모

- API: `cd api && serverless rollback --stage <stage>`
- 프론트: 이전 `dist/`을 다시 `aws s3 sync ... --delete` 후 invalidation
- DynamoDB: PITR 켜진 테이블은 콘솔에서 시점 복원
- JWT secret 회전: Secrets Manager `issue-tracker/<STAGE>/jwt-secret` 값 갱신 → API 재배포

### 보안 체크리스트

- [ ] `JWT_SECRET`은 Secrets Manager에서 자동 관리
- [ ] S3 버킷은 모두 퍼블릭 차단 (스크립트 자동)
- [ ] CloudFront → S3는 OAC만 허용 (스크립트 자동)
- [ ] CloudFront viewer는 `redirect-to-https` (스크립트 자동)
- [ ] `deploy.*.env` / `deploy.sh` 작업 사본은 `.gitignore` 처리 — 커밋 금지

## 개발

저장소 구성:

- `api/`: Express 백엔드. 일반 Node 서버 또는 Lambda 핸들러로 실행. DynamoDB·PostgreSQL 리포지토리가 하나의 인터페이스 뒤에 있습니다.
- `web/`: Vue 3 + Vite + TypeScript + Pinia 프론트엔드. 테마·아이콘 팩은 `web/public/` 아래 플러그인.
- `app/`: 데스크톱 앱 Simple Issue Tracker(Tauri v2 + Rust). 설치 파일은 `TypoStudio/issue-tracker-desktop` 에서 배포합니다.
- `server/`: 단독버전(Standalone) 서버 패키지. `TypoStudio/issue-tracker-standalone` 에서 배포합니다.
- `cli/`: 온보딩 CLI(OAuth 디바이스 플로). `web/dist/agent/cli.tgz` 로 빌드되며 npm 에 올리지 않습니다.
- `docker-compose.yml`: 전체 로컬 스택(web, api, DynamoDB Local 또는 PostgreSQL, Silo, Mailpit).
- `docker-compose.prod.yml` / `docker-compose.coolify.yml` / `docker/`: ghcr.io 이미지를 쓰는 Docker·Coolify·Railway 운영 배포([안내](docs/public/deploy-docker.md)). `docker-compose.build.yml`, `docker-compose.coolify.build.yml` 은 저장소에서 직접 빌드하고, `docker/publish-images.sh` 는 이미지를 게시합니다.
- `deploy.example.sh` / `deploy.example.env`: 선택적 AWS 배포 템플릿.

### 데스크톱 앱과 Ari Base

데스크톱 앱(`app/`)은 [Ari Base](https://github.com/TypoStudio/ari-base)의 포크입니다. Ari Base 는 내 컴퓨터의 AI 에이전트와 대화하는 데스크톱 앱 템플릿이고, 이 저장소는 그 위에 이슈트래커 기능만 얹습니다. 방향은 한쪽입니다. Ari Base 가 업스트림입니다.

- **Ari Base 에서 오는 것(에이전트 관련 기능 전부):** 에이전트 대화, 실행기 탐지와 계정·모델 설정, 권한 승인 창, 작업 폴더, 내장 로컬 모델, 앱 도구의 MCP 제공, 창·트레이·메뉴, 저장소, 자동 업데이트와 서명·배포 도구. 위치는 `app/src/base/`, `app/src-tauri/src/base/`, `packages/agent-client/`, `packages/agent-ui/`, `protocol/`(`protocol/tracker/` 제외), `scripts/`.
- **이 저장소 것(이슈트래커 기능):** 서버 연결과 로그인, 브라우저 연결, 로컬 git, 개인 트리거 작업 등. 위치는 `app/src/tracker/`, `app/src-tauri/src/tracker/`, `protocol/tracker/`, 그리고 `server/`·`web/`. 전체 목록은 `fork-owned.txt` 에 있습니다.
- **데스크톱 앱의 에이전트 기능은 Ari Base 소스를 가져와 반영해야 들어옵니다.** 이 저장소에서 따로 만들지 않습니다. Ari Base 에 추가되거나 고쳐진 에이전트 기능을 앱에 넣으려면, 데스크톱 작업에 앞서 아래 명령으로 Ari Base 를 먼저 병합합니다. base 쪽 폴더는 이 저장소에서 직접 고치지 않습니다(다음 병합에서 충돌합니다).

```bash
git remote add ari-base https://github.com/TypoStudio/ari-base.git   # 한 번만
git fetch ari-base
bash scripts/merge-upstream.sh ari-base/main   # fork-owned.txt 의 경로는 이쪽 것을 유지한다. 커밋은 하지 않는다
git status                                      # 남은 충돌을 풀고 확인한 뒤 git commit, 되돌리려면 git merge --abort
```

공통 이력이 없는 저장소에서 처음 병합할 때는 `bash scripts/merge-upstream.sh --allow-unrelated-histories ari-base/main` 으로 실행합니다. 병합한 뒤에는 `yarn verify` 로 전체를 확인합니다. `yarn check:base` 는 base 와 이슈트래커 기능이 섞이지 않았는지 검사합니다. 자세한 내용은 [docs/public/dev-guide-ari-base.md](docs/public/dev-guide-ari-base.md)(§2.4, §6.5, §7)에 있습니다.

자주 쓰는 명령:

```bash
# 백엔드
cd api
npm run dev          # nodemon on :4000
npm test             # node --test

# 프론트엔드
cd web
yarn dev             # vite on :5173
yarn type-check      # vue-tsc --build
yarn build           # type-check + vite build + well-known 매니페스트 + 에이전트 tarball
```

기여를 환영합니다. 먼저 [CONTRIBUTING.md](./CONTRIBUTING.md) 와 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) 를 읽어 주세요.

## 후원

Simple Issue Tracker 가 도움이 되었다면 후원으로 개발을 응원해 주세요.

- [fairy.hada.io 에서 후원하기](https://fairy.hada.io/@simple-issue-tracker)
- [GitHub Sponsors 에서 후원하기](https://github.com/sponsors/TypoStudio)

<a href="https://buymeacoffee.com/typ0s2d10"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="44"></a>

## 라이선스

이슈트래커는 [GNU Affero 일반 공중 사용 허가서 버전 3](./LICENSE)(AGPL-3.0-only)를 따르는 자유·오픈소스 소프트웨어입니다([한국어 안내](./LICENSE.ko.md)). 누구나 어떤 목적으로든 사용·복사·수정·재배포할 수 있습니다. 배포할 때는(수정 여부와 상관없이), 그리고 수정한 버전을 네트워크로 다른 사람에게 서비스할 때는, 그 버전의 전체 소스 코드를 같은 라이선스로 받을 수 있게 해야 합니다. 앱 0.3.17, 단독버전 0.1.18, API 1.14.3 까지의 릴리스는 Functional Source License(FSL-1.1-ALv2)로 나왔으며 그 조건이 그대로 유지됩니다.

[아리베이스](https://github.com/TypoStudio/ari-base)에서 가져온 부분(주로 이슈트래커 자체 폴더를 뺀 `app/`, `packages/`, `protocol/tracker/` 를 뺀 `protocol/`, `scripts/`)에는 [Apache License 2.0](./LICENSE-Ari-Base)이 대신 적용됩니다([한국어 요약](./LICENSE-Ari-Base.ko.md), [NOTICE](./NOTICE)).

라이선스는 Simple Issue Tracker 와 TypoStudio 의 이름과 로고에 대한 권리는 주지 않습니다([NOTICE](./NOTICE)).
