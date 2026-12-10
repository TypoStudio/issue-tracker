<template>
  <component
    :is="plain ? 'span' : 'button'"
    :type="plain ? undefined : 'button'"
    class="pill"
    :class="[statusToneMap[status], { 'pill-sm': small }]"
    :style="!statusToneMap[status] ? { background: statusHexMap[status] + '18', color: statusHexMap[status] } : {}"
  >
    <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[status] || '' }" v-html="statusCatIcon(status)"></svg>
    {{ statusLabelMap[status] || status }}
    <svg
      v-if="chevron"
      class="pill-chev"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      viewBox="0 0 24 24"
      :width="small ? 10 : 12"
      :height="small ? 10 : 12"
      v-html="actionIcon('chevron-down')"
    ></svg>
  </component>
</template>

<script setup lang="ts">
// 이슈관리's status chip (IST-115-4), shared so a status reads the same on every screen that shows
// one from a row. With `chevron` it is the trigger of IssueStatusMenu.
//
// One root element and no comment beside it: a comment would make this a fragment, and then the
// caller's @click and attributes (and `$el`, the menu's anchor) would not reach the button.
import { statusCatIcon, statusHexMap, statusLabelMap, statusToneMap } from '@/utils/issue'
import { actionIcon } from '@/utils/uiIcons'

defineProps<{
  status: string
  /** The chevron that marks it as the status menu's trigger. */
  chevron?: boolean
  /** The compact chip of the narrow list rows. */
  small?: boolean
  /** A label, not a control. */
  plain?: boolean
}>()
</script>

<style lang="scss" scoped>
/* Moved from 이슈관리's list, which overrode the global .pill the same way. */
.pill {
  border: none;
  &:hover { filter: brightness(0.95); }
}
</style>
