<template>
  <div class="flex flex-col">
    <button type="button" class="collapsible-header" @click="collapsed = !collapsed">
      <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
      <span class="text-xs font-semibold text-neutral-500">{{ t('views.issueDetailModal.info') }}</span>
    </button>
    <div v-show="!collapsed" class="flex flex-col gap-0 p-3 bg-neutral-25 border border-solid border-neutral-100 rounded-md">
      <div class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.project') }}</span><div class="prop-val flex-wrap gap-1.5"><span v-if="project" class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm bg-neutral-50 text-xs"><span class="w-1.5 h-1.5 rounded-full shrink-0" :style="{ background: project.color }"></span>{{ project.name }}</span><span v-else class="text-neutral-300">—</span></div></div>
      <div class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.status') }}</span><div class="prop-val" @click.stop>
        <!-- Public (read-only): a static badge in place of the status dropdown -->
        <span v-if="readonlyView" class="pill" :class="statusToneMap[issue.status]" :style="!statusToneMap[issue.status] ? { background: statusHexMap[issue.status] + '18', color: statusHexMap[issue.status] } : {}">
          <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }}
        </span>
        <HeaderFilter
          v-else
          :model-value="issue.status"
          @update:model-value="onStatusSelect"
          :open="statusDropOpen"
          @update:open="(v) => statusDropOpen = v"
          :options="statusHFOptions"
          :title="t('views.issueDetailModal.status')"
          :search-placeholder="t('views.headerFilter.searchPlaceholder')"
          :teleport="true"
        >
          <template #trigger="{ toggle: tg }">
            <button type="button" class="pill" :class="statusToneMap[issue.status]" :style="!statusToneMap[issue.status] ? { background: statusHexMap[issue.status] + '18', color: statusHexMap[issue.status] } : {}" :disabled="statusBusy === 'busy'" @click.stop="tg">
              <BusySlot :state="statusBusy" :size="10"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg></BusySlot>{{ statusLabelMap[issue.status] }}
              <svg class="pill-chev" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg>
            </button>
          </template>
          <template #item="{ opt }">
            <span class="pill" :style="statusHexMap[opt.value] ? { background: statusHexMap[opt.value] + '18', color: statusHexMap[opt.value] } : {}">
              <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="statusCatIcon(opt.value)"></svg>{{ opt.label }}
            </span>
          </template>
        </HeaderFilter>
      </div></div>
      <!-- resolution (해결상태) — how the issue ended, edited inline just like status.
           The row exists only once the org has configured options. -->
      <div v-if="showResolution" class="prop-row"><span class="prop-label">{{ t('issue.resolution') }}</span><div class="prop-val" @click.stop>
        <!-- Public (read-only): a static badge in place of the dropdown -->
        <span v-if="readonlyView" class="pill" :class="{ 'is-unset': !issue.resolution }" :style="resolutionStyle(issue.resolution)">
          {{ issue.resolution ? resolutionLabelMap[issue.resolution] : '—' }}
        </span>
        <HeaderFilter
          v-else
          :model-value="issue.resolution || ''"
          @update:model-value="onResolutionSelect"
          :open="resolutionDropOpen"
          @update:open="(v) => resolutionDropOpen = v"
          :options="resolutionHFOptions"
          :searchable="false"
          :title="t('issue.resolution')"
          :teleport="true"
        >
          <template #trigger="{ toggle: tg }">
            <!-- No status icon here, so the chevron is the slot the spinner takes. -->
            <button type="button" class="pill" :class="{ 'is-unset': !issue.resolution }" :style="resolutionStyle(issue.resolution)" :disabled="resolutionBusy === 'busy'" @click.stop="tg">
              {{ issue.resolution ? resolutionLabelMap[issue.resolution] : t('views.issueRegisterModal.resolutionUnset') }}
              <BusySlot :state="resolutionBusy" :size="10"><svg class="pill-chev" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg></BusySlot>
            </button>
          </template>
          <template #item="{ opt }">
            <span class="pill" :style="resolutionStyle(opt.value as string)">{{ opt.label }}</span>
          </template>
        </HeaderFilter>
      </div></div>
      <div class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.priority') }}</span><div class="prop-val"><span class="pill prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span></div></div>
      <div class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.assignee') }}</span><div class="prop-val flex-wrap gap-1.5">
        <template v-for="aid in assigneeIds" :key="aid">
          <span class="member-link" @click="goToProfile(aid)" :title="issueStore.getAssigneeName(aid)">
            <BusySlot :state="aid === myId ? assignBusy : null" :size="14"><UserAvatar :id="aid" :size="22" /></BusySlot>
            <span class="text-xs text-neutral-700" :class="{ 'opacity-50 italic': issueStore.isAssigneeInactive(aid) }">{{ issueStore.getAssigneeName(aid) }}</span>
          </span>
        </template>
        <!-- IST-99: the optimistic update adds me to the list, which hides the button; the spinner runs on
             my avatar instead. Until then (workload check open) the button stays, and a failed save rolls
             the list back, which brings the button back. -->
        <button v-if="!readonlyView && issueStore.currentAssignee && !hasAssignees" type="button" class="btn-assign-me" @click="assignSelf">{{ t('views.issueDetailModal.assignSelf') }}</button>
        <button v-else-if="!readonlyView && canAddMe" type="button" class="btn-assign-me" @click="addSelfAssignee">{{ t('views.issueDetailModal.addSelf') }}</button>
      </div></div>
      <div v-if="issue.reporterId" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.reporter') }}</span><div class="prop-val flex-wrap gap-1.5"><span class="member-link" @click="goToProfile(issue.reporterId)" :title="issueStore.getAssigneeName(issue.reporterId)"><UserAvatar :id="issue.reporterId" :size="22" /><span class="text-xs text-neutral-700" :class="{ 'opacity-50 italic': issueStore.isAssigneeInactive(issue.reporterId) }">{{ issueStore.getAssigneeName(issue.reporterId) }}</span></span></div></div>
      <!-- IST-89-1: an imported issue whose reporter did not match anyone here. -->
      <div v-else-if="issue.importedFrom?.reporter?.name" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.reporter') }}</span><div class="prop-val"><span class="text-xs text-neutral-700">{{ issue.importedFrom.reporter.name }} ({{ t('views.issueTransfer.imported') }})</span></div></div>
      <div v-if="issue.importedFrom?.sourceCode" class="prop-row"><span class="prop-label">{{ t('views.issueTransfer.originalCode') }}</span><div class="prop-val"><span class="text-xs text-neutral-700" :title="t('views.issueTransfer.importedTooltip')">{{ issue.importedFrom.sourceCode }}<template v-if="issue.importedFrom.sourceOrg"> · {{ issue.importedFrom.sourceOrg }}</template></span></div></div>
      <div class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.watchers') }}</span><div class="prop-val flex-wrap gap-1.5">
        <template v-for="wid in watcherList" :key="wid">
          <span v-if="issueStore.getAssigneeById(wid)" class="member-link" @click="goToProfile(wid)" :title="issueStore.getAssigneeName(wid)">
            <BusySlot :state="wid === myId ? watchBusy : null" :size="14"><UserAvatar :id="wid" :size="22" /></BusySlot>
            <span class="text-xs text-neutral-700" :class="{ 'opacity-50 italic': issueStore.isAssigneeInactive(wid) }">{{ issueStore.getAssigneeName(wid) }}</span>
          </span>
        </template>
        <!-- Both buttons step aside while my own entry shows the save in progress. -->
        <template v-if="!busy.is('watch') && !busy.is('unwatch')">
          <button v-if="!isWatching && issueStore.currentAssignee" type="button" class="btn-assign-me" @click="addSelfWatcher">{{ t('views.issueDetailModal.watch') }}</button>
          <button v-else-if="isWatching" type="button" class="btn-assign-me" @click="removeSelfWatcher">{{ t('views.issueDetailModal.unwatch') }}</button>
        </template>
      </div></div>
      <div v-if="issue.startDate || issue.endDate" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.period') }}</span><div class="prop-val flex-wrap gap-1.5">{{ formatLongDate(issue.startDate) }} — {{ formatLongDate(issue.endDate) }} <span v-if="workDaysText" class="text-xs text-neutral-500">({{ workDaysText }})</span></div></div>
      <div v-if="workTimeText" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.workTime') }}</span><div class="prop-val">{{ workTimeText }}</div></div>
      <div v-if="issue.releaseId && releaseLabel && releaseLabel !== '—'" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.release') }}</span><div class="prop-val flex-wrap gap-1.5">{{ releaseLabel }}</div></div>
      <div v-if="issue.tags?.length" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.tags') }}</span><div class="prop-val flex-wrap gap-1"><span v-for="tg in issue.tags" :key="tg" class="tag" @click="emit('filterTag', tg)">{{ tg }}</span></div></div>
      <div v-if="issue.createdAt" class="prop-row"><span class="prop-label">{{ t('views.issueDetailModal.createdAt') }}</span><div class="prop-val flex-wrap gap-1.5">{{ formatDateTime(issue.createdAt) }}</div></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import type { Issue, IssueStatus } from '@/types/issue'
