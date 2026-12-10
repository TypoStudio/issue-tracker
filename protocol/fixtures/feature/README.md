앱 기능이 프로토콜에 더하는 **기능 메시지**의 예시다(`../../README.md` §3.6·§4.4). 모양은 최상위 fixture 와 같은
`{ outer, inner }` 봉투이고, `inner.type` 이 `<기능 라벨>.<이름>` 이다. 기능 라벨 `board` 는 베이스 테스트의 가짜 기능
(`app/src-tauri/src/base/feature.rs` 의 `TEST_FEATURE`)이다 — 어떤 제품의 것도 아니다.

최상위는 베이스의 33·13 유형이 한 파일씩이고 읽는 쪽이 모두 그것을 세므로, 기능 메시지는 이 하위 디렉터리에 둔다.

| 파일 | 무엇 |
|---|---|
| `board.card.move.json` | 대화에 묶인 기능 명령. 새 작업을 시작하고(`starts_work`) 대화의 `revision` 을 바꾸며 쓰기 승인 등급이 필요하다 |
| `board.card.list.json` | 제어 봉투(`"-"`)의 읽기 기능 명령 |
| `board.card.moved.json` | 기능 이벤트. 대화 행이 있는 대화에만 기록된다 |
| `pages/events-after.json` | 봉투가 아니다. 같은 기록(`log`)을 `/events` 가 기능을 요청하지 않은 페이지(`plain`)와 `&feature=board` 로 요청한 페이지(`optedIn`)에 싣는 모양 — 앞쪽은 기능 이벤트가 빠지고 `cursor` 는 그 뒤까지 간다 |

읽는 쪽 — 셋이 함께 움직인다:

- Rust `app/src-tauri/src/base/runtime/feature_protocol.rs` — 명령은 가짜 기능의 표로 디코드해 왕복하고, 이벤트는 그 표에
  있는 이름인지 본다.
- TS `packages/agent-client/src/relay/protocol.test.ts` — `parseFixture(…, { featurePrefix: 'board' })` 로 읽는다.
- `protocol/check-fixtures.mjs` — 공통 필드·방향·접두사 규칙을 검사한다. `pages/` 는 두 페이지가 기록에서 나온 모양인지 본다.
- `pages/events-after.json` 은 Rust `transport/routes/conversations.rs` 의 테스트가 경로의 답과 대조하고, TS `client.test.ts` 의
  더블이 그대로 답한다.
