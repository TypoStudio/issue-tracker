// The briefing the agent gives once, when you arrive.
//
// Deterministic on purpose: it reads `get_work_overview` and counts. No model call, so it costs
// nothing, appears immediately, and cannot be wrong about a number. A summary that greets every
// launch is exactly the kind of text people stop reading if it is ever vague or invented — and
// counts are the part they would have checked anyway.
//
// Shown once per app launch. sessionStorage rather than localStorage: "앱 실행" is the unit the
// user asked for, and a reload of the same window is the same launch as far as they are concerned.

import { post } from '@/api/client'
import router from '@/router'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { useOrgStore } from '@/stores/orgStore'
import { useAuthStore } from '@/stores/authStore'

const ONCE_KEY = 'it-agent-briefing-shown'

export async function runAgentBriefing() {
  if (sessionStorage.getItem(ONCE_KEY)) return
  const auth = useAuthStore()
  if (!auth.isLoggedIn) return
  sessionStorage.setItem(ONCE_KEY, '1')

  let overview: any
  try {
    const res = await post<any>('/agent/intents', {
      intent: 'get_work_overview',
      params: { mine: true },
    })
    overview = res?.result
  } catch {
    // A briefing is a courtesy. Failing to produce one is not worth telling anyone about.
    return
  }
  if (!overview) return

  const mine = overview.mine || {}
  const overdue = Number(mine.overdue || 0)
  const dueSoon = Number(mine.dueSoon || 0)
  const urgent = Array.isArray(overview.urgent) ? overview.urgent.length : 0
  const inProgress = Array.isArray(mine.inProgress) ? mine.inProgress.length : 0

  // Silence when there is nothing pressing. A card that says "0건" on every launch is how people
  // learn to dismiss the card without reading it, which costs the times it does matter.
  if (!overdue && !dueSoon && !urgent) return

  const parts: string[] = []
  if (overdue) parts.push(`지연 ${overdue}건`)
  if (dueSoon) parts.push(`마감 임박 ${dueSoon}건`)
  if (urgent) parts.push(`긴급 ${urgent}건`)
  if (inProgress) parts.push(`진행 중 ${inProgress}건`)

  const notify = useAgentNotifyStore()
  notify.agentFinished({
    source: 'briefing',
    title: '오늘 확인할 업무',
    body: parts.join(' · '),
    // The overdue ones are what a person would act on first, so that is what red is reserved for.
    failed: overdue > 0,
    // Always shown: nothing on screen is already saying this.
    visible: false,
    action: () => {
      const slug = useOrgStore().activeSlug
      // The list filters by user id; 'me' is not a value it resolves, so the literal matched
      // nobody and the card opened an empty list.
      const userId = auth.currentUser?.userId
      if (!userId) return
      const query: Record<string, string> = { assignee: userId }
      // The card leads with what is late, so opening it should land on the same issues
      // rather than on everything assigned.
      if (overdue || dueSoon) query.due = '1'
      router.push({ path: slug ? `/${slug}/issues` : '/issues', query }).catch(() => {})
    },
  })
}

/** Cleared on sign-out so the next person to sign in gets their own briefing. */
export function resetAgentBriefing() {
  sessionStorage.removeItem(ONCE_KEY)
}
