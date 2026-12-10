<template>
  <div v-if="canRun" class="inline-flex items-center gap-2">
    <!-- `headless` (IST-115-4): only the work window, opened through `open()` by a caller that
         has its own trigger — the 작업상황 chip in 이슈관리. -->
    <template v-if="!headless">
    <!-- One entry point. Splitting it into design and execute only ever changed the opening
         brief, and both ran the same conversation afterwards — asking the agent to break the work
         down is something to say in that conversation, not a second button. -->
    <button class="btn aa-btn btn-primary" :class="{ 'aa-icon-only': iconOnly }" :disabled="busy" @click="open()" :title="t('agent.actions.runBtn')" :aria-label="t('agent.actions.runBtn')">
      <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('sparkles')"></svg>
      <template v-if="!iconOnly">{{ t('agent.actions.runBtn') }}</template>
    </button>
    <button
      v-if="lastSession"
      class="btn aa-btn btn-ghost gap-1"
      :class="{ 'aa-icon-only': iconOnly }"
      :title="lastSession.issueTitle || t('agent.actions.liveOpenTitle')"
      :aria-label="t('agent.actions.recentOpen')"
      @click="sessionStore.open(lastSession.id)"
    >
      <svg v-if="lastSession.status === 'running'" class="aa-bubble aa-icon-spin st-running" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14">
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
      </svg>
      <svg v-else class="aa-bubble" :class="sessionIconClass" :fill="sessionIconFill" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('message')"></svg>
      <template v-if="!iconOnly">{{ t('agent.actions.recentOpen') }}</template>
    </button>
    <!-- A sub-issue is often worked inside its parent's session; surface that chat when the
         sub-issue has none of its own (IST-44). Running still starts a new session for this issue. -->
    <button
      v-if="!lastSession && parentSession"
      class="btn aa-btn btn-ghost gap-1"
      :class="{ 'aa-icon-only': iconOnly }"
      :title="t('agent.actions.parentOpenTitle', { code: parentCode })"
      :aria-label="t('agent.actions.parentOpen', { code: parentCode })"
      @click="sessionStore.open(parentSession.id)"
    >
      <svg class="aa-bubble" :class="`st-${parentSession.status}`" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('message')"></svg>
      <template v-if="!iconOnly">{{ t('agent.actions.parentOpen', { code: parentCode }) }}</template>
    </button>
    <button
      v-if="!lastSession && latestJob"
      class="btn aa-btn btn-ghost gap-1"
      :class="{ 'aa-icon-only': iconOnly }"
      :aria-label="t('agent.actions.recentOpen')"
      :title="t('agent.actions.recentTitle', { mode: latestJob.mode === 'design' ? t('agent.mode.designShort') : t('agent.mode.executeShort'), status: latestJobStatusLabel })"
      @click="openRecentChat"
    >
      <svg v-if="latestJob.status === 'running'" class="aa-bubble aa-icon-spin st-running" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14">
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
      </svg>
      <svg v-else class="aa-bubble" :class="jobIconClass" :fill="jobIconFill" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('message')"></svg>
      <template v-if="!iconOnly">{{ t('agent.actions.recentOpen') }}</template>
    </button>

    </template>
    <BaseModal
      v-if="popoverOpen"
      width="960px"
      teleport
      card-class="it-shell !rounded-xl"
      header-class="dp-header"
      body-class="grid grid-cols-1 md:grid-cols-[300px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] overflow-y-auto md:overflow-hidden md:h-[min(68vh,620px)]"
      @close="popoverOpen = false"
    >
      <template #header>
        <h3 class="dp-title inline-flex items-baseline gap-2 !mb-0">
          {{ t('agent.mode.execute') }}
          <span class="font-mono text-xs font-semibold text-primary-700 bg-primary-50 px-2 py-0.5 rounded-full">{{ props.issue.code }}</span>
        </h3>
      </template>
      <template #default>
        <!-- Left: how and where it runs. Right: what the agent is told (IST-24). Folds to one
             column on a narrow screen. -->
        <div class="aa-side flex flex-col gap-3 p-4 min-w-0">
          <!-- A disabled 실행 with nothing beside it is what sent this back as a bug report: the
               reason has to be on screen, not in the reader's head (RLY-5-57). -->
          <div v-if="targetStore.offline" class="aa-warn" data-test="agent-offline">
            {{ t('agent.actions.targetOffline') }}
          </div>
          <div v-else-if="needsMapping && !mapping" class="aa-warn">
            {{ t('agent.actions.noMapping', { prefix: projectPrefix }) }}
            <a href="#" @click.prevent="goSettings">{{ t('agent.actions.goSettings') }}</a>
          </div>
          <!-- The relay app addresses a workspace it holds itself, so there is no folder to map
               here — but there is also no silence: the form says which computer will run it. -->
          <div v-else-if="!needsMapping" class="aa-continue-note">
            {{ t('agent.target.runsOn', { target: t(targetStore.selected?.labelKey ?? 'agent.target.server') }) }}
          </div>

          <!-- Continuing: runner, model, permission and resume all belong to the session that is
               already running, so the only thing left to decide is what to say to it. -->
          <p v-if="continuing" class="aa-continue-note">
            {{ t('agent.actions.continueNote') }}
          </p>

          <label v-if="!continuing" class="flex flex-col gap-1">
            <span class="text-xs font-semibold text-neutral-500 uppercase tracking-[0.04em]">
              {{ t('agent.actions.runner') }}
              <span v-if="autoSelectedRunner" class="aa-auto-chip" :title="t('agent.actions.defaultChip')">{{ t('agent.actions.defaultChip') }}</span>
            </span>
            <select class="aa-input" v-model="runnerId" @change="onRunnerChange">
              <option v-if="!runners.length" value="">{{ t('agent.actions.runnerNoOption') }}</option>
              <option v-for="r in runners" :key="r.id" :value="r.id">
                {{ r.name }} · {{ r.type }}
              </option>
            </select>
            <span v-if="willRunLive" class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">
              {{ t('agent.actions.liveRunnerHint') }}
            </span>
          </label>

          <label v-if="!continuing" class="flex flex-col gap-1">
            <span class="text-xs font-semibold text-neutral-500 uppercase tracking-[0.04em]">
              {{ t('agent.actions.modelLabel') }} <span class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">{{ t('agent.actions.modelHint') }}</span>
            </span>
            <select v-if="modelOptions.length" class="aa-input" v-model="model">
              <option value="">{{ t('agent.actions.modelDefault') }}</option>
              <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
            </select>
            <input v-else class="aa-input" v-model="model" :placeholder="effectiveModelHint || t('agent.actions.modelPlaceholder')" />
            <span v-if="effectiveModelHint && !model" class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">{{ t('agent.actions.modelEffective', { model: effectiveModelHint }) }}</span>
          </label>

          <!-- These agents ask for permission as they go, so there is nothing to pick here. -->
          <p v-if="!continuing && willRunLive && asksDuringRun(liveProtocol)" class="aa-warn aa-ask-note">
            {{ t('agent.permission.asksDuringRun') }}
          </p>
          <label v-else-if="!continuing && willRunLive" class="flex flex-col gap-1">
            <span class="text-xs font-semibold text-neutral-500 uppercase tracking-[0.04em]">
              {{ t('agent.permission.label') }}
            </span>
            <select class="aa-input" v-model="permissionMode">
              <option v-for="m in PERMISSION_MODES" :key="m" :value="m">
                {{ m ? t(`agent.permission.${m}`) : t('agent.permission.default') }}
              </option>
            </select>
            <span class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">
              {{ t(`agent.permission.hint.${permissionMode || 'default'}`) }}
            </span>
          </label>

          <!-- The list comes from Claude Code's own transcript directory, so it is only
               offered for that CLI; another agent would be handed a session id it never
               issued. -->
          <label v-if="!continuing && willRunLive && liveProtocol === 'stream-json'" class="flex flex-col gap-1">
            <span class="text-xs font-semibold text-neutral-500 uppercase tracking-[0.04em]">
              {{ t('agent.actions.resumeLabel') }}
              <span class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">{{ t('agent.actions.resumeHint') }}</span>
            </span>
            <select class="aa-input" v-model="resumeSessionId">
              <option value="">{{ t('agent.actions.resumeNew') }}</option>
              <option v-for="s in cliSessions" :key="s.sessionId" :value="s.sessionId">
                {{ s.title || s.sessionId.slice(0, 8) }} · {{ formatWhen(s.modifiedAt) }}
              </option>
            </select>
            <span v-if="cliSessionsLoading" class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">{{ t('agent.actions.resumeLoading') }}</span>
            <!-- RLY-3-11 / D-3. The reason, not the absence: "there is nothing to continue" and
                 "we could not ask" used to be the same sentence. -->
            <span v-else-if="cliSessionsError" class="text-xs font-normal text-danger normal-case tracking-normal ml-1">{{ cliSessionsError }}</span>
            <span v-else-if="!cliSessions.length" class="text-xs font-normal text-neutral-500 normal-case tracking-normal ml-1">{{ t('agent.actions.resumeEmpty') }}</span>
          </label>

          <div v-if="errMsg" class="aa-err">{{ errMsg }}</div>
        </div>

        <!-- The brief the agent will receive, rendered when the dialog opens so it can be read and
             edited before it goes. Edits apply to this run only; nothing is saved back to the
             template or the project mapping. -->
        <div class="aa-brief-pane flex flex-col gap-2 p-4 min-w-0 min-h-0 bg-neutral-25" data-test="agent-brief">
          <div class="flex items-center justify-between gap-2 min-h-6">
            <span class="inline-flex items-center gap-2 text-xs font-semibold text-neutral-500 uppercase tracking-[0.04em]">
              {{ t('agent.actions.briefLabel') }}
              <span v-if="briefEdited && !briefLoading" class="aa-edited-chip">{{ t('agent.actions.briefEdited') }}</span>
            </span>
            <button
              v-if="briefEdited && !briefLoading"
              type="button"
              class="btn btn-ghost aa-reset-btn"
              @click="resetBrief"
            >
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('rotate-ccw')"></svg>
              {{ t('agent.actions.briefReset') }}
            </button>
          </div>
          <div v-if="briefLoading" class="flex-1 flex items-center justify-center min-h-[280px] md:min-h-0">
            <LoadingInline :label="t('agent.actions.briefLoading')" />
          </div>
          <div v-else-if="briefError" class="aa-err">{{ briefError }}</div>
          <textarea
            v-else
            class="aa-input aa-textarea aa-brief"
            v-model="basePrompt"
            spellcheck="false"
            :aria-label="t('agent.actions.briefLabel')"
          ></textarea>
          <p class="m-0 text-xs text-neutral-500">{{ t('agent.actions.briefHint') }}</p>
        </div>
      </template>
      <template #footer="{ close }">
        <button class="btn aa-btn btn-ghost" @click="close()">{{ t('agent.actions.cancel') }}</button>
        <button class="btn aa-btn btn-primary" :disabled="!canDispatch || busy" @click="dispatch">
          <span v-if="busy" class="btn-spin"></span>
          {{ busy ? t('agent.actions.running') : continuing ? t('agent.actions.continueRun') : t('agent.actions.run') }}
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import BaseModal from '@/components/BaseModal.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import { useAuthStore } from '@/stores/authStore'

