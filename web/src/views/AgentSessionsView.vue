<template>
  <section class="ag">
    <!-- The picker stays even when the chosen target has no conversations (RLY-5-51). It used to
         live inside the `v-else` below, so selecting 서버 모델 — which runs no sessions — took the
         page down to a single line of prose *and took the control that would undo it with them*.
         The way back was the browser's back button or another screen. -->
    <!-- The app that runs the conversations is not up, so every list on this page is empty for a
         reason the page can do something about: open it, or go and get it. Said here rather than
         only on the settings screen, because this is where the user comes looking for their
         sessions. -->
    <div v-if="appStopped" class="ag-app-notice" data-test="agents-app-stopped">
      <p class="ag-app-notice-text">{{ t('agent.relay.appNotRunningHint') }}</p>
      <div class="ag-app-actions">
        <button type="button" class="btn btn-sm btn-primary" :disabled="launching" @click="launchApp">
          {{ launching ? t('agent.relay.launching') : t('agent.relay.launch') }}
        </button>
        <RouterLink :to="downloadsLink" class="btn btn-sm btn-ghost">{{ t('agent.relay.install') }}</RouterLink>
        <button type="button" class="btn btn-sm btn-ghost" @click="recheckApp">{{ t('agent.relay.recheck') }}</button>
      </div>
    </div>

    <div v-if="!canRun" class="ag-toolbar ag-toolbar-bare">
      <AgentTargetPicker show-alone />
    </div>
    <p v-if="!canRun" class="ag-notice">{{ noSessionsNotice }}</p>

    <template v-else>
      <div class="ag-toolbar">
        <AgentTargetPicker show-alone />
        <div class="ag-scope">
          <button
            class="ag-scope-btn"
            :class="{ active: scope === 'org' }"
            @click="setScope('org')"
          >{{ t('agent.manage.scopeOrg') }}</button>
          <button
            class="ag-scope-btn"
            :class="{ active: scope === 'all' }"
            @click="setScope('all')"
          >{{ t('agent.manage.scopeAll') }}</button>
        </div>
        <!-- A filter you can see is set (IST-100). It used to be set by clicking a folder inside a
             row and was visible only as a chip that appeared once it was. -->
        <select
          v-if="folders.length"
          v-model="folderFilter"
          class="field field-sm ag-folder-select"
          :class="{ 'is-set': folderFilter }"
          :aria-label="t('agent.manage.folderAll')"
        >
          <option value="">{{ t('agent.manage.folderAll') }}</option>
          <option v-for="f in folders" :key="f" :value="f" :title="folderPath(f)">{{ folderLabel(f) }}</option>
        </select>
        <!-- Everything on this page is driven by what is registered on the settings screen —
             runners, project folders, session defaults — and there was no way to get there from
             here. -->
        <button class="btn btn-sm btn-ghost ag-settings-btn" @click="goSettings">
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14"
               v-html="navIcon('settings')"></svg>
          {{ t('agent.manage.goSettings') }}
        </button>
      </div>

      <!-- Lane counts (IST-115-1). The board was one column per lane and grew as tall as its
           longest lane, so the lanes are counts instead: a tile narrows the list below to its lane,
           pressing it again lets go. Rules in utils/agentBoard.ts. -->
      <div class="ag-lanes" data-test="agents-lanes">
        <button
          v-for="lane in LANES"
          :key="lane"
          type="button"
          class="ag-lane-tile"
          :class="['lane-' + lane, { active: laneFilter === lane, empty: !laneCounts[lane] }]"
          :data-lane="lane"
          :title="t('agent.board.laneHint.' + lane)"
          :aria-pressed="laneFilter === lane"
          @click="toggleLane(lane)"
        >
          <strong class="ag-lane-n">{{ laneCounts[lane] }}</strong>
          <span class="ag-lane-label">{{ t('agent.board.lane.' + lane) }}</span>
        </button>
      </div>

      <!-- One instruction to every session in the chosen lane (IST-115-2). The lane tile is the
           selection; release is never sent this way (agentNextStep.inBulk). -->
      <div v-if="bulkStep && bulkTargets.length" class="ag-bulk-bar" data-test="agents-bulk">
        <span class="ag-bulk-hint">{{ t('agent.next.bulkHint', { n: bulkTargets.length }) }}</span>
        <button
          type="button"
          class="btn btn-sm btn-primary"
          :disabled="bulkSending"
          @click="runBulk"
        >{{ t('agent.next.bulkSend', { step: t('agent.next.step.' + bulkStep), n: bulkTargets.length }) }}</button>
      </div>

      <!-- One list for sessions, one-shot jobs and waiting trigger jobs, grouped by what the user
           has to do about them (IST-100). They used to be two cards in the order the stores
           returned them, which buried the session waiting on an answer among the finished ones. -->
      <section class="card ag-section">
        <div class="card-head ag-head">
          <span class="card-title ag-title">
            <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('agents')"></svg>
            {{ t('agent.manage.sessions') }}
            <span v-if="rows.length" class="ag-count">{{ rows.length }}</span>
            <!-- The standing help, folded into one tooltip: it read the same every visit. -->
            <span class="ag-info" tabindex="0" :title="helpText" :aria-label="helpText">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('info')"></svg>
            </span>
          </span>
          <!-- Also the one place that runs `git fetch` for the lane counts (design §화면). -->
          <button class="btn btn-xs btn-ghost icon-btn" :disabled="stagesFetching" :title="t('agent.board.refreshFetch')" :aria-label="t('agent.board.refreshFetch')" @click="refresh(); refreshStages(true)">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('refresh')"></svg>
          </button>
        </div>

        <p v-if="!rows.length" class="ag-empty">
          <template v-if="laneFilter">{{ t('agent.board.laneEmpty', { lane: t('agent.board.lane.' + laneFilter) }) }}</template>
          <template v-else>{{ scope === 'all' ? t('agent.manage.noSessionsAll') : t('agent.manage.noSessions') }}</template>
        </p>
        <div v-for="g in groups" :key="g.id" class="ag-group" :class="'g-' + g.id">
          <div class="ag-group-head">
            <button
              type="button"
              class="ag-group-toggle"
              :aria-expanded="!collapsed[g.id]"
              @click="collapsed[g.id] = !collapsed[g.id]"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon(collapsed[g.id] ? 'chevron-right' : 'chevron-down')"></svg>
              {{ t('agent.manage.group.' + g.id) }}
              <span class="ag-count">{{ g.rows.length }}</span>
            </button>
            <!-- Bulk delete lives on the group it clears, so what goes is exactly what is listed
                 under it. Ends nothing — only finished work is in this group. -->
            <button
              v-if="g.id === 'ended' && clearableEnded.length"
              type="button"
              class="btn btn-xs btn-ghost ag-danger"
              :disabled="bulkBusy"
              @click="clearEnded"
            >{{ t('agent.manage.clearGroup', { n: clearableEnded.length }) }}</button>
          </div>
          <template v-if="!collapsed[g.id]">
            <ul class="ag-list">
              <!-- Same row as the 빠른 대화 history and the trigger queue (AgentRunRow). -->
              <AgentRunRow
                v-for="r in g.rows"
                :key="r.key"
                tag="li"
                class="ag-row"
                :class="{ 'menu-open': menuFor === r.key }"
                :icon="kindIcon(r)"
                :code="rowCode(r)"
                :progress-editable="r.kind === 'session' && openable(r.s) && hasIssue(r.s.issueCode)"
                :code-openable="rowCodeOpenable(r)"
                :code-hint="t('agent.manage.foreignHint')"
                :title="rowTitle(r)"
                :tone="rowTone(r)"
                :state-label="chipText(r)"
                :state-title="stateText(r)"
                @open="openRow(r)"
                @open-issue="openIssue"
              >
                <template #actions>
                  <span
                    v-if="r.kind === 'session' && shareStore.isShared(r.s.id)"
                    class="ag-shared"
                    :title="t('agent.share.on')"
                    :aria-label="t('agent.share.on')"
                  ><svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('link')"></svg></span>
                  <button
                    v-if="primaryAction(r) === 'answer'"
                    type="button"
                    class="btn btn-xs ag-btn-answer"
                    :title="t('agent.manage.needsAnswerHint')"
                    @click.stop="openRow(r)"
                  >{{ t('agent.manage.answer') }}</button>
                  <!-- The lane's next step (IST-115-2): an instruction to this session, not an action the
                       app takes itself. Ahead of 이어 가기 — sending it resumes an ended session anyway. -->
                  <button
                    v-else-if="r.kind === 'session' && nextOf(r.s)"
                    type="button"
                    class="btn btn-xs ag-next"
                    :class="nextOf(r.s) === 'release' ? 'ag-next-release' : 'btn-ghost'"
                    :disabled="nextBusy.has(r.s.id)"
                    :title="t('agent.next.stepHint.' + nextOf(r.s))"
                    :data-next="nextOf(r.s)"
                    @click.stop="runNext(r.s)"
                  >{{ t('agent.next.step.' + nextOf(r.s)) }}</button>
                  <button
                    v-else-if="primaryAction(r) === 'resume' && r.kind === 'session'"
                    type="button"
                    class="btn btn-xs btn-ghost ag-btn-main"
                    @click.stop="resume(r.s.id)"
                  >{{ t('agent.live.resume') }}</button>
                  <span v-if="menuItems(r).length" class="ag-more" @click.stop>
                    <button
                      type="button"
                      class="btn btn-xs btn-ghost icon-btn"
                      :title="t('common.more')"
                      :aria-label="t('common.more')"
                      :aria-expanded="menuFor === r.key"
                      @click="menuFor = menuFor === r.key ? null : r.key"
                    >
                      <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('more-vertical')"></svg>
                    </button>
                    <div v-if="menuFor === r.key" class="ag-menu" role="menu">
                      <button
                        v-for="m in menuItems(r)"
                        :key="m.id"
                        type="button"
                        role="menuitem"
                        class="dropdown-item"
                        :class="{ 'ag-danger': m.danger, disabled: m.disabled }"
                        :disabled="m.disabled"
                        :title="m.title"
                        @click="menuFor = null; m.run()"
                      >{{ m.label }}</button>
                    </div>
                  </span>
                </template>
                <template #meta>
                  <template v-if="r.kind === 'session'">
                    <!-- First, so it carries no separator and outlasts the details after it. -->
                    <span
                      v-if="rowLane(r.s) || mismatchOf(r.s)"
                      class="ag-lane-chip"
                      :class="['lane-' + rowLane(r.s), { warn: mismatchOf(r.s) }]"
                      :title="mismatchOf(r.s) ? t('agent.board.mismatch.' + mismatchOf(r.s)) : t('agent.board.laneHint.' + rowLane(r.s))"
                    ><template v-if="mismatchOf(r.s)">⚠ </template>{{ rowLane(r.s) ? t('agent.board.lane.' + rowLane(r.s)) : '' }}</span>
                    <span v-if="runnerName(r.s.runnerId)">{{ runnerName(r.s.runnerId) }}</span>
                    <span v-if="r.s.model">{{ r.s.model }}</span>
                    <span :title="ago(r.at)">{{ when(r.at) }}</span>
                    <span v-if="isPalette(r.s)" class="ag-code-palette" :title="t('agent.manage.paletteHint')">{{ t('agent.manage.paletteBadge') }}</span>
                    <span v-if="r.s.cwd" class="ag-folder" :title="folderPath(r.s.cwd)">{{ folderLabel(r.s.cwd) }}</span>
                    <span v-if="customPerm(r.s.permissionMode)" :title="t('agent.permission.label')">{{ t(`agent.permission.${r.s.permissionMode}`) }}</span>
                    <span v-if="!onThisServer(r.s.server)" class="ag-foreign" :title="r.s.server || t('agent.manage.serverUnknown')">{{ hostOf(r.s.server) }}</span>
                  </template>
                  <template v-else-if="r.kind === 'job'">
                    <span v-if="runnerName(r.j.runnerId)">{{ runnerName(r.j.runnerId) }}</span>
                    <span v-if="r.j.model">{{ r.j.model }}</span>
                    <span :title="ago(r.at)">{{ when(r.at) }}</span>
                    <span>{{ r.j.mode === 'design' ? t('agent.mode.design') : t('agent.mode.execute') }}</span>
                    <span v-if="!onThisServer(r.j.server)" class="ag-foreign" :title="r.j.server || t('agent.manage.serverUnknown')">{{ hostOf(r.j.server) }}</span>
                  </template>
                  <template v-else>
                    <span v-if="r.j.runnerId && runnerName(r.j.runnerId)">{{ runnerName(r.j.runnerId) }}</span>
                    <span v-if="r.j.model">{{ r.j.model }}</span>
                    <span :title="ago(r.at)">{{ when(r.at) }}</span>
                    <span>{{ t('agent.activity.triggerBadge') }}: {{ r.j.triggerName }}</span>
                    <span v-if="customPerm(r.j.permissionMode)" :title="t('agent.permission.label')">{{ t(`agent.permission.${r.j.permissionMode}`) }}</span>
                  </template>
                </template>
                <!-- §7's last sentence: after a share is withdrawn the user is owed the backup
                     window, not just a switch that flipped back. Kept on its row until the
                     conversation is shared again. -->
                <p v-if="r.kind === 'session' && withdrawnNote(r.s.id)" class="ag-help ag-share-note">{{ withdrawnNote(r.s.id) }}</p>
              </AgentRunRow>
            </ul>
            <!-- The record lives on the target computer and v1 has no command to drop it (design
                 §7). Said under the group whose rows would otherwise offer a delete. -->
            <p v-if="g.id === 'ended' && !canDelete && g.rows.some((r) => r.kind === 'session')" class="ag-help ag-group-note">{{ deleteNote }}</p>
          </template>
        </div>
      </section>
    </template>
  </section>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter, useRoute, RouterLink } from 'vue-router'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useRelayPairingStore } from '@/stores/relayPairingStore'
