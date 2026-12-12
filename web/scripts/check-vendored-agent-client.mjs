#!/usr/bin/env node
// The relay files web vendors from packages/agent-client must stay byte-identical (IST-122 W1), and
// so must the tracker's page types it vendors from protocol/tracker (IST-122 L).
//
// They are copied rather than imported because the web's Docker images copy `web/` alone (plus the
// workspace manifests for the install) and cannot see `../packages` — the same reason the v1 app's `theme.css` was a copy. A product change does
// not belong in these files: put it in a web-owned module (`transportShared.ts`, `appWindow.ts`,
// `relay/tracker/`) so this check keeps meaning "same as the package".
//
//   node web/scripts/check-vendored-agent-client.mjs           # fails on any difference
//   node web/scripts/check-vendored-agent-client.mjs --write   # re-vendors from the package
//
// Runs from the repository checkout only; where `packages/` is absent (the Docker context) it says so
// and exits 0.

import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(WEB, '..', 'packages', 'agent-client', 'src', 'relay')
const TARGET = join(WEB, 'src', 'agent', 'relay')
const TRACKER_SOURCE = join(WEB, '..', 'protocol', 'tracker')

/** Relative to both `relay/` folders. */
export const VENDORED = [
  'protocol.ts',
  'client.ts',
  'poll.ts',
  // The shapes and the key-generation counter `client.ts` imports; the browser pairing flow is the
  // web's own (`tracker/pairing.ts`).
  'pairing.ts',
  'deviceDouble.ts',
  'crypto/envelope.ts',
  'crypto/identity.ts',
  'crypto/keys.ts',
  'crypto/session.ts',
  'crypto/wire.ts',
  'crypto/identityStore.ts',
  'crypto/index.ts',
]

/** Relative to `protocol/tracker/` and to `relay/` (protocol/tracker/README.md). */
export const VENDORED_TRACKER = ['trackerProtocol.ts']

/**
 * The Rust-written vectors the tracker modules are tested against (IST-122 R), relative to
 * `protocol/tracker/fixtures/` and to `relay/tracker/fixtures/` (CLAUDE.md desktop rule 4).
 */
export const VENDORED_TRACKER_FIXTURES = [
  'records/key-envelope.json',
  'records/sealed-records.json',
  'records/attachment-chunks.json',
  'sas/sas-baseline.json',
  'sas/sas-other-deployment.json',
  'sas/sas-substituted-browser-key.json',
]

/** `[label, from, to]` for every vendored file. */
const PAIRS = [
  ...VENDORED.map((file) => [file, join(SOURCE, file), join(TARGET, file)]),
  ...VENDORED_TRACKER.map((file) => [`tracker: ${file}`, join(TRACKER_SOURCE, file), join(TARGET, file)]),
  ...VENDORED_TRACKER_FIXTURES.map((file) => [
    `tracker fixture: ${file}`,
    join(TRACKER_SOURCE, 'fixtures', file),
    join(TARGET, 'tracker', 'fixtures', file),
  ]),
]

if (!existsSync(SOURCE)) {
  console.log(`check-vendored-agent-client: skipped — ${SOURCE} is not in this checkout`)
  process.exit(0)
}

const write = process.argv.includes('--write')
const differing = []
for (const [file, from, to] of PAIRS) {
  const same = existsSync(to) && readFileSync(from).equals(readFileSync(to))
  if (same) continue
  if (write) {
    copyFileSync(from, to)
    console.log(`vendored ${file}`)
  } else {
    differing.push(file)
  }
}

if (differing.length) {
  console.error('These web/src/agent/relay files differ from packages/agent-client/src/relay (or protocol/tracker):')
  for (const file of differing) console.error(`  ${file}`)
  console.error('Re-vendor with: node web/scripts/check-vendored-agent-client.mjs --write')
  process.exit(1)
}
console.log(`check-vendored-agent-client: ${PAIRS.length} files identical${write ? ' (after --write)' : ''}`)