const { t } = useI18n()
import {
  type Runner,
  type ProjectMapping,
  listRunners,
  listProjectMappings,
  getSessionSettings,
  readTemplate,
  mappingIsReady,
  mappingTarget,
} from '@/utils/localAgent'
import { renderIssueBrief } from '@/utils/agentIssueWork'
import { reportSessionStarted } from '@/utils/agentSessionReport'
import { actionIcon } from '@/utils/uiIcons'
import { useAgentJobsStore } from '@/stores/agentJobsStore'
import {
  useAgentSessionStore,
  PERMISSION_MODES,
  asksDuringRun,
  type CliSession,
} from '@/stores/agentSessionStore'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'

interface Issue {
  id: string
  code: string
  title: string
  description?: string
  type?: string
  status?: string
  parentId?: string
}

const props = defineProps<{
  issue: Issue
  parent?: { code: string; title: string } | null
  comments?: { author?: string; body: string }[]
  /** Square icon buttons for tight toolbars (the issue side panel); the label moves to the tooltip. */
  iconOnly?: boolean
  /** No buttons — the caller opens the work window with the exposed `open()`. */
  headless?: boolean
}>()

const router = useRouter()
const authStore = useAuthStore()
const targetStore = useAgentTargetStore()
/** Whether an agent can be reached at all — not which shell this page is running in (RLY-2-10). */
const canRun = computed(() => targetStore.supports('session') !== 'unsupported')
/**
 * Whether a project folder has to be named before dispatching. The desktop shell runs the CLI in
 * an absolute path and has nothing without a mapping; the relay app owns its workspaces and has no
 * `projects` command to build one from, so demanding a mapping there disables the button for good.
 */
