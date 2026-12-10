<template>
  <div
    class="items-center gap-2 text-xs text-neutral-500"
    :class="overlay
      ? 'absolute inset-0 flex justify-center items-center z-10 bg-white/70 backdrop-blur-[1px]'
      : block ? 'flex justify-center p-4' : 'inline-flex'"
  >
    <span
      class="shrink-0 rounded-full border-2 border-solid border-neutral-200 border-t-primary animate-spin"
      :class="overlay ? 'w-[22px] h-[22px] border-[3px]' : 'w-3.5 h-3.5'"
      aria-hidden="true"
    ></span>
    <span v-if="label !== ''" class="font-medium">{{ label || $t('common.loadingDefault') }}</span>
  </div>
</template>

<script setup lang="ts">
// A sample component migrated to UnoCSS utilities (the token bridge maps text-neutral-500 to var(--neutral-500), and so on).
withDefaults(defineProps<{
  label?: string
  overlay?: boolean
  block?: boolean
}>(), { label: '', overlay: false, block: false })
</script>
