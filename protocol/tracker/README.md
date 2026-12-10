# 이슈트래커 기능 프로토콜 (`tracker.*`)

베이스 프로토콜 v2(`../README.md`) 위에 이 앱의 기능(`AppFeature.label` = `tracker`)이 더하는 명령·이벤트·기능표 행의 계약이다.
베이스 계약의 "기능 명령"(§3.6)·"기능 이벤트"(§4.4) 규칙을 그대로 따르고, 여기에는 이 기능의 표만 적는다.
이 폴더는 포크 소유다(`fork-owned.txt`) — upstream(Ari Base)에는 없다.

## 규칙 (베이스 §3.6·§4.4 요약)

- 이름은 `tracker.<그룹>.<동작>`(예: `tracker.git.status`), 기능표 행은 `tracker.<이름>`(예: `tracker.git`).
- 봉투·서명·중복 제거·소유권·일시 중지·임대·`expectedRevision`·세대·S-01 상승 질문은 베이스 명령과 같다. 명령마다
  등급(`CommandClass` — 대화에 묶임·새 작업·상태 변경·상승 필요)을 선언하고 앱은 그 등급대로 관문을 적용한다.
- 대화에 묶이지 않는 명령은 `conversationId: "-"`. 기능 이벤트는 대화 행이 있는 대화에만 기록되고 그 대화의
  `/events` 로 나간다 — 제어 명령의 결과는 응답(`command.completed`)과 `GET /v1/commands/:id` 로 받는다.
- 앱이 모르는 `tracker.*` 명령은 베이스의 모르는 유형과 똑같이 403(`frame-inner-schema`)이다. 웹은 기능표에 그 행이 있고
  `capabilities.get` 의 `commands` 에 그 이름이 있을 때만 보낸다.
- 명령·이벤트를 더하거나 빼도 `protocolVersion` 은 그대로다. 기능표 행과 `commands` 목록이 알린다.

## 표

| 그룹 | 명령 | 이벤트 | 기능표 행 | 단계 |
|---|---|---|---|---|
| git | `tracker.git.status` · `diff` · `stages` · `changes` · `file-diff` · `commit-files` · `run-task` · `create-branch` · `propose-file-change` | — | `tracker.git` | L |
| git (그래프) | `tracker.git.log` | — | `tracker.gitGraph` | L |
| templates | `tracker.templates.get` · `put` · `list` | — | `tracker.templates` | L |
| drafts | `tracker.draft.take` | — | `tracker.drafts` | D |
| (위젯) | — (Tauri 명령 `widget_open_agent`·`widget_take_pending`) | — | `tracker.widget` | D |
| jobs | `tracker.job.dispatch` · `cancel` · `list` · `get` · `log` | — | `tracker.jobs` | J |
| jobs (트리거) | `tracker.trigger.list` · `poll-now` | — | `tracker.triggers` | J |
| quick | `tracker.quick.approve` · `start-issue-work` (빠른대화에 묶임) | `tracker.quick.proposal` · `navigate` · `tool-result` · `decided` | `tracker.quickChat` | J |
| browser | `tracker.browser.register-agreement` | — | `tracker.pairing` | R |
| (서버 경유) | — (같은 명령이 서버를 거쳐 간다) | — | `tracker.relay` | R |
| share | `tracker.conversation.share` | — | `tracker.share` | R |
| attachment | `tracker.attachment.put-remote` | `tracker.attachment.shared` | `tracker.remoteAttachments` | R |

필드와 응답은 v1(`workspace.git-*`·`workspace.run-task`·`workspace.create-branch`·`workspace.propose-file-change`·
`templates.*`) 그대로이고 이름만 `tracker.` 아래로 옮겼다 — 타입은 `trackerProtocol.ts`. 모두 제어 명령(`"-"`)이다.

- **폴더**: git 명령은 `workspaceId`(`wks_`)로 폴더를 가리킨다. 앱은 베이스 `sandbox::root_for` 로 그 origin 의 등록부에서
  찾고 지금 다시 검사한다(링크로 바뀐 루트·너무 넓은 루트 거부). 다른 origin 의 id 는 `workspace_not_found`, 폴더를 아직 안
  골랐으면 `native_confirm_required`. `stages` 는 워크스페이스 키(`<orgId>/<PREFIX>`)의 마지막 조각을 프로젝트 접두로 읽어 다른
  프로젝트 코드를 뺀다. 응답에는 절대 경로가 없다(저장소·워크트리는 핸들 — 디렉터리 이름이나 워크스페이스 안 상대 경로).
