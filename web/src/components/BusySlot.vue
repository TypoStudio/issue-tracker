<script setup lang="ts">
import type { BusyState } from '@/composables/useBusy'

// IST-99: wraps the icon (or avatar, or short label) of a control that saves to the server. While
// `state` is 'busy' a spinner takes the wrapped content's place, then a check for 'done' — the content
// stays laid out but hidden, so the control never changes width. Styles: `.busy-slot` in main.scss.
withDefaults(defineProps<{ state?: BusyState | boolean; size?: number }>(), { state: null, size: 12 })
</script>

<template>
  <span
    class="busy-slot"
    :class="{ 'is-busy': state === true || state === 'busy', 'is-done': state === 'done' }"
    :style="{ '--busy-size': `${size}px` }"
    :aria-busy="state === true || state === 'busy' ? 'true' : undefined"
  ><span class="busy-slot-content"><slot /></span></span>
</template>