import { useOrgStore } from '@/stores/orgStore'
import { useRelayShareStore } from '@/stores/relayShareStore'
import { TRACKER_ROWS } from '@/agent/relay/transportShared'
import AgentTargetPicker from '@/components/AgentTargetPicker.vue'
import { navIcon, actionIcon } from '@/utils/uiIcons'
import { useAgentSessionStore, isResumable, type AgentSession } from '@/stores/agentSessionStore'
import { useAgentJobsStore } from '@/stores/agentJobsStore'
import { useAgentAskStore, PALETTE_SESSION_CODE } from '@/stores/agentAskStore'
import { isIssuelessWork, isPaletteSession } from '@/utils/agentSessionKind'
import { markSeen } from '@/utils/agentSeen'
import { openPalette } from '@/composables/useCommandPalette'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useDialogStore } from '@/stores/dialogStore'
import { useIssueOrgScope } from '@/composables/useIssueOrgScope'
import { onThisServer } from '@/utils/windowSession'
import { listRunners, listProjectMappings, type Runner } from '@/utils/localAgent'
import type { ProjectMapping, Job as AgentJob } from '@/agent/transport/AgentTransport'
import AgentRunRow from '@/components/AgentRunRow.vue'
import { runTone, type RunTone } from '@/utils/agentRunTone'
import { waitingTriggerJobs, watchedJobs, refreshTriggerJobs } from '@/composables/useTriggerJobWatch'
import { useTriggerJobStore, type TriggerJob } from '@/stores/triggerJobStore'
import ProgressChips from '@/components/ProgressChips.vue'
import { useAgentBoard } from '@/composables/useAgentBoard'
import { useIssueProgress } from '@/composables/useIssueProgress'
import { LANES, stageMismatch, type Lane } from '@/utils/agentBoard'
import { nextStepOf, inBulk, fillTemplate, readNextStepTemplates, type NextStep } from '@/utils/agentNextStep'
import { deployRuleFor } from '@/utils/deployRule'
import { getStatusCategory } from '@/utils/issue'
import { scanIssueGitStatus } from '@/utils/localAgent'

