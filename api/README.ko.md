# Issue Tracker — API

Issue Tracker의 Node.js + Express 백엔드입니다. DynamoDB와 S3를 사용하며, Docker
단독 설치가 기본이고 AWS Lambda 배포는 선택 사항입니다.

> English: [README.md](./README.md) · 전체 기능·배포 가이드: [루트 README](../README.ko.md)

## 핵심 기능

- 인증/세션: ID·비밀번호, Google·Slack OAuth, `tokenVersion` JWT, 스코프가 있는
  `itk_…` API 토큰, OAuth 2.0 Device Flow.
- 멀티테넌트 조직: 조직별 멤버 프로필·역할, `X-Org-Id` 요청 스코프 기반 Model C 접근 제어.
- 이슈: CRUD, 하위 이슈, 링크, 멘션, 커스텀 필드, 변경 제안, Defer/Triage, 멱등성·낙관적 동시성.
- 일정: 이슈 작업시간, 조직 공휴일·개인 휴무를 반영한 하루 할당량, 후순위 일정을 미루는 계획기 —
  저장 전 미리보기, API 토큰 요청은 `workloadConfirm` 으로 확인 후 반영.
- 검색·대시보드/사이드바 통계, 인앱·외부 알림, 프로젝트 웹훅·전역 트리거, 조직 격리 감사 로그·CSV.
- AIW/MCP: 자연어 업무 에이전트, 승인 우선 변경 제안, 실행 이력·되돌리기 미리보기,
  로컬 CLI 루프, 봇 계정, 인텐트 디스패치, MCP HTTP(JSON-RPC 2.0) tools/resources/prompts.

## 로컬 실행

```bash
npm install
cp .env.example .env
npm run dev
```

예제 환경은 순수 로컬이므로 AWS에 연결하지 않습니다. 저장소 루트에서 백킹 서비스를 실행합니다.

```bash
docker compose up dynamodb-local minio init
```

진입점은 `src/server.js`(로컬), `src/lambda.js`(Lambda)이고 모두 `src/app.js`를
마운트합니다. Swagger UI는 `http://localhost:4000/api/docs`, 스펙은 `/api/docs.json`입니다.

## 응답 형식

```json
{ "success": true, "data": { "...": "..." } }
{ "success": false, "message": "...", "error": { "code": "..." } }
```

## 주요 환경 변수

```dotenv
AWS_REGION=us-east-1
DYNAMODB_TABLE_NAME=issue-tracker-users
DYNAMODB_ENDPOINT=...       # 로컬: DynamoDB Local
S3_ENDPOINT=...             # 로컬: MinIO (S3_FORCE_PATH_STYLE=true)
JWT_SECRET=...
PORT=4000
GOOGLE_CLIENT_ID=...         # 선택
ANTHROPIC_API_KEY=...        # 선택: 서버 실행 AIW 활성화
AI_MODEL=claude-opus-5       # 선택: 모델·예산·스텝 한도 설정
MAX_UPLOAD_MB=50
```

프로젝트별 첨부 기본 한도는 3 MB이며 `MAX_UPLOAD_MB`까지 높일 수 있습니다.
`ANTHROPIC_API_KEY`를 비워 두면 서버 실행 AIW 진입점은 숨겨집니다. 데스크톱 로컬 CLI
에이전트는 클라이언트에서 모델을 실행하고 API는 실행·권한·제안·감사 이력을 관리합니다.

테이블 키, `applyIssueFilters` 등 구현 상세는 [CLAUDE.md](../CLAUDE.md)를 참고하세요.
