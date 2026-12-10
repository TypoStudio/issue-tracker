<template>
  <div class="agent-toast" :class="{ 'is-failed': toast.failed }">
    <span class="agent-toast-icon" aria-hidden="true">
      <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
           stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15"
           v-html="actionIcon(iconKey)"></svg>
    </span>
    <button type="button" class="agent-toast-main" :disabled="!toast.action" @click="$emit('open', toast)">
      <span class="agent-toast-title">{{ toast.title }}</span>
      <span v-if="toast.body" class="agent-toast-body">{{ toast.body }}</span>
    </button>
    <button
      type="button"
      class="agent-toast-close"
      :aria-label="t('common.close')"
      @click="notify.dismiss(toast.id)"
    >
      <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
           stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13"
           v-html="actionIcon('close')"></svg>
    </button>
  </div>
</template>

<script setup lang="ts">
// Split out of AgentToasts so the two corners render the same card without duplicating it.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentNotifyStore, type AgentToast } from '@/stores/agentNotifyStore'
import { actionIcon } from '@/utils/uiIcons'

const props = defineProps<{ toast: AgentToast }>()
defineEmits<{ open: [toast: AgentToast] }>()

const { t } = useI18n()
const notify = useAgentNotifyStore()

// What produced it, not what it says — the card already says that. A failure overrides, because
// that is the one distinction worth reading before the title.
const SOURCE_ICON: Record<string, string> = {
  palette: 'sparkles',
  session: 'bot',
  job: 'play',
  briefing: 'clock',
}
const iconKey = computed(() =>
  props.toast.failed ? 'octagon-alert' : SOURCE_ICON[props.toast.source] || 'bot',
)
</script>

<style scoped lang="scss">
.agent-toast {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  border: 1px solid var(--neutral-200);
  border-left: 3px solid var(--primary-500);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  box-shadow: var(--shadow-lg);

  &.is-failed { border-left-color: var(--danger); }
}

.agent-toast-icon {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin-right: var(--space-1);
  border-radius: var(--radius-sm);
  background: var(--primary-50);
  color: var(--primary-600);

  .is-failed & {
    background: var(--danger-light);
    color: var(--danger);
  }
}

.agent-toast-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: none;
  background: none;
  padding: 0;
  text-align: left;
  color: inherit;
  font: inherit;
  cursor: pointer;

  &:disabled { cursor: default; }
}

.agent-toast-title {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-900);
}

.agent-toast-body {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.agent-toast-close {
  flex-shrink: 0;
  border: none;
  background: none;
  padding: 2px;
  color: var(--neutral-400);
  cursor: pointer;

  &:hover { color: var(--neutral-700); }
}
</style>
