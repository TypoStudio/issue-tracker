// Which conversations have a copy on the server, and what to tell the user about it (RLY-4-5).
//
// Design §7 makes sharing an **explicit, per-conversation** act: switching remote access on uploads
// nothing by itself, and a conversation nobody shared has no row, no event and no key envelope on
// the server at all. This store is the browser's half of that — the toggle, the in-flight state, and
// the sentence that has to be shown after it is turned off.
//
// Three things it is careful about:
//
//   - **The browser never deletes.** Turning sharing off is `conversation.share { enabled: false }`,
//     and the app stops uploading before it deletes; a `DELETE` issued from here would race the
//     app's outbox and remove rows the next drain re-uploads. The retention window therefore comes
//     back in the command's own result, not from an HTTP response this code read (design §8).
//   - **"Off" is not the same as "never on".** After a share is withdrawn the user is owed the
//     notice that a backup may still hold the ciphertext for N days (§7's last sentence). That is a
//     different state from a conversation that was never shared, which owes no notice at all.
//   - **Nothing here is authoritative.** The conversation's own `shared` flag on the target computer
//     is, and it arrives on the snapshot. This store holds what this tab has been told; `adopt` is
//     how a snapshot corrects it.

import { defineStore, acceptHMRUpdate } from 'pinia'
import { computed, ref } from 'vue'

import type { ShareResult } from '@/agent/relay/transportShared'
import { useAgentTargetStore } from './agentTargetStore'

/**
 * What the toggle is showing.
 *
 * `withdrawn` exists rather than collapsing into `off` because the two owe the user different
 * things: one is a conversation that was never uploaded, the other is one whose server copy was just
 * deleted and whose backups have not caught up yet.
 */
export type ShareState = 'off' | 'turningOn' | 'on' | 'turningOff' | 'withdrawn'

export interface ShareRecord {
  state: ShareState
  /** False when the app could not reach that server to delete; then there is no window to quote. */
  serverDeleteRequested: boolean
  /** From the app's own answer to the disable command. `null` until it says. */
  backupRetentionDays: number | null
  /** The last failure, as an i18n key or a message. Cleared on the next attempt. */
  error: string | null
}

function blank(): ShareRecord {
  return { state: 'off', serverDeleteRequested: false, backupRetentionDays: null, error: null }
}

export const useRelayShareStore = defineStore('relayShare', () => {
  const records = ref<Record<string, ShareRecord>>({})

  function record(conversationId: string): ShareRecord {
    return records.value[conversationId] ?? blank()
  }

  function set(conversationId: string, patch: Partial<ShareRecord>): void {
    records.value = {
      ...records.value,
      [conversationId]: { ...record(conversationId), ...patch },
    }
  }

  /** True while a toggle is mid-flight, so the switch can be disabled rather than double-fired. */
  const busy = computed(() => (conversationId: string) => {
    const state = record(conversationId).state
    return state === 'turningOn' || state === 'turningOff'
  })

  const isShared = computed(() => (conversationId: string) => record(conversationId).state === 'on')

  /**
   * Takes the target computer's own answer, which outranks anything this tab believes.
   *
   * The snapshot carries `shared` because design §7.4's conversation record lists 공유 여부 as a
   * field of the conversation — so a reload, or a second tab, or a share toggled from another
   * browser all end up showing the truth rather than this tab's last guess.
   */
  function adopt(conversationId: string, shared: boolean): void {
    const current = record(conversationId)
    // Never overwrite a toggle that is still in flight; its own result is about to land.
    if (current.state === 'turningOn' || current.state === 'turningOff') return
    // A withdrawal notice stays until the user shares again — it is the answer to "where did my
    // server copy go", and a snapshot saying `shared: false` is agreeing with it, not contradicting.
    if (current.state === 'withdrawn' && !shared) return
    set(conversationId, { state: shared ? 'on' : 'off' })
  }

  /**
   * Turns the server copy on or off.
   *
   * Only ever reachable on a relay target: sharing is a command to the app, and the desktop shell
   * and the server-model quick chat have no app to send it to. The caller is expected to have
   * checked, but a wrong call fails loudly rather than silently doing nothing.
   */
  async function toggle(conversationId: string, enabled: boolean): Promise<ShareResult> {
    const targets = useAgentTargetStore()
    const transport = targets.transport()
    if (!hasShare(transport)) throw new Error('agent.share.needsRelayTarget')

    set(conversationId, {
      state: enabled ? 'turningOn' : 'turningOff',
      error: null,
    })
    try {
      const result = await transport.shareConversation(conversationId, enabled)
      set(conversationId, {
        state: result.enabled ? 'on' : 'withdrawn',
        serverDeleteRequested: result.serverDeleteRequested,
        backupRetentionDays: result.backupRetentionDays,
      })
      return result
    } catch (e) {
      // Back to where it was: a failed "turn on" has not shared anything, and a failed "turn off"
      // has not stopped anything. Showing the optimistic state would be showing a lie about where
      // the user's conversation currently lives.
      set(conversationId, {
        state: enabled ? 'off' : 'on',
        error: (e as Error)?.message ?? String(e),
      })
      throw e
    }
  }

  /** Forgets one conversation — after it was deleted outright. */
  function forget(conversationId: string): void {
    const next = { ...records.value }
    delete next[conversationId]
    records.value = next
  }

  return { records, record, busy, isShared, adopt, toggle, forget }
})

/** The one method sharing needs; `LocalRelayTransport` has it too (you share before you travel). */
interface ShareCapable {
  shareConversation(conversationId: string, enabled: boolean): Promise<ShareResult>
}

function hasShare(transport: unknown): transport is ShareCapable {
  return (
    !!transport &&
    typeof (transport as ShareCapable).shareConversation === 'function'
  )
}

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useRelayShareStore, import.meta.hot))