- **등급**: 이 컴퓨터에 먼저 묻는 명령은 없다(v1 과 같다 — 지킴은 사용자가 고른 폴더와 각 명령의 규칙: 작업 허용 목록,
  브랜치 이름 규칙, 쓰지 않는 제안). `run-task`·`create-branch` 는 **새 작업**이라 일시 중지·임대 무효가 거부한다(v1 에는 없던 관문).
  나머지는 읽기다. `templates.put` 은 대화가 아니라 origin 의 것이라 `revision` 을 올리지 않는다.
- **거부 코드**: v1 그대로 `task_not_allowed`, `branch_name_invalid`, `path_outside_workspace`, 그리고 이 앱이 더한 셋 —
  `revision_invalid`(`diff.ref`·`file-diff.branch`·`file-diff.commit`·`commit-files.sha` 가 `-` 로 시작하거나 공백·제어
  문자를 품었거나, 커밋이 16진 4–64자가 아님 — git 이 옵션으로 읽을 값은 git 을 띄우기 전에 거부한다),
  `path_not_allowed`(아래 제안 경로), `task_busy`(같은 워크스페이스에서 작업이 이미 실행 중, `retryable: true`).
- **git 실행**: 저장소 설정이 읽기에서 프로그램을 띄우지 못하게 모든 git 을 `-c core.fsmonitor=false -c core.hooksPath=/dev/null
  --no-pager` 로, diff 를 내는 명령은 `--no-ext-diff --no-textconv` 로 띄운다(빈 `diff.external=` 은 git 이 ""를 실행하려 해서
  쓰지 않는다). 리비전 앞에는 저장소에서 읽은 것까지 항상 `--end-of-options`. 읽기 한 번은 30초·출력 16 MiB 가 상한이고(diff 는
  답 상한 512 KiB 를 넘는 순간 git 을 끊고 `truncated: true`), 실패 문장에는 git 의 stderr 를 싣지 않는다(디렉터리 이름이 든다 —
  앱 로그에만 남긴다). 샌드박스 거부도 고정 문장으로 답한다.
- **`file-diff` 의 `worktree`**: 그 브랜치가 체크아웃된 작업 트리(`git worktree list` — 저장소 자신이거나 옆 작업 트리)에서
  읽는다. 체크아웃이 없으면 거부. 경로는 응답에도 거부에도 없다. `path` 는 읽는 디렉터리 기준으로 다시 검사한다.
- **`propose-file-change` 경로**: 워크스페이스 안이라도 `.git` 디렉터리 아래(이름으로든 링크로든, 대소문자 무관)와 git 이
  무시하는 파일(`git check-ignore` — `.env`·빌드 산출물·로컬 키)은 `path_not_allowed` 다. 제안은 현재 내용을 diff 의 `-` 쪽으로
  돌려주므로 경로를 대는 것이 곧 읽기다. 저장소가 아닌 폴더에는 앞의 규칙만 적용된다.
- **`status` 의 `fetch: true`**: 네트워크를 쓰는 유일한 읽기라, origin 이 일시 중지됐거나 임대가 무효면 가져오기 없이 로컬
  상태만 답한다(거부하지 않는다).
- **`run-task`**: 워크스페이스(origin+`workspaceId`)당 하나씩. 자식은 자기 프로세스 그룹에서 돌고 600초 기한이나 명령 취소 때
  그룹째 죽인다(Windows 는 `taskkill /T`). 출력은 스트림마다 끝부분 200,000 바이트만 메모리에 둔다.
- **템플릿**: origin 마다 `tracker_templates`(스키마 단계 1002, 본문 봉인, origin 삭제 때 같이 지움). `templateId` 는 `execute`
  또는 `tpl_execute`. `fallbackToDefault: true` 는 저장한 것과 상관없이 기본 본문을 준다.

### 초안·위젯 (D)

v1 `draft.take` 그대로(필드 `draftId`, 응답 `{issueCode, text, sourceOrigin, createdAtMs}`, 거부 `draft_not_found`), 이름만 옮겼다.

