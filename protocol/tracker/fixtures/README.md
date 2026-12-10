이슈트래커 기능 메시지(`tracker.*`)의 fixture 다. 파일마다 `{ outer, inner }` 봉투 하나, 이름은 `<inner.type>.json`.
단계(L·J·D·R)가 그룹을 되살릴 때 그 그룹의 명령·이벤트마다 한 파일씩 더한다 — 지금은 L 의 `tracker.git.*`·`tracker.templates.*`.

읽는 쪽: Rust `app/src-tauri/src/tracker/protocol/mod.rs` 의 테스트(명령은 디코드해 왕복, 이벤트는 표에 있는지),
웹 `trackerProtocol.ts` 의 테스트(웹이 벤더링할 때 함께 생긴다), `../check-fixtures.mjs`. Rust 테스트는 명령 fixture 마다 모르는 필드
하나를 더해 디코드가 거부하는지도 본다(`feature_protocol::fixture_checks`).
