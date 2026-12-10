<template>
  <span class="skeleton" :class="{ circle: shape === 'circle' }" :style="style"></span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  width?: string | number
  height?: string | number
  radius?: string
  block?: boolean
  shape?: 'rectangle' | 'circle'
}>()

const toCss = (v: string | number | undefined, fallback: string) => {
  if (v === undefined || v === '' || v === null) return fallback
  if (typeof v === 'number') return `${v}px`
  return /^\d+(\.\d+)?$/.test(v) ? `${v}px` : v
}
const style = computed(() => {
  const w = toCss(props.width, '100%')
  const h = toCss(props.height, '12px')
  return {
    width: w,
    height: props.shape === 'circle' ? w : h,
    borderRadius: props.shape === 'circle' ? '50%' : (props.radius || 'var(--radius-sm)'),
    display: props.block ? 'block' : 'inline-block',
  }
})
</script>

<style scoped>
/* PrimeVue Skeleton style — solid background + ::after white semi-transparent gradient flowing left→right */
.skeleton {
  position: relative;
  overflow: hidden;
  background-color: var(--neutral-100);
  vertical-align: middle;
}
.skeleton::after {
  content: '';
  position: absolute;
  inset: 0;
  transform: translateX(-100%);
  background: linear-gradient(90deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.45) 50%, rgba(255, 255, 255, 0) 100%);
  animation: skeleton-wave 1.2s linear infinite;
}
:global([data-theme="dark"]) .skeleton {
  background-color: var(--neutral-200);
}
:global([data-theme="dark"]) .skeleton::after {
  background: linear-gradient(90deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.08) 50%, rgba(255, 255, 255, 0) 100%);
}
@keyframes skeleton-wave {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(100%); }
}
</style>
