#!/usr/bin/env node
// Runs the tauri CLI with this build's module features: `node ../scripts/tauri.mjs <tauri args…>`,
// from app/ (the `yarn dev` / `yarn build` scripts). The modules' `--features` (scripts/modules.mjs)
// go right after the subcommand, ahead of any `--` that hands the rest to cargo or the app.
//
// A package.json script cannot use `$(node scripts/modules.mjs --features)`: yarn runs scripts with
// cmd.exe on Windows, which has no command substitution, so the build there passed the literal text.
// The CLI is started through node itself, without a shell, so no argument is quoted or split twice.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolve } from './modules.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

let modules
try {
  modules = resolve()
} catch (e) {
  console.error(`error: ${e.message}`)
  process.exit(2)
}
const require = createRequire(join(root, 'app/package.json'))
const pkg = require.resolve('@tauri-apps/cli/package.json')
const cli = join(dirname(pkg), require(pkg).bin.tauri)
const [command, ...rest] = process.argv.slice(2)

// `APP_DEV_PORT=1421 yarn dev` moves the Vite dev server off its usual port, for when another
// app's dev server already holds it. Both halves have to move together (where Vite listens and
// where the app loads its pages from), so they are set here in one config override. The app
// reads the port back from this `devUrl` (`shell/pages.rs`).
let devPort = []
if (command === 'dev' && process.env.APP_DEV_PORT) {
  const port = Number(process.env.APP_DEV_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    console.error(`error: APP_DEV_PORT must be a port number from 1024 to 65535, got "${process.env.APP_DEV_PORT}"`)
    process.exit(2)
  }
  const { build } = require(join(root, 'app/src-tauri/tauri.conf.json'))
  const devUrl = new URL(build.devUrl)
  devUrl.port = String(port)
  devPort = ['-c', JSON.stringify({ build: { devUrl: devUrl.href, beforeDevCommand: `${build.beforeDevCommand} --port ${port}` } })]
}
const args = [command, ...(modules.length ? ['--features', modules.join(',')] : []), ...devPort, ...rest].filter((a) => a !== undefined)
const run = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
if (run.error) {
  console.error(`error: ${run.error.message}`)
  process.exit(1)
}
process.exit(run.status ?? 1)
