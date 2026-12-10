<template>
  <div class="fixed inset-0 flex items-center justify-center z-[1200] p-4" style="background: var(--overlay-strong, rgba(0,0,0,0.45))" @click.self="emit('close')">
    <div class="bg-neutral-0 rounded-xl shadow-xl w-[min(560px,100%)] max-h-[90vh] p-5 flex flex-col gap-3 min-h-0">
      <header class="flex items-center justify-between shrink-0" v-drag-handle>
        <h3 class="m-0 text-md font-semibold text-neutral-900">{{ t('views.issueDetailModal.versionHistoryTitle') }}</h3>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="emit('close')">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
        </button>
      </header>

      <p class="m-0 text-xs text-neutral-500 shrink-0">{{ t('views.issueDetailModal.versionHistoryDesc') }}</p>

      <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2">
        <div v-if="loading" class="text-sm text-neutral-500 py-4 text-center">{{ t('common.loading') }}</div>
        <div v-else-if="!events.length" class="text-sm text-neutral-500 py-4 text-center">{{ t('views.issueDetailModal.versionEmpty') }}</div>

        <div
          v-for="ev in events"
          :key="ev.eventId"
          class="border border-solid border-neutral-100 rounded-md p-3 flex flex-col gap-2"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-semibold text-neutral-800">{{ eventTypeLabel(ev.eventType) }}</span>
            <span class="text-xs text-neutral-500 font-mono" :title="ev.ts">{{ relTime(ev.ts) }}</span>
          </div>

          <ul v-if="fieldSummary(ev).length" class="list-none m-0 p-0 flex flex-col gap-1">
            <li v-for="f in fieldSummary(ev)" :key="f.key" class="text-xs text-neutral-600 flex flex-wrap gap-1">
              <span class="font-semibold text-neutral-700">{{ f.label }}:</span>
              <span class="text-neutral-500 line-through">{{ f.from }}</span>
              <span class="text-neutral-500">→</span>
              <span class="text-neutral-800">{{ f.to }}</span>
            </li>
          </ul>

          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-neutral-500">{{ ev.actorType === 'agent' ? 'Agent' : (ev.actorId || '') }}</span>
            <button
              v-if="ev.revertable && !readonly"
              type="button"
              class="text-xs font-semibold px-2.5 py-1 rounded-md border border-solid border-primary-200 text-primary-700 bg-primary-50 hover:bg-primary-100 disabled:opacity-50"
              :disabled="!!reverting"
              @click="onRevert(ev)"
            >
              {{ reverting === ev.eventId ? '…' : t('views.issueDetailModal.revertToHere') }}
            </button>
            <span v-else-if="!readonly" class="text-xs text-neutral-300">{{ t('views.issueDetailModal.revertNotAllowed') }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import { useDialog } from '@/stores/dialogStore'
import { actionIcon } from '@/utils/uiIcons'
import { statusLabelMap, priorityLabelMap, typeLabelMap } from '@/utils/issue'
import { formatWorkTime } from '@/utils/workTime'

// readonly: the viewer may not edit this issue (IST-72) — the history still shows, without revert.
const props = defineProps<{ projectId: string; issueId: string; readonly?: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'reverted'): void }>()

const { t } = useI18n()
const store = useIssueStore()
const dialog = useDialog()

const loading = ref(true)
const events = ref<any[]>([])
const reverting = ref<string | null>(null)

async function reload() {
  loading.value = true
  try {
    events.value = await store.loadIssueHistory(props.projectId, props.issueId)
  } catch { events.value = [] }
  finally { loading.value = false }
}
onMounted(reload)

// System and identity keys hidden from the summary of fields that can't be reverted.
const HIDE_KEYS = new Set(['reporterTeamId', 'resolvedAt', 'watcherIds', 'customFields'])

const FIELD_LABELS: Record<string, string> = {
  title: '제목', status: '상태', priority: '우선순위', type: '유형',
  description: '설명', resolutionNote: '처리 결과', assigneeId: '담당자', assigneeIds: '담당자', releaseId: '배포',
  startDate: '시작일', endDate: '마감일', estimatePoints: '포인트', workMinutes: '작업시간', tags: '태그',
  parentId: '상위 이슈', crm: 'CRM',
}