const { t } = useI18n()
const targetStore = useAgentTargetStore()
const relayStore = useRelayPairingStore()
const orgStore = useOrgStore()
const shareStore = useRelayShareStore()
// The page is about conversations, so this is the feature that decides whether it has anything to
// show — not which shell it is running in.
const canRun = computed(() => targetStore.supports('session') !== 'unsupported')
/**
 * Why there is nothing to show (RLY-5-51).
 *
 * Two different situations reached the same sentence. With a relay in reach the answer is not "use
 * the desktop app" — it is that *this* target does not run conversations, and the picker above is
 * how to change that. The old line is kept for the case it was written for: a browser on a
 * deployment with no relay at all, where the desktop app really is the only way in.
 */
const noSessionsNotice = computed(() =>
  targetStore.targets.length > 1
    ? t('agent.target.noSessionsHere')
    : t('agent.settings.browserHint'),
)
/** Dropping a conversation is its own capability — see `AgentFeature.sessionDelete`. */
const canDelete = computed(() => targetStore.supports('sessionDelete') === 'direct')
const deleteNote = computed(() =>
  targetStore.supports('sessionDelete') === 'native'
    ? t('agent.target.needsTargetComputer')
    : t('agent.target.unsupported'),
)
const router = useRouter()
const route = useRoute()
const sessionStore = useAgentSessionStore()
const jobsStore = useAgentJobsStore()
const askStore = useAgentAskStore()
const issueStore = useIssueStore()
const issueViewStore = useIssueViewStore()
const dialog = useDialogStore()
const { inActiveOrg, rowInActiveOrg } = useIssueOrgScope()

const runners = ref<Runner[]>([])
const now = ref(Date.now())
let tick: number | undefined


// The sidebar always shows the active org only; this screen can widen to every org, which
// is the one place agents started elsewhere are reachable.
const SCOPE_KEY = 'agent-manage-scope'
const scope = ref<'org' | 'all'>(localStorage.getItem(SCOPE_KEY) === 'all' ? 'all' : 'org')
function setScope(s: 'org' | 'all') {
  scope.value = s
  localStorage.setItem(SCOPE_KEY, s)
}

/** The parts of a session or job that decide which list it belongs in. */
type Scoped = { id?: string; issueCode: string; server?: string | null }

/**
 * The palette conversation, on either road (RLY-5-68).
 *
 * On the local road it carries the placeholder code `AGENT`; over the relay it carries no code and
 * is told by what it was started as (`quick`). Both are the same feature — 빠른 검색 — and the badge
 * and the name below follow from that. A conversation with no code that was not started as one is a
 * trigger's job with no issue (an operations check): work, not 빠른 검색 (`isIssuelessWork`).
 */
function isPalette(s: AgentSession): boolean {
  return isPaletteSession(s)
}

/** A row whose issue this window can actually fetch: same server, same org. */
function openable(row: Scoped): boolean {
  return onThisServer(row.server) && inActiveOrg(row.issueCode)
}

// Matches the sidebar list: everything is scoped to the server it was started against, because
// sessions live on the machine and every window sees all of them. Within that, a palette
// conversation belongs to whoever is signed in, and everything else to the org its issue is in.
function mine(row: Scoped): boolean {
  if (!onThisServer(row.server)) return false
  // Plugin build conversations go by the org they were started in (rowInActiveOrg).
  return row.issueCode === PALETTE_SESSION_CODE || rowInActiveOrg(row)
}

function inScope(row: Scoped): boolean {
  return scope.value === 'all' || mine(row)
}

/** Host of a row's server, for naming the ones this window does not own. */
function hostOf(server?: string | null): string {
  if (!server) return t('agent.manage.serverUnknown')
  try {
    return new URL(server).host
  } catch {
    return server
  }
}

// A session belongs to a working directory, not to an org — it stays resumable as long as
// that folder exists. Filtering by folder is how you find every agent run for one checkout,
// regardless of which org or issue started it.
const folderFilter = ref('')

/** Last path segment — enough to identify a checkout without eating the row. */
function baseName(path: string): string {
  const parts = path.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || path
}