const needsMapping = computed(() => targetStore.supports('projects') === 'direct')
const jobsStore = useAgentJobsStore()
const sessionStore = useAgentSessionStore()
const issueStore = useIssueStore()
const orgStore = useOrgStore()

interface IssueLike { id: string; code: string; title: string; status?: string; type?: string; parentId?: string; description?: string }

const popoverOpen = ref(false)
const runners = ref<Runner[]>([])
const mappings = ref<ProjectMapping[]>([])
const runnerId = ref('')
const model = ref('')
const errMsg = ref('')
const busy = ref(false)
const dataLoaded = ref(false)
const autoSelectedRunner = ref(false)
/** The rendered brief shown on the right, as the user has edited it. */
const basePrompt = ref('')
/** The same brief as rendered, for 기본값으로 되돌리기. */
const defaultPrompt = ref('')
const briefLoading = ref(false)
const briefError = ref('')
/** Bumped per open, so a slow render from an earlier opening cannot overwrite a newer one. */
let briefSeq = 0
const briefEdited = computed(() => basePrompt.value !== defaultPrompt.value)

const projectPrefix = computed(() => props.issue.code.split('-')[0] ?? '')
// most recent job linked to this issue
const latestJob = computed(() =>
  jobsStore.list.find((j) => j.issueCode === props.issue.code) ?? null,
)
const latestJobStatusLabel = computed(() => {
  const s = latestJob.value?.status
  if (!s) return ''
  return t(`agent.status.${s}`)
})
function openRecentChat() {
  if (latestJob.value) jobsStore.openChat(latestJob.value.id)
}
// Prefer the mapping saved for the org in context. Two organizations can each have a DEV
// project pointing at different checkouts, and a prefix alone cannot tell them apart.
// Falls back to any prefix match, which covers mappings saved before org was recorded.
const mapping = computed<ProjectMapping | undefined>(() => {
  const matches = mappings.value.filter((m) => m.prefix === projectPrefix.value)
  return matches.find((m) => m.orgId && m.orgId === orgStore.activeOrgId) ?? matches[0]
})
const currentRunner = computed<Runner | undefined>(() =>
  runners.value.find((r) => r.id === runnerId.value),
)

