<template>
  <div v-if="show" class="sidebar-section agent-activity">
    <!-- collapsed mode: only icon button visible; click to show popup -->
    <template v-if="isCollapsed">
      <button
        ref="collapsedBtn"
        class="aa-collapsed-btn"
        :title="t('agent.activity.title')"
        @click="togglePopup"
      >
        <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('activity')"></svg>
        <span v-if="activeCount > 0" class="aa-active-badge aa-active-badge-floating">{{ activeCount }}</span>
      </button>
      <Teleport to="body">
        <div v-if="popupOpen" class="aa-popup-overlay" @click="closePopup">
          <div
            class="aa-popup"
            :style="popupStyle"
            @click.stop
          >
            <div class="aa-popup-head" v-drag-handle>
              <span>{{ t('agent.activity.title') }}</span>
              <span class="aa-label-right">
                <span v-if="activeCount > 0" class="aa-active-badge">{{ activeCount }}</span>
                <button class="aa-clear icon-btn" :title="t('agent.activity.goManage')" @click="goManage()">
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="navIcon('agents')"></svg>
                </button>
              </span>
            </div>
            <ul v-if="rows.length" class="aa-list aa-popup-list">
              <li
                v-for="row in rows"
                :key="row.key"
                class="aa-job"
                :class="['status-' + row.status]"
                :title="row.tooltip"
                @click="onClickRow(row)"
              >
                <span class="aa-status-icon" :class="'status-' + row.status" :title="statusLabel(row.status)">
                  <svg v-if="row.status === 'running'" class="aa-icon-spin" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12">
                    <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
                  </svg>
                  <svg v-else-if="row.status === 'queued'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('clock')"></svg>
                  <svg v-else-if="row.status === 'succeeded'" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('check')"></svg>
                  <svg v-else-if="row.status === 'failed'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('close')"></svg>
                  <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('minus')"></svg>
                </span>
                <span class="aa-code">{{ row.issueCode }}</span>
                <!-- What the row is about comes before what kind it is: a column of "대화" badges
                     names nothing, and the width belongs to the part that tells rows apart. -->
                <span v-if="row.title" class="aa-name">{{ row.title }}</span>
                <span class="aa-mode" :class="{ 'aa-mode-live': row.kind === 'session' }">{{ row.label }}</span>
                <span class="aa-elapsed">{{ row.elapsed }}</span>
                <button
                  v-if="row.stoppable"
                  class="aa-cancel"
                  :title="t('agent.activity.cancel')"
                  @click.stop="onStopRow(row)"
                >×</button>
              </li>
            </ul>
            <p v-else class="aa-empty">{{ t('agent.activity.empty') }}</p>
          </div>
        </div>
      </Teleport>
    </template>

    <!-- expanded mode: standard inline list -->
    <template v-else>
      <div class="sidebar-section-label">
        <span>{{ t('agent.activity.title') }}</span>
        <span class="aa-label-right">
          <span v-if="activeCount > 0" class="aa-active-badge">{{ activeCount }}</span>
          <button class="aa-clear icon-btn" :title="t('agent.activity.goManage')" @click="goManage()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="navIcon('agents')"></svg>
          </button>
        </span>
      </div>
      <ul v-if="rows.length" class="aa-list">
        <li
          v-for="row in rows"
          :key="row.key"
          class="aa-job"
          :class="['status-' + row.status]"
          :title="row.tooltip"
          @click="onClickRow(row)"
        >
          <span class="aa-status-icon" :class="'status-' + row.status" :title="statusLabel(row.status)">
            <svg v-if="row.status === 'running'" class="aa-icon-spin" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12">
              <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
            </svg>
            <svg v-else-if="row.status === 'queued'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('clock')"></svg>
            <svg v-else-if="row.status === 'succeeded'" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('check')"></svg>
            <svg v-else-if="row.status === 'failed'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('close')"></svg>
            <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('minus')"></svg>
          </span>
          <span class="aa-code">{{ row.issueCode }}</span>
          <span v-if="row.title" class="aa-name">{{ row.title }}</span>
          <span class="aa-mode" :class="{ 'aa-mode-live': row.kind === 'session' }">{{ row.label }}</span>
          <span class="aa-elapsed">{{ row.elapsed }}</span>
          <button
            v-if="row.stoppable"
            class="aa-cancel"
            :title="t('agent.activity.cancel')"
            @click.stop="onStopRow(row)"
          >×</button>
        </li>
      </ul>
      <p v-else class="aa-empty">{{ t('agent.activity.empty') }}</p>
    </template>

    <!-- Out of the sidebar: on a settings route (e.g. 트리거) the main stack this panel sits in
         is hidden and transformed, which took the dialogs down with it (IST-30). -->
    <Teleport to="body">
      <!-- One window per job and per session (IST-57), keyed by the window so a window handed a
           follow-up job or a new session keeps its component. -->
      <AgentChatDialog
        v-for="w in store.openJobs"
        :key="`job-${w.win}`"
        :job="w.job"
        @close="store.closeChat(w.job.id)"
      />
      <AgentLiveDialog
        v-for="w in sessionStore.openSessions"
        :key="`session-${w.win}`"
        :session="w.session"
        @close="sessionStore.close(w.session.id)"
      />
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, inject, nextTick, onMounted, onBeforeUnmount, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useAuthStore } from '@/stores/authStore'
import { useAgentJobsStore, type Job, type JobStatus } from '@/stores/agentJobsStore'
import { useAgentSessionStore, type SessionStatus } from '@/stores/agentSessionStore'
import { useIssueOrgScope } from '@/composables/useIssueOrgScope'
import { useIssueProgress } from '@/composables/useIssueProgress'
import { useAgentAskStore, PALETTE_SESSION_CODE } from '@/stores/agentAskStore'
import { isPaletteSession } from '@/utils/agentSessionKind'
import { openPalette } from '@/composables/useCommandPalette'
import AgentChatDialog from '@/components/AgentChatDialog.vue'
import AgentLiveDialog from '@/components/AgentLiveDialog.vue'
import { actionIcon, navIcon } from '@/utils/uiIcons'
import { watchedJobs, waitingTriggerJobs, refreshTriggerJobs } from '@/composables/useTriggerJobWatch'
import { useTriggerJobStore, type TriggerJob } from '@/stores/triggerJobStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useRoute, useRouter } from 'vue-router'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const targetStore = useAgentTargetStore()
const authStore = useAuthStore()
const store = useAgentJobsStore()
const askStore = useAgentAskStore()
const sessionStore = useAgentSessionStore()
const triggerJobStore = useTriggerJobStore()
const issueViewStore = useIssueViewStore()
const { inActiveOrg, rowInActiveOrg } = useIssueOrgScope()
const { request: requestIssue, titleOf } = useIssueProgress()

