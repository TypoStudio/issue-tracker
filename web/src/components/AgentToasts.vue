<template>
  <!-- Two anchors, by where the thing that produced it lives. A palette conversation belongs to
       the search bar at the top of the sidebar; issue work sessions are listed in the activity
       panel at the bottom. One shared corner made the user look in the wrong place for half of
       them. -->
  <div v-if="paletteToasts.length" class="agent-toasts is-top" role="status" aria-live="polite">
    <AgentToastCard v-for="toast in paletteToasts" :key="toast.id" :toast="toast" @open="open" />
  </div>
  <div v-if="workToasts.length" class="agent-toasts is-bottom" role="status" aria-live="polite">
    <AgentToastCard v-for="toast in workToasts" :key="toast.id" :toast="toast" @open="open" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAgentNotifyStore, type AgentToast } from '@/stores/agentNotifyStore'
import AgentToastCard from '@/components/AgentToastCard.vue'

const notify = useAgentNotifyStore()

const paletteToasts = computed(() => notify.toasts.filter((t) => t.source === 'palette'))
const workToasts = computed(() => notify.toasts.filter((t) => t.source !== 'palette'))

function open(toast: AgentToast) {
  if (!toast.action) return
  toast.action()
  notify.dismiss(toast.id)
}
</script>

<style scoped lang="scss">
.agent-toasts {
  position: fixed;
  left: var(--space-4);
  /* Above the popup layer (modalStack, 1000+) — a run finishing while a dialog is open would
     otherwise be announced under its backdrop (IST-8). */
  z-index: 3000;

  &.is-top { top: var(--space-4); }
  &.is-bottom { bottom: var(--space-4); }
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  max-width: min(22rem, calc(100vw - var(--space-8)));
}

</style>