// ---------- live session ----------
// Both modes run as a resident streaming session when the runner supports it, and fall back to a
// one-shot job otherwise. Whether it runs live is the runner's doing, not the mode's: a design
// and an execute differ only in the brief they open with, so there is no reason for one of them
// to be watchable and the other to sit silent until it finishes.
const willRunLive = computed(
  () => !!runnerId.value && sessionStore.supportsStreaming(runnerId.value),
)
/** Protocol the selected runner would use — decides which permission control to show. */
const liveProtocol = computed(() => sessionStore.protocolOf(runnerId.value))
/** Running session for this issue, if any — what a second run continues instead of duplicating. */
const liveSession = computed(() => sessionStore.activeFor(props.issue.code))
/** Id of the session this run appends to, or '' to open a new one. Snapshotted when the popover
 *  opens so the form does not rearrange itself underneath the user. */
const continueId = ref('')
const continuing = computed(() => !!continueId.value)
/** Newest session for this issue including ended ones, so history stays reachable. */
const lastSession = computed(() => sessionStore.latestFor(props.issue.code))
/** Parent issue code — from the resolved parent, else the sub-issue code minus its last segment
 *  (sub-issue codes are `<parentCode>-<n>`), for when the parent is not in the issue cache. */
const parentCode = computed(() => {
  if (props.parent?.code) return props.parent.code
  return props.issue.parentId ? props.issue.code.replace(/-[^-]+$/, '') : ''
})
/** Newest parent session, consulted only when this issue has none of its own. */
const parentSession = computed(() =>
  !lastSession.value && parentCode.value ? sessionStore.latestFor(parentCode.value) : null,
)
// Conversations the CLI already has for this project path — lets an execute run continue
// an existing agent conversation instead of starting from an empty context.
const cliSessions = ref<CliSession[]>([])
const cliSessionsLoading = ref(false)
/** Why the list is empty, when it is empty because the question failed (RLY-3-11, D-3). */
const cliSessionsError = ref('')
const resumeSessionId = ref('')
// Chosen up front: in print mode the CLI cannot ask for approval mid-run, it just denies.
// `auto` lets the CLI decide per action; anything it does refuse surfaces in the session
// as a permission bar the user can act on.
const permissionMode = ref('auto')

