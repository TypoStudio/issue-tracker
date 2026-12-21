# 단독버전 변경 내역 / Standalone changelog

버전마다 `## <버전>` 하나, 그 아래 `### ko` 와 `### en`. 최신 버전이 위에 온다. `build-package.sh` 가 이 파일에서 최근 몇 개
버전을 manifest 의 `notes` 에 넣고, 앱은 그대로 글자로 보여 준다. 사용자에게 보이는 글이므로 쓰는 사람의 말로 적는다.

## 0.1.18

### ko
- 이름에 한글이 들어간 파일을 첨부하면 이름이 깨진 글자로 저장되던 문제를 고쳤습니다. 이슈 첨부와 고객 위젯의 제보 모두 해당됩니다.

### en
- Attaching a file whose name has Korean (or other non-Latin) characters no longer saves the name as garbled text. This covers issue attachments and customer widget reports.

## 0.1.17

### ko
- 함께 들어 있는 Node 를 26.15.1 로 올렸습니다. 이전 Node 에 있던 심각한 보안 취약점(CVE-2026-143945)이 고쳐졌습니다.
- 서버가 쓰는 라이브러리(메일 발송, 파일 업로드, 외부 요청 등)를 보안 수정이 들어간 버전으로 올렸습니다.
- 조직의 기본 상태가 설정 화면에서 분류(할 일·진행 중·완료) 없이 빈칸으로 보이던 문제를 고쳤습니다. 이미 있는 조직도 서버를 켤 때 채워집니다.
- 앱의 '소스 설치'로 단독버전을 소스에서 돌릴 수 있습니다. 처음 켤 때 IST 프로젝트와 안내 이슈를 만들어 둡니다(앱 0.3.16 이상).

### en
- The bundled Node is now 26.15.1, which fixes a serious security flaw in the earlier Node (CVE-2026-143945).
- The libraries the server uses (sending mail, file uploads, outgoing requests and more) are updated to versions with security fixes.
- An organization's default statuses no longer show a blank category (to do, in progress, done) in settings. Existing organizations are filled in when the server starts.
- The app's "source install" can run Standalone from its source. On its first run it sets up the IST project and a guide issue (app 0.3.16 or later).

## 0.1.16

### ko
- 일본어 화면을 고를 수 있습니다. 로그인 화면과 내 프로필에서 日本語 를 고르면 됩니다. 한국어·영어로만 있는 내용(샘플 프로젝트, 메일 양식, 약관)은 일본어 사용자에게 영어로 보입니다.
- 앱의 에이전트 대화에서 '자동 판단'·'묻지 않음' 모드로 두면 필드 변경, 댓글, 이슈 생성, 작업 시작 같은 일상적인 이슈 작업을 묻지 않고 바로 합니다. 삭제, 계정 생성, 설정 변경, 외부 전송은 계속 묻습니다(앱 0.3.15 이상).
- 비공개 프로젝트에서 이슈를 올린 사람이 자기 이슈를 고칠 수 있습니다. 삭제는 전처럼 프로젝트 팀만 할 수 있습니다.
- 사용자 관리에서 에이전트 토큰을 만들면 그 토큰으로 에이전트를 연결하는 방법이 바로 옆에 나옵니다.
- 새 버전으로 바뀐 뒤 열려 있던 창이 깨진 화면을 보이지 않고, 새 화면으로 다시 읽어 원래 보던 페이지로 돌아갑니다.

### en
- The interface can be shown in Japanese: pick 日本語 on the sign-in screen or in your profile. Content that exists only in Korean and English (sample projects, mail templates, policies) is shown in English to a Japanese user.
- In the app's agent chat, the "auto" and "don't ask" modes now run everyday issue work (changing fields, comments, creating issues, starting work) without asking. Deletes, account creation, settings changes and anything sent outside still ask (app 0.3.15 or later).
- In a confidential project, the person who reported an issue can edit it. Deleting it stays with the project's team.
- Creating an agent token in user management shows how to connect an agent with it, right beside the token.
- A window left open across an update reloads into the new version and returns to the page it was on, instead of showing a broken screen.

