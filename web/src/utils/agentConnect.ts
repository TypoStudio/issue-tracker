// Addresses and commands for connecting an agent. Mirrors scripts/build-wellknown.mjs so the UI and
// the static discovery files never disagree. Pure on purpose: no Vue, no window access.

export interface AgentConnectInfo {
  origin: string
  mcpUrl: string
  manifestUrl: string
  guideUrl: string
  claudeCommand: string
  cliCommand: string
  oauth: {
    authorizeUrl: string
    tokenUrl: string
    registerUrl: string
    metadataUrl: string
  }
}

export const MCP_SCOPES = ['issues:read', 'issues:write', 'comments:write'] as const

/**
 * `apiBase` is VITE_API_URL (absolute like `https://host/api`, or relative like `/api`).
 * `pageOrigin` resolves a relative base. The site origin is the API base without its `/api` tail.
 */
export function buildAgentConnect(apiBase: string, pageOrigin: string): AgentConnectInfo {
  const base = (apiBase || '').trim().replace(/\/+$/, '')
  const absolute = /^https?:\/\//i.test(base) ? base : `${pageOrigin.replace(/\/+$/, '')}${base.startsWith('/') ? '' : '/'}${base}`
  const origin = absolute.replace(/\/api$/, '').replace(/\/+$/, '')
  const mcpUrl = `${origin}/api/mcp`
  return {
    origin,
    mcpUrl,
    manifestUrl: `${origin}/.well-known/issue-tracker-agent.json`,
    guideUrl: `${origin}/api/agent/guide`,
    claudeCommand: `claude mcp add issue-tracker --transport http ${mcpUrl} --header "Authorization: Bearer $IT_TOKEN"`,
    cliCommand: `npx -y ${origin}/agent/cli.tgz connect ${origin}`,
    oauth: {
      authorizeUrl: `${origin}/oauth/authorize`,
      tokenUrl: `${origin}/api/oauth/token`,
      registerUrl: `${origin}/api/oauth/register`,
      metadataUrl: `${origin}/.well-known/oauth-authorization-server`,
    },
  }
}

/** Same default the rest of the web app uses when VITE_API_URL is unset. */
export function resolveApiBase(): string {
  return String((import.meta as any).env?.VITE_API_URL || 'http://localhost:4000/api')
}

/**
 * Prompt to hand an agent. Takes a translator so the wording lives in i18n. It never receives the
 * token: the agent is told to read it from IT_TOKEN.
 */
export function buildAgentPrompt(info: AgentConnectInfo, translate: (params: Record<string, string>) => string): string {
  return translate({
    origin: info.origin,
    mcpUrl: info.mcpUrl,
    manifestUrl: info.manifestUrl,
    guideUrl: info.guideUrl,
  })
}