- **초안 링크**: `<scheme>://draft?deployment=<origin>&issue=<CODE>&text=<≤2 KiB>&source=<page origin>`. 앱은 ① 피커에서
  접속한 적 있는 서버인지부터 본다(아니면 창도 초안도 없이 로그만) ② 이슈 코드 모양 ③ 본문은 받은 그대로 2 KiB 상한,
  줄바꿈·탭 외 제어 문자와 보이지 않는 서식 문자(bidi·폭 없는 문자·태그 문자) 제거 ④ `source` 는 http(s) origin 일 때만
  주장으로 기록 ⑤ 링크는 3초에 하나. 본문은 앱 메모리에(10분, 32개 상한) 두고 `<origin>/agent/draft?issue=…&draft=dft_…`
  를 연다 — 이미 그 페이지에 있는 창이나 피커, 아니면 앞 창 옆의 새 탭(사용자가 보던 페이지는 옮기지 않는다). 주소에 본문은 없다.
- **`tracker.draft.take`**: 초안은 연 **창**(라벨)에 묶인다. 그 창의 에이전트 승인으로 보낸 요청만(= 그 origin, 그 창이
  로그인한 계정) 한 번 가져간다. 다른 창·다른 서버·중계로 온 요청·모양이 틀린 id 는 모두 `draft_not_found` — 없는 것과
  같게 답하고, 남의 것은 소비하지 않는다. 제어 명령이며 새 작업이 아니다.
- **위젯**(`tracker.widget`, 프로토콜 명령 없음): 외부 창(`ext-*`)의 제3자 페이지가 부를 수 있는 기능 명령은
  `widget_open_agent` 하나(`AppFeature::external_commands`). 요청은 그 서버에 이미 열린 서버 창 하나에 맡겨 두고(60초),
  앱은 사용자가 보고 있던 페이지일 때만 그 창을 앞으로 가져온다(15초에 한 번). 원격 페이지로 가는 Tauri 이벤트는 없다(S-27)
  — 페이지가 창 포커스·탭 표시 때 `widget_take_pending`(서버 창 명령)으로 가져가고, 사용자 승인 창을 거친 뒤에만 대화 입력에
  채운다(IST-87).

### 작업·개인 트리거·빠른대화 (J)

v1 의 `job.*`·`trigger.*`·`quick.*` 를 이름만 옮겼다(필드·응답 그대로, 타입은 `trackerProtocol.ts`). 바뀐 점만 적는다.

- **계정별**(IST-75): 작업은 보낸 페이지의 계정으로 기록되고 그 계정의 페이지만 보고·읽고·취소한다(다른 계정·다른 origin 의 id 는
  `job_not_found`). `trigger.list`·`poll-now` 도 묻는 계정의 연결만 — 이 컴퓨터에 그 계정의 루프가 없으면 `workerActive: false`.
- **`job.dispatch`** 는 새 작업(일시 중지·임대 무효 거부). 작업 폼이 묻지 않고 실행하는 CLI — 프리셋 그대로의 인자로 도는
  세션 CLI(`claude -p`·`codex exec`·`gemini -p`, v1 과 같다) 포함 — 는 서버 origin(T3)이면 이 컴퓨터에서 묻고(예 → 그 폼, 아니오 →
  `native_denied`, 물을 수 없음 → `native_confirm_required`. 예는 그 origin·러너·작업 폴더에 앱 종료까지 남아 같은 러너의 다음
  작업은 묻지 않는다 — 단발 대화의 S-11 권한과 같은 것이다), 앱 자신의 화면(번들·실행 중인 단독버전)은 묻지 않는다, 제한 폼이 있는 CLI 는 그 폼으로 묻지 않고 돈다(베이스
  `oneshot::launch_form`). 질문은 베이스 S-01 장치를 함께 쓴다 — 거절하면 그 origin 은 60초 동안 창 없이 `native_denied`, 질문은
  origin 마다 한 번에 하나. 창에는 요청한 곳·러너·작업 폴더·계정·요청 앞부분(200자, 제어 문자 제거)이 보인다. 계정마다 서버별로
  대기·진행 중 작업은 20개까지(넘으면 `job_limit`, 재시도 가능). `previousSessionId` 는 묻는 계정이 볼 수 있는 작업의 세션만
  (`[A-Za-z0-9_-]{1,128}`, `-` 로 시작하지 않음 — 아니면 `job_not_found`). 작업 로그는 origin 의 `scratch/` 에 두고 작업이
  저장소에서 밀려날 때 지운다. 앱이 끝나면 진행 중 작업의 프로세스 그룹을 바로 끝낸다. 작업 진행 이벤트는 없다 — v1 처럼
  `job.get` 으로 읽는다.
