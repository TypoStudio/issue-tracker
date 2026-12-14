# Issue Tracker Standalone

[한국어](#korean)

**Your issue tracker data is stored only on this computer.** Issues, documents and attachments stay on your machine and are not uploaded to any server. Apart from AI agents, everything works without an internet connection.

An add-on for Simple Issue Tracker, for using it on your own with no server, sign-up or login screen.

Intro page: [issue-tracker.typostudio.dev](https://issue-tracker.typostudio.dev)

## What you get

The same issue tracker as the server edition, running on your computer:

- Issues with sub-issues, releases, a timeline, a dashboard and teams.
- Documents, and customer support projects.
- Import and export with `.itk` files, for issues, projects, documents and whole organizations.
- Webhooks and triggers that post to Slack, Google Chat and others, and extensions.
- AI agents through the desktop app. Reading and searching your issues and documents happens right away; anything that changes something asks you first.

## Install

Requires Simple Issue Tracker 0.3.7 or later.

1. Install Simple Issue Tracker.
2. On the server picker, click **Manage standalone** (or open **Standalone…** from the app's menu).
3. Click **Install**. The server starts by itself once it is installed.
4. Click **Open**. A **My Computer** entry appears in the server list.

The app downloads the package from the latest release here and verifies its signature. You don't need to download these files yourself. There is no sign-up or login.

### Starter projects

A new install comes with two projects in your organization: a guide project, **시작하기** (Getting started), with how-to issues, releases and documents, and an empty **내 프로젝트** (My Project) with one sample issue. On a new install both are written in Korean. An organization you add later can get the guide too: turn on **Also create the 'Getting started' sample project** on the new-organization form. It follows the language chosen there, so an English organization gets it in English, named **Getting started**. Computers that already had Standalone are not changed, and a starter project you delete does not come back. Deleting the data to reset brings them back.

### Performance and sleep

On the Standalone page (needs app 0.3.10 or later):

- **Performance**: Saver, Normal (recommended, set for this computer's memory), Best performance, or Custom (database connections and cache size). A change applies when the server restarts.
- **When not in use**: the server stops after every Standalone window has been closed for 10 minutes, 30 minutes or 1 hour (10 minutes by default), or you can choose to keep it running. It starts again in a few seconds when you open it. It keeps running while an API token exists for other AI tools, since they can't start it.

## Connecting AI tools

The desktop app's agents use Standalone directly. Other tools that speak MCP, such as Claude Code, can connect to the local server with an API token you create on your profile page. They can only connect while the server is running. This is local traffic; what such a tool sends on to its own AI service is covered under the internet section below.

## Not in Standalone

These need accounts, mail or a public address, so they are hidden:

- Sign-up, login, password and account screens, invitations, social sign-in, and adding other users.
- Everything that sends mail: email triggers, mail settings and email templates, and email notifications.
- Git integration and the site widget.
- Public project pages and public links.
- The app download page and its settings, and organization environment variables.
- Preview of Word, Excel and PowerPoint attachments.

## Your data

- Stored under `standalone/` in the app's data folder. On macOS: `~/Library/Application Support/kr.typostudio.issue-tracker/standalone/`. On Windows: `%APPDATA%\kr.typostudio.issue-tracker\standalone\`.
- The server listens on `127.0.0.1` only and can't be reached from other computers. Its port is chosen once and kept; if another program takes it later, a new one is picked and images pasted into issues earlier may stop showing.
- One server runs per data folder. Updates to the database run by themselves on start. Data written by a newer package can't be opened by an older one. Logs are kept in the data folder.
- On the Standalone page you can delete just the package (the data stays and comes back when you reinstall) or delete just the data to reset. To back up, copy this folder while the app is closed.

### Moving data

Export from one install, or from a server, as an `.itk` file and import it into another. Issues, projects, documents and whole organizations each have their own import and export.

### When the internet is used

The app never stores your issue tracker data on an outside server. Everything the screen needs, fonts included, ships in the package.

- **AI agents**: when you run one, what it needs for the task is sent to the AI service you chose. Nothing is sent if you don't use agents. The same goes for an outside AI tool you connect with an API token.
- **Update checks** for the app and this add-on. With no connection they are quietly skipped.

Beyond these, features you run or configure yourself, such as importing public holidays or a webhook you register, connect to their own targets.

## Platforms

macOS (Apple Silicon) and Windows (x64; ARM runs it under emulation). Simple Issue Tracker 0.3.7 or later; 0.3.10 or later for the performance and sleep settings.

Windows needs the [Microsoft Visual C++ Redistributable](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist) (x64), including on Windows on ARM. If it is missing, the app installs it with Microsoft's official installer when you install or start Standalone. Windows asks for administrator permission once.

## Sponsor

If Simple Issue Tracker helps you, you can support its development.

- [Sponsor on GitHub](https://github.com/sponsors/TypoStudio)

<a href="https://buymeacoffee.com/typ0s2d10"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="44"></a>

## Included software

Node.js, PostgreSQL (embedded-postgres) and npm packages ship with this add-on under their own licenses: `node/LICENSE`, `server/node_modules/@embedded-postgres/*/LICENSE.md`, and each module's license file. The Pretendard, Outfit and JetBrains Mono fonts are under the SIL Open Font License 1.1, with the full text in `web/fonts/licenses/`. Issue Tracker itself is under `LICENSE` (FSL-1.1-ALv2).

<a id="korean"></a>

# 한국어

**이슈트래커 데이터를 이 컴퓨터에만 저장합니다.** 이슈·문서·첨부파일은 내 컴퓨터 안에만 있고 외부 서버로 올라가지 않습니다. AI 에이전트를 빼면 인터넷에 연결되어 있지 않아도 모두 쓸 수 있습니다.

Simple Issue Tracker의 추가기능입니다. 서버를 따로 두지 않고, 가입이나 로그인 화면 없이 혼자 씁니다.

소개 페이지: [issue-tracker.typostudio.dev](https://issue-tracker.typostudio.dev/ko/)

## 들어 있는 것

서버 버전과 같은 이슈트래커를 내 컴퓨터에서 씁니다.

- 하위 이슈, 릴리스, 타임라인, 대시보드, 팀을 갖춘 이슈 관리.
- 문서, 고객지원 프로젝트.
- `.itk` 파일로 이슈·프로젝트·문서·조직 전체 가져오기와 내보내기.
- Slack, Google Chat 등으로 알리는 웹훅과 트리거, 확장기능.
- 데스크톱 앱의 AI 에이전트. 이슈와 문서를 보고 검색하는 일은 바로 하고, 무언가를 바꾸는 일은 먼저 묻습니다.

## 설치

Simple Issue Tracker 0.3.7 이상이 필요합니다.

1. Simple Issue Tracker를 설치합니다.
2. 서버 선택 화면에서 **단독버전 관리**를 누릅니다(앱 메뉴의 **단독버전…** 으로도 열 수 있습니다).
3. **설치**를 누릅니다. 설치가 끝나면 서버가 자동으로 시작됩니다.
4. **열기**를 누르면 서버 목록에 **내 컴퓨터** 항목이 생깁니다.

패키지는 앱이 이 저장소의 최신 릴리스에서 받아 서명을 확인한 뒤 설치합니다. 이 저장소의 파일을 직접 내려받을 필요는 없습니다. 가입이나 로그인은 없습니다.

### 시작 프로젝트

새로 설치하면 내 조직에 프로젝트 둘이 함께 만들어집니다. 사용법을 담은 이슈·릴리스·문서가 든 가이드 프로젝트 **시작하기**와, 샘플 이슈 하나가 든 빈 프로젝트 **내 프로젝트**입니다. 새로 설치할 때는 둘 다 한국어로 만들어집니다. 나중에 추가하는 조직에도 가이드를 넣을 수 있습니다. 새 조직 양식에서 **'시작하기' 샘플 프로젝트도 함께 생성**을 켜면 그 양식에서 고른 언어로 만들어지고, 영어 조직이면 **Getting started**라는 이름으로 영어로 만들어집니다. 이미 단독버전을 쓰던 컴퓨터는 바뀌지 않고, 지운 시작 프로젝트는 다시 생기지 않습니다. 데이터를 지워 초기화하면 다시 생깁니다.

### 성능과 절전

단독버전 페이지에서 정합니다(앱 0.3.10 이상).

- **성능**: 절약, 보통(권장, 이 컴퓨터의 메모리에 맞춰 자동), 최고 성능, 직접 조절(데이터베이스 연결 수와 캐시 크기). 바꾼 설정은 서버를 다시 시작하면 적용됩니다.
- **사용하지 않을 때**: 단독버전 창을 모두 닫고 10분, 30분 또는 1시간이 지나면 서버가 꺼집니다(기본 10분). 항상 켜 두도록 고를 수도 있습니다. 다시 열면 몇 초 안에 켜집니다. 다른 AI 도구용 API 토큰이 있으면 그 도구가 서버를 켤 수 없으므로 계속 켜 둡니다.

## AI 도구 연결

데스크톱 앱의 에이전트는 단독버전을 바로 씁니다. Claude Code 처럼 MCP 를 쓰는 다른 도구는 프로필 페이지에서 만든 API 토큰으로 내 컴퓨터의 서버에 연결할 수 있습니다. 서버가 켜져 있는 동안에만 연결됩니다. 이 연결은 내 컴퓨터 안에서 이루어지며, 그 도구가 자기 AI 서비스로 보내는 내용은 아래 인터넷 항목을 따릅니다.

## 단독버전에 없는 기능

계정, 메일, 공개 주소가 있어야 하는 기능이라 숨겨져 있습니다.

- 가입, 로그인, 비밀번호·계정 화면, 초대, 소셜 로그인, 다른 사용자 추가.
- 메일을 보내는 모든 기능: 이메일 트리거, 메일 설정, 메일 템플릿, 이메일 알림.
- Git 연동, 사이트 위젯.
- 공개 프로젝트 페이지와 공개 링크.
- 앱 다운로드 페이지와 그 설정, 조직 환경변수.
- Word·Excel·PowerPoint 첨부파일 미리보기.

## 데이터

- 데이터는 앱 데이터 폴더 아래 `standalone/` 에 저장됩니다. macOS 는 `~/Library/Application Support/kr.typostudio.issue-tracker/standalone/`, Windows 는 `%APPDATA%\kr.typostudio.issue-tracker\standalone\` 입니다.
- 서버는 `127.0.0.1` 에서만 열리며 다른 컴퓨터에서 접속할 수 없습니다. 포트는 처음에 한 번 정해 계속 씁니다. 다른 프로그램이 그 포트를 쓰게 되면 새로 정하며, 이때 이전에 이슈에 붙여 넣은 이미지가 보이지 않을 수 있습니다.
- 데이터 폴더 하나에 서버는 하나만 실행됩니다. 데이터베이스 업그레이드는 시작할 때 자동으로 이루어집니다. 더 새 패키지가 쓴 데이터는 이전 패키지로 열 수 없습니다. 로그는 데이터 폴더에 남습니다.
- 단독버전 페이지에서 패키지만 지우거나(데이터는 남고, 다시 설치하면 이어서 씁니다) 데이터만 지워 초기화할 수 있습니다. 백업은 이 폴더를 복사하면 됩니다(앱을 끈 상태에서).

### 데이터 옮기기

한 설치(또는 서버)에서 `.itk` 파일로 내보내 다른 설치에서 가져올 수 있습니다. 이슈, 프로젝트, 문서, 조직 전체마다 각각 가져오기와 내보내기가 있습니다.

### 인터넷을 쓰는 경우

이슈트래커 데이터는 아래 어느 경우에도 앱이 외부 서버로 저장하지 않습니다. 글꼴을 포함해 화면에 필요한 파일은 패키지에 들어 있습니다.

- **AI 에이전트**를 실행하면, 작업에 필요한 내용이 사용자가 고른 AI 서비스로 전달됩니다. 에이전트를 쓰지 않으면 전달되지 않습니다. API 토큰으로 연결한 다른 AI 도구도 같습니다.
- 앱과 추가기능의 **업데이트 확인**. 연결되어 있지 않으면 조용히 건너뜁니다.

그 밖에 공휴일 가져오기나 사용자가 직접 등록한 웹훅처럼, 사용자가 실행하거나 설정한 기능은 그 대상에 연결합니다.

## 지원 환경

macOS (Apple Silicon), Windows (x64, ARM 은 에뮬레이션으로 실행). Simple Issue Tracker 0.3.7 이상이 필요하며, 성능·절전 설정은 0.3.10 이상입니다.

Windows 에서는 [Microsoft Visual C++ 재배포 가능 패키지](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist)(x64)가 필요합니다. ARM Windows 에서도 x64 용을 설치합니다. 없으면 단독버전을 설치하거나 시작할 때 앱이 Microsoft 공식 설치 파일로 설치합니다. Windows 가 관리자 권한을 한 번 묻습니다.

## 후원

Simple Issue Tracker 가 도움이 되었다면 후원으로 개발을 응원해 주세요.

- [fairy.hada.io 에서 후원하기](https://fairy.hada.io/@simple-issue-tracker)
- [GitHub Sponsors 에서 후원하기](https://github.com/sponsors/TypoStudio)

<a href="https://buymeacoffee.com/typ0s2d10"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="44"></a>

## 포함된 소프트웨어

Node.js, PostgreSQL(embedded-postgres) 과 npm 패키지가 함께 배포되며, 각각의 라이선스는 패키지 안의 `node/LICENSE`, `server/node_modules/@embedded-postgres/*/LICENSE.md`, 각 모듈의 라이선스 파일을 따릅니다. 글꼴 Pretendard, Outfit, JetBrains Mono 는 SIL Open Font License 1.1 이며 라이선스 전문은 `web/fonts/licenses/` 에 있습니다. 이슈트래커 자체의 라이선스는 `LICENSE`(FSL-1.1-ALv2)입니다.