/**
 * The name after a row's code: the issue's own title. A relayed run records its opening prompt as
 * its issue title ("IST-12 를 구현하세요"), so the code came out twice; that stored text is only the
 * fallback until the issue answers, with a leading copy of the code taken off.
 */
function issueName(code: string, stored: string): string {
  const known = titleOf(code)
  if (known) return known
  if (!stored.startsWith(code)) return stored
  return stored.slice(code.length).replace(/^[\s·:\-–—]+/, '')
}

const sidebarMode = inject<Ref<'open' | 'collapsed' | 'hidden'>>('sidebarMode', ref('open'))
const isCollapsed = computed(() => sidebarMode.value === 'collapsed')

const now = ref(Date.now())
let tick: number | undefined

// The sidebar list is about work an agent is doing, so what decides whether it belongs on screen
// is whether the chosen target can hold any — not which shell the page happens to be in.
const show = computed(
  () =>
    authStore.isLoggedIn &&
    (targetStore.supports('session') !== 'unsupported' ||
      targetStore.supports('jobs') !== 'unsupported'),
)

// One-shot jobs and resident sessions share this list. Session states are mapped onto the
// job status vocabulary so the existing icons and row styling apply unchanged.
interface ActivityRow {
  key: string
  kind: 'job' | 'session' | 'trigger'
  id: string
  issueCode: string
  label: string
  status: JobStatus
  elapsed: string
  /** What the row is about — the question for a palette conversation, the issue title otherwise. */
  title: string
  tooltip: string
  stoppable: boolean
}

function sessionStatusAsJob(s: SessionStatus): JobStatus {
  switch (s) {
    case 'starting': return 'queued'
    case 'running': return 'running'
    case 'idle': return 'succeeded'
    case 'failed': return 'failed'
    default: return 'cancelled'
  }
}

function since(start: number, end: number): string {
  const sec = Math.max(0, Math.round((end - start) / 1000))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  return `${m}m ${sec % 60}s`
}


