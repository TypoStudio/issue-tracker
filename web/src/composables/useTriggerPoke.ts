// Tells the relay app on this computer to look at the trigger queue right after an issue changed
// (IST-28).
//
// A personal trigger only fires on a change its owner made, so the browser that made the change
// is the owner's. The server queues the job a moment after answering; the relay app would find it
// on its next poll, up to a minute later. A poke over the loopback brings that down to seconds.
//
// Only a hint. Any other path — a relay on another computer, a change made through MCP or another
// agent's job — still waits for the app's own poll, and nothing is lost if a poke is.
//
// Registered once, from App.vue.

import { get, onApiWrite } from '@/api/client'
import { getAgentTransport } from '@/agent/transport'
import { useAgentTargetStore } from '@/stores/agentTargetStore'

/** Writes that can fire a personal trigger: issues (and their comments) and releases. */
const TRIGGER_PATHS = /^\/manage\/(issues|releases)(\/|\?|$)/
/** The server queues the job after it has answered; this waits that out and merges a burst. */
const SETTLE_MS = 2000
/** How long "this user has personal triggers" is believed before asking again. */
const TRIGGERS_TTL_MS = 5 * 60_000

let timer: ReturnType<typeof setTimeout> | null = null
let hasTriggers: { value: boolean; at: number } | null = null
let registered = false

async function userHasTriggers(): Promise<boolean> {
  if (hasTriggers && Date.now() - hasTriggers.at < TRIGGERS_TTL_MS) return hasTriggers.value
  const list = await get<unknown[]>('/manage/triggers/me', { silent: true }).catch(() => null)
  hasTriggers = { value: !!list && list.length > 0, at: Date.now() }
  return hasTriggers.value
}

async function poke() {
  timer = null
  // The loopback only: over the server a poke would travel the same queue the app is polling.
  if (useAgentTargetStore().selected?.kind !== 'relay-local') return
  if (!(await userHasTriggers())) return
  await getAgentTransport().pollTriggersNow?.().catch(() => {})
}

export function registerTriggerPoke() {
  if (registered) return
  registered = true
  onApiWrite((path) => {
    if (path.startsWith('/manage/triggers')) hasTriggers = null // a trigger was added or removed
    if (!TRIGGER_PATHS.test(path)) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { void poke() }, SETTLE_MS)
  })
}
