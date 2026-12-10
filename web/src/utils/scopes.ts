// API-token scope wording, shared by the device-flow consent screen and the personal token form.
//
// The scope ids come from the server (`GET /auth/me/tokens` and the consent request both return
// them); only the wording is local, so a requesting app can never write what the user reads.
// The ":" is dropped because vue-i18n paths are dotted segments and dictionary keys have to be
// plain identifiers.

export const scopeKey = (scope: string) => scope.replace(/[^a-zA-Z0-9]/g, '_')

export const scopeLabelKey = (scope: string) => `scopes.${scopeKey(scope)}.label`
export const scopeDescKey = (scope: string) => `scopes.${scopeKey(scope)}.desc`

// Scopes that go beyond doing the work: destroying it, rewiring integrations, or administering
// agents and configuration. Mirrors PRIVILEGED_SCOPES in api/src/config/scopes.js. Used only to
// emphasise them on a consent screen — the server remains the authority on what may be granted.
export const PRIVILEGED_SCOPES = [
  'issues:delete', 'webhooks:admin', 'triggers:admin', 'agents:admin', 'config:admin',
  'widget:admin',
]

export const isPrivilegedScope = (scope: string) => PRIVILEGED_SCOPES.includes(scope)

/** "issues:read issues:write" | "a,b" → unique, ordered scope ids. */
export function parseScopes(scope: string | null | undefined): string[] {
  const out: string[] = []
  for (const raw of String(scope || '').split(/[\s,]+/)) {
    const v = raw.trim()
    if (v && !out.includes(v)) out.push(v)
  }
  return out
}
