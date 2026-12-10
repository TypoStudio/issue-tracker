<template>
  <section class="lav">
    <LocalAgentSettings />
  </section>
</template>

<script setup lang="ts">
import LocalAgentSettings from '@/components/LocalAgentSettings.vue'
</script>

<style lang="scss" scoped>
.lav {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
  container-type: inline-size;
}
</style>
