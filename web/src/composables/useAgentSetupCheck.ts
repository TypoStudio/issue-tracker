// Finds the local agents before anyone asks for one, and says so when the setup is incomplete.
//
// Probe at launch, check at login, point at the screen that fixes it.
//
// Only one thing is worth interrupting for: no agent is registered, so nothing can run at all.
//
// A missing project folder used to be reported here too. It no longer is. A runner that needs a
// working directory and has no project to borrow one from starts in an app-owned scratch
// directory (sessions.rs `default_cwd`), so nothing is broken — and a notice about a setting the
// user has never seen, for a consequence they have not hit, is noise they cannot act on. The
// place that actually needs a checkout (running an agent on an issue) says so itself, where the
// sentence has something to point at.

import router from '@/router'
import { agentCan } from '@/stores/agentTargetStore'
import { ensureProbeCache, listRunners } from '@/utils/localAgent'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { useOrgStore } from '@/stores/orgStore'

const ONCE_KEY = 'it-agent-setup-checked'

/**
 * Detect installed CLIs in the background at app start.
 *
 * Discovery is a `which` sweep per known runner, so it is cheap but not free — doing it now means
 * Local Agent Settings opens with its candidates already listed, and the login check below can
 * tell "nothing installed" from "installed but not registered", which are different messages.
 */
export function probeAgentsInBackground() {
  // A target whose runners are listed but whose discovery is a native action answers the probe
  // with `AgentFeatureUnsupportedError`, which the catch below absorbs — the settings screen is
  // where that sentence belongs, not a background sweep at startup.
  if (!agentCan('runners')) return
  void ensureProbeCache().catch(() => {
    // A failed probe is not worth reporting: the settings screen probes again on entry.
  })
}

/**
 * After login, check that this machine can actually run an agent for the active organization.
 * Silent when it can.
 */
export async function checkAgentSetup() {
  if (!agentCan('runners')) return
  if (sessionStorage.getItem(ONCE_KEY)) return
  sessionStorage.setItem(ONCE_KEY, '1')

  const org = useOrgStore()
  const notify = useAgentNotifyStore()

  const runners = await listRunners().catch(() => [] as any[])

  const goSettings = () => {
    const slug = org.activeSlug
    router
      .push(slug ? `/${slug}/settings/local-agent` : '/settings/local-agent')
      .catch(() => {})
  }

  if (!runners.length) {
    notify.agentFinished({
      source: 'briefing',
      title: '로컬 에이전트가 등록되지 않았습니다',
      body: '설치된 CLI 를 찾아 등록하면 빠른 검색에서 바로 대화할 수 있습니다.',
      visible: false,
      action: goSettings,
    })
  }
}

/** Cleared on sign-out so the next person is checked against their own organization. */
export function resetAgentSetupCheck() {
  sessionStorage.removeItem(ONCE_KEY)
}