// A relay session's `cwd` is the checkout's `wks_` id, never a path (design §5). The id is the
// right thing to filter on but tells a reader nothing, so it is shown as the folder when this
// browser is on that computer, and as the project prefix otherwise.
const workspaces = ref<Map<string, ProjectMapping>>(new Map())
async function loadWorkspaces() {
  try {
    const mappings = await listProjectMappings()
    workspaces.value = new Map(
      mappings.filter((m) => !!m.workspaceId).map((m) => [m.workspaceId!, m]),
    )
  } catch {
    // No labels, so the ids show as they are — the filter still works.
  }
}
function folderLabel(cwd: string): string {
  const m = workspaces.value.get(cwd)
  if (!m) return baseName(cwd)
  return m.sourcePath ? baseName(m.sourcePath) : m.prefix || cwd
}
function folderPath(cwd: string): string {
  const m = workspaces.value.get(cwd)
  return m?.sourcePath || folderLabel(cwd)
}

// `allList` is the only place work started against another server is reachable — the stores hand
// out `list`, which is this window's server alone. That is what 전체 widens to.
const scopedSessions = computed(() =>
  (scope.value === 'all' ? sessionStore.allList : sessionStore.list).filter((s) => inScope(s)),
)
/** Every folder a listed session ran in — the options of the folder filter. */
const folders = computed(() => {
  const set = new Set(scopedSessions.value.map((s) => s.cwd || '').filter(Boolean))
  if (folderFilter.value) set.add(folderFilter.value)
  return [...set].sort((x, y) => folderLabel(x).localeCompare(folderLabel(y)))
})
const sessions = computed(() =>
  scopedSessions.value.filter((s) => !folderFilter.value || s.cwd === folderFilter.value),
)
// Not started, so no working directory either — a folder filter cannot apply to them. The poll
// behind this is already scoped to the active org.
const waitingTriggers = computed(() => (folderFilter.value ? [] : waitingTriggerJobs.value))

/** The issue a waiting trigger job can be opened by, or '' — a release has no issue screen. */
function triggerIssueCode(j: TriggerJob): string {
  if (j.contextHidden || j.eventType.startsWith('release.')) return ''
  return j.subjectCode || ''
}

function triggerRowName(j: TriggerJob): string {
  return (!j.contextHidden && j.subjectTitle) || j.triggerName
}

function cancelTrigger(id: string) {
  void useTriggerJobStore().cancelJob(id).catch(() => {}).finally(refreshTriggerJobs)
}

// Jobs carry no working directory, so a folder filter cannot apply to them.
const jobs = computed(() =>
  folderFilter.value ? [] : (scope.value === 'all' ? jobsStore.allList : jobsStore.list).filter((j) => inScope(j)),
)

// ── Rows and groups (IST-100) ────────────────────────────────────────────────

/**
 * What the user has to do about a row, in the order they are shown. Another server's or org's
 * work goes last whatever its state: nothing on it can be acted on from this window.
 */
type GroupId = 'answer' | 'running' | 'waiting' | 'ended' | 'foreign'
const GROUP_ORDER: GroupId[] = ['answer', 'running', 'waiting', 'ended', 'foreign']

type Row =
  | { kind: 'session'; key: string; group: GroupId; at: number; s: AgentSession }
  | { kind: 'job'; key: string; group: GroupId; at: number; j: AgentJob }
  | { kind: 'trigger'; key: string; group: GroupId; at: number; j: TriggerJob }

function sessionGroup(s: AgentSession): GroupId {
  if (!mine(s)) return 'foreign'
  if (needsAnswer(s)) return 'answer'
  if (!isAlive(s)) return 'ended'
  return s.status === 'idle' ? 'waiting' : 'running'
}

function jobGroup(j: AgentJob): GroupId {
  if (!mine(j)) return 'foreign'
  if (j.status === 'running') return 'running'
  return j.status === 'queued' ? 'waiting' : 'ended'
}

// Jobs and waiting trigger jobs have no session, so no lane: a lane filter leaves them out.
const rows = computed<Row[]>(() => laneFilter.value ? sessionRows(laneSessions.value) : [
  ...sessionRows(sessions.value),
  ...jobs.value.map((j): Row => ({ kind: 'job', key: 'j:' + j.id, group: jobGroup(j), at: j.createdAt, j })),
  ...waitingTriggers.value.map((j): Row => ({
    kind: 'trigger', key: 't:' + j.id, group: 'waiting', at: Date.parse(j.createdAt), j,
  })),
])
function sessionRows(list: AgentSession[]): Row[] {
  return list.map((s): Row => ({
    kind: 'session', key: 's:' + s.id, group: sessionGroup(s), at: s.lastActivityAt || s.createdAt, s,
  }))
}

/** Empty groups are left out; inside one, the most recent activity first. */
const groups = computed(() =>
  GROUP_ORDER.map((id) => ({
    id,
    rows: rows.value.filter((r) => r.group === id).sort((x, y) => y.at - x.at),
  })).filter((g) => g.rows.length),
)

// Finished work is history: there when wanted, folded away by default.
const collapsed = reactive<Record<GroupId, boolean>>({
  answer: false, running: false, waiting: false, ended: true, foreign: false,
})

function stateText(r: Row): string {
  if (r.kind === 'trigger') return t('agent.activity.triggerQueued', { trigger: r.j.triggerName })
  if (r.kind === 'job') return t(`agent.status.${r.j.status}`)
  return needsAnswer(r.s) ? t('agent.manage.needsAnswer') : t(`agent.live.status.${r.s.status}`)
}

/** The state chip's colour, from the same table every agent run list uses. */
function rowTone(r: Row): RunTone {
  if (r.kind === 'session' && needsAnswer(r.s)) return 'answer'
  return runTone(r.kind === 'session' ? r.s.status : r.j.status)
}

/** Sessions a trigger job started (or continued), by the ids the relay reported for it. */
const triggerSessionIds = computed(() => {
  const ids = new Set<string>()
  for (const j of watchedJobs.value) {
    if (j.conversationId) ids.add(j.conversationId)
    if (j.sessionId) ids.add(j.sessionId)
  }
  return ids
})

/** Kind is told by an icon, not by a section of its own: a trigger's work, or an agent session. */
function kindIcon(r: Row): string {
  if (r.kind === 'trigger') return 'zap'
  if (r.kind === 'job') return 'activity'
  if (isPalette(r.s)) return 'search'
  // A conversation with no issue that is not the palette's was started by a trigger.
  return triggerSessionIds.value.has(r.s.id) || isIssuelessWork(r.s) ? 'zap' : 'sparkles'
}

/** The issue code shown before the title, or '' — a palette chat or a release has none. */
function rowCode(r: Row): string {
  if (r.kind === 'trigger') return triggerIssueCode(r.j)
  if (r.kind === 'job') return r.j.issueCode
  return isPalette(r.s) ? '' : r.s.issueCode
}

function rowCodeOpenable(r: Row): boolean {
  // A waiting trigger job comes from this org's poll, so its issue is always reachable.
  return r.kind === 'trigger' || openable(r.kind === 'job' ? r.j : r.s)
}