import { statusLabelMap, statusToneMap, statusHexMap, statusCatIcon, getStatusCategory, priorityLabelMap, priorityToneMap, priorityIcon, resolutionLabelMap, resolutionHexMap, formatLongDate, formatDateTime, formatWorkDays, getWorkDays, toIdList } from '@/utils/issue'
import { actionIcon } from '@/utils/uiIcons'
import { formatWorkTime } from '@/utils/workTime'
import HeaderFilter from '@/components/HeaderFilter.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import BusySlot from '@/components/BusySlot.vue'
import { useWorkloadCheck } from '@/composables/useWorkloadCheck'
import { useIssuePermission } from '@/composables/useIssuePermission'
import { useBusy } from '@/composables/useBusy'

const props = defineProps<{ issue: Issue }>()
const emit = defineEmits<{ filterTag: [tag: string] }>()

const { t } = useI18n()
const issueStore = useIssueStore()
const { checkWorkload } = useWorkloadCheck()
const { canEditIssue } = useIssuePermission()
// IST-83: each action ignores re-clicks until the request settles. IST-99: the spinner and check are drawn
// in the icon/avatar slot of what is changing (BusySlot), not on the button.
const busy = useBusy()
const myId = computed(() => issueStore.currentAssignee?.id)
// A done status picked together with its resolution saves both under one key, so both pills show it.
// A running save wins over a check still showing from the previous one.
const pickBusy = (...keys: string[]) => (keys.some(busy.is) ? 'busy' : keys.map(busy.state).find(Boolean) ?? null)
const statusBusy = computed(() => pickBusy('status', 'statusResolution'))
const resolutionBusy = computed(() => pickBusy('resolution', 'statusResolution'))
const assignBusy = computed(() => pickBusy('assignSelf', 'addSelf'))
const watchBusy = computed(() => (busy.is('unwatch') ? 'busy' : busy.state('watch')))
// Public mode or a user who may not edit this issue (IST-72) — static badges, no self-assign.
const readonlyView = computed(() => issueStore.readOnly || !canEditIssue(props.issue))
const router = useRouter()
const goToProfile = (id: string) => {
  if (issueStore.readOnly) return // public (read-only) view: no navigating to profiles
  if (!id) return
  // Push a path — the profile route requires :orgSlug, so a named push fails to match. The router fixes up the slug for /profile/:id.
  router.push(`/profile/${id}`)
}

