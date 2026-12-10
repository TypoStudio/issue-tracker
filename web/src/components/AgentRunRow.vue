<template>
  <!-- One row of agent work, the same in every list that shows it (IST-100): the issue and its name
       on top, then the state chip, the issue's own status and branch stage, and whatever details
       the list adds. -->
  <component
    :is="tag"
    class="ar-row"
    :class="{ 'is-current': current, 'is-attention': attention }"
    tabindex="0"
    @click="emit('open')"
    @keydown.enter.self="emit('open')"
  >
    <div class="ar-line1">
      <!-- What kind of run it is — 빠른 대화, trigger, one-shot job; plain issue work has none. -->
      <svg v-if="icon" class="ar-kind" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon(icon)"></svg>
      <span class="ar-name" :title="title">
        <template v-if="code">
          <button
            v-if="codeOpenable"
            type="button"
            class="ar-code"
            :title="t('agent.dialog.openIssue')"
            @click.stop="emit('open-issue', code)"
          >{{ code }}</button>
          <span v-else class="ar-code ar-code-plain" :title="codeHint || undefined">{{ code }}</span>
          <span class="ar-sep">·</span>
        </template>
        {{ shownTitle || t('agent.manage.untitled') }}
      </span>
      <slot name="actions" />
    </div>
    <div class="ar-line2">
      <span v-if="stateLabel" class="ar-chip" :class="'st-' + tone" :title="stateTitle || stateLabel">{{ stateLabel }}</span>
      <!-- The issue's status and how far its branch got, as the issue and 배포관리 screens show them. -->
      <ProgressChips v-if="code && progress" class="ar-progress" :code="code" :editable="progressEditable" />
      <span class="ar-meta"><slot name="meta" /></span>
    </div>
    <slot />
  </component>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ProgressChips from '@/components/ProgressChips.vue'
import { actionIcon } from '@/utils/uiIcons'
import type { RunTone } from '@/utils/agentRunTone'

const props = withDefaults(
  defineProps<{
    /** Root element — `li` inside a list, `div` elsewhere. */
    tag?: string
    /** Action-icon key for the kind of run, or '' for none. */
    icon?: string
    /** Issue code shown before the title; '' for work with no issue behind it. */
    code?: string
    /** Whether the code opens its issue. When not, `codeHint` says why. */
    codeOpenable?: boolean
    codeHint?: string
    title?: string
    tone?: RunTone
    stateLabel?: string
    stateTitle?: string
    /** Show the issue status and branch stage chips for `code`. */
    progress?: boolean
    /** The status chip changes the issue's status (IST-115-4). */
    progressEditable?: boolean
    current?: boolean
    attention?: boolean
  }>(),
  {
    tag: 'div',
    icon: '',
    code: '',
    codeOpenable: true,
    codeHint: '',
    title: '',
    tone: 'ended',
    stateLabel: '',
    stateTitle: '',
    progress: true,
    progressEditable: false,
    current: false,
    attention: false,
  },
)
const emit = defineEmits<{ open: []; 'open-issue': [code: string] }>()
const { t } = useI18n()

// A session title often starts with its own issue code — a trigger job names its session
// "IST-107 제목", and a prompt may open with {{issue.code}}. The code is already shown in front.
const shownTitle = computed(() => {
  const { code, title } = props
  if (!code || !title.startsWith(code)) return title
  const rest = title.slice(code.length)
  return /^[\s·:\-–—]/.test(rest) ? rest.replace(/^[\s·:\-–—]+/, '') : title
})
</script>

<style lang="scss" scoped>
.ar-row {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--neutral-100);
  text-align: left;
  cursor: pointer;
  &:last-child { border-bottom: none; }
  &:hover { background: var(--neutral-50); }
  &:focus-visible { outline: 2px solid var(--primary-300); outline-offset: -2px; }
  &.is-attention { background: var(--warning-light); }
  &.is-current { background: var(--primary-50); }
}
.ar-line1 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.ar-kind { flex-shrink: 0; color: var(--neutral-500); }
.ar-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  color: var(--neutral-800);
}
.ar-code {
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
  &:hover { color: var(--primary-700); text-decoration: underline; }
}
.ar-code-plain {
  cursor: inherit;
  &:hover { color: inherit; text-decoration: none; }
}
.ar-sep { margin: 0 4px; color: var(--neutral-400); }
.ar-line2 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  overflow: hidden;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
}
/* The list's own details sit in the line as if they were its children; the wrapper is only there
   so the separator counts from the first detail, not from the chips before it. */
.ar-meta { display: contents; }
/* Details give way before the chips do. */
.ar-meta > :slotted(*) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 1;
}
/* A middle dot between details, inside each item so it goes when the item is hidden. */
.ar-meta > :slotted(:not(:first-child))::before {
  content: '·';
  margin-right: var(--space-2);
  color: var(--neutral-400);
}
.ar-progress { flex-shrink: 0; }
.ar-progress:empty { display: none; }
.ar-chip {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-600);
  font-weight: 600;
  &:not(.st-plain)::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  &.st-answer { background: var(--warning-light); color: var(--warning-dark); }
  &.st-running { background: var(--primary-50); color: var(--primary-700); }
  &.st-waiting { background: var(--success-light); color: var(--success-dark); }
  &.st-failed { background: var(--danger-light); color: var(--danger-dark); }
}
</style>
