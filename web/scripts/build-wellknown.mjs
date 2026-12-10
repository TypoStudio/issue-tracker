#!/usr/bin/env node
// Generates the static .well-known/issue-tracker-agent.json at build time.
//
// Derives the host base from VITE_API_URL (the env or .env.production) and writes it to
// dist/.well-known/issue-tracker-agent.json.
//
// Being a static file, it's served ahead of the SPA fallback on CloudFront, Vercel, Netlify or
// Nginx alike — no host routing configuration needed.

import { writeFile, mkdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(__dirname, '..')
const ENV_FILE = resolve(PROJECT_ROOT, '.env.production')
const OUT_DIR = resolve(PROJECT_ROOT, 'dist', '.well-known')
const OUT_FILE = resolve(OUT_DIR, 'issue-tracker-agent.json')

async function readEnvFile(path) {
  if (!existsSync(path)) return {}
  const txt = await readFile(path, 'utf8')
  const out = {}
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return out
}

const envFile = await readEnvFile(ENV_FILE)
const apiUrl = process.env.VITE_API_URL || envFile.VITE_API_URL || 'http://localhost:4000/api'
const base = apiUrl.replace(/\/api\/?$/, '')
const host = base.replace(/^https?:\/\//, '')

const manifest = {
  version: '1.0',
  service: { name: 'Simple Issue Tracker', host },
  api: {
    baseUrl: `${base}/api`,
    openapi: `${base}/api/docs.json`,
  },
  oauth: {
    deviceAuthorizationEndpoint: `${base}/api/oauth/device/authorize`,
    tokenEndpoint: `${base}/api/oauth/device/token`,
    supportedScopes: [
      'issues:read', 'issues:write', 'issues:delete',
      'comments:write', 'suggestions:write',
      'webhooks:admin', 'agents:admin', 'config:admin',
    ],
  },
  mcp: {
    transport: 'http',
    endpoint: `${base}/api/mcp`,
    installCommand: `claude mcp add issue-tracker --transport http ${base}/api/mcp --header "Authorization: Bearer $IT_TOKEN"`,
  },
  cli: {
    tarballUrl: `${base}/agent/cli.tgz`,
    installCommand: `npx -y ${base}/agent/cli.tgz connect ${base}`,
  },
  agent: {
    guideUrl: `${base}/api/agent/guide`,
    promptsUrl: `${base}/api/agent/prompts`,
    contextUrl: `${base}/api/agent/context`,
  },
}

await mkdir(OUT_DIR, { recursive: true })
await writeFile(OUT_FILE, JSON.stringify(manifest, null, 2) + '\n')
console.log(`[wellknown] wrote ${OUT_FILE} (host=${host})`)

// ── OAuth 2.1 discovery metadata (for remote MCP connectors such as Claude Desktop) ──
// CloudFront and S3 route .well-known paths to the static origin rather than the API, so this metadata
// has to be emitted as a static file for OAuth discovery to receive JSON instead of index.html.
// The file has no extension so its content-type may not be application/json, but MCP clients parse the
// body with response.json(), so a JSON body works regardless.
const MCP_SCOPES = ['issues:read', 'issues:write', 'comments:write']

const protectedResource = {
  resource: `${base}/api/mcp`,
  authorization_servers: [base],
  scopes_supported: MCP_SCOPES,
  bearer_methods_supported: ['header'],
}
const authorizationServer = {
  issuer: base,
  authorization_endpoint: `${base}/oauth/authorize`,
  token_endpoint: `${base}/api/oauth/token`,
  registration_endpoint: `${base}/api/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: MCP_SCOPES,
}

const PR_FILE = resolve(OUT_DIR, 'oauth-protected-resource')
const AS_FILE = resolve(OUT_DIR, 'oauth-authorization-server')
await writeFile(PR_FILE, JSON.stringify(protectedResource, null, 2) + '\n')
await writeFile(AS_FILE, JSON.stringify(authorizationServer, null, 2) + '\n')
console.log(`[wellknown] wrote oauth-protected-resource + oauth-authorization-server (base=${base})`)