## 0.1.15

### ko
- 조직 언어를 바꾼 직후에 만든 '시작하기' 샘플 프로젝트가 새 언어로 만들어집니다. 전에는 몇 분 동안 이전 언어로 만들어졌습니다.
- 첨부 파일과 편집기 이미지를 내어 주는 로컬 파일 저장소가 주소를 더 엄격하게 확인합니다. 경로에 `.` 이나 `..` 이 들어간 요청은 받지 않고, 서명 없는 요청은 내용을 읽기 전에 거절합니다.

### en
- A "Getting started" sample project created right after changing the organization's language is written in the new language. It used to come out in the old language for a few minutes.
- The local file store that serves attachments and editor images checks addresses more strictly. A request whose path has a `.` or `..` part is refused, and an unsigned request is turned away before its body is read.

## 0.1.14

### ko
- 지운 조직의 slug 를 다시 쓸 수 있습니다. 전에는 프로젝트가 있던 조직을 지우면 그 slug 가 계속 "이미 사용 중"으로 남아, 같은 slug 로 조직을 새로 만들 수 없었습니다. 이미 지운 조직의 slug 도 다시 쓸 수 있습니다.

### en
- The slug of a deleted organization can be used again. An organization that had projects used to keep its slug after it was deleted, so a new organization could not take it ("already taken"). Slugs of organizations you already deleted are free again too.

## 0.1.13

### ko
- 조직을 만들면 만든 사람이 그 조직의 소유자이자 마스터로 바로 들어갑니다. 전에는 멤버가 없는 조직으로 만들어졌습니다.
- 조직을 지울 수 있습니다. 조직 관리의 전체 조직 목록에서 조직을 보관한 뒤 "완전 삭제"를 누릅니다.
- 조직을 만들 때 "'시작하기' 샘플 프로젝트도 함께 생성"을 켜면 이제 실제로 만들어집니다. 조직 언어가 영어이면 프로젝트, 릴리스, 가이드 이슈, 매뉴얼 문서가 영어로 만들어집니다.

### en
- When you create an organization you now join it as its owner and master. It used to be created with no members.
- Organizations can be deleted. In the All organizations list under Organization, archive one, then press "Delete permanently".
- "Also create the 'Getting started' sample project" on the new-organization form now works. For an English organization the project, releases, guide issues and manual pages are written in English.

## 0.1.12

### ko
- 설정 › 로컬 에이전트의 "내장 모델" 모델 창에서 "현재 모델 불러오기"를 누르면 "모델 불러오기 실패"가 나던 문제를 고쳤습니다. 이제 앱에 추가한 내장 모델이 모두 보이고, 앱에서 새로 추가한 모델도 창을 열 때 바로 반영됩니다. 내장 모델은 앱 설정 창의 "내장 모델"에서 추가하거나 지웁니다.

### en
- Fixed "Reload failed" when pressing Reload models in the built-in model's model window (Settings › Local agent). Every built-in model added in the app is now listed, including ones added after the page opened. Add or remove built-in models under Built-in model in the app's settings window.

## 0.1.11

### ko
- 메모리를 덜 씁니다. 데이터베이스를 한 사람이 한 컴퓨터에서 쓰는 크기로 줄여, 쉬고 있을 때 데이터베이스 메모리가 약 3분의 1로 줄고 프로세스도 적어졌습니다.
- 앱 0.3.10의 단독버전 화면에서 성능(절약·보통·최고 성능·직접 조절)을 고를 수 있습니다. 보통은 이 컴퓨터의 메모리에 맞춰 자동으로 정합니다.
- 앱 0.3.10부터는 단독버전 창을 모두 닫고 정한 시간이 지나면 서버가 꺼지고, 다시 열면 몇 초 안에 켜집니다. 다른 에이전트가 MCP로 쓰는 API 토큰이 있으면 계속 켜 둡니다.

