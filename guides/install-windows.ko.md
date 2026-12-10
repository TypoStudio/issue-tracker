# Windows 에 Simple Issue Tracker 설치하기

처음 설치하는 분을 위한 안내입니다. 화면에 보이는 대로 따라 하면 됩니다.

- **1부**: 앱을 설치하고 회사(조직)의 서버에 접속합니다.
- **2부**: 서버 없이 이 컴퓨터에서만 쓰는 **단독버전**을 켭니다. 필요할 때만 하십시오.

## 준비물

- Windows 11 또는 Windows 10, 64비트.
  ARM 기반 Windows 11 에서도 동작합니다(아래 화면은 ARM 기반 Windows 11 에서 찍었습니다).
- 인터넷 연결.
- **서버 주소**: 예) `https://issue.example.com`. 모르면 회사의 관리자에게 물어보십시오.
  단독버전만 쓸 거라면 서버 주소는 필요 없습니다.

## 어떤 설치 파일을 받나요?

설치 파일은 `issue-tracker_<버전>_Windows_x64-setup.exe` 하나입니다. 설치 마법사가 한국어로 나오고, 관리자 권한 없이 내 계정에 설치됩니다.

0.3.9 부터 MSI 파일은 제공하지 않습니다. 예전에 MSI(`...Windows_x64.msi`)로 설치해 쓰던 컴퓨터는 **설정 > 앱** 에서
Simple Issue Tracker 를 먼저 제거한 뒤 setup.exe 로 설치하십시오. 데이터와 설정은 그대로 남습니다. 아래
[MSI 로 설치할 때](#msi-로-설치할-때)는 0.3.8 이하의 MSI 를 쓰는 경우를 위해 남겨 둡니다.

받는 곳은 [Releases 페이지](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest)의 **Assets** 이거나,
관리자가 알려 준 곳(조직의 다운로드 화면 등)입니다.

> 이 안내의 화면은 버전 0.3.7 기준입니다. 버전 번호가 달라도 순서는 같습니다.

---

## 1부. 앱 설치하고 서버에 접속하기

### 1. 설치 파일 받기

`...Windows_x64-setup.exe` 를 누르면 Microsoft Edge 오른쪽 위에 다운로드 창이 열리고 아래처럼 경고가 나올 수 있습니다.
**받은 곳을 믿을 수 있다면** 계속 진행합니다. 파일에 문제가 있다는 뜻이 아니라,
아직 많은 사람이 받지 않은 파일이라는 뜻입니다.

![Edge 다운로드 경고](images/install-windows/setup-01-edge-warning.png)

### 2. 파일 유지하기

경고 줄에 마우스를 올리면 오른쪽에 **⋯** 버튼이 보입니다. **⋯** → **유지**를 누릅니다.

![⋯ 메뉴에서 유지](images/install-windows/setup-02-edge-keep.png)

### 3. "그래도 계속" 누르기

확인 창이 나옵니다. **삭제** 버튼 옆의 **∨** 를 누르고 **그래도 계속**을 누릅니다.
(**취소**나 **삭제**를 누르면 파일이 지워집니다. 그때는 1단계부터 다시 받으십시오.)

![확인 창](images/install-windows/setup-03-edge-confirm.png)

![그래도 계속](images/install-windows/setup-04-edge-keep-anyway.png)

### 4. 설치 파일 열기

다운로드가 끝나면 **파일 열기**를 누릅니다.
(다운로드 창을 닫았다면 파일 탐색기의 **다운로드** 폴더에서 파일을 두 번 클릭합니다.)

![파일 열기](images/install-windows/setup-05-edge-open-file.png)

> 파일 탐색기에서 열면 "게시자를 확인하지 못했습니다" 창이나 파란색 **Windows의 PC 보호** 창이 나올 수 있습니다.
> 앞의 창은 **실행**, 뒤의 창은 **추가 정보** → **실행**을 누릅니다.

### 5. 설치 마법사

설치 마법사는 한국어로 나옵니다. 아무것도 바꾸지 말고 버튼만 누르면 됩니다.

1. **다음** 을 누릅니다.

   ![설치 시작](images/install-windows/setup-06-welcome.png)

2. 설치 폴더는 그대로 두고 **다음** 을 누릅니다. 바로 설치가 시작됩니다.

   ![설치 위치 선택](images/install-windows/setup-07-folder.png)

3. **설치 완료** 가 나오면 **다음** 을 누릅니다.

   ![설치 완료](images/install-windows/setup-08-done.png)

### 6. 설치 끝

**Simple Issue Tracker 실행하기** 가 체크된 채로 **마침** 을 누르면 앱이 바로 열립니다.
**바탕화면 바로가기 만들기** 도 체크해 두면 바탕 화면에 아이콘이 생깁니다.

![설치 완료](images/install-windows/setup-09-finish.png)

다음부터는 바탕 화면의 **Simple Issue Tracker** 아이콘을 두 번 클릭하거나,
시작 메뉴에서 **Simple Issue Tracker** 를 찾아 엽니다.

![바탕 화면 아이콘](images/install-windows/13a-desktop-icon.png)

### MSI 로 설치할 때

`...Windows_x64.msi` 를 받은 경우입니다. 1~4단계(받기·유지·그래도 계속·파일 열기)는 같고, 그다음이 다릅니다.
다 끝나면 아래 7단계로 갑니다.

1. "게시자를 확인하지 못했습니다" 라는 창이 나오면 **실행**을 누릅니다.

   ![파일 열기 - 보안 경고](images/install-windows/06-security-warning.png)

2. 설치 마법사는 영어로 나옵니다. **Next** → (설치 폴더는 그대로) **Next** → **Install** 을 누릅니다.

   ![Welcome](images/install-windows/07-setup-welcome.png)

   ![Destination Folder](images/install-windows/08-setup-folder.png)

   ![Ready to install](images/install-windows/09-setup-ready.png)

3. "게시자를 알 수 없는 이 앱이 디바이스를 변경할 수 있도록 허용하시겠어요?" 창에서 **예**를 누릅니다.
   **아니요**를 누르면 설치가 멈춥니다. 회사 PC 라서 관리자 암호를 물으면 사내 IT 담당자에게 부탁하십시오.

   ![사용자 계정 컨트롤](images/install-windows/10-uac.png)

4. **Launch Simple Issue Tracker** 가 체크된 채로 **Finish** 를 누르면 앱이 바로 열립니다.

   ![Completed](images/install-windows/11-setup-finish.png)

> 예전 버전을 MSI 로 설치해 쓰던 컴퓨터는 MSI 버전을 먼저 제거한 뒤 setup.exe 로 설치하십시오. setup.exe 와 MSI 를
> 둘 다 설치하면 앱이 두 곳에 따로 설치됩니다.

### 7. 에이전트 안내 창 — "나중에"

처음 열면 **대화하려면 에이전트를 연결하십시오** 창이 먼저 뜹니다.
AI 에이전트(Claude Code 같은 AI 프로그램)는 이슈를 관리하는 데 꼭 필요하지 않습니다.
지금은 **나중에**를 누릅니다(창 맨 아래에 있습니다). 그러면 다음에 앱을 켤 때 이 창이 다시 뜨지 않습니다.
창을 그냥 닫으면 다음 실행 때 한 번 더 뜨고, 두 번 닫으면 그 뒤로는 뜨지 않습니다.
필요할 때는 메뉴의 **파일 > AI 에이전트 준비…** 에서 언제든 다시 열 수 있습니다.

![에이전트 안내 창](images/install-windows/12-agent-guide.png)

### 8. 서버 선택 화면

**Simple Issue Tracker** 창이 보입니다. 처음에는 저장된 서버가 없습니다.

![서버 선택 화면](images/install-windows/13-picker.png)

### 9. 서버 주소 넣기

**서버 주소** 칸에 관리자에게 받은 주소를 입력하고 **서버 추가 및 열기**를 누릅니다.

![서버 주소 입력](images/install-windows/14-address.png)

### 10. 로그인

새 창에 그 서버의 로그인 화면이 열립니다. 회사에서 받은 이메일과 비밀번호로 로그인합니다.
계정이 없다면 관리자에게 초대를 요청하십시오.

![로그인 화면](images/install-windows/15-login.png)

이제 서버 선택 화면에 그 서버가 저장됩니다. 다음부터는 **열기**만 누르면 됩니다.

> 지금 버전에서는 서버 화면(탭)에서 AI 에이전트를 쓸 수 없습니다.
> 서버 선택 화면에도 "아직 에이전트를 사용할 수 없습니다" 라고 적혀 있습니다.

---

## 2부. 단독버전 켜기 (서버 없이 이 컴퓨터에서만 쓰기)

단독버전은 회사 서버 없이 이 컴퓨터 안에서 이슈 트래커를 돌립니다. 로그인이 필요 없고,
이슈·문서·첨부 파일은 **이 컴퓨터에만** 저장됩니다. 서버를 쓸 거라면 이 부분은 건너뛰어도 됩니다.

### 11. 단독버전 관리 열기

서버 선택 화면 아래의 **단독버전** 칸에서 **단독버전 관리**를 누릅니다.

![단독버전 관리](images/install-windows/16-picker-standalone.png)

### 12. 설치

**내 컴퓨터** 화면이 나옵니다. **설치**를 누릅니다.

![설치되지 않았습니다](images/install-windows/17-sa-not-installed.png)

약 60MB 를 내려받은 뒤 압축을 풀고 서버를 시작합니다. 몇 분 걸릴 수 있습니다.

![내려받는 중](images/install-windows/18-sa-downloading.png)

![압축을 푸는 중](images/install-windows/19-sa-unpacking.png)

![서버를 시작하는 중](images/install-windows/20-sa-starting.png)

### 13. "Microsoft Visual C++ 재배포 가능 패키지가 필요합니다" 가 나오면

단독버전의 데이터베이스는 Microsoft Visual C++ 재배포 가능 패키지(x64)가 있어야 돌아갑니다.
이 컴퓨터에 없으면 아래처럼 빨간 상자가 나오고 서버가 멈춥니다. 고장이 아닙니다.
**안내 링크 열기**를 누릅니다.

![VC++ 없음](images/install-windows/21-sa-vc-missing.png)

> ARM 기반 Windows 에서도 **x64 용**을 설치해야 합니다. 링크가 x64 용을 받아 줍니다.

### 14. VC++ 재배포 가능 패키지 설치

1. 브라우저가 `VC_redist.x64.exe` 를 내려받습니다. 다운로드 창(Edge 는 `Ctrl + J`)에서
   **파일 열기**를 누르거나, **다운로드** 폴더에서 두 번 클릭합니다.
2. **동의함**에 체크하고 **설치**를 누릅니다.

   ![라이선스 동의](images/install-windows/22-vc-license.png)

3. "이 앱이 디바이스를 변경할 수 있도록 허용하시겠어요?" 에서 **예**를 누릅니다.
   게시자가 **Microsoft Corporation** 인지 확인하십시오.

   ![사용자 계정 컨트롤](images/install-windows/23-vc-uac.png)

4. **설치 완료**가 나오면 **닫기**를 누릅니다. 컴퓨터를 다시 시작하라고 하면 다시 시작합니다.

   ![설치 완료](images/install-windows/24-vc-done.png)

### 15. 단독버전 다시 시작

Simple Issue Tracker 의 **내 컴퓨터** 화면으로 돌아와 **시작**을 누릅니다.
위쪽에 **실행 중입니다** 가 보이면 성공입니다.

![실행 중입니다](images/install-windows/25-sa-running.png)

### 16. 열기

**열기**를 누르면 이 컴퓨터의 이슈 트래커가 열립니다. 로그인 없이 바로 쓸 수 있습니다.

![내 컴퓨터 대시보드](images/install-windows/26-local-dashboard.png)

---

## 문제가 생겼을 때

| 증상 | 해결 |
|---|---|
| Edge 에 "일반적으로 다운로드되지 않습니다" 가 뜸 | 2~3단계: **⋯** → **유지** → **∨** → **그래도 계속**. |
| "Windows의 PC 보호" 파란 창 | **추가 정보** → **실행**. |
| "게시자를 확인하지 못했습니다" | **실행**. |
| "디바이스를 변경할 수 있도록 허용하시겠어요?" | **예**. 관리자 암호를 물으면 사내 IT 담당자에게 부탁합니다. |
| 첫 화면에 "에이전트를 연결하십시오" 창 | **나중에**. 이슈 관리에는 필요 없습니다. |
| 서버 주소를 모름 | 회사의 관리자에게 물어봅니다. 서버 없이 쓰려면 2부(단독버전)로 갑니다. |
| 단독버전에 "Visual C++ 재배포 가능 패키지(x64)가 필요합니다" | 13~15단계대로 설치한 뒤 **시작**을 다시 누릅니다. |
| 앱 창을 닫았음 | 바탕 화면 아이콘이나 시작 메뉴에서 **Simple Issue Tracker** 를 다시 엽니다. |
