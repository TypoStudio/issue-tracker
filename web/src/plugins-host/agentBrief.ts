// Plugin build sessions (IST-60). The opening prompt itself comes from the server
// (GET /plugins/builder-prompt, api/src/mcp/pluginAuthoringGuide.js) so the web and MCP clients
// start from the same text.

/** Same rule as the server's manifest validation. `drafts` is taken by the drafts route. */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/
export const isValidPluginId = (id: string) => PLUGIN_ID_RE.test(id) && id !== 'drafts'

/**
 * The session label of a plugin build conversation. It is not an issue code — no issue backs the
 * conversation, and a plugin is installed separately rather than living in the project the runner
 * starts in — so the session window hides its issue and source tools for it, and the activity lists
 * keep it out of the per-org issue filter.
 */
export const PLUGIN_SESSION_CODE = 'PLUGIN'

// Which plugin — and which organization — a build conversation is about, by session id. Kept in
// this browser rather than on the session: the session record travels through the relay protocol,
// and a field there would mean a protocol change. The session itself carries only the PLUGIN label,
// so without the org here every org's plugin conversations showed in every org's lists.
const SESSION_PLUGIN_KEY = 'it-plugin-sessions'
const SESSION_PLUGIN_MAX = 50

type SessionPluginRow = [sessionId: string, pluginId: string, orgId?: string]

function readSessionPlugins(): SessionPluginRow[] {
  try {
    const v = JSON.parse(localStorage.getItem(SESSION_PLUGIN_KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function rememberPluginSession(sessionId: string, pluginId: string, orgId: string) {
  const rest = readSessionPlugins().filter(([sid]) => sid !== sessionId)
  const rows: SessionPluginRow[] = [[sessionId, pluginId, orgId], ...rest]
  localStorage.setItem(SESSION_PLUGIN_KEY, JSON.stringify(rows.slice(0, SESSION_PLUGIN_MAX)))
}

/** The plugin and org a build conversation was started for, or null when this browser did not start it. */
export function pluginSessionOf(sessionId: string): { pluginId: string; orgId: string | null } | null {
  const row = readSessionPlugins().find(([sid]) => sid === sessionId)
  return row ? { pluginId: row[1], orgId: row[2] || null } : null
}