function eventTypeLabel(tp: string): string {
  const map: Record<string, string> = {
    created: '생성', updated: '수정', status_changed: '상태 변경',
    assigned: '담당자 변경', release_linked: '배포 연결', deferred: '보류', resumed: '재개',
    commented: '댓글', sub_issue_added: '하위 이슈 추가', blocked: '차단', unblocked: '차단 해제',
    resolution_changed: '해결상태 변경', agent_session_started: '에이전트 세션 시작', agent_session_ended: '에이전트 세션 종료',
    agent_session_restarted: '에이전트 세션 재시작', agent_job_created: '트리거 발동', agent_job_started: '트리거 작업 시작',
    agent_job_session: '트리거 작업 세션', agent_job_waiting: '트리거 작업 권한 대기', agent_job_closed: '트리거 작업 종료',
  }
  return map[tp] || tp
}

function nameOf(id: string): string {
  if (!id) return '없음'
  const a = store.assignees.find((x: any) => x.id === id || x.userId === id)
  return a?.name || id
}

function assigneeText(v: any): string {
  if (v === null || v === undefined || v === '') return '없음'
  if (Array.isArray(v)) return v.length ? v.map((x: string) => nameOf(x)).join(', ') : '없음'
  return nameOf(String(v))
}

function renderValue(key: string, v: any): string {
  if (v === null || v === undefined || v === '') return '없음'
  if (key === 'description') return '(본문)'
  if (key === 'resolutionNote') return '(처리 결과)'
  if (key === 'status') return (statusLabelMap as Record<string, string>)[String(v)] || String(v)
  if (key === 'priority') return (priorityLabelMap as Record<string, string>)[String(v)] || String(v)
  if (key === 'type') return (typeLabelMap as Record<string, string>)[String(v)] || String(v)
  if (key === 'workMinutes') return formatWorkTime(Number(v)) || String(v)
  if (key === 'tags') return Array.isArray(v) ? (v.length ? v.join(', ') : '없음') : String(v)
  if (typeof v === 'object') return '(변경)'
  return String(v)
}

function fieldSummary(ev: any): Array<{ key: string; label: string; from: string; to: string }> {
  const before = ev.before || {}
  const after = ev.after || {}
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const out: Array<{ key: string; label: string; from: string; to: string }> = []
  // Assignees render as a single line even when assigneeId and assigneeIds are both present (assigneeIds wins).
  if (keys.has('assigneeId') || keys.has('assigneeIds')) {
    const pick = (o: any) => (o.assigneeIds !== undefined ? o.assigneeIds : o.assigneeId)
    out.push({ key: 'assignee', label: '담당자', from: assigneeText(pick(before)), to: assigneeText(pick(after)) })
  }
  for (const k of keys) {
    if (k === 'assigneeId' || k === 'assigneeIds') continue
    if (HIDE_KEYS.has(k) || !FIELD_LABELS[k]) continue
    out.push({ key: k, label: FIELD_LABELS[k], from: renderValue(k, before[k]), to: renderValue(k, after[k]) })
  }
  return out
}

function relTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso).getTime()
  const diff = Date.now() - d
  const min = Math.floor(diff / 60000)
  if (min < 1) return '방금'
  if (min < 60) return `${min}분 전`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}시간 전`
  const days = Math.floor(h / 24)
  if (days < 30) return `${days}일 전`
  return new Date(iso).toLocaleDateString()
}

async function onRevert(ev: any) {
  reverting.value = ev.eventId
  try {
    // 1) dryRun to preview which fields would change
    const preview = await store.revertIssueToEvent(props.projectId, props.issueId, ev.eventId, { dryRun: true })
    const fields: string[] = (preview?.fields || []).filter((k: string) => FIELD_LABELS[k]).map((k: string) => FIELD_LABELS[k])
    if (!preview || !preview.fields?.length) {
      await dialog.alert({ message: t('views.issueDetailModal.revertNoDiff') })
      return
    }
    // 2) confirm
    const ok = await dialog.confirm({
      title: t('views.issueDetailModal.versionHistory'),
      message: `${t('views.issueDetailModal.revertConfirm')}\n\n${t('views.issueDetailModal.revertFieldsLabel')}: ${fields.join(', ')}`,
      danger: true,
    })
    if (!ok) return
    // 3) apply
    const result = await store.revertIssueToEvent(props.projectId, props.issueId, ev.eventId, { dryRun: false })
    if (result?.applied) {
      await dialog.alert({ message: t('views.issueDetailModal.revertDone') })
      emit('reverted')
      await reload()
    } else {
      await dialog.alert({ message: t('views.issueDetailModal.revertNoDiff') })
    }
  } catch {
    await dialog.alert({ message: t('views.issueDetailModal.revertFailed') })
  } finally {
    reverting.value = null
  }
}
</script>