/** Short words for the chip; the longer sentence stays in its tooltip. */
function chipText(r: Row): string {
  if (r.kind === 'trigger') return t('agent.status.queued')
  return stateText(r)
}

function rowTitle(r: Row): string {
  if (r.kind === 'trigger') return triggerRowName(r.j)
  if (r.kind === 'job') return issueTitle(r.j.issueCode)
  return rowName(r.s)
}

/** The row itself opens; a button is only shown for what a click on the row does not do. */
function primaryAction(r: Row): 'answer' | 'resume' | '' {
  if (r.kind !== 'session') return ''
  if (needsAnswer(r.s)) return 'answer'
  // The palette resumes its own conversation on the next question; resuming it from here would
  // reattach the process without the surface that owns it.
  // Nor a trigger's job with no issue: its row opens the run, and a follow-up is typed there.
  if (r.group === 'ended' && isResumable(r.s) && !isPalette(r.s) && !isIssuelessWork(r.s)) return 'resume'
  return ''
}

function openRow(r: Row) {
  menuFor.value = null
  if (r.kind === 'session') openSession(r.s)
  else if (r.kind === 'job') jobsStore.openChat(r.j.id)
  else if (triggerIssueCode(r.j)) void openIssue(triggerIssueCode(r.j))
}

type MenuItem = { id: string; label: string; run: () => void; danger?: boolean; disabled?: boolean; title?: string }

function menuItems(r: Row): MenuItem[] {
  const items: MenuItem[] = []
  if (r.kind === 'trigger') {
    if (r.j.status === 'queued') items.push({ id: 'cancel', label: t('agent.activity.cancel'), run: () => cancelTrigger(r.j.id) })
    return items
  }
  if (r.kind === 'job') {
    const j = r.j
    if (j.status === 'queued' || j.status === 'running') {
      items.push({ id: 'cancel', label: t('agent.activity.cancel'), run: () => void jobsStore.cancel(j.id) })
    }
    items.push({ id: 'delete', label: t('agent.manage.delete'), danger: true, run: () => void removeJob(j.id) })
    return items
  }
  const s = r.s
  if (isAlive(s)) items.push({ id: 'stop', label: t('agent.live.stop'), run: () => void sessionStore.stop(s.id) })
  // 원격 공유 (RLY-4-5, design §7). Only where there is a relay app to send the command to, and
  // only for a conversation this server owns — sharing another server's is not this one's (D8).
  if (canShare(s)) {
    items.push({
      id: 'share',
      label: shareLabel(s.id),
      disabled: shareStore.busy(s.id),
      title: shareTitle(s.id),
      run: () => void toggleShare(s),
    })
  }
  if (s.cwd && folderFilter.value !== s.cwd) {
    const cwd = s.cwd
    items.push({ id: 'folder', label: t('agent.manage.onlyThisFolder'), title: folderPath(cwd), run: () => (folderFilter.value = cwd) })
  }
  if (canDelete.value) {
    items.push({ id: 'delete', label: t('agent.manage.delete'), danger: true, run: () => void removeSession(s.id) })
  }
  return items
}

// One row's menu at a time; a click anywhere else closes it.
const menuFor = ref<string | null>(null)
function closeMenu() {
  menuFor.value = null
}

// Bulk delete, scoped to the 종료됨 group as shown — the folder filter and the org/all toggle both
// narrow it, so what the button clears is what the user is looking at.
const clearableEnded = computed(() =>
  (groups.value.find((g) => g.id === 'ended')?.rows ?? []).filter((r) => r.kind === 'job' || canDelete.value),
)
const bulkBusy = ref(false)

async function clearEnded() {
  const targets = [...clearableEnded.value]
  if (!targets.length) return
  // Names the count, because it is the part worth checking before a bulk delete.
  const ok = await dialog.confirm({
    message: t('agent.manage.clearGroupConfirm', { n: targets.length }),
    danger: true,
  })
  if (!ok) return
  bulkBusy.value = true
  try {
    // Sequential on purpose: each one is an IPC round trip that removes a directory, and a
    // failure part-way should leave the rest of the list intact rather than half-applied.
    for (const r of targets) {
      try {
        if (r.kind === 'session') await sessionStore.remove(r.s.id)
        else if (r.kind === 'job') await jobsStore.dismiss(r.j.id)
      } catch (e) {
        console.warn('[agents] failed to delete', r.key, e)
      }
    }
  } finally {
    bulkBusy.value = false
  }
}

// ── Lanes (IST-115-1) ────────────────────────────────────────────────────────

const { hasIssue, laneFor } = useAgentBoard()
const progress = useIssueProgress()

/** The lane a tile narrowed the list to, or '' for everything. Not kept across visits. */
const laneFilter = ref<Lane | ''>('')
function toggleLane(lane: Lane) {
  laneFilter.value = laneFilter.value === lane ? '' : lane
  // A lane can hold finished sessions (확인 필요, 배포됨), and 종료됨 starts folded — unfold
  // every group so the filtered rows are not hidden behind a heading.
  if (laneFilter.value) for (const g of GROUP_ORDER) collapsed[g] = false
}

const laneCounts = computed(() => {
  const out = Object.fromEntries(LANES.map((l) => [l, 0])) as Record<Lane, number>
  for (const s of sessions.value) out[laneFor(s)]++
  return out
})

const laneSessions = computed(() => sessions.value.filter((s) => laneFor(s) === laneFilter.value))

/**
 * The lane a row names in its details — only the ones its state chip does not already say:
 * 응답 필요 and 진행 중 are the state, and 대기 is the absence of anything to say.
 */
function rowLane(s: AgentSession): Lane | '' {
  const lane = laneFor(s)
  return lane === 'check' || lane === 'undeployed' || lane === 'deployed' ? lane : ''
}

function mismatchOf(s: AgentSession): string {
  // Judged by status, the lane *is* the status — there is nothing for git to disagree with.
  if (!hasIssue(s.issueCode) || deployRuleFor(s.issueCode).by === 'status') return ''
  return stageMismatch(
    progress.stageOf(s.issueCode) as '' | 'none' | 'working' | 'releaseReady' | 'released',
    getStatusCategory(progress.statusOf(s.issueCode)),
  )
}

// ── Next steps (IST-115-2) ───────────────────────────────────────────────────

/**
 * The instruction a row can be sent, or ''. Only to a session this window owns and that is not in
 * the middle of a turn — the lanes that have a step come after 진행 중, so a running session never
 * gets here — and, if it has ended, one that can be resumed to take it.
 */
function nextOf(s: AgentSession): NextStep | '' {
  if (!openable(s) || isPalette(s)) return ''
  if (!isAlive(s) && !isResumable(s)) return ''
  return nextStepOf(laneFor(s), hasIssue(s.issueCode))
}