const rows = computed<ActivityRow[]>(() => {
  const jobRows: ActivityRow[] = store.list.filter((j) => inActiveOrg(j.issueCode)).map((j) => ({
    key: `j:${j.id}`,
    kind: 'job',
    id: j.id,
    issueCode: j.issueCode,
    label: j.mode === 'design' ? t('agent.mode.designShort') : t('agent.mode.executeShort'),
    status: j.status,
    elapsed: elapsed(j),
    title: issueName(j.issueCode, ''),
    tooltip: statusLabel(j.status),
    stoppable: j.status === 'queued' || j.status === 'running',
  }))
  const sessionRows: ActivityRow[] = sessionStore.list
    // The store already narrowed this to the server this window is on. What is left is the org:
    // a palette conversation carries no project prefix and belongs to whoever is signed in, so it
    // is exempt; everything else is an agent working on an issue and stays scoped to its org.
    // Plugin build conversations go by the org they were started in (rowInActiveOrg).
    .filter((s) => s.issueCode === PALETTE_SESSION_CODE || rowInActiveOrg(s))
    .map((s) => {
      const alive = s.status !== 'exited' && s.status !== 'failed'
      const palette = isPaletteSession(s)
      return {
        key: `s:${s.id}`,
        kind: 'session',
        id: s.id,
        // Blank rather than "AGENT": the code column names an issue, and this has none.
        issueCode: palette ? '' : s.issueCode,
        label: palette ? t('agent.activity.paletteBadge') : t('agent.activity.sessionBadge'),
        status: sessionStatusAsJob(s.status),
        elapsed: since(s.createdAt, alive ? now.value : s.lastActivityAt || s.createdAt),
        // A palette conversation is named by the question that started it; an issue session by the
        // issue it is working on — its own title is the rendered template, identical on every row.
        // A trigger's job with no issue is named by its own title (the trigger's name).
        title: palette ? s.title || '' : s.issueCode ? issueName(s.issueCode, s.issueTitle || '') : s.issueTitle || s.title || '',
        tooltip: (palette ? s.title : s.issueTitle) || t(`agent.live.status.${s.status}`),
        stoppable: alive,
      }
    })
  // Trigger jobs the relay has not started yet (IST-29) — every place is in use or the work folder
  // is busy. They have no session until then, so they would otherwise be missing from the list.
  // The poll is already scoped to the active org.
  const triggerRows: ActivityRow[] = waitingTriggerJobs.value.map((j) => ({
    key: `t:${j.id}`,
    kind: 'trigger',
    id: j.id,
    issueCode: j.contextHidden ? '' : j.subjectCode || '',
    label: t('agent.activity.triggerBadge'),
    status: 'queued',
    elapsed: since(Date.parse(j.createdAt), now.value),
    title: (!j.contextHidden && j.subjectCode && issueName(j.subjectCode, j.subjectTitle || '')) || (!j.contextHidden && j.subjectTitle) || j.triggerName,
    tooltip: t('agent.activity.triggerQueued', { trigger: j.triggerName }),
    stoppable: j.status === 'queued',
  }))
  return [...jobRows, ...sessionRows, ...triggerRows].sort((a, b) => sortKey(b) - sortKey(a))
})

// Asks for each row's issue once, so its title can replace the stored one (see `issueName`).
watch(
  () => rows.value.map((r) => r.issueCode).filter(Boolean),
  (codes) => codes.forEach(requestIssue),
  { immediate: true },
)

/** Newest-first ordering across every kind. */
function sortKey(r: ActivityRow): number {
  if (r.kind === 'job') return store.jobs.get(r.id)?.createdAt ?? 0
  if (r.kind === 'trigger') {
    const j = watchedJobs.value.find((x) => x.id === r.id)
    return j ? Date.parse(j.createdAt) : 0
  }
  const s = sessionStore.sessions.get(r.id)
  return s ? s.lastActivityAt || s.createdAt : 0
}

// Derived from rows so both counts respect the org filter. `stoppable` is exactly
// "still going": queued/running for a job, not yet ended for a session.
const activeCount = computed(() => rows.value.filter((r) => r.stoppable).length)

// The sidebar shows what is happening; ending things is the manage screen's job. It used to
// carry a clear-finished button, but that only ever removed jobs — and now that design and
// execute both run as resident sessions, nearly every finished row is a session, so the button
// was visible and inert. Sending the user where the work can actually be cleared is the honest
// version of it.
function goManage() {
  router.push({ name: 'agents', params: { orgSlug: route.params.orgSlug } })
}