### en
- Uses less memory. The database is sized for one person on one computer: idle, it now takes about a third of the memory, with fewer processes.
- On app 0.3.10's Standalone page you can pick the performance level (Saver, Normal, Best performance, Custom). Normal is set automatically for this computer's memory.
- From app 0.3.10, the server stops once every Standalone window has been closed for the time you choose, and starts again in a few seconds when opened. It keeps running while API tokens exist for other agents connecting over MCP.

## 0.1.10

### ko
- 새로 설치하면 내 조직에 "시작하기"(사용 가이드)와 샘플 이슈 하나가 든 빈 프로젝트 "내 프로젝트"가 함께 만들어집니다. 이미 쓰던 컴퓨터에는 추가되지 않고, 지운 프로젝트는 다시 생기지 않습니다.

### en
- A new install now starts with two projects in your organization: "시작하기" (the user guide) and an empty "My Project" with one sample issue. Computers already in use don't get them, and projects you delete don't come back.

## 0.1.9

### ko
- Simple Issue Tracker 앱 0.3.9의 새 서명 키로 서명했습니다. 앱 0.3.9 이상에서 단독버전을 설치할 때 "패키지 서명을 확인할 수 없습니다"로 멈추던 문제가 사라집니다.
- 최근 서버 수정을 함께 담았습니다: 마스터가 없는 조직에서는 플랫폼 관리자가 마스터 역할을 대신합니다.

### en
- Signed with the new signing key of Simple Issue Tracker app 0.3.9, so installing Standalone from app 0.3.9 or later no longer stops at "the package signature could not be verified".
- Includes the latest server fix: platform admins stand in as master of an organization that has none.

## 0.1.8

### ko
- 단독버전 창이 Simple Issue Tracker 앱의 로컬 에이전트에 연결되지 않던 문제를 고쳤습니다. 화면이 앱과 같은 새 연결 방식(에이전트 프로토콜 v2)을 씁니다. 앱 0.3.7 이상이 필요합니다.

### en
- Fixed Standalone windows failing to connect to the Simple Issue Tracker app's local agent. The screens now use the same connection protocol as the app (agent protocol v2). Requires app 0.3.7 or later.

## 0.1.7

### ko
- Simple Issue Tracker 앱의 대화가 이 단독버전의 이슈트래커 도구를 씁니다. 이슈·문서 목록 보기, 검색, 읽기는 매번 묻지 않고 바로 하고, 이슈 만들기·고치기, 댓글 달기처럼 무언가를 바꾸는 일은 지금처럼 먼저 묻습니다.

### en
- Conversations in the Simple Issue Tracker app can now use this Standalone server's issue tracker tools. Listing, searching and reading issues and documents happen right away without asking each time; anything that changes something, such as creating or editing an issue or adding a comment, still asks first.

## 0.1.6

### ko
- 시작하는 동안 지금 무엇을 하는지(데이터베이스 준비, 데이터 초기화 등) 새 Simple Issue Tracker 앱의 단독버전 화면에도 보여 줍니다.

### en
- The new Simple Issue Tracker app's Standalone page now also shows what the server is doing while it starts (preparing the database, setting up the data, and so on).

## 0.1.5

### ko
- 사이드바의 이용약관·개인정보처리방침을 열면 사이드바가 사라져 돌아올 수 없던 문제를 고쳤습니다. 이제 사이드바가 있는 화면 안에서 열립니다.

### en
- Opening the Terms of Service or the Privacy Policy from the sidebar no longer hides the sidebar and leaves you unable to go back. They now open inside the app with the sidebar in place.

## 0.1.4