const collapsed = ref(false)
const statusDropOpen = ref(false)
const resolutionDropOpen = ref(false)

const project = computed(() => issueStore.getProjectById(props.issue.projectId))
const releaseLabel = computed(() => {
  const r = issueStore.teamReleases.find(r => r.id === props.issue.releaseId)
  return r ? `${r.code} — ${r.title}` : '—'
})
const workDaysText = computed(() => formatWorkDays(getWorkDays(props.issue.startDate, props.issue.endDate)))
const workTimeText = computed(() => formatWorkTime(props.issue.workMinutes))
const assigneeIds = computed<string[]>(() => {
  const ids = props.issue.assigneeIds && props.issue.assigneeIds.length ? props.issue.assigneeIds : (props.issue.assigneeId ? [props.issue.assigneeId] : [])
  return ids
})
const hasAssignees = computed(() => assigneeIds.value.length > 0)
const canAddMe = computed(() => {
  const me = issueStore.currentAssignee
  if (!me) return false
  return !assigneeIds.value.includes(me.id)
})
const isWatching = computed(() => {
  const me = issueStore.currentAssignee
  if (!me) return false
  return toIdList(props.issue.watcherIds).includes(me.id)
})

// A done status without a 해결상태 is refused by the server (RESOLUTION_REQUIRED), and the optimistic
// update hid that. Ask for the resolution first and send both together.
const pendingDoneStatus = ref<IssueStatus | null>(null)
const changeStatus = (s: IssueStatus) => {
  statusDropOpen.value = false
  if (s === props.issue.status) return
  const needsResolution = showResolution.value
    && !props.issue.resolution
    && getStatusCategory(s) === 'done'
    && getStatusCategory(props.issue.status) !== 'done'
  if (needsResolution) {
    pendingDoneStatus.value = s
    resolutionDropOpen.value = true
    return
  }
  busy.run('status', () => issueStore.updateIssue(props.issue.id, { status: s }, props.issue.projectId, { optimistic: true })).catch(console.error)
}
// CRM and regular statuses stay fully separate: only statuses matching this issue's project template are offered.
const isCrmProject = computed(() => project.value?.template === 'crm')
const statusHFOptions = computed(() => (issueStore.statusOptions as string[])
  .filter((s) => (isCrmProject.value ? s.startsWith('crm_') : !s.startsWith('crm_')))
  .map((s) => ({ value: s, label: statusLabelMap[s] || s })))
