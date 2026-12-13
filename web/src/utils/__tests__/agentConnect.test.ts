import { describe, expect, it } from 'vitest'
import { buildAgentConnect, buildAgentPrompt } from '@/utils/agentConnect'

describe('buildAgentConnect', () => {
  it('derives every address from an absolute API base', () => {
    const c = buildAgentConnect('https://it.example.com/api', 'https://ignored.test')
    expect(c.origin).toBe('https://it.example.com')
    expect(c.mcpUrl).toBe('https://it.example.com/api/mcp')
    expect(c.manifestUrl).toBe('https://it.example.com/.well-known/issue-tracker-agent.json')
    expect(c.guideUrl).toBe('https://it.example.com/api/agent/guide')
    expect(c.claudeCommand).toBe('claude mcp add issue-tracker --transport http https://it.example.com/api/mcp --header "Authorization: Bearer $IT_TOKEN"')
    expect(c.cliCommand).toBe('npx -y https://it.example.com/agent/cli.tgz connect https://it.example.com')
    expect(c.oauth).toEqual({
      authorizeUrl: 'https://it.example.com/oauth/authorize',
      tokenUrl: 'https://it.example.com/api/oauth/token',
      registerUrl: 'https://it.example.com/api/oauth/register',
      metadataUrl: 'https://it.example.com/.well-known/oauth-authorization-server',
    })
  })

  it('resolves a relative API base against the page origin', () => {
    const c = buildAgentConnect('/api', 'https://app.example.com')
    expect(c.origin).toBe('https://app.example.com')
    expect(c.mcpUrl).toBe('https://app.example.com/api/mcp')
  })

  it('ignores trailing slashes', () => {
    expect(buildAgentConnect('https://it.example.com/api/', 'https://x.test').mcpUrl).toBe('https://it.example.com/api/mcp')
    expect(buildAgentConnect('/api/', 'https://app.example.com/').origin).toBe('https://app.example.com')
  })

  it('handles the localhost default', () => {
    const c = buildAgentConnect('http://localhost:4000/api', 'http://localhost:5173')
    expect(c.origin).toBe('http://localhost:4000')
    expect(c.mcpUrl).toBe('http://localhost:4000/api/mcp')
  })
})

describe('buildAgentPrompt', () => {
  it('contains the four URLs and no token', () => {
    const c = buildAgentConnect('https://it.example.com/api', 'https://x.test')
    const p = buildAgentPrompt(c, (v) => `${v.origin} ${v.mcpUrl} ${v.manifestUrl} ${v.guideUrl} IT_TOKEN`)
    for (const u of [c.origin, c.mcpUrl, c.manifestUrl, c.guideUrl]) expect(p).toContain(u)
    expect(p).toContain('IT_TOKEN')
    expect(p).not.toMatch(/itk_/)
  })
})