### ko
- 사이드바 아래에 저작권·버전과 함께 이용약관·개인정보처리방침 링크를 넣었습니다.
- 개인정보처리방침과 이용약관이 문서관리의 "서비스 정책"에 문서로 들어가 직접 고칠 수 있습니다. 이전 버전에서 쓰던 컴퓨터에도 추가됩니다.
- 처음 설치하면 사용 가이드("시작하기" 프로젝트)는 "Issue Tracker" 조직에 만들어지고, 내 조직은 빈 상태로 시작합니다.
- 조직 전체 가져오기가 문서만 있는 프로젝트에서 실패하던 문제와, 고객지원(CRM) 프로젝트가 든 내보내기가 실패하던 문제를 고쳤습니다.

### en
- The bottom of the sidebar now shows the copyright and version, with links to the Terms of Service and the Privacy Policy.
- The Privacy Policy and Terms of Service are now documents under "서비스 정책" in Documents, so you can edit them. Computers that used an earlier version get them too.
- On a new install, the user guide (the "시작하기" project) goes into the "Issue Tracker" organization and your own organization starts empty.
- Fixed a whole-organization import that failed on projects with only documents, and exports that failed when they included a customer support (CRM) project.

## 0.1.3

### ko
- 새 Simple Issue Tracker 앱에서 단독버전이 열리지 않고 로그인 오류가 나던 문제를 고쳤습니다. 이전 앱에서도 그대로 쓸 수 있습니다.

### en
- Standalone now opens in the new Simple Issue Tracker app instead of failing with a sign-in error. It still works with the previous app.

## 0.1.2

### ko
- 에이전트 설치 안내에 그 밖에 지원하는 에이전트를 CLI 에이전트와 로컬 LLM 서버로 나눠 설명과 공식 링크를 함께 적었습니다.
- 이전 버전에서 쓰던 컴퓨터에도 에이전트 설치 안내가 생기거나 새 내용으로 바뀝니다. 문서관리에서 "에이전트 설치"로 찾을 수 있습니다. 직접 고친 안내는 그대로 두고, 지운 안내는 다시 만들지 않습니다.

### en
- The agent install guide now lists the other supported agents, split into CLI agents and local LLM servers, each with a short description and an official link.
- Computers that used an earlier version now also get the agent install guide, or the new version of it. Search for "에이전트 설치" in Documents to find it. A guide you edited is left as it is, and one you deleted is not added again.

## 0.1.1

### ko
- Windows 에서 Microsoft Visual C++ 재배포 가능 패키지(x64)가 없어 처음 시작이 알 수 없는 오류로 실패하던 문제를 고쳤습니다. 없으면 앱이 Microsoft 공식 설치 파일로 설치합니다. Windows 가 관리자 권한을 한 번 묻습니다.
- 시작할 때 데이터베이스 실행, 데이터 초기화, 초기 데이터 추가처럼 지금 무엇을 하는지 단계별로 보여 줍니다. 새 버전의 앱에서 보입니다.
- AI 에이전트 설정에 에이전트 설치 안내를 넣었습니다.

### en
- On Windows without the Microsoft Visual C++ Redistributable (x64), the first start failed with an unclear error. If it is missing, the app now installs it with Microsoft's official installer. Windows asks for administrator permission once.
- Starting now shows what it is doing, step by step: starting the database, setting up the data, adding the starting data, and so on. You see this in the next version of the app.
- The AI agent settings now link to a guide for installing agents.

## 0.1.0

### ko
첫 번째 버전입니다.
- 서버를 따로 두지 않고 이 컴퓨터에서 혼자 이슈트래커를 쓸 수 있습니다.
- 이슈, 문서, 첨부파일은 이 컴퓨터에만 저장됩니다.
- 가입이나 로그인 없이 이름과 조직 이름만 입력하면 시작합니다.
- AI 에이전트를 빼면 인터넷에 연결되어 있지 않아도 모두 쓸 수 있습니다.

### en
The first release.
- Use the issue tracker on your own on this computer, with no server to run.
- Issues, documents and attachments are stored only on this computer.
- No sign-up or login: enter your name and an organization name to begin.
- Apart from AI agents, everything works without an internet connection.