/** The text a step sends for one issue: the edited template, or the built-in one. */
function nextText(step: NextStep, code: string): string {
  // `{code}` is passed back as itself so the built-in text keeps the placeholder fillTemplate fills.
  const tpl = readNextStepTemplates()[step] || t('agent.next.template.' + step, { code: '{code}' })
  return fillTemplate(tpl, code)
}

const nextBusy = reactive(new Set<string>())

/** Resumes an ended session first — the instruction needs a live process to land in. */
async function deliver(s: AgentSession, text: string) {
  nextBusy.add(s.id)
  try {
    if (!isAlive(s)) await sessionStore.resume(s.id)
    await sessionStore.send(s.id, text)
  } finally {
    nextBusy.delete(s.id)
  }
}

async function runNext(s: AgentSession) {
  const step = nextOf(s)
  if (!step) return
  const text = nextText(step, s.issueCode)
  if (step === 'release') {
    const ok = await dialog.confirm({
      title: t('agent.next.releaseTitle', { code: s.issueCode }),
      message: t('agent.next.releaseConfirm', { text }),
      confirmLabel: t('agent.next.step.release'),
      danger: true,
    })
    if (!ok) return
  }
  try {
    await deliver(s, text)
  } catch (e) {
    await dialog.alert({ message: t('agent.next.sendFailed', { list: `${s.issueCode}: ${String(e)}` }) })
  }
}

/** The step the chosen lane sends in bulk, or '' when there is no lane or it is release. */
const bulkStep = computed<NextStep | ''>(() => {
  const step = laneFilter.value ? nextStepOf(laneFilter.value, true) : ''
  return step && inBulk(step) ? step : ''
})
const bulkTargets = computed(() => (bulkStep.value ? sessions.value.filter((s) => nextOf(s) === bulkStep.value) : []))
const bulkSending = ref(false)

async function runBulk() {
  const step = bulkStep.value
  const targets = [...bulkTargets.value]
  if (!step || !targets.length) return
  const ok = await dialog.confirm({
    title: t('agent.next.bulkTitle', { n: targets.length, step: t('agent.next.step.' + step) }),
    message: t('agent.next.bulkConfirm', {
      codes: targets.map((s) => s.issueCode).join(', '),
      text: readNextStepTemplates()[step] || t('agent.next.template.' + step, { code: '{code}' }),
    }),
    confirmLabel: t('agent.next.step.' + step),
  })
  if (!ok) return
  bulkSending.value = true
  const failed: string[] = []
  try {
    // One at a time: each is a resume and a prompt to the same app, and a failure should name the
    // session it belongs to rather than abandon the rest.
    for (const s of targets) {
      try {
        await deliver(s, nextText(step, s.issueCode))
      } catch (e) {
        failed.push(`${s.issueCode}: ${String(e)}`)
      }
    }
  } finally {
    bulkSending.value = false
  }
  if (failed.length) await dialog.alert({ message: t('agent.next.sendFailed', { list: failed.join('\n') }) })
}

/** Codes whose branch stage the lanes can ask about: an issue of this server and org. */
const stageCodes = computed(() => [
  ...new Set(sessions.value.filter((s) => hasIssue(s.issueCode) && openable(s)).map((s) => s.issueCode)),
])

const stagesFetching = ref(false)
/**
 * Re-reads the git stage of every session. `fetch` only from the refresh button (design §화면): a
 * `git fetch` per workspace on a 30-second timer would be network traffic nobody asked for. One
 * code per project prefix is enough to fetch, since the fetch is per checkout, not per issue.
 */
async function refreshStages(fetch: boolean) {
  const codes = stageCodes.value
  if (!codes.length) return
  if (fetch) {
    stagesFetching.value = true
    const onePerPrefix = new Map(codes.map((c) => [c.split('-')[0], c]))
    await Promise.all([...onePerPrefix.values()].map((c) => scanIssueGitStatus(c, true).catch(() => {})))
  }
  try {
    await Promise.all([
      progress.rescan(codes),
      progress.refreshStatuses(codes.filter((c) => deployRuleFor(c).by === 'status')),
    ])
  } finally {
    stagesFetching.value = false
  }
}

// Every counted session needs its issue status and stage, not only the rows on screen — a lane
// filter hides rows, and a row that never mounts never asks.
watch(stageCodes, (codes) => codes.forEach((c) => progress.request(c)), { immediate: true })

/** Every 30 seconds while the page is on screen; a hidden tab costs nothing. */
const STAGE_SCAN_MS = 30_000
let stageTimer: number | undefined
function onStageTick() {
  if (document.visibilityState === 'visible') void refreshStages(false)
}

function isAlive(s: AgentSession): boolean {
  return s.status !== 'exited' && s.status !== 'failed'
}

function needsAnswer(s: AgentSession): boolean {
  return isAlive(s) && sessionStore.permissionsOf(s.id).length > 0
}

// Live requests arrive as events, but the ones raised before this page loaded do not replay —
// the dialog re-reads them when it opens, and the list has to do the same to show them at all.
async function loadPendingPermissions() {
  await Promise.all(sessionStore.list.filter(isAlive).map((s) => sessionStore.refreshPermissions(s.id)))
}

// ── 원격 공유 (RLY-4-5) ──────────────────────────────────────────────────────

/**
 * Sharing is a command to the relay app, so it needs one selected. The desktop shell has no relay
 * to talk to and the server model has no machine at all.
 */
const canShareAny = computed(() => {
  const kind = targetStore.selected?.kind
  if (kind !== 'relay-local' && kind !== 'relay-remote' && kind !== 'relay-via-server') return false
  // IST-122 W1: only an app whose table has the `tracker.share` row. Read off the capabilities so this
  // is worked out again whenever the table is.
  void targetStore.capabilities
  const transport = targetStore.transport() as { hasRow?: (row: string) => boolean } | null
  return transport?.hasRow?.(TRACKER_ROWS.share) === true
})

/** Plus D8: a conversation belonging to another deployment is not this one's to share. */
function canShare(s: AgentSession): boolean {
  return canShareAny.value && onThisServer(s.server) && !isPalette(s) && !isIssuelessWork(s)
}

/** Named by what choosing it does, since it is a menu item now rather than a switch. */
function shareLabel(id: string): string {
  const state = shareStore.record(id).state
  if (state === 'turningOn') return t('agent.share.turningOn')
  if (state === 'turningOff') return t('agent.share.turningOff')
  return state === 'on' ? t('agent.manage.shareStop') : t('agent.manage.shareStart')
}

function shareTitle(id: string): string {
  return shareStore.record(id).error || t('agent.share.hint')
}

/**
 * The notice owed to a conversation whose server copy was just deleted, or ''.
 *
 * `backupRetentionDays` comes from the app's own answer to the disable command, so the sentence
 * names a real window rather than a guess; when the app did not report one the shorter sentence is
 * used instead of inventing a number.
 */
