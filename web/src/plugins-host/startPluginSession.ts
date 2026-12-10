// Starts a plugin build conversation on the user's relay app and opens it with the opening prompt
// waiting in the input (IST-60). Shared by the
// "에이전트와 만들기" form and the "에이전트로 고치기" buttons, which skip the form: the conversation
// window is where the change is asked for, with the draft previewed beside it.
import type { AgentSession } from '@/agent/transport/AgentTransport'
import { getPluginBuilderPrompt } from '@/api/plugins'
import { i18n } from '@/i18n'
import { PLUGIN_SESSION_CODE, pluginSessionOf, rememberPluginSession } from '@/plugins-host/agentBrief'
import { isResumable, useAgentSessionStore } from '@/stores/agentSessionStore'
import router from '@/router'
import { agentCan, useAgentTargetStore } from '@/stores/agentTargetStore'
import { useDialog } from '@/stores/dialogStore'
import { useOrgStore } from '@/stores/orgStore'
import { getSessionSettings, listRunners } from '@/utils/localAgent'

export interface PluginSessionTarget {
  pluginId: string
  name: string
  installedVersion?: string | null
  draftVersion?: string | null
  /** Empty: the agent loads the files and asks what to change. */
  request?: string
}

export async function startPluginSession(target: PluginSessionTarget) {
  const t = i18n.global.t
  const sessionStore = useAgentSessionStore()
  const [runners, settings, { prompt }] = await Promise.all([
    listRunners(),
    getSessionSettings().catch(() => ({}) as Partial<Awaited<ReturnType<typeof getSessionSettings>>>),
    getPluginBuilderPrompt({
      pluginId: target.pluginId,
      name: target.name,
      installedVersion: target.installedVersion || null,
      draftVersion: target.draftVersion || null,
      request: target.request || '',
    }),
  ])
  // The app-wide default runner, else the first one listed.
  const known = (rid?: string | null) => (rid && runners.some((r) => r.id === rid) ? rid : '')
  const runnerId = known(settings.defaultRunnerId) || runners[0]?.id || ''
  if (!runnerId) throw new Error(t('agentAsk.work.noRunner'))
  // A plugin is built by talking it through; a runner without a session protocol cannot hold that.
  if (!sessionStore.supportsStreaming(runnerId)) throw new Error(t('views.plugins.agent.needsConversation'))
  const runner = runners.find((r) => r.id === runnerId) as { models?: string[] } | undefined

  const session = await sessionStore.start({
    issueCode: PLUGIN_SESSION_CODE,
    title: t('views.plugins.agent.sessionTitle', { name: target.name }),
    runnerId,
    model: runner?.models?.[0] || '',
    // No folder: the relay app then runs the session in its own scratch workspace (or the default
    // folder the user set there). No project checkout is involved — a plugin is not project source.
    cwd: undefined,
    // Only the connected server's MCP: save_plugin_draft must land on this organization, not on
    // whatever issue-tracker server the runner's own config happens to name.
    isolated: true,
    connectMcp: true,
  } as any)
  rememberPluginSession(session.id, target.pluginId, useOrgStore().activeOrgId || '')
  // Filled into the input, not sent: the user reads it, adds what to change, and sends it themselves.
  sessionStore.prefillDraft(session.id, prompt)
  sessionStore.open(session.id)
  return session
}

/**
 * No relay app connected: say so and offer the 로컬 에이전트 settings, where this computer is
 * connected. Without this the first command failed on the server with "대화를 찾을 수 없습니다",
 * which says nothing about what to do. Returns whether the caller may go on.
 */
export async function ensureAgentConnected(): Promise<boolean> {
  const targetStore = useAgentTargetStore()
  if (targetStore.selected && !targetStore.offline) return true
  await offerConnect()
  return false
}

async function offerConnect() {
  const t = i18n.global.t
  const go = await useDialog().confirm({
    title: t('views.plugins.agent.notConnectedTitle'),
    message: t('views.plugins.agent.notConnected'),
    confirmLabel: t('views.plugins.agent.goConnect'),
  })
  if (!go) return
  const orgSlug = router.currentRoute.value.params.orgSlug
  await router.push({ name: 'settings-local-agent', params: { orgSlug } })
}

/**
 * The latest conversation this browser started for the plugin that can still take a message —
 * running, or ended but revived by the next prompt. Reopening it keeps the draft's history in one
 * place instead of a new session per click.
 */
async function existingPluginSession(pluginId: string) {
  const sessionStore = useAgentSessionStore()
  const orgId = useOrgStore().activeOrgId
  await sessionStore.init()
  const usable = (s: AgentSession) =>
    (s.status !== 'exited' && s.status !== 'failed') || !!s.revivesOnPrompt || isResumable(s)
  return (
    [...sessionStore.sessions.values()]
      .filter((s) => {
        if (s.issueCode !== PLUGIN_SESSION_CODE || !usable(s)) return false
        // Same plugin id in this org only — another org may have a plugin of the same id.
        const rec = pluginSessionOf(s.id)
        return rec?.pluginId === pluginId && !!rec.orgId && rec.orgId === orgId
      })
      .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))[0] || null
  )
}

/** "에이전트로 고치기" — no form: says why when it cannot start instead of throwing. */
export async function startPluginEditSession(target: Omit<PluginSessionTarget, 'request'>) {
  const t = i18n.global.t
  const dialog = useDialog()
  if (!(await ensureAgentConnected())) return
  if (!agentCan('session')) {
    await dialog.alert({ title: t('views.plugins.agent.startFailedTitle'), message: t('views.plugins.agent.unsupported') })
    return
  }
  try {
    const existing = await existingPluginSession(target.pluginId)
    if (existing) {
      const sessionStore = useAgentSessionStore()
      // Opened before and never sent: the opening prompt goes back in the input.
      if (!sessionStore.timelineOf(existing.id).length) {
        const { prompt } = await getPluginBuilderPrompt({
          pluginId: target.pluginId,
          name: target.name,
          installedVersion: target.installedVersion || null,
          draftVersion: target.draftVersion || null,
        })
        sessionStore.prefillDraft(existing.id, prompt)
      }
      sessionStore.open(existing.id)
      return
    }
    await startPluginSession(target)
  } catch (e: any) {
    // The relay refuses a conversation it cannot bind when the app went away in between.
    if (e?.errorCode === 'CONVERSATION_NOT_FOUND') return offerConnect()
    await dialog.alert({ title: t('views.plugins.agent.startFailedTitle'), message: e?.message || String(e) })
  }
}
