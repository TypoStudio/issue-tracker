#!/usr/bin/env node
// Every `*.test.ts` under `src/` must be matched by an entry of `include` in `vitest.config.ts` (IST-3).
//
// The config names its tests file by file on purpose (see the comment above `include`), so a new test
// that is not added there is silently never run — `vitest run` reports green without it. This check
// turns that omission into a failure in front of `yarn test`.
//
//   node web/scripts/check-vitest-include.mjs
//
// The `include` array is read as text rather than by importing the config, so the check needs no
// TypeScript loader and no installed dependencies.

import { globSync, readFileSync } from 'node:fs'
import { dirname, join, matchesGlob } from 'node:path'
import { fileURLToPath } from 'node:url'

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG = join(WEB, 'vitest.config.ts')

function readInclude() {
  const text = readFileSync(CONFIG, 'utf8')
  const block = /\binclude\s*:\s*\[([\s\S]*?)\]/.exec(text)
  if (!block) throw new Error(`no \`include: [...]\` array in ${CONFIG}`)
  // Drop line comments first so a quoted path inside a comment does not count as an entry.
  const body = block[1].replace(/\/\/.*$/gm, '')
  const patterns = [...body.matchAll(/(['"`])([^'"`]+)\1/g)].map((m) => m[2])
  if (patterns.length === 0) throw new Error(`\`include\` in ${CONFIG} has no entries`)
  return patterns
}

const patterns = readInclude()
const tests = globSync('src/**/*.test.ts', { cwd: WEB }).map((p) => p.split('\\').join('/')).sort()
const missing = tests.filter((file) => !patterns.some((pattern) => matchesGlob(file, pattern)))

if (missing.length > 0) {
  console.error(`check-vitest-include: ${missing.length} test file(s) not in vitest.config.ts \`include\` — they never run:`)
  for (const file of missing) console.error(`  ${file}`)
  console.error('Add each one to `include` (with a one-line comment saying what it covers).')
  process.exit(1)
}
console.log(`check-vitest-include: all ${tests.length} test files are in \`include\`.`)