// ── collapsed mode popup ──
const collapsedBtn = ref<HTMLButtonElement | null>(null)
const popupOpen = ref(false)
const popupStyle = ref<Record<string, string>>({})
function togglePopup() {
  if (popupOpen.value) { closePopup(); return }
  const el = collapsedBtn.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  popupStyle.value = {
    top: `${Math.max(8, rect.top)}px`,
    left: `${rect.right + 8}px`,
  }
  popupOpen.value = true
  nextTick(() => clampPopup())
}
function closePopup() { popupOpen.value = false }
function clampPopup() {
  // adjust to keep within viewport bounds
  const popup = document.querySelector('.aa-popup') as HTMLElement | null
  if (!popup) return
  const r = popup.getBoundingClientRect()
  const overflowBottom = r.bottom - (window.innerHeight - 8)
  if (overflowBottom > 0) {
    const curTop = parseFloat(popupStyle.value.top || '0')
    popupStyle.value = { ...popupStyle.value, top: `${Math.max(8, curTop - overflowBottom)}px` }
  }
}

function onClickRow(row: ActivityRow) {
  if (row.kind === 'trigger') {
    openTriggerJob(watchedJobs.value.find((j) => j.id === row.id))
    closePopup()
    return
  }
  // The palette owns its conversation; the work dialog would show the same process under a
  // surface that offers to do things this session was never started for.
  // The literal code: `openLocalSession` takes a local session id, and a relayed 빠른 검색 is
  // continued through the ask store's `relayConversationId` instead (RLY-5-68).
  if (
    row.kind === 'session' &&
    sessionStore.sessions.get(row.id)?.issueCode === PALETTE_SESSION_CODE
  ) {
    // Into the work dialog the palette now draws — the palette's conversations are work sessions.
    askStore.openWorkSession(row.id)
    openPalette()
    closePopup()
    return
  }
  // A relayed 빠른 검색 has no code at all, so the check above missed it. It opens the same way —
  // the palette draws every conversation in the work dialog now, and continuing it through the old
  // quick path left that dialog on an empty new conversation. A conversation with no code that was
  // not started as one (a trigger's job with no issue) is work and opens below (agentSessionKind).
  const session = row.kind === 'session' ? sessionStore.sessions.get(row.id) : undefined
  if (session && isPaletteSession(session)) {
    askStore.openWorkSession(row.id)
    openPalette()
    closePopup()
    return
  }
  if (row.kind === 'session') sessionStore.open(row.id)
  else store.openChat(row.id)
}

/** No conversation yet — the issue it will work on, or the job list for a release. */
function openTriggerJob(job: TriggerJob | undefined) {
  if (!job) return
  if (job.subjectCode && !job.contextHidden && !job.eventType.startsWith('release.')) {
    void issueViewStore.openIssueByCode(job.subjectCode).catch(() => {})
  } else {
    router.push('/settings/triggers').catch(() => {})
  }
}

function onStopRow(row: ActivityRow) {
  if (row.kind === 'trigger') {
    void triggerJobStore.cancelJob(row.id).catch(() => {}).finally(refreshTriggerJobs)
    return
  }
  if (row.kind === 'session') void sessionStore.stop(row.id)
  else void store.cancel(row.id)
}

