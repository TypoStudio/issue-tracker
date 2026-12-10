# Issue Tracker — Web

Vue 3 + Vite + TypeScript + Pinia 프론트엔드입니다. 개발 시 `api/`의
`http://localhost:4000/api`, 운영 시 `VITE_API_URL`과 통신합니다.

> English: [README.md](./README.md) · 전체 기능·배포 가이드: [루트 README](../README.ko.md)

## 핵심 기능

- 대시보드, 서버 페이지 이슈 목록·필터, 월간 타임라인, 캘린더, 카드별 lazy 릴리스,
  팀 워크로드, 문서, 에이전트 작업, 프로필, 데스크톱 앱 다운로드 화면.
- CRUD·하위 이슈·댓글·첨부·태그·옵티미스틱 업데이트와 Jira 마크업·붙여넣은 Markdown을
  변환하는 리치 에디터.
- 단축 URL: `/issue/<CODE>`는 이슈를, `/project/<PREFIX>`는 프로젝트를 엽니다.
- 한/영 다국어, 저장되는 언어 설정, 타임존 형식화, JWT·Google 인증, 사용자별 `itk_…` API 토큰.
- 플로팅 버튼·이슈 화면·빠른 검색 AIW 진입점, Markdown 답변, 승인 우선 제안,
  로컬 코딩 에이전트 세션/작업 알림.
- PWA 설치 안내와 반응형 모바일 레이아웃.

각 뷰는 전체 이슈를 미리 받지 않고 필요한 데이터 슬라이스만 가져옵니다. 구현 상세는
[CLAUDE.md](../CLAUDE.md)를 참고하세요.

## 실행

```sh
yarn
yarn dev
yarn build
yarn preview
```

`yarn build`는 `vue-tsc --build` 뒤 Vite 프로덕션 빌드를 실행합니다.

## 디렉터리

```text
src/
  api/client.ts       # fetch 래퍼와 전역 진행 상태
  stores/             # issue/auth/notification/agentAsk 등 상태 저장소
  views/              # Dashboard, Issues, Gantt, Releases, Team, Docs, Agents, Downloads, Settings
  components/         # 이슈·문서·에이전트 다이얼로그, RichEditor, FileAttachments 등
  i18n/               # 한/영 사전과 날짜·숫자 포맷터
  router/index.ts     # 라우팅과 단축 URL 리다이렉트
  utils/jiraMarkup.ts # Jira 마크업 → HTML
```

## 환경 변수

```dotenv
VITE_API_URL=http://localhost:4000/api
```