function withdrawnNote(id: string): string {
  const record = shareStore.record(id)
  if (record.state !== 'withdrawn') return ''
  // Three different sentences for three different facts. The app can always stop sharing
  // locally, but deleting the server copy needs a login token it may not have — and when it did
  // not delete, saying `삭제 요청됨` would be telling the user something that did not happen.
  if (!record.serverDeleteRequested) return t('agent.share.withdrawnLocalOnly')
  return record.backupRetentionDays === null
    ? t('agent.share.withdrawn')
    : t('agent.share.withdrawnRetention', { days: record.backupRetentionDays })
}

async function toggleShare(s: AgentSession) {
  const enabled = !shareStore.isShared(s.id)
  try {
    await shareStore.toggle(s.id, enabled)
  } catch (e) {
    // The store has already rolled the switch back; this is the part the user reads.
    console.warn('[agents] 공유 설정 변경 실패', s.id, e)
  }
}

/** The runner's name, or '' — an id fragment tells a reader nothing. */
function runnerName(runnerId: string): string {
  return runners.value.find((r) => r.id === runnerId)?.name || ''
}

/** Full date and time, as the 빠른 대화 history shows it; the relative age is the tooltip. */
function when(ms: number): string {
  return ms ? new Date(ms).toLocaleString() : ''
}

/** A permission mode is only worth a word on the row when it is not the default. */
function customPerm(mode?: string | null): boolean {
  return !!mode && mode !== 'default'
}

/** The standing help, said once in the title's tooltip instead of under every list. */
const helpText = computed(() =>
  [
    t('agent.manage.sessionsHelp'),
    t('agent.board.help'),
    canShareAny.value ? t('agent.share.hint') : '',
    t('agent.manage.settingsHint'),
  ].filter(Boolean).join('\n\n'),
)

/**
 * Label for a row. The issue title is what distinguishes one agent run from another —
 * a session's own `title` is the first line of the rendered template and is identical
 * across every session. Falls back to the issue cache for sessions started before the
 * title was recorded.
 */
function issueTitle(code: string, stored?: string): string {
  if (stored) return stored
  const cached = issueStore.issues.find((i: { code?: string; title?: string }) => i.code === code)
  return cached?.title || ''
}

/**
 * A palette conversation has no issue to name it, so its own title — the first question
 * asked — is what tells one apart from another.
 */
function rowName(s: AgentSession): string {
  if (isPalette(s)) return s.title || ''
  return issueTitle(s.issueCode, s.issueTitle) || s.title || ''
}

/**
 * The palette owns its conversation; the work dialog would show the same process under a
 * surface offering actions the session was never started for.
 */
function openSession(s: AgentSession) {
  // Both roads open the palette's conversation the way the sidebar does (`openWorkSession`): the
  // palette draws every conversation in the work dialog now, and the older calls this used
  // (`openLocalSession`, `openRelayConversation`) left that dialog on an empty new conversation.
  if (isPalette(s)) {
    askStore.openWorkSession(s.id)
    // Opening it is reading it: the palette is not one of the store's windows, so nothing else
    // would take the row out of 확인 필요.
    markSeen(s.id)
    openPalette()
    return
  }
  // Everything else is work, with or without an issue. A trigger's job with no issue (an operations
  // check) lands here: it is not the palette's, and the palette had nothing to show for it.
  sessionStore.open(s.id)
}

function ago(ms: number): string {
  if (!ms) return ''
  const sec = Math.max(0, Math.round((now.value - ms) / 1000))
  if (sec < 60) return t('agent.manage.agoSec', { n: sec })
  const m = Math.floor(sec / 60)
  if (m < 60) return t('agent.manage.agoMin', { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('agent.manage.agoHour', { n: h })
  return t('agent.manage.agoDay', { n: Math.floor(h / 24) })
}

async function refresh() {
  try {
    runners.value = await listRunners()
  } catch (_) { /* ignore */ }
}

async function resume(id: string) {
  try {
    await sessionStore.resume(id)
    sessionStore.open(id)
  } catch (e) {
    console.warn('세션 재개 실패', e)
  }
}

/** The transcript goes with it, so this asks first. */
async function removeSession(id: string) {
  if (!(await dialog.confirm({ message: t('agent.manage.deleteConfirm'), danger: true }))) return
  try {
    await sessionStore.remove(id)
  } catch (e) {
    console.warn('세션 삭제 실패', e)
  }
}

async function removeJob(id: string) {
  if (!(await dialog.confirm({ message: t('agent.manage.deleteJobConfirm'), danger: true }))) return
  await jobsStore.dismiss(id)
}

async function openIssue(code: string) {
  if (!code) return
  if (issueViewStore.mode === 'page') {
    router.push({ name: 'issue-detail', params: { orgSlug: route.params.orgSlug, code } })
    return
  }
  const cached = issueStore.issues.find((i: { code?: string }) => i.code === code)
  await issueViewStore.openIssueByCode(code, cached).catch(() => {})
}

function goSettings() {
  router.push({ name: 'settings-local-agent' })
}

// ── The relay app is not running ────────────────────────────────────────────
// Only when this deployment offers a relay at all. Where there is none, an app to start is not
// the answer to an empty page.
const appStopped = computed(() => relayStore.available && relayStore.appState === 'stopped')
const downloadsLink = computed(() =>
  orgStore.activeSlug ? `/${orgStore.activeSlug}/downloads` : '/downloads',
)
const launching = ref(false)

/**
 * Opens the app through its own URL scheme, then waits for it to answer.
 *
 * The browser cannot start a program; the scheme is the one handle it has, and an app that is not
 * installed is exactly the case the 설치하기 button beside this is for. The polling is what turns
 * the click into an answer — the app takes a moment to bind its loopback port, and without it the
 * page would keep saying 실행 안 됨 next to an app that had just started.
 */
async function launchApp() {
  if (launching.value) return
  launching.value = true
  window.location.href = 'sitk://open'
  try {
    for (let tries = 0; tries < 10; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      if ((await relayStore.checkApp()) !== 'stopped') break
    }
  } finally {
    launching.value = false
  }
  // The target's capabilities were read while the app was down, so they say it runs nothing.
  if (!appStopped.value) await targetStore.refresh()
  if (canRun.value) refresh()
}

async function recheckApp() {
  await relayStore.checkApp()
  if (!appStopped.value) await targetStore.refresh()
  if (canRun.value) refresh()
}

onMounted(async () => {
  // The target's capabilities decide whether there is anything to load, and they are read from
  // the target itself for a relay connection — so they are awaited before the gate, not after.
  await targetStore.refresh()
  // Asked whenever this deployment has a relay, because "no sessions" and "no app running" look
  // the same on screen and only one of them has a button.
  if (relayStore.available) void relayStore.checkApp()
  if (!canRun.value) return
  void sessionStore.init().then(() => {
    void loadPendingPermissions()
    void refreshStages(false)
  })
  jobsStore.init()
  refresh()
  void loadWorkspaces()
  tick = window.setInterval(() => (now.value = Date.now()), 1000)
  stageTimer = window.setInterval(onStageTick, STAGE_SCAN_MS)
  document.addEventListener('visibilitychange', onStageTick)
})
onMounted(() => document.addEventListener('click', closeMenu))
onBeforeUnmount(() => {
  if (tick) window.clearInterval(tick)
  if (stageTimer) window.clearInterval(stageTimer)
  document.removeEventListener('visibilitychange', onStageTick)
  document.removeEventListener('click', closeMenu)
})
</script>

<style lang="scss" scoped>
.ag-app-notice {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--warning-light);
}
.ag-app-notice-text { margin: 0; color: var(--warning-dark); font-size: var(--text-sm); line-height: 1.6; }
.ag-app-actions { display: flex; align-items: center; gap: var(--space-2); }

/* `.content` clips, so each view owns its own scrolling — without this the list simply ran off
   the bottom of the page with no way to reach it. */
.ag {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
}
.ag-section { display: flex; flex-direction: column; gap: var(--space-3); }
/* The title pushes; the actions stay together on the right. space-between would have spread
   them once there was more than one button, floating refresh into the middle. */
.ag-head { display: flex; align-items: center; gap: var(--space-2); }
.ag-title { display: inline-flex; align-items: center; gap: var(--space-2); margin-right: auto; }
.ag-count {
  font-size: var(--text-xs);
  font-weight: 600;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-600);
}
.ag-toolbar-bare { margin-bottom: var(--space-3); }
.ag-notice, .ag-empty, .ag-help {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--neutral-500);
}
.ag-help { font-size: var(--text-xs); }
.ag-info {
  display: inline-flex;
  color: var(--neutral-400);
  cursor: help;
  &:hover, &:focus-visible { color: var(--neutral-700); }
}

