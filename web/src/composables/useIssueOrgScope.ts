// Which organization a piece of agent work belongs to.
//
// Sessions and jobs are keyed by issue code alone — the sidecar has no notion of organizations
// — so the only thing tying one to an org is its project prefix. issueStore.projects already
// holds exactly the active org's projects and is reloaded on every switch, which makes it the
// authority here.
//
// The other half of the scope is the server, and that one is settled before this: the agent
// stores only ever hand out work started against this window's server (see `onThisServer` in
// utils/windowSession). Prefixes could not have done it — a local docker instance and the hosted
// one carry the same ones.

import { computed } from 'vue'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import { PLUGIN_SESSION_CODE, pluginSessionOf } from '@/plugins-host/agentBrief'

export function useIssueOrgScope() {
  const issueStore = useIssueStore()
  const orgStore = useOrgStore()

  const prefixes = computed(
    () => new Set(issueStore.projects.map((p) => p.prefix).filter(Boolean)),
  )

  /**
   * Before loadMeta finishes there is nothing to match against. Admitting everything then is
   * deliberate: hiding work on every reload reads as data loss, while a stray row for a moment
   * does not.
   */
  function inActiveOrg(issueCode: string): boolean {
    if (!prefixes.value.size) return true
    return prefixes.value.has(issueCode.split('-')[0] ?? '')
  }

  /**
   * Work no organization can claim (RLY-5-68).
   *
   * A 빠른 검색 conversation on the relay road is recorded with **no issue at all** —
   * `conversation.start { kind: 'quick' }` carries no issue code — so there is no prefix to match,
   * and matching is the only thing `inActiveOrg` can do. Admitting these is not leniency: they
   * belong to whoever is signed in on this server, exactly as the palette's own conversation does.
   *
   * Left out of `inActiveOrg` itself on purpose. That answer is also read as "this window can fetch
   * the issue" (`openable`), and for a row with no issue the honest answer there is still no.
   */
  function orgless(issueCode: string): boolean {
    // A plugin build conversation (IST-60) carries a label, not an issue code — it belongs to no
    // project, so the per-org filter has nothing to match it against.
    return !issueCode.trim() || issueCode === PLUGIN_SESSION_CODE
  }

  /**
   * A plugin build conversation (IST-60) belongs to the org it was started in — a plugin is an org's.
   * The session has no prefix to say so, so the org comes from this browser's record of it; one this
   * browser has no record of (started elsewhere, or before the org was recorded) is not shown.
   */
  function pluginSessionInActiveOrg(sessionId: string): boolean {
    const rec = pluginSessionOf(sessionId)
    return !!rec?.orgId && rec.orgId === orgStore.activeOrgId
  }

  /** The list filter for a session or job row: plugin conversations by their org, the rest as before. */
  function rowInActiveOrg(row: { id?: string; issueCode: string }): boolean {
    if (row.issueCode === PLUGIN_SESSION_CODE) return !!row.id && pluginSessionInActiveOrg(row.id)
    return orgless(row.issueCode) || inActiveOrg(row.issueCode)
  }

  return { inActiveOrg, orgless, pluginSessionInActiveOrg, rowInActiveOrg }
}
