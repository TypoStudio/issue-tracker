// Where an agent's "I'm done" goes.
//
// An agent turn takes long enough that people leave. The result then lands somewhere nobody is
// looking, and the only way to find out is to go back and check — which is the same as not being
// told. This store decides which channel a completion uses, by what the user can currently see:
//
//   surface open        nothing. The answer is already on screen; a toast about it is noise.
//   surface closed      the quiet in-app signal for that surface — the sidebar search bar for a
//                       palette conversation, a bottom-left card for an issue work session.
//   window unfocused    a system notification, on top of the above. The in-app signal is
//                       invisible when the app is not the front window, and this is the case that
//                       actually needs interrupting.
//
// Focus is checked at completion, not at request time: what matters is whether anyone is looking
// when the answer arrives.

import { defineStore, acceptHMRUpdate } from 'pinia'
import { ref } from 'vue'

export type AgentNotifySource = 'palette' | 'session' | 'job' | 'briefing'

export interface AgentToast {
  id: string
  source: AgentNotifySource
  title: string
  body: string
  failed: boolean
  /** Reopens whatever produced it. */
  action: (() => void) | null
  /** What the card is about, when that outlives the card — see `dismissByKey`. */
  key?: string
  /**
   * The issue this card is about. A newer card for the same issue replaces the older one, whatever
   * produced either — the reader wants the issue's latest state, not its history.
   */
  issueCode?: string
  /** A pending question. Never replaced by another card; it goes when answered (`dismissByKey`). */
  asks?: boolean
  at: number
}

const TOAST_MAX = 4

export const useAgentNotifyStore = defineStore('agentNotify', () => {
  /** The sidebar search bar draws attention while true. Cleared when the palette opens. */
  const paletteAlert = ref(false)
  const toasts = ref<AgentToast[]>([])

  let seq = 0

  function dismiss(id: string) {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  /**
   * Takes down a card by what it is about rather than by which card it is.
   *
   * A permission ask is announced in every window, and answering it in one settles it for all of
   * them. Without this the others keep offering a decision that has already been made.
   */
  function dismissByKey(key: string) {
    toasts.value = toasts.value.filter((t) => t.key !== key)
  }

  function pushToast(t: Omit<AgentToast, 'id' | 'at'>) {
    const id = `t${++seq}`
    // Same issue, newer news: drop the older card. A pending question survives, because two sessions
    // on one issue can run at once and a finish in one must not hide the other's unanswered ask.
    const kept = t.issueCode
      ? toasts.value.filter((x) => x.issueCode !== t.issueCode || x.asks)
      : toasts.value
    // Oldest first out: a burst of finishes should leave the newest visible, not bury it.
    toasts.value = [...kept, { ...t, id, at: Date.now() }].slice(-TOAST_MAX)
    // Nothing expires. The point is that the user was not looking when this happened, so a timer
    // would be deciding on their behalf that they had seen it — which is the failure being fixed.
    // Cards go away when opened or dismissed.
  }

  /**
   * @param opts.visible  Whether the surface that produced this is on screen right now. When it
   *                      is, nothing happens — the user is already looking at the answer.
   */
  function agentFinished(opts: {
    source: AgentNotifySource
    title: string
    body?: string
    failed?: boolean
    visible: boolean
    action?: () => void
    key?: string
    issueCode?: string
  }) {
    const failed = !!opts.failed
    const body = opts.body || ''

    if (!opts.visible) {
      // The sidebar search bar is where that conversation lives, so it draws attention too; the
      // card is what actually says what happened.
      if (opts.source === 'palette') paletteAlert.value = true
      pushToast({
        source: opts.source,
        title: opts.title,
        body,
        failed,
        action: opts.action || null,
        key: opts.key,
        issueCode: opts.issueCode,
      })
    }

    // Independent of the above: the window being in the background is a different problem from
    // the surface being closed, and a backgrounded app shows neither a blinking sidebar nor a
    // toast.
    if (!hasFocus()) systemNotify(opts.title, body, opts.action, opts.issueCode)
  }

  /**
   * The agent stopped and is waiting on the user. Routed through the same channels as a
   * completion, but it is the more urgent of the two: a finished turn has a result sitting there,
   * while this one has nothing happening at all until someone answers. The toast therefore never
   * expires, and `failed` styling is not used — nothing has gone wrong yet.
   */
  function agentAsks(opts: {
    source: AgentNotifySource
    title: string
    body?: string
    visible: boolean
    action?: () => void
    /** What this card is about, so it can be taken down when the question is answered elsewhere. */
    key?: string
    issueCode?: string
  }) {
    if (!opts.visible) {
      if (opts.source === 'palette') paletteAlert.value = true
      pushToast({
        source: opts.source,
        title: opts.title,
        body: opts.body || '',
        failed: false,
        action: opts.action || null,
        key: opts.key,
        issueCode: opts.issueCode,
        asks: true,
      })
    }
    if (!hasFocus()) systemNotify(opts.title, opts.body || '', opts.action, opts.issueCode)
  }

  /**
   * A notice from the agent surface that the agent did not produce — onboarding, mainly.
   *
   * Kept apart from `agentFinished`/`agentAsks` because it never escalates to a system
   * notification: nothing is waiting on an answer, and interrupting the OS for a tip is how
   * people learn to turn notifications off. It also shows while the app is in focus, which those
   * two deliberately do not — there is no surface holding the same information.
   */
  function notice(opts: {
    source: AgentNotifySource
    title: string
    body?: string
    action?: () => void
    key?: string
    issueCode?: string
  }) {
    if (opts.source === 'palette') paletteAlert.value = true
    pushToast({
      source: opts.source,
      title: opts.title,
      body: opts.body || '',
      failed: false,
      action: opts.action || null,
      key: opts.key,
      issueCode: opts.issueCode,
    })
  }

  function clearPaletteAlert() {
    paletteAlert.value = false
  }

  return { paletteAlert, toasts, agentFinished, agentAsks, notice, clearPaletteAlert, dismiss, dismissByKey }
})

function hasFocus(): boolean {
  // `hidden` covers a minimised window and a background tab; hasFocus covers another window on
  // top of ours. Both are "nobody is looking at this".
  if (typeof document === 'undefined') return true
  if (document.hidden) return false
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true
}

/**
 * Web Notification rather than a Tauri plugin: the same code has to work in a browser, and the
 * desktop webview implements this already. Permission is requested on first use rather than at
 * startup — asking before the app has done anything is how people learn to click Block.
 */
function systemNotify(title: string, body: string, action?: () => void, tag?: string) {
  if (typeof Notification === 'undefined') return
  const show = () => {
    try {
      // Same tag replaces the OS notification already showing for that issue.
      const n = new Notification(title, tag ? { body, tag } : { body })
      if (action) {
        n.onclick = () => {
          window.focus()
          action()
        }
      }
    } catch {
      // Some webviews expose the constructor and then refuse it. Nothing to fall back to.
    }
  }
  if (Notification.permission === 'granted') show()
  else if (Notification.permission !== 'denied') {
    void Notification.requestPermission().then((p) => {
      if (p === 'granted') show()
    })
  }
}

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useAgentNotifyStore, import.meta.hot))