/**
 * The CLI's own conversations for this checkout, or nothing.
 *
 * `cliTarget` is a `wks_` id on a relay and an absolute path on the shell (RLY-3-11). An error is
 * shown rather than swallowed: an empty list reads as "there is nothing to continue", and that is a
 * different answer from "we could not ask".
 */
async function loadCliSessions() {
  const target = mappingTarget(mapping.value)
  if (!target || !mappingIsReady(mapping.value)) {
    cliSessions.value = []
    return
  }
  cliSessionsLoading.value = true
  cliSessionsError.value = ''
  try {
    cliSessions.value = await sessionStore.listCliSessions(target)
  } catch (e) {
    cliSessions.value = []
    cliSessionsError.value = agentErrorMessage(e)
  } finally {
    cliSessionsLoading.value = false
  }
}

function formatWhen(ms: number): string {
  if (!ms) return ''
  return new Date(ms).toLocaleString()
}

// The speech bubble carries the state itself: filled while the agent is working,
// outlined when it is waiting or done, and tinted by health.
const sessionIconClass = computed(() => (lastSession.value ? `st-${lastSession.value.status}` : ''))
const sessionIconFill = computed(() =>
  lastSession.value?.status === 'running' ? 'currentColor' : 'none',
)
const jobIconClass = computed(() => (latestJob.value ? `st-${latestJob.value.status}` : ''))
const jobIconFill = computed(() => (latestJob.value?.status === 'running' ? 'currentColor' : 'none'))
// model is optional — if empty, falls back in order: mapping.defaultModel → runner.models[0] → ''
const effectiveModel = computed(() =>
  model.value.trim() || mapping.value?.defaultModel || currentRunner.value?.models[0] || '',
)
const effectiveModelHint = computed(() => {
  if (model.value.trim()) return ''
  return mapping.value?.defaultModel || currentRunner.value?.models[0] || ''
})
/**
 * Models offered for the selected runner, plus whatever is currently chosen.
 *
 * A project mapping may name a model the runner never declared — `opus` against a runner listing
 * `claude-opus-5`, say. A <select> bound to a value with no matching option renders blank, which
 * reads as "no model" when a model is in fact set and will be used.
 */
const modelOptions = computed(() => {
  const listed = currentRunner.value?.models ?? []
  const chosen = model.value.trim()
  return chosen && !listed.includes(chosen) ? [...listed, chosen] : listed
})

/** Picking another runner re-derives the model, unless the current one is one it offers too. */
function onRunnerChange() {
  autoSelectedRunner.value = false
  const listed = currentRunner.value?.models ?? []
  if (!model.value || !listed.includes(model.value)) {
    model.value = listed[0] || ''
  }
}

