#!/usr/bin/env node
// npm packs cli/ at build time and places the result at dist/agent/cli.tgz.
//
// This hosts the instance's onboarding CLI on the instance's own domain:
//   https://<host>/agent/cli.tgz
//
// A user runs `npx -y https://<host>/agent/cli.tgz connect https://<host>` to automate the OAuth
// Device Flow. MCP uses an HTTP transport, so it needs no tarball of its own
// (the client registers just a URL).

import { execFileSync } from 'node:child_process'
import { mkdir, rename, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(__dirname, '..')           // web/
const REPO_ROOT = resolve(PROJECT_ROOT, '..')           // repo root
const OUT_DIR = resolve(PROJECT_ROOT, 'dist', 'agent')

const TARGETS = [
  { src: resolve(REPO_ROOT, 'cli'), out: 'cli.tgz', match: /^simple-tracker-agent-.*\.tgz$/ },
]

await mkdir(OUT_DIR, { recursive: true })

for (const t of TARGETS) {
  if (!existsSync(t.src)) {
    console.warn(`[tarballs] skip ${t.out} — source ${t.src} not found`)
    continue
  }
  // On Windows npm is npm.cmd, which Node only runs through a shell; quote the path for it.
  const win = process.platform === 'win32'
  execFileSync(win ? 'npm.cmd' : 'npm', ['pack', '--pack-destination', win ? `"${OUT_DIR}"` : OUT_DIR], {
    cwd: t.src,
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: win,
  })
  // Rename npm pack's output to a fixed filename.
  const entries = await readdir(OUT_DIR)
  const produced = entries.find((n) => t.match.test(n))
  if (!produced) throw new Error(`[tarballs] could not locate produced tarball for ${t.src}`)
  await rename(resolve(OUT_DIR, produced), resolve(OUT_DIR, t.out))
  console.log(`[tarballs] wrote ${OUT_DIR}/${t.out}`)
}