function elapsed(j: Job): string {
  const start = j.startedAt ?? j.createdAt
  const end = j.finishedAt ?? now.value
  const sec = Math.max(0, Math.round((end - start) / 1000))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}m ${s}s`
}

function statusLabel(s: JobStatus): string {
  return t(`agent.status.${s}`)
}

onMounted(async () => {
  // A relay target answers for its own capabilities, so the gate cannot be read before it has.
  await targetStore.refresh()
  if (!show.value) return
  store.init()
  sessionStore.init()
  tick = window.setInterval(() => (now.value = Date.now()), 1000)
})
onBeforeUnmount(() => {
  if (tick) window.clearInterval(tick)
})
</script>

<style lang="scss" scoped>
/* same pattern as other sidebar sections: .sidebar-section + .sidebar-section-label
 * .agent-activity is a marker class — reuses sidebar-section grid + gap as-is */
.sidebar-section-label {
  display: flex; align-items: center; justify-content: space-between; gap: 4px;
}
.aa-label-right { display: inline-flex; align-items: center; gap: 4px; }

.aa-active-badge {
  background: var(--primary-500);
  color: #fff;
  border-radius: var(--radius-full);
  padding: 0 6px;
  font-size: var(--text-xxs);
  line-height: 16px;
  font-weight: 600;
}
.aa-clear {
  background: none; border: none; cursor: pointer;
  color: var(--neutral-500);
  padding: 2px;
  display: inline-flex; align-items: center;
  border-radius: var(--radius-sm);
  &:hover { color: #fff; background: rgba(255,255,255,0.08); }
}

.aa-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex; flex-direction: column;
  gap: 1px;
  max-height: calc(28px * 5);
  overflow-y: auto;
  scrollbar-width: thin;
  &::-webkit-scrollbar { width: 6px; }
  &::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 3px; }
  &::-webkit-scrollbar-track { background: transparent; }
}

/* row similar to sidebar nav-item — dark context */
.aa-mode-live {
  background: rgba(255, 255, 255, 0.16);
  border-radius: var(--radius-sm);
  padding: 0 5px;
  font-weight: 600;
}
.aa-job {
  display: flex; align-items: center; gap: 6px;
  padding: 5px 8px;
  border-radius: var(--radius-md);
  cursor: pointer;
  color: var(--sidebar-text-body, rgba(255,255,255,0.78));
  font-size: var(--text-xs);
  &:hover { background: rgba(255,255,255,0.08); }
  &.status-failed { color: var(--danger-light, #fde8e8); }
  &.status-cancelled { opacity: 0.55; }
}
.aa-status-icon {
  width: 16px; height: 16px;
  flex: 0 0 auto;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 50%;
  &.status-running { color: var(--primary-300, #8ebbff); background: rgba(89, 150, 255, 0.18); }
  &.status-queued { color: rgba(255,255,255,0.6); background: rgba(255,255,255,0.06); animation: aa-queued-pulse 1.6s ease-in-out infinite; }
  &.status-succeeded { color: var(--success-base, #22a352); background: rgba(34, 163, 82, 0.16); }
  &.status-failed { color: var(--danger-base, #e53535); background: rgba(229, 53, 53, 0.16); }
  &.status-cancelled { color: rgba(255,255,255,0.5); background: rgba(255,255,255,0.05); }
}
.aa-icon-spin { animation: aa-spin 1.4s linear infinite; }
@keyframes aa-spin { to { transform: rotate(360deg); } }
@keyframes aa-queued-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.55; transform: scale(0.9); }
}

.aa-code {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xs);
  font-weight: 500;
  color: rgba(255,255,255,0.92);
  flex: 0 0 auto;
}
.aa-mode {
  font-size: var(--text-xxs);
  background: rgba(89, 150, 255, 0.16);
  color: var(--primary-300, #8ebbff);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  flex: 0 0 auto;
  font-weight: 500;
}
/* Takes the leftover width and truncates — the badge and the age beside it are fixed and small. */
.aa-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: rgba(255, 255, 255, 0.86);
}
.aa-elapsed { font-size: var(--text-xxs); color: var(--neutral-500); margin-left: auto; flex: 0 0 auto; }
.aa-cancel {
  background: none; border: none; color: inherit; cursor: pointer;
  font-size: var(--text-base); line-height: 1; padding: 0 4px; opacity: 0.6;
  border-radius: var(--radius-sm);
  &:hover { opacity: 1; background: rgba(229,53,53,0.2); color: var(--danger-light, #fde8e8); }
}

.aa-empty {
  margin: 0;
  padding: 4px 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

/* collapsed mode — single icon only */
.aa-collapsed-btn {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 36px;
  border: none;
  background: none;
  color: var(--sidebar-text-body, rgba(255,255,255,0.78));
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
  &:hover { background: rgba(255,255,255,0.08); color: var(--sidebar-text-primary, #fff); }
}
.aa-active-badge-floating {
  position: absolute;
  top: 0;
  right: 4px;
  padding: 0 5px;
  min-width: 16px;
  height: 16px;
  line-height: 16px;
  font-size: var(--text-xxs);
  text-align: center;
}
</style>

<!-- popup is attached to body via Teleport so scoped data attributes do not apply — separate unscoped block -->
<style lang="scss">
.aa-popup-overlay {
  position: fixed; inset: 0;
  z-index: 1900;
}
.aa-popup {
  position: fixed;
  min-width: 280px;
  max-width: 340px;
  max-height: 70vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--bg-sidebar);
  color: var(--sidebar-text-body, rgba(255,255,255,0.78));
  border: 1px solid var(--sidebar-border, rgba(255,255,255,0.08));
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 10px 12px;
  gap: 8px;
}
.aa-popup-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--sidebar-text-muted, rgba(255,255,255,0.55));
}
.aa-popup-list {
  max-height: none;
  flex: 1 1 auto;
  overflow-y: auto;
}
</style>
