<template>
  <!-- Which computer is answering, and whether it still is (design §2's status table, RLY-2-10).
       The picker carries the same chip; this is the version for a surface that has already chosen
       a conversation and only needs to say whether it is still reachable. -->
  <span class="atsc" :class="`is-${store.status}`" :title="tooltip">
    {{ t(`agent.target.status.${store.status}`) }}
    <button
      v-if="allowReconnect && store.offline"
      type="button"
      class="atsc-retry"
      :disabled="retrying"
      @click.stop="reconnect"
    >
      {{ t('agent.relay.reconnect') }}
    </button>
  </span>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentTargetStore } from '@/stores/agentTargetStore'

/** Offers the retry. Left off where there is no room for it — a list row, say. */
const props = withDefaults(
  defineProps<{
    allowReconnect?: boolean
    /**
     * Whether a dialog holding this chip is open (RLY-5-6). The 30 s refresh runs only while it is,
     * because the numbers are read with a relay command or a server call and a chip in a closed
     * surface polling a target nobody is looking at is exactly the chatter this ticket measures.
     */
    live?: boolean
  }>(),
  { allowReconnect: false, live: false },
)

const { t } = useI18n()
const store = useAgentTargetStore()
const retrying = ref(false)

// ── 진단 tooltip (RLY-5-6) ───────────────────────────────────────────────────
//
// Design §9's numbers where somebody actually looks when a conversation feels slow. The status word
// stays the chip's text; the measurements go in the `title`, so nothing moves in the layout and
// nothing is shown that has not been measured — a target with no metrics keeps the old tooltip.

const REFRESH_MS = 30_000
let timer: number | undefined

const tooltip = computed(() => {
  const m = store.metrics
  if (!m) return t('agent.target.label')
  const first =
    m.firstEventP95Ms === null ? t('agent.target.metricsUnmeasured') : String(m.firstEventP95Ms)
  const key = m.source === 'server' ? 'agent.target.metricsServer' : 'agent.target.metricsApp'
  return `${t('agent.target.label')} · ${t(key, {
    first,
    polls: m.pollsPerMinute,
    pending: m.pending,
  })}`
})

function stop() {
  if (timer !== undefined) window.clearInterval(timer)
  timer = undefined
}

// Immediate, so the first reading is there before the first interval elapses. The watcher also
// covers a target switch while a dialog is open: `refreshMetrics` reads whichever target is
// selected now, and the store nulls the numbers for a target that has none.
watch(
  () => [props.live, store.selectedId] as const,
  ([live]) => {
    stop()
    if (!live) return
    void store.refreshMetrics()
    timer = window.setInterval(() => void store.refreshMetrics(), REFRESH_MS)
  },
  { immediate: true },
)

onUnmounted(stop)

/**
 * Re-asks the target. Deliberately the only recovery offered: §2 forbids switching to another
 * device on its own, so the alternatives are this or picking a different target by hand.
 */
async function reconnect() {
  retrying.value = true
  try {
    await store.refresh()
  } finally {
    retrying.value = false
  }
}
</script>

<style scoped lang="scss">
.atsc {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-xs);
  padding: 1px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-600);
  white-space: nowrap;
}
.atsc.is-direct { background: var(--success-light); color: var(--success-dark); }
.atsc.is-remote { background: var(--info-light); color: var(--info-dark); }
.atsc.is-viaServer { background: var(--warning-light); color: var(--warning-dark); }
.atsc.is-connecting { background: var(--info-light); color: var(--info-dark); }
.atsc.is-needsReauth { background: var(--warning-light); color: var(--warning-dark); }
.atsc.is-disconnected { background: var(--danger-light); color: var(--danger-dark); }
.atsc-retry {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
  padding: 0;
}
.atsc-retry:disabled { opacity: 0.6; cursor: default; }
</style>