const canDispatch = computed(
  () =>
    (!needsMapping.value || !!mapping.value) &&
    !targetStore.offline &&
    !briefLoading.value &&
    !!basePrompt.value.trim() &&
    (continuing.value || !!runnerId.value),
)

async function loadIfNeeded() {
  if (dataLoaded.value || !canRun.value) return
  try {
    runners.value = await listRunners()
    // Asked for only where the command exists; it throws on a target that maps no folders, and
    // that would take the runner list down with it.
    mappings.value = needsMapping.value ? await listProjectMappings() : []
    dataLoaded.value = true
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  }
}

onMounted(loadIfNeeded)

async function open() {
  errMsg.value = ''
  // The app may have been restarted since this page loaded, which leaves the target `offline` and
  // every control here disabled (RLY-5-57). Asking again is cheap and is what opening this dialog
  // means: "I want to run something now".
  await targetStore.recoverIfOffline()
  await loadIfNeeded()
  const live = liveSession.value
  if (live && live.status !== 'idle') {
    // Mid-turn. A second brief would only queue behind the one already running, so show the
    // conversation rather than pretending a new run started.
    sessionStore.open(live.id)
    return
  }
  // An idle session gets the new brief as its next turn — one conversation carries the design
  // through to the execution instead of each starting from an empty context.
  continueId.value = live?.id || ''
  if (jobsStore.hasActiveFor(props.issue.code)) {
    errMsg.value = t('agent.actions.alreadyActive')
  }
  // apply the project mapping default runner first; fall back to the first runner if the mapped runnerId no longer exists.
  // Most specific first: this project's mapping, then the app-wide default, then whichever runner
  // happens to be listed first — which is a last resort, not a choice.
  const valid = (id?: string | null) =>
    id && runners.value.some((r) => r.id === id) ? id : ''
  const appDefault = await getSessionSettings()
    .then((s) => s.defaultRunnerId || '')
    .catch(() => '')
  const configuredDefault = valid(mapping.value?.defaultRunnerId) || valid(appDefault)
  runnerId.value = configuredDefault || runners.value[0]?.id || ''
  // Only a configured default counts as "chosen for you"; landing on the first of the list is not
  // a decision anyone made, and the notice that says so would be untrue.
  autoSelectedRunner.value = !!configuredDefault
  model.value = mapping.value?.defaultModel || currentRunner.value?.models[0] || ''
  resumeSessionId.value = ''
  cliSessions.value = []
  cliSessionsError.value = ''
  popoverOpen.value = true
  void loadBrief()
  // Only a new session can pick a transcript to reattach; a continuing one already has one.
  if (!continuing.value && willRunLive.value) void loadCliSessions()
}

function goSettings() {
  popoverOpen.value = false
  router.push({ name: 'settings-local-agent' })
}

/**
 * Render the opening brief for the right-hand pane. Runs when the dialog opens rather than on 실행,
 * so what the agent will be told is on screen before it is sent.
 */
async function loadBrief() {
  const seq = ++briefSeq
  briefLoading.value = true
  briefError.value = ''
  basePrompt.value = ''
  defaultPrompt.value = ''
  try {
    const template = await readTemplate()

    // load sub-issues / sibling issues — cache first, API fallback if empty
    let subIssues: IssueLike[] = (issueStore.issues as IssueLike[]).filter(
      (i) => i.parentId === props.issue.id,
    )
    if (!subIssues.length) {
      try {
        const res = await issueStore.searchIssuesPaged({
          parentId: props.issue.id,
          includeSubIssues: 'true',
          pageSize: 100,
          page: 1,
        })
        subIssues = (res?.items || []) as IssueLike[]
      } catch (_) { /* ignore */ }
    }
    let siblings: IssueLike[] = []
    const currentParentId = (props.issue as IssueLike).parentId
    if (currentParentId) {
      siblings = (issueStore.issues as IssueLike[]).filter(
        (i) => i.parentId === currentParentId && i.id !== props.issue.id,
      )
      if (!siblings.length) {
        try {
          const res = await issueStore.searchIssuesPaged({
            parentId: currentParentId,
            includeSubIssues: 'true',
            pageSize: 100,
            page: 1,
          })
          siblings = ((res?.items || []) as IssueLike[]).filter((i) => i.id !== props.issue.id)
        } catch (_) { /* ignore */ }
      }
    }

    // Same brief the quick conversation sends when it starts work on an issue — one renderer, so
    // the two entry points cannot drift into briefing the agent differently.
    const rendered = renderIssueBrief(template, {
      issue: props.issue,
      project: {
        prefix: projectPrefix.value,
        sourcePath: mapping.value?.sourcePath,
        extraPrompt: mapping.value?.extraPrompt,
      },
      parent: props.parent,
      comments: props.comments,
      subIssues,
      siblings,
    })
    if (seq !== briefSeq) return
    basePrompt.value = rendered
    defaultPrompt.value = rendered
  } catch (e) {
    if (seq === briefSeq) briefError.value = agentErrorMessage(e)
  } finally {
    if (seq === briefSeq) briefLoading.value = false
  }
}