- **개인 트리거**: 서버 창으로 연결된 계정(T3)마다 루프 하나가 그 계정의 대기열을 기기 서명으로 읽고 가져가 대화 하나로 돌린다.
  폴더는 워크스페이스 키 `<orgId>/<PREFIX>`(페이지가 `workspace.register-root` 로 등록), 대화의 context 는
  `{kind:'issue', id:<코드>, meta:{orgId, projectId}}`, 주체(principal)는 그 계정. 작업이 도는 동안 그 대화의 서버 MCP 호출은
  계정 토큰이 아니라 **작업 토큰**으로 간다(서버가 에이전트의 쓰기와 사람의 쓰기를 가른다). 연결이 끝나면(해제·서버 회수·서버
  삭제) 그 계정의 진행 중 작업을 서버에 실패로 알리고 세션을 끝낸다. 연결 일시 중지(서버별·전체) 동안은 대기열을 읽지도 가져가지도
  않는다. 가져온 작업의 `permissionMode` 가 목록의 `permissionCeiling` 을 넘으면 실행하지 않고 실패로 알린다. 사람의 대화에
  이어 간 작업은 끝나면 그 대화의 모드를 작업 전으로 돌려놓는다.
- **빠른대화**: 베이스 `conversation.start{context:{kind:'quick', id:<orgId>, meta:{orgId}}}` 로 연다. 이 kind 는 기능이 맡으므로
  (베이스 S1b) 러너를 띄우지 않고, `conversation.prompt`·`interrupt`·`stop` 이 빠른대화 루프로 간다. 질문·첨부는 베이스가 기록한다.
  v2 의 `conversation.prompt` 에는 `browserTabId` 가 없으므로 `navigate` 는 물은 명령의 id(`targetCommandId`)로 보낸다 — 그 id 를
  만든 탭만 안다. 결정 명령은 자기 `browserTabId` 를 그대로 싣는다(`decided.decidedByTabId`, 승인 뒤 보고 턴의 `targetTabId`).
  자격 증명은 대화 주체의 계정 토큰(T3), 단독버전 창(T2)이면 앱이 단독버전에 서명한 토큰이다.
- **결정 명령의 등급**: `approve`·`start-issue-work` 는 빠른대화에 묶이고 새 작업이며 **상승 필요**(S-01) — 이 앱의 자격으로
  서버에 적용하거나 이 컴퓨터에서 작업을 시작하므로, 쓰기 도구 승인과 같은 질문을 대화당 한 번 거친다.
- **대화 첨부 → 이슈(IST-53)**: 대화의 MCP `create_issue`·`create_ticket`·`attach_file` 이 답하면(베이스 도구 관문의
  `after_tool_call`) 답의 `[chat-attachments]` 줄이 가리키는, 호출이 직접 이름 댄 이 대화의 첨부만 그 이슈로 올리고 대화에
  `attach_chat_files` 도구 줄로 남긴다.
- **재시작**: 앞 실행이 남긴 실행 중 작업은 `failed`(`error: app_restart`).

### 외부 브라우저·서버 경유·공유·원격 첨부 (R)

v1 `browser.register-agreement`·`conversation.share`·`attachment.put-remote`·`attachment.shared` 그대로(필드·응답), 이름만 옮겼다.
`conversation.share` 와 `attachment.put-remote` 는 **대화에 묶인 명령**이다(`conversationId` 가 그 대화) — 나머지 명령은 제어(`"-"`).

- **페어링**: `<scheme>://pair?pairingId=…&deployment=…` → 앱이 페어링을 읽고(자격 없음) 제안 → 이 컴퓨터의 네이티브 창에서
  확인 코드(SAS) 비교 → 브라우저가 자기 로그인으로 `finalize` → 앱이 결과를 수거해 그 계정의 연결(`tracker_enrollments`,
  에이전트 토큰, 임대)과 브라우저 승인(`tracker_browser_approvals`, 단계 1003, 봉인)을 남긴다. 브라우저는
  `POST /v1/feature/pairings/complete {pairingId, browserKeyId}`(베이스 §기능 경로, 세션 전) 로 이 컴퓨터가 가진 기기 키를 묻는다.
  승인은 **그 계정의 연결이 살아 있는 동안만** 답하고 연결의 기기를 따른다 — 서버가 기기를 회수하거나 사람이 연결을 해제하면
  그 계정의 브라우저 승인과 세션이 함께 끝난다.
