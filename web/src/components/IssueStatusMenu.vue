<template>
  <!-- Status change popup — same HeaderFilter component used by the column filter. -->
  <HeaderFilter
    headless
    :anchor="anchor"
    :open="open"
    :model-value="issue?.status || ''"
    :options="statusOptions"
    :search-placeholder="t('views.headerFilter.searchPlaceholder')"
    @update:model-value="(v) => choose(v as string)"
    @update:open="(v) => { if (!v) emit('update:open', false) }"
  >
    <template #item="{ opt }">
      <span
        class="pill"
        :style="(opt.color || statusHexMap[opt.value as string]) ? { background: (opt.color || statusHexMap[opt.value as string]) + '18', color: (opt.color || statusHexMap[opt.value as string]) } : {}"
      >
        <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[opt.value as string] || '' }" v-html="statusCatIcon(opt.value as string)"></svg>
        {{ opt.label }}
      </span>
    </template>
  </HeaderFilter>

  <!-- Asked for when a status change lands in a done category and the issue has no 해결상태 yet. -->
  <HeaderFilter
    headless
    :anchor="anchor"
    :open="!!pendingStatus"
    :model-value="''"
    :options="resolutionMenuOptions"
    :title="t('issue.resolution')"
    :search-placeholder="t('views.headerFilter.searchPlaceholder')"
    @update:model-value="(v) => pickResolution(v as string)"
    @update:open="(v) => { if (!v) pendingStatus = '' }"
  >
    <template #item="{ opt }">
      <span class="pill" :style="resolutionHexMap[opt.value as string] ? { background: resolutionHexMap[opt.value as string] + '18', color: resolutionHexMap[opt.value as string] } : {}">{{ opt.label }}</span>
    </template>
  </HeaderFilter>
</template>

<script setup lang="ts">
// The issue status change of 이슈관리's list, as a component (IST-115-4) so every screen that changes
// a status from a row uses this one: the status popup, then — on the way into a done status — the
// 해결상태 popup. It only picks; the caller applies, because how a row is updated (optimistic
// patch, rollback, which cache) belongs to the screen.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import HeaderFilter from '@/components/HeaderFilter.vue'
import { useIssueStore } from '@/stores/issueStore'
import {
  getStatusCategory,
  resolutionHexMap,
  resolutionLabelMap,
  statusCatIcon,
  statusHexMap,
  statusLabelMap,
} from '@/utils/issue'

const props = defineProps<{
  anchor: HTMLElement | null
  /** The status popup. The 해결상태 popup opens on its own when a pick needs one. */
  open: boolean
  /** The issue being changed; its project decides the status set. */
  issue: { projectId: string; status: string; resolution?: string | null } | null
}>()
const emit = defineEmits<{
  'update:open': [value: boolean]
  /** A status was picked, with the 해결상태 when the move needed one. */
  select: [status: string, resolution?: string]
}>()

const { t } = useI18n()
const issueStore = useIssueStore()

// The row's own project — even in the "all" view it offers only that ticket's status set.
const statusOptions = computed(() =>
  issueStore
    .statusesForProject(props.issue?.projectId || '')
    .map((s) => ({ value: s, label: statusLabelMap[s] || s, color: statusHexMap[s] || '' })),
)

const resolutionMenuOptions = computed(() =>
  issueStore.resolutionOptions.map((r) => ({ value: r, label: resolutionLabelMap[r] || r })),
)

// Moving into a done status needs a 해결상태 — the server rejects the update with
// RESOLUTION_REQUIRED otherwise, which an optimistic row update used to hide: the row showed the
// new status while the server kept the old one. So ask for it first, in one more popup.
function resolutionRequired(next: string): boolean {
  const issue = props.issue
  if (!issue || !issueStore.resolutionOptions.length) return false
  if (issueStore.getProjectById(issue.projectId)?.template === 'crm') return false
  if (issue.resolution) return false
  return getStatusCategory(next) === 'done' && getStatusCategory(issue.status) !== 'done'
}

/** The status waiting on its 해결상태, or ''. */
const pendingStatus = ref('')

/**
 * Takes a status for `issue` — from the popup above, or from a status control of the caller's own
 * (the side panel) that still needs the 해결상태 step.
 */
function choose(status: string) {
  emit('update:open', false)
  if (!props.issue || !status) return
  if (resolutionRequired(status)) {
    pendingStatus.value = status
    return
  }
  emit('select', status)
}

function pickResolution(key: string) {
  const status = pendingStatus.value
  pendingStatus.value = ''
  if (!status || !key) return
  emit('select', status, key)
}

defineExpose({ choose })
</script>
