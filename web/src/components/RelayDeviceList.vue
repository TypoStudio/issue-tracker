<template>
  <section v-if="relayStore.available" class="card la-section" data-test="relay-devices">
    <div class="card-head la-section-head">
      <span class="card-title la-section-title">
        <svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('circle-dot')"></svg>
        {{ t('agent.relay.devices.title') }}
      </span>
      <!-- Icon only, the same shape `AgentSessionsView` uses for its refresh: a card header is a
           title and its actions, and a word-wide button beside a four-word title reads as the
           heavier of the two. The label stays as the tooltip and the accessible name. -->
      <button
        type="button"
        class="btn btn-xs btn-ghost icon-btn"
        :title="t('agent.relay.recheck')"
        :aria-label="t('agent.relay.recheck')"
        @click="load"
      >
        <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('refresh')"></svg>
      </button>
    </div>

    <p v-if="error" class="la-browser-notice-text">{{ error }}</p>
    <p v-else-if="!devices.length" class="la-help-sm">{{ t('agent.relay.devices.empty') }}</p>
    <table v-else class="la-devices">
      <thead>
        <tr>
          <th>{{ t('agent.relay.devices.name') }}</th>
          <th>{{ t('agent.relay.devices.lastSeen') }}</th>
          <th>{{ t('agent.relay.devices.browsers') }}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="d in devices" :key="d.deviceId">
          <td>
            {{ d.deviceName || d.deviceId }}
            <!-- Which row is the machine in front of them. Without it the only way to tell two
                 MacBooks apart is a device id nobody reads. -->
            <span
              v-if="isThisApp(d)"
              class="la-status is-running"
              :title="t('agent.relay.devices.thisAppHint')"
              data-test="relay-device-this-app"
            >
              {{ t('agent.relay.devices.thisApp') }}
            </span>
            <span v-else-if="d.deviceId === relayStore.paired?.deviceId" class="la-status is-running">
              {{ t('agent.relay.devices.thisComputer') }}
            </span>
          </td>
          <td class="la-mono">{{ d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString() : '—' }}</td>
          <td>{{ t('agent.relay.devices.browserCount', { n: d.browsers.length }) }}</td>
          <td>
            <!-- Not on the app's own row (IST-96): revoking it from inside the app turns the app's
                 auto-connect for this server off for good, and this window has no way to turn it on. -->
            <button
              v-if="!isThisApp(d)"
              type="button"
              class="btn btn-sm btn-ghost"
              :disabled="revoking === d.deviceId"
              data-test="relay-device-revoke"
              @click="revoke(d)"
            >
              {{ t('agent.relay.devices.revoke') }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <p class="la-help-sm">{{ t('agent.relay.devices.hint') }}</p>
  </section>
</template>

<script setup lang="ts">
// 연결된 컴퓨터 (RLY-5-26/29).
//
// Its own component because the agent settings screen is two screens in one — the connect card
// before a relay is reachable, the runner and mapping settings after — and this list belongs to
// both. It was written into the first one only, so connecting made it disappear, which is the one
// moment a user has something to manage.

import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'

import { del } from '@/api/client'
import { useDialog } from '@/stores/dialogStore'
import { actionIcon } from '@/utils/uiIcons'
import { useRelayPairingStore } from '@/stores/relayPairingStore'
import { useAgentTargetStore, type RelayDeviceRow } from '@/stores/agentTargetStore'

const { t } = useI18n()
const dialog = useDialog()
const relayStore = useRelayPairingStore()
const targetStore = useAgentTargetStore()

const devices = ref<RelayDeviceRow[]>([])
const error = ref('')
const revoking = ref('')

/**
 * `GET /agent/devices` is owner-scoped, so this is the user's own list and no wider. Revoked rows
 * are dropped: §7.2 ends a revoked device's connections, so the only honest action on such a row
 * is none.
 */
async function load() {
  if (!relayStore.available) return
  error.value = ''
  try {
    // Through the target store rather than straight to the route (RLY-5-48). The same answer
    // decides two things — what this table draws, and whether the computer this browser is paired
    // with still exists — and when the app signs out of the server it is this refresh that first
    // finds out. Fetching separately meant the button could show the device gone while the runner
    // settings stayed on screen behind it.
    await targetStore.loadDevices()
    devices.value = targetStore.devices.filter((row) => !row.revokedAt)
  } catch (e) {
    error.value = t('agent.relay.devices.loadFailed', { error: String(e) })
  }
}

/**
 * The row of the desktop app this page is a window of (IST-86-4). Its registration is the app
 * window's own approval, which `relayStore.paired` never holds, so it is read from the target store.
 */
function isThisApp(device: RelayDeviceRow): boolean {
  return targetStore.isAppWindow && device.deviceId === targetStore.pairing?.deviceId
}

async function revoke(device: RelayDeviceRow) {
  const name = device.deviceName || device.deviceId
  // Not undoable from here — that computer has to pair again — so it is asked about rather than
  // done on one click. In-page dialog: in the app window `window.confirm` returns a Promise
  // (tauri-plugin-dialog), so it would never stop here.
  if (!(await dialog.confirm({ message: t('agent.relay.devices.revokeConfirm', { name }), danger: true }))) return
  revoking.value = device.deviceId
  try {
    await del(`/agent/devices/${encodeURIComponent(device.deviceId)}`)
    // The one this browser is paired with has just stopped existing; forget it here too, or the
    // screen keeps offering a connection the server has ended.
    if (device.deviceId === relayStore.paired?.deviceId) relayStore.forget()
    await load()
  } catch (e) {
    error.value = t('agent.relay.devices.revokeFailed', { error: String(e) })
  } finally {
    revoking.value = ''
  }
}

onMounted(async () => {
  // The manifest decides whether this card exists at all, and the parent may not have asked yet.
  await relayStore.loadManifest()
  await load()
})

defineExpose({ load })
</script>

<style scoped>
/* Self-contained on purpose. These class names are shared with `LocalAgentSettings`, but that
   component's `<style scoped>` does not reach a child — extracting this card (RLY-5-29) quietly
   left it with the card shell and nothing else, which is why the empty state had a browser's
   default paragraph margins either side of it. */
.la-section { display: flex; flex-direction: column; gap: var(--space-3); }
.la-section-head { gap: var(--space-3); min-height: 28px; margin-bottom: 0; }
.la-section-title { font-family: 'Outfit', 'Pretendard', sans-serif; margin: 0; }
.la-title-icon { color: var(--primary-500); }
.la-help-sm { margin: 0; color: var(--neutral-500); font-size: var(--text-xs); line-height: 1.6; }
.la-browser-notice-text { margin: 0; color: var(--danger-dark); font-size: var(--text-sm); line-height: 1.6; }
.la-mono { font-family: var(--font-mono); }

/* The 이 컴퓨터 marker beside a name, not a status line of its own. */
.la-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  margin-left: var(--space-2);
  padding: 1px var(--space-2);
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
  font-weight: 500;
  white-space: nowrap;
}
.la-status.is-running { background: var(--success-light); color: var(--success-dark); }

.la-devices { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
.la-devices th,
.la-devices td { text-align: left; padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--neutral-100); }
.la-devices th { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-500); }
.la-devices tbody tr:last-child td { border-bottom: none; }
</style>
