<template>
  <!-- Which computer runs the agent (RLY-2-9, design §2). Small on purpose: the choice matters,
       but it is not what the screen is about — the status chip is the part people read. -->
  <div v-if="store.targets.length > 1 || showAlone" class="atp">
    <label class="atp-label" :for="id">{{ t('agent.target.label') }}</label>
    <select :id="id" class="atp-select" :value="store.selected?.id ?? ''" @change="onChange">
      <option v-for="target in store.targets" :key="target.id" :value="target.id">
        {{ nameOf(target) }}<template v-if="target.detail"> · {{ target.detail }}</template>
      </option>
    </select>
    <span class="atp-chip" :class="`is-${store.status}`">{{ t(`agent.target.status.${store.status}`) }}</span>
  </div>

  <!-- Design §6's last sentence: the relayed detour to *this* computer is announced before it
       carries anything, once per deployment. Not a toast — the user has to press the button, because
       what is being accepted is that the conversation now travels a different path. -->
  <div v-if="showViaServerNotice" class="atp-notice" role="alertdialog">
    <p class="atp-notice-text">{{ t('agent.target.viaServerNotice') }}</p>
    <button type="button" class="btn btn-sm" @click="confirmViaServer">
      {{ t('agent.target.viaServerConfirm') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentTargetStore, type AgentTarget } from '@/stores/agentTargetStore'

/** Show the picker even when there is only one target — the settings screen wants the status. */
withDefaults(defineProps<{ showAlone?: boolean }>(), { showAlone: false })

const { t } = useI18n()
const store = useAgentTargetStore()
const id = useId()

/**
 * A device's own name is data, not a phrase to translate — so it wins over the i18n key when the
 * target carries one. That is what makes a remote row read `업무용 Mac` with the chip appending
 * `· 원격 연결`, which is design §2's status table word for word.
 */
function nameOf(target: AgentTarget): string {
  return target.label || (t(target.labelKey) as string)
}

/** Shown only while the detour is both offered and unconfirmed (design §6). */
const showViaServerNotice = computed(
  () => store.selected?.kind === 'relay-via-server' && !store.viaServerAcknowledged,
)

function confirmViaServer() {
  store.acknowledgeViaServer()
  // Re-runs the capability round trip, which `transport()` refused to start before the
  // acknowledgement — so pressing the button connects rather than only recording consent.
  void store.refresh()
}

function onChange(event: Event) {
  void store.select((event.target as HTMLSelectElement).value)
}

onMounted(() => {
  void store.refresh()
})
</script>

<style scoped lang="scss">
.atp { display: flex; align-items: center; gap: var(--space-2); }
.atp-label { font-size: var(--text-xs); color: var(--neutral-600); }
.atp-select {
  font-size: var(--text-sm);
  padding: 2px var(--space-2);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  background: var(--neutral-0);
  color: var(--neutral-900);
}
.atp-chip {
  font-size: var(--text-xs);
  padding: 1px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-600);
  white-space: nowrap;
}
.atp-notice {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  align-items: flex-start;
  margin-top: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--warning-light);
  border-radius: var(--radius-md);
  background: var(--warning-light);
  color: var(--warning-dark);
}
.atp-notice-text { margin: 0; font-size: var(--text-sm); line-height: 1.5; }
.atp-chip.is-direct { background: var(--success-light); color: var(--success-dark); }
.atp-chip.is-viaServer { background: var(--warning-light); color: var(--warning-dark); }
.atp-chip.is-connecting { background: var(--info-light); color: var(--info-dark); }
.atp-chip.is-remote { background: var(--info-light); color: var(--info-dark); }
.atp-chip.is-needsReauth { background: var(--warning-light); color: var(--warning-dark); }
.atp-chip.is-disconnected { background: var(--neutral-50); color: var(--neutral-500); }
</style>