.ag-toolbar { display: flex; align-items: center; gap: var(--space-3); }
/* Pushed to the far end: it leaves the page, unlike everything else in this row. */
.ag-settings-btn { margin-left: auto; gap: var(--space-1); }
.ag-scope {
  display: inline-flex;
  padding: 2px;
  border-radius: var(--radius-md);
  background: var(--neutral-100);
}
.ag-scope-btn {
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 4px 12px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--neutral-600);
  cursor: pointer;
  &:hover { color: var(--neutral-900); }
  &.active {
    background: var(--neutral-0);
    color: var(--neutral-900);
    font-weight: 600;
    box-shadow: var(--shadow-sm);
  }
}
.ag-folder-select {
  width: auto;
  max-width: 220px;
  font-size: var(--text-xs);
  /* A set filter hides rows, so it should not look like the resting state. */
  &.is-set { border-color: var(--primary-300); color: var(--primary-700); }
}

/* ── Groups ── */
.ag-group { display: flex; flex-direction: column; }
.ag-group-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  border-bottom: 1px solid var(--neutral-200);
}
.ag-group-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  margin-right: auto;
  padding: 2px 0;
  border: none;
  background: transparent;
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  cursor: pointer;
  &:hover { color: var(--neutral-900); }
}
/* The one group that is waiting on the user reads as such before it is read. */
.g-answer .ag-group-toggle { color: var(--warning-dark); }
.g-answer .ag-group-head { border-bottom-color: var(--warning-base); }
.ag-group-note { padding: var(--space-2) 0; }

/* ── Rows: always two lines, whatever the width ── */
.ag-list { list-style: none; margin: 0; padding: 0; }
/* The row itself is AgentRunRow; this is only what this list adds to it. */
.ag-row.menu-open { background: var(--neutral-50); }
.ag-shared { display: inline-flex; flex-shrink: 0; color: var(--info-dark); }
.ag-row .btn { height: 22px; padding: 0 8px; font-size: var(--text-xs); flex-shrink: 0; }
.ag-btn-answer {
  background: var(--warning-light);
  color: var(--warning-dark);
  font-weight: 600;
  &:hover { background: var(--warning-base); color: var(--neutral-0); }
}
.ag-more { position: relative; display: inline-flex; }
.ag-row .ag-more .icon-btn { padding: 0 4px; }
.ag-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 30;
  min-width: 160px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  cursor: default;
}
.ag-code-palette { flex-shrink: 0; }
.ag-folder { font-family: 'JetBrains Mono', ui-monospace, monospace; max-width: 180px; }
/* Without it a row from another server reads as this server's, so it never gives way. */
.ag-foreign { flex-shrink: 0 !important; color: var(--warning-base); }
.ag-row .ag-share-note { color: var(--neutral-600); }
.ag-danger { color: var(--danger-dark); }
/* ── Lane tiles (IST-115-1) ── One short row of counts in place of a board; a tile filters the
   list. Same look as the dashboard's stat tiles. */
.ag-lanes {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: var(--space-2);
  flex-shrink: 0;
  @media (max-width: 800px) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
.ag-lane-tile {
  font: inherit;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-3);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  background: var(--neutral-0);
  box-shadow: var(--shadow-xs);
  cursor: pointer;
  transition: border-color .15s;
  &:hover { border-color: var(--primary-400); }
  &.empty .ag-lane-n { color: var(--neutral-400); }
  /* The two lanes waiting on the user stand out only when there is something in them. */
  &.lane-answer:not(.empty) { border-color: var(--danger-base); background: var(--danger-light); .ag-lane-n { color: var(--danger-dark); } }
  &.lane-check:not(.empty) { border-color: var(--warning-base); background: var(--warning-light); .ag-lane-n { color: var(--warning-dark); } }
  &.active { border-color: var(--primary-500); box-shadow: 0 0 0 1px var(--primary-500); }
}
.ag-lane-n { font-family: var(--font-mono); font-size: var(--text-xl); font-weight: 700; line-height: 1; color: var(--neutral-950); }
.ag-lane-label { font-size: var(--text-xs); color: var(--neutral-500); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
/* Bulk instruction for the chosen lane (IST-115-2). */
.ag-bulk-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  flex-shrink: 0;
}
.ag-bulk-hint { font-size: var(--text-xs); color: var(--neutral-500); }
.ag-next { white-space: nowrap; }
/* Release leaves for production, so it does not look like the harmless ones beside it. */
.ag-next-release { background: var(--warning-light); color: var(--warning-dark); border: 1px solid var(--warning-base); }
.ag-lane-chip {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-600);
  font-size: var(--text-xxs);
  font-weight: 600;
  &.lane-check { background: var(--warning-light); color: var(--warning-dark); }
  &.lane-undeployed { background: var(--primary-50); color: var(--primary-700); }
  &.lane-deployed { background: var(--success-light); color: var(--success-dark); }
  &.warn { color: var(--warning-dark); }
}
</style>