const onStatusSelect = (v: string | string[]) => {
  if (typeof v === 'string') changeStatus(v as IssueStatus)
}

// Resolution (해결상태) — the same inline-edit treatment as status. Clearing it is allowed here;
// the server only demands a value on the way into a done status.
// CRM tickets carry their outcome in the crm_* statuses plus 처리방법/원인, so the resolution axis
// is left out there entirely — matching the list column and the server's required-on-done exemption.
const showResolution = computed(() => !isCrmProject.value && issueStore.resolutionOptions.length > 0)
const resolutionStyle = (key?: string | null) =>
  key && resolutionHexMap[key] ? { background: resolutionHexMap[key] + '18', color: resolutionHexMap[key] } : {}
// "미지정" is offered only while the issue is still open — the server refuses a clear on a done issue.
const resolutionHFOptions = computed(() => {
  const opts = issueStore.resolutionOptions.map((r) => ({ value: r, label: resolutionLabelMap[r] || r }))
  return getStatusCategory(props.issue.status) === 'done' || pendingDoneStatus.value
    ? opts
    : [{ value: '', label: t('views.issueRegisterModal.resolutionUnset') }, ...opts]
})
const onResolutionSelect = (v: string | string[]) => {
  if (typeof v !== 'string') return
  resolutionDropOpen.value = false
  // Picked to satisfy a pending done transition: the two changes have to travel together, or the
  // server sees a done status with no resolution again.
  const pending = pendingDoneStatus.value
  pendingDoneStatus.value = null
  if (pending) {
    if (!v) return
    busy.run('statusResolution', () => issueStore.updateIssue(props.issue.id, { status: pending, resolution: v } as Partial<Issue>, props.issue.projectId, { optimistic: true })).catch(console.error)
    return
  }
  if (v === (props.issue.resolution || '')) return
  busy.run('resolution', () => issueStore.updateIssue(props.issue.id, { resolution: v || null } as Partial<Issue>, props.issue.projectId, { optimistic: true })).catch(console.error)
}
// The workload check (IST-65) runs before the optimistic update: nothing is added while it is open,
// and cancelling it leaves the button where it was.
const assignSelf = () => busy.run('assignSelf', async () => {
  const me = issueStore.currentAssignee
  // Already assigned: a click while the check is still showing does nothing.
  if (!me || assigneeIds.value.includes(me.id)) return false
  const updates: Record<string, unknown> = { assigneeIds: [me.id], assigneeId: me.id }
  const res = await checkWorkload({ ...props.issue, assigneeIds: [me.id] }, [me.id])
  if (res === false) return false
  if (res?.dates) Object.assign(updates, res.dates)
  const saved = await issueStore.updateIssue(props.issue.id, updates as any, props.issue.projectId, { optimistic: true })
  await res?.apply({ issueId: props.issue.id, code: props.issue.code, title: props.issue.title })
  return saved
}).catch(console.error)
const addSelfAssignee = () => busy.run('addSelf', async () => {
  const me = issueStore.currentAssignee
  if (!me || assigneeIds.value.includes(me.id)) return false
  const next = [...assigneeIds.value, me.id]
  const res = await checkWorkload({ ...props.issue, assigneeIds: next }, [me.id])
  if (res === false) return false
  const saved = await issueStore.updateIssue(props.issue.id, { assigneeIds: next, assigneeId: next[0], ...(res?.dates || {}) } as any, props.issue.projectId, { optimistic: true })
  await res?.apply({ issueId: props.issue.id, code: props.issue.code, title: props.issue.title })
  return saved
}).catch(console.error)
const addSelfWatcher = () => busy.run('watch', async () => {
  const me = issueStore.currentAssignee
  if (!me) return false
  const ids = toIdList(props.issue.watcherIds)
  if (ids.includes(me.id)) return false
  return issueStore.updateIssue(props.issue.id, { watcherIds: [...ids, me.id] } as any, props.issue.projectId, { optimistic: true })
}).catch(console.error)
// The optimistic update drops me from the list at once; watcherList keeps my entry at its old place
// with the spinner until the save settles.
const leavingWatcherIdx = ref(0)
const watcherList = computed(() => {
  const ids = toIdList(props.issue.watcherIds)
  const me = myId.value
  if (!me || !busy.is('unwatch') || ids.includes(me)) return ids
  const i = Math.min(leavingWatcherIdx.value, ids.length)
  return [...ids.slice(0, i), me, ...ids.slice(i)]
})
const removeSelfWatcher = () => busy.run('unwatch', async () => {
  const me = issueStore.currentAssignee
  if (!me) return false
  const ids = toIdList(props.issue.watcherIds)
  leavingWatcherIdx.value = Math.max(0, ids.indexOf(me.id))
  const next = ids.filter(id => id !== me.id)
  return issueStore.updateIssue(props.issue.id, { watcherIds: next } as any, props.issue.projectId, { optimistic: true })
}).catch(console.error)
</script>