function resetBrief() {
  basePrompt.value = defaultPrompt.value
}

async function dispatch() {
  // Continuing needs no runner — the live session already has one running.
  if (!canDispatch.value || (!continuing.value && !currentRunner.value)) return
  busy.value = true
  errMsg.value = ''
  try {
    // The brief exactly as shown on the right, edited or not. A one-off instruction is typed into
    // it directly, so there is no separate field to append.
    const prompt = basePrompt.value
    // Continuing: the brief becomes the next turn of the conversation already open.
    if (continueId.value) {
      const id = continueId.value
      sessionStore.open(id)
      // Closed only once the brief is away (RLY-5-121): closing first sent the failure message to
      // a popover nobody could see, and the dialog behind it sat at 대기 중 with nothing asked.
      await sessionStore.send(id, prompt)
      popoverOpen.value = false
      return
    }
    // Streaming-capable runners run as a resident session: same brief, but the user
    // sees progress live and can interject or interrupt mid-run.
    if (willRunLive.value) {
      const session = await sessionStore.start({
        issueCode: props.issue.code,
        issueTitle: props.issue.title,
        orgId: mapping.value?.orgId || orgStore.activeOrgId || undefined,
        projectId: issueStore.projects.find((p) => p.prefix === projectPrefix.value)?.id,
        runnerId: runnerId.value,
        model: effectiveModel.value,
        cwd: mappingTarget(mapping.value) || undefined,
        resumeSessionId: resumeSessionId.value || undefined,
        // Agents that ask per call negotiate it there; the launch flag is stream-json only.
        permissionMode:
          asksDuringRun(liveProtocol.value) ? undefined : permissionMode.value || undefined,
      })
      sessionStore.open(session.id)
      // IST-50: the issue's history records who ran what. Fire-and-forget — a history line that
      // fails to write must not hold up the run.
      void reportSessionStarted(props.issue.code, {
        sessionId: session.id,
        runner: currentRunner.value?.name || runnerId.value,
        model: effectiveModel.value,
        permissionMode: session.permissionMode || (asksDuringRun(liveProtocol.value) ? '' : permissionMode.value),
      })
      // The opening brief is the session's first turn, and the popover stays until it lands.
      await sessionStore.send(session.id, prompt)
      popoverOpen.value = false
      return
    }
    const newJob = await jobsStore.dispatch({
      issueCode: props.issue.code,
      mode: 'execute',
      runnerId: runnerId.value,
      model: effectiveModel.value,
      prompt,
      cwd: mappingTarget(mapping.value) || undefined,
    })
    popoverOpen.value = false
    // open the agent chat window immediately after dispatch — allows tracking results and follow-up
    jobsStore.openChat(newJob.id)
  } catch (e) {
    errMsg.value = t('agent.actions.runFailed', { error: agentErrorMessage(e) })
  } finally {
    busy.value = false
  }
}

/**
 * The conversation this issue already has, else the work window (IST-115-4, the 작업상황 chip). The
 * same choice the buttons above make — its newest session even if the process has ended, else
 * its parent's, else its last one-shot job — so a chip and the side panel never disagree.
 */
