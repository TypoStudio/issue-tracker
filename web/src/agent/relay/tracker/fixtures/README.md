# Fixtures for the tracker modules

`records/` and `sas/` are **vendored** from `protocol/tracker/fixtures/` (IST-122 R1), which the app's
Rust tests write (`app/src-tauri/src/tracker/records/fixtures.rs`, `RELAY_REGEN_FIXTURES=1`). They are
copies because the web's Docker build context is `./web` alone; `node web/scripts/check-vendored-agent-client.mjs`
keeps them byte-identical (`--write` re-vendors).

`conversation.snapshot.json` is a copy of the v1 app's fixture, kept for the test that still reads it
(`transport/__tests__/remote-equivalence.test.ts`).
