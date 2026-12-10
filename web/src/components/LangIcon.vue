<!-- A fixed icon for the language picker — independent of the icon pack, so theme packs don't affect it.
     "가"(좌상단)·"A"(우하단)를 대각선 좌우 배치. 글자 크기는 아이콘의 2/3(=16/24). -->
<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" class="shrink-0" aria-hidden="true">
    <text x="1" y="2.5" font-size="16" font-weight="600" text-anchor="start" dominant-baseline="hanging" fill="currentColor">가</text>
    <text x="23" y="22.5" font-size="16" font-weight="600" text-anchor="end" dominant-baseline="alphabetic" fill="currentColor">A</text>
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 14 })
</script>