- **`tracker.browser.register-agreement`**: 주체는 프레임을 서명한 승인 키(페이로드가 아니다), 주장은 승인된 신원 키로 검증.
  앱 창의 키는 문서 하나의 것이라 거부한다. 응답 `{registered: true}` 뒤에 앱이 그 승인 범위의 키 봉투를 서버에 올린다.
- **기록 키**: `(서버, 계정, 대화, 세대)` 마다 하나(`tracker_record_keys`). 한 계정의 브라우저에게 다른 계정의 키는 가지 않는다.
  제어 `-` 도 계정마다 키가 따로다. 앱이 아직 키를 만들지 않은 대화의 서버 경유 명령은 그 계정의 `-` 키로, **그 대화의 id 로
  유도한** 명령 키로 오간다. 벡터는 `fixtures/records/`·`fixtures/sas/`(Rust 가 쓴다).
- **서버 경유**(`tracker.relay`): 사람이 서버 창에서 그 계정의 **원격 접근**을 켜야(앱의 네이티브 확인) 그 계정의 기기로 서버
  대기열을 읽는다. 받은 프레임은 루프백과 같은 `run_command`(local: false)를 지난다. 그 전에 서버의 `commandId` 와 프레임의 것,
  프레임이 가리키는 기기와 그 계정의 기기, 보낸 브라우저가 그 계정으로 승인됐는지를 본다. 거부는 봉인된 답 없이 `rejected`.
  키 봉투는 서버 배치 모양(`{conversationId, keyGeneration, browserKeyId, envelope}` 의 배열)으로 올린다.
- **공유**(`tracker.share`): 켜면 결정을 먼저 쓰고(`tracker_shares`), 대화 키를 그 계정의 브라우저에게 내고, 스냅샷·현재 세대
  기록을 봉인해 대기열(`tracker_outbox`)에 — 이후 그 대화의 모든 이벤트가 기록될 때마다(도구 결과 제외). 끄면 업로드를 먼저
  멈추고 대기열을 거두고 그다음 서버 사본 삭제를 요청한다. 앱 창(번들·단독버전)의 대화는 계정이 없어 `scope` 로 거부한다.
- **원격 첨부**(`tracker.remoteAttachments`): 브라우저가 봉인해 객체 저장소에 올린 뒤 `put-remote` 로 모양만 알린다. 앱은 직접
  내려받아(https, 로컬 서버면 이 컴퓨터의 http 만) 크기·다이제스트·매니페스트·형식·용량 한도를 다시 보고, 거부하면 객체를 지운다.
  새 작업이라 임대가 무효면 `lease_inactive`.

## 함께 움직이는 네 곳

| 산출물 | 역할 |
|---|---|
| `fixtures/*.json` | 유형마다 한 파일. 명령은 Rust 가 디코드해 왕복하고, 모르는 필드 하나를 더하면 거부되는지도 본다 |
| `app/src-tauri/src/tracker/protocol/` | `mod.rs` 의 그룹 등록표(`GROUPS`)와 그룹별 파일 |
| `trackerProtocol.ts` | 페이지의 타입·이름 목록. 웹은 이 파일을 `web/src/agent/relay/trackerProtocol.ts` 로 바이트 그대로 벤더링한다 |
| `fixtures/devauth/*.json` | 봉투가 아닌 서명 벡터(기기 자격 증명 `Relay-Device`, T3). 하위 디렉터리라 위 두 검사의 대상이 아니다 — `fixtures/devauth/README.md` |
| `check-fixtures.mjs` | fixture 가 표(명령마다 필수·선택 필드)를 벗어나지 않았는지, `trackerProtocol.ts` 의 이름 목록이 표와 같은지 검사(`node protocol/tracker/check-fixtures.mjs`) |

명령·이벤트를 더하거나 필드를 바꾸면 네 곳을 같은 커밋에서 고친다.