<style scoped lang="scss">
.collapsible-header {
  display: inline-flex; align-items: center; gap: 4px; border: none; background: none; padding: 0; cursor: pointer; margin-bottom: var(--space-1);

  &:hover .collapsible-chev { color: var(--neutral-700); }
}
.collapsible-chev {
  color: var(--neutral-400); transition: transform .15s; flex-shrink: 0;

  &.is-collapsed { transform: rotate(-90deg); }
}

.prop-row { display: flex; align-items: center; min-height: 36px; padding: 6px 0; }
.prop-label { width: 80px; flex-shrink: 0; font-size: var(--text-xs); font-weight: 500; color: var(--neutral-500); }
.prop-val { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm); color: var(--neutral-800); }

.member-link {
  display: inline-flex; align-items: center; gap: 6px; cursor: pointer; padding: 2px 6px; border-radius: var(--radius-sm); transition: background .1s;

  &:hover { background: var(--neutral-50); }
}
.btn-assign-me {
  font-size: var(--text-xs); color: var(--primary-500); background: none; border: 1px dashed var(--primary-200); padding: 2px 8px; border-radius: var(--radius-sm); cursor: pointer;

  &:hover { background: var(--primary-50); }
}

.tag { font-size: var(--text-xs); padding: 2px 8px; background: var(--neutral-50); border-radius: var(--radius-full); color: var(--neutral-600); cursor: pointer;

  &:hover { background: var(--primary-50); color: var(--primary-700); }
}

.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 4px; flex-shrink: 0;

  /* An unset resolution reads as a placeholder rather than a value. */
  &.is-unset { background: var(--neutral-50); color: var(--neutral-500); }
}
.prio-pill { gap: 3px; }
.prio-icon { display: inline-flex; }
</style>
