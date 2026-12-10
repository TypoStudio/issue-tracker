<template>
  <!-- In the anonymous (public) view, covers regions meant for signed-in users and prompts the visitor to log in. -->
  <div
    class="flex flex-col items-center justify-center gap-3 px-4 py-8 text-center text-neutral-500"
    :class="{ 'min-h-[180px]': block }"
  >
    <svg class="text-neutral-400" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="28" height="28" v-html="actionIcon('lock')"></svg>
    <p class="m-0 text-sm">{{ label || $t('app.publicLocked') }}</p>
    <RouterLink
      to="/login"
      class="inline-flex items-center px-4 py-1.5 rounded-md bg-primary text-white text-sm font-semibold no-underline hover:brightness-95"
    >{{ $t('auth.login.submit') }}</RouterLink>
  </div>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { actionIcon } from '@/utils/uiIcons'
withDefaults(defineProps<{ label?: string; block?: boolean }>(), { label: '', block: true })
</script>
