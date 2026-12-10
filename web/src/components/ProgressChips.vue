<template>
  <span class="pc">
    <!-- The issue's own status, as 이슈관리 shows it (IssueStatusPill). With `editable` it opens
         이슈관리's own status change (IST-115-4), so a session's issue can be moved without opening it. -->
    <IssueStatusPill
      v-if="status && editable"
      ref="statusPill"
      :status="status"
      chevron
      :title="t('agent.manage.changeStatus')"
      :aria-label="t('agent.manage.changeStatus')"
      :disabled="saving"
      data-test="pc-status"
      @click.stop="toggleMenu"
    />
    <IssueStatusPill v-else-if="status" plain :status="status" :title="t('agent.manage.issueStatusTitle')" />
    <!-- Mounted with the pill, not when it opens: HeaderFilter places itself when `open` turns on,
         so one created already open stays at the corner of the window. -->
    <IssueStatusMenu
      v-if="editable"
      :anchor="statusAnchor"
      :open="menuOpen"
      :issue="target"
      @update:open="(v) => (menuOpen = v)"
      @select="changeStatus"
    />
    <!-- How far the local branch got, the same reading 배포관리 shows in its DEV column. -->
    <span
      v-if="stage"
      class="dev-chip"
      :class="'dev-' + stage"
      :title="stageDetail(code) || t('agent.devStatus.noBranches')"
    >{{ t('agent.devStatus.stage.' + stage) }}</span>
  </span>
</template>

<script setup lang="ts">
// Status of the issue plus the local branch stage, for a row in the agent list.
//
// A component rather than markup repeated per row kind: sessions and jobs both need it, and the
// caching that keeps it from costing a request per row lives behind one composable either way.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueProgress } from '@/composables/useIssueProgress'
import { useIssueStore } from '@/stores/issueStore'
import { useDialogStore } from '@/stores/dialogStore'
import { get } from '@/api/client'
import IssueStatusMenu from '@/components/IssueStatusMenu.vue'
import IssueStatusPill from '@/components/IssueStatusPill.vue'
import type { Issue } from '@/types/issue'

const props = defineProps<{
  code: string
  /** The status pill changes the issue's status (IST-115-4). Off where the row is read-only. */
  editable?: boolean
}>()
const { t } = useI18n()
const { request, statusOf, stageOf, stageDetail, setStatus } = useIssueProgress()
const issueStore = useIssueStore()

// Asking is an effect, so it happens here rather than inside the computeds that read the result.
watch(() => props.code, (code) => request(code), { immediate: true })

const status = computed(() => statusOf(props.code))
const stage = computed(() => stageOf(props.code))

const statusPill = ref<InstanceType<typeof IssueStatusPill> | null>(null)
const statusAnchor = computed(() => (statusPill.value?.$el as HTMLElement | undefined) ?? null)
const menuOpen = ref(false)
const saving = ref(false)
/**
 * The issue behind the row, read when the menu opens — the row only knows the code, and the menu
 * needs the project (which status set) and the 해결상태 (whether a done move must ask for one).
 */
const target = ref<Issue | null>(null)

function fail(e: unknown) {
  void useDialogStore().alert({
    message: t('agent.manage.changeStatusFailed', { code: props.code, error: (e as Error)?.message || String(e) }),
  })
}

async function toggleMenu() {
  if (menuOpen.value) {
    menuOpen.value = false
    return
  }
  saving.value = true
  try {
    target.value = await get<Issue>(`/issues/${encodeURIComponent(props.code)}`)
    menuOpen.value = true
  } catch (e) {
    fail(e)
  } finally {
    saving.value = false
  }
}

async function changeStatus(next: string, resolution?: string) {
  const issue = target.value
  if (!issue || next === issue.status) return
  saving.value = true
  try {
    // Into the store first, so the update has the issue it patches; the 해결상태, when needed, was
    // already picked in the menu.
    issueStore.mergeIssues([issue])
    await issueStore.updateIssue(
      issue.id,
      { status: next as Issue['status'], ...(resolution ? { resolution } : {}) },
      issue.projectId,
    )
    const saved = issueStore.issues.find((i) => i.id === issue.id)?.status
    if (saved) setStatus(props.code, saved)
  } catch (e) {
    fail(e)
  } finally {
    saving.value = false
  }
}
</script>

<style lang="scss" scoped>
.pc { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }

/* Same chip as the DEV column in 배포관리 — one reading should not look like two things. */
.dev-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
  white-space: nowrap;

  &.dev-none { background: var(--neutral-50); color: var(--neutral-400); }
  &.dev-working { background: var(--info-light); color: var(--info-dark); }
  &.dev-releaseReady { background: var(--warning-light); color: var(--warning-dark); }
  &.dev-released { background: var(--success-light); color: var(--success-dark); }
}
</style>
