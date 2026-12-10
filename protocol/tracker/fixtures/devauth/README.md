기기 자격 증명(`Authorization: Relay-Device …`) 서명 벡터다 — v1 앱(IST-122 에서 삭제)의 `protocol/fixtures/devauth/` 를 그대로 옮겼다
(IST-122 T3). **봉투 메시지가 아니므로** `fixtures/` 바로 아래가 아니라 이 하위 디렉터리에 둔다 — `../check-fixtures.mjs` 와
Rust `tracker/protocol` 의 fixture 테스트는 `fixtures/*.json` 만 읽는다.

한 파일이 한 요청의 서명 1건이다. 앱이 서버에 서명해 보내는 요청(하트비트 `POST /api/agent/devices/:id/heartbeat`, 연결 해제
`DELETE /api/agent/devices/:id`)이 이 형식이다.

| 필드 | 뜻 |
|---|---|
| `deploymentOrigin`·`deviceId`·`tsMs`·`method`·`path` | 서명 대상 5개 필드 |
| `body` | 서명이 덮는 요청 본문 바이트(UTF-8 문자열). 본문 없는 요청은 빈 문자열이고, 그때도 `sha256("")` 가 페이로드에 들어간다 |
| `payloadHex` | `"SITKRELAY-DEVAUTH-v2" ‖ lp(…) × 5 ‖ lp(sha256(body))` 의 바이트. `lp` 는 u16 big-endian 길이 ‖ 내용 |
| `privateJwk`·`publicJwk` | 이 파일 전용 P-256 키 |
| `authorization` | 완성된 헤더 값 `Relay-Device <deviceId>.<tsMs>.<sig>`. `sig` 는 ECDSA P-256/SHA-256 r‖s(64바이트) base64url |

읽는 쪽: Rust `app/src-tauri/src/tracker/server/signing.rs` 의 테스트(헤더를 다시 만들어 문자열 일치 — RFC 6979 결정적 서명),
api `api/test/relayLease.test.js`(페이로드 바이트 일치 + 서명 검증).