function openExisting() {
  if (lastSession.value) return sessionStore.open(lastSession.value.id)
  if (parentSession.value) return sessionStore.open(parentSession.value.id)
  if (latestJob.value) return openRecentChat()
  return open()
}

defineExpose({ open, openExisting })
</script>

<style lang="scss" scoped>

/* Continuing an open conversation — says where the brief lands, since the form has no
   runner or model to reveal it. */
.aa-continue-note {
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--info-light);
  color: var(--info-dark);
  font-size: var(--text-xs);
  line-height: 1.5;
}
/* Buttons — Design System §4: Primary (cobalt) + Ghost */
.aa-btn { height: 30px; padding: 0 12px; }
/* Same 28px box as the refresh/link buttons beside it, so the toolbar shares one centre line. */
.aa-icon-only { width: 28px; height: 28px; padding: 0; gap: 0; justify-content: center; }
/* Speech bubble doubles as the status indicator — no separate dot.
   filled = working now, outlined = idle/ended; colour carries the outcome. */
.aa-bubble {
  flex: 0 0 auto;
  color: var(--neutral-400);
  /* session: starting · job: queued — about to run */
  &.st-starting, &.st-queued { color: var(--primary-400); animation: aa-bubble-pulse 1.6s ease-in-out infinite; }
  /* actively working — rendered as the sidebar's spinner instead of a bubble */
  &.st-running { color: var(--primary-500); }
  /* session waiting for input · job finished successfully */
  &.st-idle, &.st-succeeded { color: var(--success-base); }
  &.st-failed { color: var(--danger-base); }
  &.st-exited, &.st-cancelled { color: var(--neutral-400); }
}
@keyframes aa-bubble-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
/* Same spinner as the sidebar activity list, so "working" reads identically in both places. */
.aa-icon-spin { animation: aa-spin 1.4s linear infinite; }
@keyframes aa-spin { to { transform: rotate(360deg); } }


.aa-ask-note { margin: 0; }
.aa-auto-chip {
  font-size: var(--text-xxs);
  font-weight: 700;
  background: var(--success-light);
  color: var(--success-dark);
  padding: 1px 6px;
  border-radius: var(--radius-full);
  text-transform: none;
  letter-spacing: 0;
  margin-left: 6px;
  vertical-align: middle;
}
.aa-input {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-sm);
  outline: none;
  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
  &::placeholder { color: var(--neutral-400); }
}
select.aa-input { appearance: auto; cursor: pointer; padding-right: 28px; }
.aa-textarea {
  height: auto;
  min-height: 64px;
  padding: 8px 10px;
  line-height: 1.5;
  resize: vertical;
}
/* Two panes: settings on the left, the brief on the right. Each scrolls on its own once the
   dialog has a fixed height (md and up); stacked below that, with a rule between them. */
.aa-brief-pane { border-top: 1px solid var(--neutral-100); }
@media (min-width: 768px) {
  .aa-side { overflow-y: auto; }
  .aa-brief-pane { border-top: 0; border-left: 1px solid var(--neutral-100); }
}
/* The rendered brief — long, so it fills the pane and reads as source text. */
.aa-brief {
  flex: 1;
  min-height: 280px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 1.6;
  resize: none;
}
@media (min-width: 768px) {
  .aa-brief { min-height: 0; }
}
.aa-edited-chip {
  font-size: var(--text-xxs);
  font-weight: 700;
  background: var(--primary-50);
  color: var(--primary-700);
  padding: 1px 6px;
  border-radius: var(--radius-full);
  text-transform: none;
  letter-spacing: 0;
}
.aa-reset-btn { height: 24px; padding: 0 8px; gap: 4px; font-size: var(--text-xs); }

/* Inline alert/error */
.aa-warn {
  background: var(--warning-light);
  color: var(--warning-dark);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  line-height: 1.5;
  a { color: inherit; text-decoration: underline; }
}
.aa-err {
  background: var(--danger-light);
  color: var(--danger-dark);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
}

</style>
