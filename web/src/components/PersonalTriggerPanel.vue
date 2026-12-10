<template>
  <div class="pt-wrap">
    <section class="card">
      <header class="card-head">
        <h2 class="card-title">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('zap')"></svg>
          {{ t("views.personalTriggers.title") }}
          <span class="card-count">{{ store.triggers.length }}</span>
        </h2>
        <div class="head-actions">
          <button class="btn btn-primary" type="button" @click="openCreate">+ {{ t("views.personalTriggers.newTrigger") }}</button>
        </div>
      </header>
      <p class="card-desc">{{ t("views.personalTriggers.subtitle") }}</p>

      <!-- Silent failure is the risk this whole feature carries, so the two counts that mean
           "a person has to do something" sit above the fold rather than inside a list. -->
      <div class="pt-counters">
        <span class="pt-counter" :class="{ warn: store.queuedCount > 0 }">
          {{ t("views.personalTriggers.queuedCount", { n: store.queuedCount }) }}
        </span>
        <span class="pt-counter" :class="{ alert: store.waitingPermissionCount > 0 }">
          {{ t("views.personalTriggers.waitingCount", { n: store.waitingPermissionCount }) }}
        </span>
        <span v-if="store.staleCount" class="pt-counter stale">
          {{ t("views.personalTriggers.staleCount", { n: store.staleCount }) }}
        </span>
        <span v-if="!canRunJobs" class="pt-counter hint">{{ t("views.personalTriggers.desktopOnly") }}</span>
        <!-- RLY-3-11 / D-9. The target computer could not be asked — its trigger worker is not
             installed, which on the relay means it is not connected to this server yet. Said out
             loud, because "nothing is held up" is not the same statement as "nobody answered". -->
        <span v-if="canRunJobs && !store.triggerWorkerActive" class="pt-counter stale">
          {{ t("views.personalTriggers.workerInactive") }}
        </span>
      </div>

      <LoadingInline v-if="store.loading" block :label="t('views.triggers.loading')" />
      <div v-else-if="!store.triggers.length" class="ui-empty empty">{{ t("views.personalTriggers.empty") }}</div>

      <ul v-else class="trigger-list">
        <li v-for="tr in store.triggers" :key="tr.id" class="trigger-row">
          <div class="trigger-row-main">
            <strong class="trigger-name">{{ tr.name }}</strong>
            <span class="chip kind kind-agent">{{ t("views.personalTriggers.kindAgent") }}</span>
            <span class="chip mode" :class="`mode-${tr.delivery.agent?.permissionMode}`">
              {{ t(`views.personalTriggers.modes.${tr.delivery.agent?.permissionMode}.label`) }}
            </span>
            <span class="chip subject">{{ t(`views.personalTriggers.subject.${tr.subjectKind}`) }}</span>
          </div>
          <div class="trigger-row-meta">
            <span class="meta-label">{{ t("views.triggers.projects") }}:</span>
            <span v-if="!tr.projectIds.length" class="chip all">{{ t("views.triggers.allProjects") }}</span>
            <span v-for="pid in tr.projectIds" :key="pid" class="chip pid">{{ projectLabel(pid) }}</span>
          </div>
          <div class="trigger-row-meta">
            <span class="meta-label">{{ t("views.personalTriggers.condition") }}:</span>
            <span class="chip cond">{{ conditionLabel(tr) }}</span>
          </div>
          <div class="trigger-row-meta last-status">
            <span class="meta-label">{{ t("views.triggers.lastStatus") }}:</span>
            <span class="chip">{{ fireStatusLabel(tr.lastStatus) }}</span>
            <span v-if="tr.lastDeliveryAt" class="ts">{{ formatTs(tr.lastDeliveryAt) }}</span>
          </div>
          <div class="trigger-row-actions">
            <label class="row-enable foot-enable">
              <input type="checkbox" :checked="tr.enabled" :disabled="busy === tr.id" @change="toggleEnabled(tr)" />
              <span class="foot-enable-track"></span>
            </label>
            <button class="btn-mini" type="button" @click="preview(tr)" :disabled="busy === tr.id">
              {{ t("views.personalTriggers.preview") }}
            </button>
            <button class="btn-action icon-only" type="button" :title="t('views.triggers.deliveries')" :aria-label="t('views.triggers.deliveries')" @click="openDeliveries(tr)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('history')"></svg>
            </button>
            <button class="btn-action act-edit icon-only" :title="t('common.edit')" @click="openEdit(tr)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
            </button>
            <button class="btn-action act-delete danger icon-only" :title="t('common.delete')" :disabled="busy === tr.id" @click="removeTrigger(tr)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- Waiting work. Kept on the same screen as the rules that produced it, because the question
         "why did nothing happen?" is answered by one or the other. -->
    <section class="card">
      <header class="card-head">
        <h2 class="card-title">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('history')"></svg>
          {{ t("views.personalTriggers.jobsTitle") }}
          <span class="card-count">{{ store.jobs.length }}</span>
        </h2>
        <div class="head-actions">
          <button class="btn btn-outline btn-sm" type="button" @click="refreshJobs" :disabled="store.jobsLoading">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('refresh')"></svg>
            {{ t("common.refresh") }}
          </button>
        </div>
      </header>
      <p class="card-desc">{{ t("views.personalTriggers.jobsSubtitle") }}</p>

      <p v-if="store.outdatedApp" class="pt-notice danger">
        {{ t("views.personalTriggers.runner.outdatedApp") }}
      </p>
      <p v-else-if="store.runnerError" class="pt-notice">
        {{ t("views.personalTriggers.runner.failed", { reason: store.runnerError }) }}
      </p>
      <p v-else-if="!canRunJobs && store.queuedCount" class="pt-notice">
        {{ t("views.personalTriggers.runner.browserOnly") }}
      </p>

      <LoadingInline v-if="store.jobsLoading && !store.jobs.length" block :label="t('views.personalTriggers.jobsLoading')" />
      <div v-else-if="!store.jobs.length" class="ui-empty empty">{{ t("views.personalTriggers.jobsEmpty") }}</div>

      <!-- Same row as 에이전트 관리 and the 빠른 대화 history (AgentRunRow). The issue opens the way the
           user's view-mode setting says; a release subject has no such screen here, so it stays
           plain text. -->
      <ul v-else class="pt-job-list">
        <AgentRunRow
          v-for="job in store.jobs"
          :key="job.id"
          tag="li"
          icon="sparkles"
          :data-job-id="job.id"
          :code="job.contextHidden ? '' : job.subjectCode || ''"
          :code-openable="canOpenSubject(job) && openingJob !== job.id"
          :title="job.contextHidden ? t('views.personalTriggers.job.contextHidden') : job.subjectTitle || ''"
          :tone="runTone(job.status)"
          :state-label="t(`views.personalTriggers.job.statuses.${job.status}`)"
          :attention="job.status === 'waiting_permission' || job.stale"
          :current="job.id === focusJobId"
          @open="canOpenSubject(job) && openJobSubject(job)"
          @open-issue="openJobSubject(job)"
        >
          <template #actions>
            <span class="job-actions" @click.stop>
              <button
                v-if="job.status === 'queued' && claimsHere"
                type="button"
                class="btn btn-outline btn-sm"
                :disabled="busyJob === job.id"
                @click="startNow(job)"
              >
                {{ t("views.personalTriggers.job.startNow") }}
              </button>
              <button
                v-if="isOpen(job)"
                class="btn-action danger"
                :disabled="busyJob === job.id"
                @click="cancel(job)"
              >
                {{ t("common.cancel") }}
              </button>
            </span>
          </template>
          <template #meta>
            <span :title="t('views.personalTriggers.job.trigger')">{{ job.triggerName }}</span>
            <span v-if="job.chainDepth > 0" :title="t('views.personalTriggers.job.chainDepthHint')">↳ {{ job.chainDepth }}</span>
            <span :title="t('views.personalTriggers.job.created')">{{ formatTs(job.createdAt) }}</span>
            <span v-if="job.stale">{{ t("views.personalTriggers.job.stale") }}</span>
            <!-- IST-23: why the target computer left this job queued. -->
            <span v-if="job.status === 'queued' && store.skipReasonOf(job.id)">{{ skipLabel(job.id) }}</span>
            <!-- IST-48: jobs that went into the same session show the same id. -->
            <code v-if="job.sessionId" class="session-id" :title="t('views.personalTriggers.job.sessionHint', { id: job.sessionId })">{{ job.sessionId.slice(0, 8) }}</code>
            <span v-if="job.truncated" class="warn" :title="t('views.personalTriggers.job.truncatedHint')">{{ t("views.personalTriggers.job.truncated") }}</span>
            <span v-if="job.issuesHidden" class="warn">{{ t("views.personalTriggers.job.issuesHidden", { n: job.issuesHidden }) }}</span>
          </template>
          <div v-if="jobErrorLabel(job)" class="job-error">{{ jobErrorLabel(job) }}</div>
        </AgentRunRow>
      </ul>
    </section>

    <!-- create/edit. Same shape as the organisation tab's dialog: drag handle, chip multiselects,
         the enable toggle sitting in the footer, and every close path behind one dirty check. -->
    <div v-if="formOpen" class="modal-overlay" :style="{ zIndex: formZ }" @click.self="requestCloseForm()">
      <form class="modal" @submit.prevent="save">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">{{ form.id ? t("views.personalTriggers.editTitle") : t("views.personalTriggers.createTitle") }}</h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseForm()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>

        <div class="modal-body">
          <div class="field-row">
            <label class="field-label">{{ t("views.triggers.fieldName") }}<span class="required-mark" aria-hidden="true">*</span></label>
            <input v-model="form.name" required class="field" :placeholder="t('views.personalTriggers.namePlaceholder')" />
          </div>

          <!-- Which family this trigger belongs to. Fixed once created: the owner condition and the
               prompt variables both depend on it, so an edit that flipped it would leave a rule
               that can never match. -->
          <div class="field-row">
            <label class="field-label">
              {{ t("views.personalTriggers.subjectKind") }}
              <span v-if="form.id" class="hint">{{ t("views.personalTriggers.subjectKindLocked") }}</span>
            </label>
            <div class="multibox-chips">
              <label
                v-for="k in SUBJECT_KINDS"
                :key="k"
                class="multi-chip"
                :class="{ active: form.subjectKind === k, locked: !!form.id }"
              >
                <input type="radio" :value="k" :checked="form.subjectKind === k" :disabled="!!form.id" @change="setSubjectKind(k)" />
                {{ t(`views.personalTriggers.subject.${k}`) }}
              </label>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">
              {{ t("views.triggers.projects") }}
              <span class="hint">{{ t("views.personalTriggers.projectsHint") }}</span>
            </label>
            <div class="multibox">
              <div class="multibox-chips">
                <label class="multi-chip multibox-all" :class="{ active: form.projectIds.length === 0 }">
                  <input ref="allProjectsInputRef" type="checkbox" v-model="allProjectsSelected" />
                  {{ t("views.triggers.allProjects") }}
                </label>
                <label
                  v-for="proj in projects"
                  :key="proj.id"
                  class="multi-chip"
                  :class="{ active: form.projectIds.includes(proj.id) }"
                >
                  <input type="checkbox" :checked="form.projectIds.includes(proj.id)" @change="toggleProject(proj.id)" />
                  <span class="multi-dot" :style="{ background: proj.color }"></span>
                  {{ proj.name }}
                </label>
              </div>
            </div>
          </div>

          <!-- The condition is a form, never JSON. It compiles to a transition (changes.status.to)
               rather than a state, so "when it becomes review" does not fire again every time the
               title of an already-reviewing issue is edited. -->
          <div class="field-row">
            <label class="field-label">{{ t("views.personalTriggers.whenLabel") }}</label>
            <div class="cond-row">
              <select v-model="form.when" class="field">
                <option value="status">{{ t("views.personalTriggers.when.status") }}</option>
                <option v-if="form.subjectKind === 'issue'" value="created">{{ t("views.personalTriggers.when.created") }}</option>
                <option v-if="form.subjectKind === 'issue'" value="commented">{{ t("views.personalTriggers.when.commented") }}</option>
              </select>
              <select v-if="form.when === 'status'" v-model="form.statusTo" class="field">
                <option v-for="opt in statusChoices" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
              </select>
            </div>
          </div>

          <div v-if="form.subjectKind === 'issue'" class="field-row">
            <label class="field-label">
              {{ t("views.personalTriggers.priorityLabel") }}
              <span class="hint">{{ t("views.personalTriggers.priorityHint") }}</span>
            </label>
            <div class="multibox-chips">
              <label
                v-for="p in priorityChoices"
                :key="p.key"
                class="multi-chip"
                :class="{ active: form.priorities.includes(p.key) }"
              >
                <input type="checkbox" :checked="form.priorities.includes(p.key)" @change="togglePriority(p.key)" />
                {{ p.label }}
              </label>
            </div>
          </div>

          <div v-if="form.subjectKind === 'issue'" class="field-row">
            <label class="field-label">{{ t("views.personalTriggers.tagLabel") }}</label>
            <input v-model="form.tag" class="field" :placeholder="t('views.personalTriggers.tagPlaceholder')" />
          </div>

          <div class="field-row">
            <label class="field-label">{{ t("views.personalTriggers.runnerLabel") }}<span class="required-mark" aria-hidden="true">*</span></label>
            <div class="cond-row">
              <select v-model="form.runnerId" required class="field">
                <option value="" disabled>{{ t("views.personalTriggers.runnerPlaceholder") }}</option>
                <option v-for="r in runners" :key="r.id" :value="r.id">{{ r.label }}</option>
              </select>
              <input v-model="form.model" class="field" :placeholder="t('views.personalTriggers.modelPlaceholder')" />
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">{{ t("views.personalTriggers.modeLabel") }}<span class="required-mark" aria-hidden="true">*</span></label>
            <select v-model="form.permissionMode" class="field">
              <option v-for="m in MODES" :key="m" :value="m">{{ t(`views.personalTriggers.modes.${m}.label`) }}</option>
            </select>
            <!-- The app's own help text, verbatim. The first version of this design read `dontAsk`
                 as "shell included", which it is not — so the wording is not paraphrased here. -->
            <p class="field-desc mode-hint">{{ t(`views.personalTriggers.modes.${form.permissionMode}.hint`) }}</p>
            <p v-if="form.permissionMode === 'bypassPermissions'" class="field-desc danger-hint">
              {{ t("views.personalTriggers.modes.bypassPermissions.ownerOnly") }}
            </p>
          </div>

          <div class="field-row">
            <label class="check-row">
              <input v-model="form.continueSession" type="checkbox" />
              <span>{{ t("views.personalTriggers.continueSessionLabel") }}</span>
            </label>
            <p class="field-desc">{{ t("views.personalTriggers.continueSessionHint") }}</p>
          </div>

          <div class="field-row">
            <label class="field-label">
              {{ t("views.personalTriggers.promptLabel") }}<span class="required-mark" aria-hidden="true">*</span>
              <span class="hint">{{ t("views.personalTriggers.promptDefaultHint") }}</span>
            </label>
            <textarea v-model="form.prompt" required rows="10" class="field field-mono"></textarea>
            <p class="field-desc">{{ t("views.personalTriggers.promptVars") }}</p>
            <p class="field-desc">{{ t("views.personalTriggers.promptDataHint") }}</p>
          </div>

          <div class="field-row two-col">
            <div>
              <label class="field-label">{{ t("views.personalTriggers.cooldownLabel") }}</label>
              <input v-model.number="form.cooldownHours" type="number" min="0" max="168" step="1" class="field" />
              <p class="field-desc">{{ t("views.personalTriggers.cooldownHint") }}</p>
            </div>
            <div>
              <label class="field-label">{{ t("views.personalTriggers.staleLabel") }}</label>
              <input v-model.number="form.staleAfterHours" type="number" min="1" max="168" step="1" class="field" />
              <p class="field-desc">{{ t("views.personalTriggers.staleHint") }}</p>
            </div>
          </div>

          <p v-if="formError" class="error-text">{{ formError }}</p>
        </div>

        <footer class="modal-foot">
          <label class="foot-enable">
            <input type="checkbox" v-model="form.enabled" />
            <span class="foot-enable-track"></span>
            <span>{{ t("views.triggers.enable") }}</span>
          </label>
          <button type="button" class="btn btn-text" @click="requestCloseForm()">{{ t("common.cancel") }}</button>
          <button type="submit" class="btn btn-primary" :disabled="saving">
            <span v-if="saving" class="btn-spin"></span>
            {{ form.id ? t("common.save") : t("common.create") }}
          </button>
        </footer>
      </form>
    </div>

    <!-- prompt preview -->
    <div v-if="previewOpen" class="modal-overlay" :style="{ zIndex: previewZ }" @click.self="requestClosePreview()">
      <div class="modal">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">{{ t("views.personalTriggers.previewTitle") }}</h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClosePreview()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>
        <div class="modal-body">
          <p class="field-desc">{{ t("views.personalTriggers.previewHint") }}</p>
          <p v-if="previewUnresolved.length" class="field-desc">
            {{ t("views.personalTriggers.previewUnresolved", { vars: previewUnresolved.join(" ") }) }}
          </p>
          <pre class="preview-body"><code>{{ previewText }}</code></pre>
        </div>
      </div>
    </div>

    <!-- delivery history -->
    <div v-if="deliveriesOpen" class="modal-overlay" :style="{ zIndex: deliveriesZ }" @click.self="requestCloseDeliveries()">
      <div class="modal">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">{{ t("views.triggers.deliveriesTitle") }}</h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseDeliveries()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>
        <div class="modal-body">
          <div v-if="!deliveries.length" class="ui-empty empty">{{ t("views.triggers.deliveriesEmpty") }}</div>
          <table v-else class="pt-jobs">
            <thead>
              <tr>
                <th>{{ t("views.triggers.deliveryCol.time") }}</th>
                <th>{{ t("views.triggers.deliveryCol.event") }}</th>
                <th>{{ t("views.triggers.deliveryCol.subject") }}</th>
                <th>{{ t("views.triggers.deliveryCol.status") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in deliveries" :key="d.id">
                <td class="ts">{{ formatTs(d.ts) }}</td>
                <td>{{ d.eventType }}</td>
                <td><code>{{ d.subjectCode || "—" }}</code></td>
                <td>
                  <span class="chip" :class="`job-${d.status}`">{{ fireStatusLabel(d.status) }}</span>
                  <div v-if="d.error" class="job-error">{{ d.error }}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Popup view of a job's issue. In page mode useOpenIssue navigates instead and this stays
         closed. -->
    <IssueDetailModal
      v-if="selectedIssue"
      :issue="selectedIssue"
      @close="selectedIssue = null"
      @switch-issue="(i: Issue) => (selectedIssue = i)"
      @filter-tag="(tag: string) => router.push({ path: '/issues', query: { tag } })"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { useI18n } from "vue-i18n"
import { useRoute, useRouter } from "vue-router"
import { useToggleModalDismiss } from "@/composables/useModalDismiss"
import { useTriggerJobStore, type TriggerJob, type PersonalTrigger, type PermissionMode } from "@/stores/triggerJobStore"
import { useIssueStore } from "@/stores/issueStore"
import { useDialog } from "@/stores/dialogStore"
import { useAgentTargetStore } from "@/stores/agentTargetStore"
import { listRunners } from "@/utils/localAgent"
import { actionIcon } from "@/utils/uiIcons"
import { priorityLabelMap, statusLabelMap } from "@/utils/issue"
import { useOpenIssue } from "@/composables/useOpenIssue"
import { get } from "@/api/client"
import type { Issue } from "@/types/issue"
import LoadingInline from "@/components/LoadingInline.vue"
import AgentRunRow from "@/components/AgentRunRow.vue"
import { runTone } from "@/utils/agentRunTone"
// Async like the issue detail page does it: this is a settings screen, and the modal is only
// reached by clicking a job's subject.
const IssueDetailModal = defineAsyncComponent(() => import("@/components/IssueDetailModal.vue"))

const { t, te } = useI18n()
const router = useRouter()
const route = useRoute()
const store = useTriggerJobStore()
// IST-50: the issue history links a job here as ?job=<id>; that row is marked and scrolled to.
const focusJobId = computed(() => (typeof route.query.job === "string" ? route.query.job : ""))
const issueStore = useIssueStore()
const dialog = useDialog()

const MODES: PermissionMode[] = ["plan", "acceptEdits", "dontAsk", "bypassPermissions"]
const SUBJECT_KINDS = ["issue", "release"] as const

const targetStore = useAgentTargetStore()
/**
 * Whether this page can take a queued job and run it. The desktop shell can and so can the relay
 * app; a browser with neither can only watch the queue. Reading `isTauri()` here answered the
 * wrong question once the relay existed (RLY-2-10).
 */
const canRunJobs = computed(() => targetStore.supports("triggers") !== "unsupported")

/**
 * Whether *this page* is the one that would take the job.
 *
 * Narrower than `canRunJobs` on purpose (RLY-3-7): a relay target runs its own worker, which picks
 * a job up on its next poll. Offering "지금 실행" here
 * would either do nothing or start the same job twice, so the button belongs to the Tauri shell —
 * the one place the loop in `triggerJobStore` still runs.
 */
const claimsHere = computed(() => targetStore.selected?.kind === "tauri")
const busy = ref<string | null>(null)
const busyJob = ref<string | null>(null)
const openingJob = ref<string | null>(null)
const selectedIssue = ref<Issue | null>(null)
const openIssue = useOpenIssue((i) => { selectedIssue.value = i })
const saving = ref(false)
const formOpen = ref(false)
const formError = ref("")
const previewOpen = ref(false)
const previewText = ref("")
const previewUnresolved = ref<string[]>([])
const deliveriesOpen = ref(false)
const deliveries = ref<any[]>([])
const runners = ref<Array<{ id: string; label: string }>>([])

const projects = computed(() => issueStore.projects || [])

// The status vocabulary comes from the org's own configuration, so a project that renamed or added
// a status offers it here too — a hard-coded list would quietly stop matching.
const statusChoices = computed(() => {
  if (form.value.subjectKind === "release") {
    // Releases have their own three, deliberately worded to match the issue vocabulary.
    return (["planned", "in_progress", "released"] as const).map((key) => ({
      key, label: t(`views.personalTriggers.releaseStatus.${key}`),
    }))
  }
  return (issueStore.statusOptions || []).map((key: string) => ({ key, label: statusLabelMap[key] || key }))
})

const PRIORITY_KEYS = ["urgent", "critical", "high", "medium", "low"] as const
const priorityChoices = computed(() =>
  PRIORITY_KEYS.map((key) => ({ key, label: (priorityLabelMap as Record<string, string>)[key] || key })),
)

type FormState = {
  id: string | null
  name: string
  enabled: boolean
  subjectKind: "issue" | "release"
  projectIds: string[]
  when: "status" | "created" | "commented"
  statusTo: string
  priorities: string[]
  tag: string
  runnerId: string
  model: string
  permissionMode: PermissionMode
  prompt: string
  cooldownHours: number
  staleAfterHours: number
  continueSession: boolean
}

// A real starting prompt, not a placeholder. A placeholder disappears the moment anyone types and
// leaves an empty required field behind; what people actually want is something that already works
// and can be edited down. It also shows the variable syntax in place, which is most of the
// documentation anyone reads.
function defaultPrompt(kind: "issue" | "release"): string {
  return t(`views.personalTriggers.promptDefault.${kind}`)
}

function blankForm(): FormState {
  return {
    id: null, name: "", enabled: true, subjectKind: "issue", projectIds: [],
    when: "status", statusTo: "in_progress", priorities: [], tag: "",
    runnerId: "", model: "", permissionMode: "plan", prompt: defaultPrompt("issue"),
    cooldownHours: 6, staleAfterHours: 24, continueSession: true,
  }
}
const form = ref<FormState>(blankForm())

function setSubjectKind(kind: "issue" | "release") {
  if (form.value.id) return
  const previous = form.value.subjectKind
  if (previous === kind) return
  form.value.subjectKind = kind
  form.value.when = "status"
  form.value.statusTo = "in_progress"
  form.value.priorities = []
  form.value.tag = ""
  // Only swap the prompt while it is still untouched. Somebody who wrote their own must not lose
  // it to a stray click on the other kind — but the issue default is meaningless for a release,
  // since none of its variables resolve.
  const untouched = !form.value.prompt.trim() || form.value.prompt === defaultPrompt(previous)
  if (untouched) form.value.prompt = defaultPrompt(kind)
}

function toggleProject(projectId: string) {
  const list = form.value.projectIds
  form.value.projectIds = list.includes(projectId)
    ? list.filter((id) => id !== projectId)
    : [...list, projectId]
}

function togglePriority(key: string) {
  const list = form.value.priorities
  form.value.priorities = list.includes(key)
    ? list.filter((p) => p !== key)
    : [...list, key]
}

// "All projects" is the empty selection rather than a flag. Clicking it while it is already on
// must not turn it off — there is no such state — so the DOM checkbox is restored by hand, since
// an unchanged model leaves Vue nothing to re-render. Same behaviour as the organisation tab.
const allProjectsInputRef = ref<HTMLInputElement | null>(null)
const allProjectsSelected = computed<boolean>({
  get: () => form.value.projectIds.length === 0,
  set: (v: boolean) => {
    if (v) {
      form.value.projectIds = []
    } else if (form.value.projectIds.length === 0) {
      nextTick(() => {
        if (allProjectsInputRef.value) allProjectsInputRef.value.checked = true
      })
    }
  },
})

function projectLabel(pid: string) {
  const p = projects.value.find((x: any) => x.id === pid)
  return p ? p.prefix : pid
}

function formatTs(ts?: string | null) {
  if (!ts) return ""
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString()
}

function isOpen(job: TriggerJob) {
  return ["queued", "claimed", "running", "waiting_permission"].includes(job.status)
}

// A one-line summary of the saved filter, for the list. The owner condition is not shown because
// the server adds it to every personal trigger — saying so on every row would be noise.
function conditionLabel(tr: PersonalTrigger) {
  const f: any = tr.filter
  const parts: string[] = []
  const leaves = f && Array.isArray(f.all) ? f.all : f ? [f] : []
  const statusText = (key: string) =>
    tr.subjectKind === "release"
      ? t(`views.personalTriggers.releaseStatus.${key}`)
      : statusLabelMap[key] || key
  for (const leaf of leaves) {
    if (!leaf || typeof leaf !== "object") continue
    if (leaf["changes.status.to"]) parts.push(t("views.personalTriggers.condStatus", { to: statusText(leaf["changes.status.to"]) }))
    if (leaf["issue.status"]) parts.push(t("views.personalTriggers.condStatus", { to: statusText(leaf["issue.status"]) }))
    if (leaf["issue.priority"]?.$in) {
      parts.push(leaf["issue.priority"].$in
        .map((p: string) => (priorityLabelMap as Record<string, string>)[p] || p)
        .join(", "))
    }
    if (leaf["issue.tags"]?.$contains) parts.push(`#${leaf["issue.tags"].$contains}`)
  }
  return parts.length ? parts.join(" · ") : t("views.personalTriggers.condAny")
}

// A job's subject opens the issue it was made for, honouring the user's issue view mode: the popup
// over this screen, or the issue page (useOpenIssue decides). Release jobs carry a release code,
// which has no equivalent screen to open from here, so only issue jobs are clickable — the event
// type says which, and a job whose context is hidden has no code to click anyway.
function canOpenSubject(job: TriggerJob) {
  return !!job.subjectCode && !job.contextHidden && job.eventType !== "release.updated"
}

async function openJobSubject(job: TriggerJob) {
  if (!canOpenSubject(job)) return
  openingJob.value = job.id
  try {
    const issue = await get<Issue>(`/issues/${encodeURIComponent(job.subjectCode as string)}`)
    if (issue) openIssue(issue)
    else await dialog.alert({ message: t("views.personalTriggers.job.subjectGone") })
  } catch {
    // The issue is gone or out of reach; the job row stays, since it is a record of what ran.
    await dialog.alert({ message: t("views.personalTriggers.job.subjectGone") })
  } finally {
    openingJob.value = null
  }
}

// The job's own failure line. The server writes machine codes for the endings it decides itself
// (job_expired/lease_expired, and `cancelled` on records made before cancels stopped writing one);
// a runner's message is free text and is shown as it came. A code that only restates the status
// chip is dropped — the row already says 취소됨.
function jobErrorLabel(job: TriggerJob) {
  const raw = job.error
  if (!raw || raw === job.status) return ""
  const key = `views.personalTriggers.job.reasons.${raw}`
  return te(key) ? t(key) : raw
}

// The fire result vocabulary the server writes (ok/cooldown/chain_limited/error/skipped). Anything
// else — an HTTP code from an older record — is shown as it came.
function fireStatusLabel(s?: string | null) {
  if (!s) return "—"
  const key = `views.personalTriggers.fireStatus.${s}`
  return te(key) ? t(key) : s
}

// ── Form ↔ API shape ──────────────────────────────────────────────────────
// The events list and the filter are both derived from the form. The owner condition is *not*
// written here: the server composes it at match time, so nothing the browser sends can remove it.

function buildEvents(f: FormState): string[] {
  if (f.subjectKind === "release") return ["release.updated"]
  if (f.when === "created") return ["issue.created"]
  if (f.when === "commented") return ["comment.added"]
  return ["issue.updated"]
}

function buildFilter(f: FormState): unknown {
  const leaves: any[] = []
  if (f.when === "status") {
    // A transition, not a state — see the design's §1.2.
    leaves.push({ "changes.status.to": f.statusTo })
  }
  if (f.subjectKind === "issue") {
    if (f.priorities.length) leaves.push({ "issue.priority": { $in: [...f.priorities] } })
    if (f.tag.trim()) leaves.push({ "issue.tags": { $contains: f.tag.trim() } })
  }
  if (!leaves.length) return null
  return leaves.length === 1 ? leaves[0] : { all: leaves }
}

function formFromTrigger(tr: PersonalTrigger): FormState {
  const f = blankForm()
  f.id = tr.id
  f.name = tr.name
  f.enabled = tr.enabled !== false
  f.subjectKind = tr.subjectKind
  f.projectIds = [...tr.projectIds]
  const filter: any = tr.filter
  const leaves = filter && Array.isArray(filter.all) ? filter.all : filter ? [filter] : []
  for (const leaf of leaves) {
    if (leaf?.["changes.status.to"]) { f.when = "status"; f.statusTo = leaf["changes.status.to"] }
    if (leaf?.["issue.priority"]?.$in) f.priorities = [...leaf["issue.priority"].$in]
    if (leaf?.["issue.tags"]?.$contains) f.tag = leaf["issue.tags"].$contains
  }
  if (tr.events.includes("issue.created")) f.when = "created"
  if (tr.events.includes("comment.added")) f.when = "commented"
  const a = tr.delivery.agent
  if (a) {
    f.runnerId = a.runnerId || ""
    f.model = a.model || ""
    f.permissionMode = a.permissionMode
    f.prompt = a.prompt
    f.cooldownHours = a.cooldownHours
    f.staleAfterHours = a.staleAfterHours
    f.continueSession = a.continueSession !== false
  }
  return f
}

function openCreate() {
  form.value = blankForm()
  formError.value = ""
  formOpen.value = true
}

function openEdit(tr: PersonalTrigger) {
  form.value = formFromTrigger(tr)
  formError.value = ""
  formOpen.value = true
}

// ESC, the overlay and the cancel button all go through one path, so a prompt somebody spent ten
// minutes on is not lost to a stray click outside the dialog. The snapshot is taken when it opens,
// so a form left exactly as it was found closes without asking.
const snapForm = () => JSON.stringify(form.value)
const formSnapshot = ref("")
watch(formOpen, (open) => { if (open) formSnapshot.value = snapForm() })
const { requestClose: requestCloseForm, zIndex: formZ } = useToggleModalDismiss(formOpen, {
  onClose: () => { formOpen.value = false },
  isDirty: () => formOpen.value && snapForm() !== formSnapshot.value,
})

// The two read-only dialogs have nothing to lose, but they still register on the modal stack so
// ESC closes the topmost one rather than whatever happens to be listening underneath.
const { requestClose: requestClosePreview, zIndex: previewZ } = useToggleModalDismiss(previewOpen, {
  onClose: () => { previewOpen.value = false },
})
const { requestClose: requestCloseDeliveries, zIndex: deliveriesZ } = useToggleModalDismiss(deliveriesOpen, {
  onClose: () => { deliveriesOpen.value = false },
})

async function save() {
  const f = form.value
  saving.value = true
  formError.value = ""
  const body = {
    name: f.name,
    enabled: f.enabled,
    projectIds: [...f.projectIds],
    events: buildEvents(f),
    filter: buildFilter(f),
    delivery: {
      kind: "agent",
      agent: {
        target: "local",
        prompt: f.prompt,
        runnerId: f.runnerId,
        model: f.model || null,
        permissionMode: f.permissionMode,
        cooldownHours: f.cooldownHours,
        staleAfterHours: f.staleAfterHours,
        continueSession: f.continueSession,
      },
    },
  }
  try {
    if (f.id) await store.updateTrigger(f.id, body)
    else await store.createTrigger(body)
    formOpen.value = false
  } catch (e: any) {
    formError.value = e?.message || String(e)
  } finally {
    saving.value = false
  }
}

async function toggleEnabled(tr: PersonalTrigger) {
  busy.value = tr.id
  try {
    await store.updateTrigger(tr.id, { enabled: !tr.enabled })
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t("views.triggers.saveError") })
  } finally {
    busy.value = null
  }
}

async function removeTrigger(tr: PersonalTrigger) {
  if (!(await dialog.confirm({ message: t("views.personalTriggers.confirmDelete", { name: tr.name }) }))) return
  busy.value = tr.id
  try {
    await store.deleteTrigger(tr.id)
  } catch (e: any) {
    await dialog.alert({ message: e?.message || String(e) })
  } finally {
    busy.value = null
  }
}

async function preview(tr: PersonalTrigger) {
  busy.value = tr.id
  try {
    const res = await store.previewPrompt(tr.id, { projectId: tr.projectIds[0] || "" })
    previewText.value = res.prompt
    previewUnresolved.value = res.unresolved || []
    previewOpen.value = true
  } catch (e: any) {
    await dialog.alert({ message: e?.message || String(e) })
  } finally {
    busy.value = null
  }
}

async function openDeliveries(tr: PersonalTrigger) {
  deliveries.value = []
  deliveriesOpen.value = true
  try {
    deliveries.value = await store.loadDeliveries(tr.id)
  } catch { /* the dialog shows the empty state */ }
}

async function refreshJobs() {
  await Promise.all([store.loadJobs().catch(() => {}), store.loadTriggerState()])
}

function skipLabel(jobId: string): string {
  const skip = store.skipReasonOf(jobId)
  if (!skip) return ""
  if (skip.reason === "no_subject") return t("views.personalTriggers.job.noSubject")
  return skip.prefix
    ? t("views.personalTriggers.job.noMappingFor", { prefix: skip.prefix })
    : t("views.personalTriggers.job.noMapping")
}

async function startNow(job: TriggerJob) {
  busyJob.value = job.id
  try {
    await store.startManually(job)
  } catch (e: any) {
    await dialog.alert({ message: e?.message || String(e) })
  } finally {
    busyJob.value = null
  }
}

async function cancel(job: TriggerJob) {
  busyJob.value = job.id
  try {
    await store.cancelJob(job.id)
  } catch (e: any) {
    await dialog.alert({ message: e?.message || String(e) })
  } finally {
    busyJob.value = null
  }
}

// IST-23. A job's status moves on another computer (the relay claims, runs and reports it), so the
// list read once on open goes stale — a job that already failed kept showing as queued. Refreshed
// quietly while the panel is open and visible.
const LIVE_REFRESH_MS = 15_000
let liveTimer: ReturnType<typeof setInterval> | null = null
onBeforeUnmount(() => {
  if (liveTimer) clearInterval(liveTimer)
  liveTimer = null
})

onMounted(async () => {
  liveTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return
    store.loadJobs(true).catch(() => {})
    store.loadTriggers(true).catch(() => {})
    store.loadTriggerState()
  }, LIVE_REFRESH_MS)
  // A relay target only answers for its capabilities when asked, and `canRunJobs` is read below.
  await targetStore.refresh()
  await Promise.all([
    store.loadTriggers().catch(() => {}),
    store.loadJobs().catch(() => {}),
    // Which queued jobs the target computer skipped, and why. Tolerant by itself.
    store.loadTriggerState(),
  ])
  if (focusJobId.value) {
    await nextTick()
    document.querySelector(`[data-job-id="${CSS.escape(focusJobId.value)}"]`)?.scrollIntoView({ block: "center" })
  }
  if (canRunJobs.value) {
    try {
      const found = await listRunners()
      // Only CLI runners can hold a resident session; an HTTP one has nowhere to run a shell.
      runners.value = found
        .filter((r) => r.kind === "cli")
        .map((r) => ({ id: r.id, label: r.name || r.id }))
    } catch { /* leave the picker empty; the field is still typed by hand elsewhere */ }
  }
})
</script>

<style scoped lang="scss">
/* The list/modal/form shell, kept identical to TriggerSettingsView's.
 *
 * Both tabs are the same screen, so they have to look the same — and a parent's scoped styles do
 * not reach a child component, which is why borrowing the class names alone left this panel
 * completely unstyled. The values below are copied from that view rather than re-invented; if one
 * side changes, change both. (Four settings views already carry this same block. It wants to be a
 * shared class — `.it-shell` in main.scss is the precedent — but that is a change of its own.) */
/* No height or overflow of its own: the page wrapper (.triggers-wrap) already scrolls, and a
 * second scroll container inside it gives the panel its own stray scrollbar. */
.pt-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.card-head { margin-bottom: var(--space-2); }
.card-title { margin: 0; }

.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.trigger-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.trigger-row {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
  display: grid;
  gap: 6px;
}

.trigger-row-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.trigger-name {
  font-size: var(--text-sm);
  color: var(--neutral-900);
  font-weight: 600;
}

.trigger-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--text-xs);

  .meta-label { color: var(--neutral-500); }
  .ts { color: var(--neutral-500); }
}

.trigger-row-actions {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: flex-end;
}

.btn-action {
  &.act-edit {
    background: transparent;
    color: var(--neutral-500);
    border-color: transparent;

    &:hover:not(:disabled) {
      background: var(--neutral-100);
      color: var(--neutral-800);
      border-color: transparent;
    }
  }

  &.act-delete {
    background: transparent;
    color: var(--danger-base);
    border-color: transparent;

    &:hover:not(:disabled) {
      background: var(--danger-light);
      color: var(--danger-base);
      border-color: transparent;
      filter: none;
    }
  }
}

.chip {
  font-size: var(--text-xs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-700);
  border: 1px solid var(--neutral-100);
  white-space: nowrap;

  &.all { color: var(--neutral-500); }
  &.pid { color: var(--neutral-800); }
  &.cond { color: var(--neutral-800); }
  &.subject { color: var(--neutral-600); }

  /* Same family as the org tab's webhook/email chips; agent is this tab's addition. */
  &.kind {
    font-weight: 600;

    &.kind-agent {
      color: var(--purple-dark);
      background: var(--purple-light);
      border: none;
    }
  }

  /* Permission mode is worn on the row because it is the one property worth seeing without
   * opening it: it says how much of the machine the rule can reach. */
  &.mode {
    font-weight: 600;
    border: none;

    &.mode-plan { background: var(--neutral-100); color: var(--neutral-600); }
    &.mode-acceptEdits { background: var(--info-light); color: var(--info-dark); }
    &.mode-dontAsk { background: var(--warning-light); color: var(--warning-dark); }
    &.mode-bypassPermissions { background: var(--danger-light); color: var(--danger-dark); }
  }

  &.job-queued { background: var(--neutral-100); color: var(--neutral-600); border: none; }
  &.job-claimed,
  &.job-running { background: var(--info-light); color: var(--info-dark); border: none; }
  &.job-waiting_permission { background: var(--warning-light); color: var(--warning-dark); border: none; }
  &.job-done,
  &.job-ok { background: var(--success-light); color: var(--success-dark); border: none; }
  &.job-failed,
  &.job-error { background: var(--danger-light); color: var(--danger-dark); border: none; }
  &.job-cancelling,
  &.job-cancelled,
  &.job-cooldown,
  &.job-chain_limited,
  &.job-skipped { background: var(--neutral-100); color: var(--neutral-500); border: none; }
}

.empty {
  color: var(--neutral-500);
  padding: var(--space-5);
  background: var(--neutral-50);
  border-radius: var(--radius-md);
}

.modal {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  width: min(640px, 100%);
  max-height: 90vh;
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-height: 0;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.modal-title {
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-900);
  margin: 0;
}

.modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
  margin: 0 calc(var(--space-5) * -1) calc(var(--space-5) * -1);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
}

.field-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 1px solid var(--neutral-50);
  padding: var(--space-3) var(--space-2) var(--space-2);

  &.two-col {
    flex-direction: row;
    gap: var(--space-3);

    >div {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
  }
}

.field-label {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  font-weight: 500;

  .required-mark {
    color: var(--danger-base);
    margin-left: 2px;
    font-weight: 700;
  }
}

.field-desc {
  display: block;
  margin: 2px 0 0;
  font-size: var(--text-xs);
  font-weight: 400;
  color: var(--neutral-500);
  line-height: 1.5;
}

.check-row {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-800);
  cursor: pointer;
}

.session-id {
  margin-left: var(--space-1);
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.error-text {
  font-size: var(--text-xs);
  color: var(--danger-base);
  margin: 2px 0 0;
}

.foot-enable {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-right: auto;
  cursor: pointer;
  user-select: none;

  input { position: absolute; opacity: 0; width: 0; height: 0; }
}

.foot-enable-track {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: var(--radius-full);
  background: var(--neutral-300);
  transition: background 0.15s;
  flex-shrink: 0;

  &::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--neutral-0);
    transition: transform 0.15s;
  }
}

.foot-enable input:checked + .foot-enable-track { background: var(--primary-500); }
.foot-enable input:checked + .foot-enable-track::after { transform: translateX(16px); }

.row-enable { margin-right: auto; }

/* ── this panel's own additions ── */

/* The counts that mean a person has to do something, kept above the list rather than inside it:
 * a job nobody notices is the failure this feature has to answer for. */
.pt-counters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}

.pt-counter {
  font-size: var(--text-xs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-600);
  border: 1px solid var(--neutral-100);

  &.warn { background: var(--warning-light); color: var(--warning-dark); border-color: transparent; }
  &.alert { background: var(--danger-light); color: var(--danger-dark); border-color: transparent; }
  &.stale { background: var(--neutral-100); color: var(--neutral-700); }
  &.hint { background: transparent; border-color: transparent; color: var(--neutral-500); }
}

.pt-jobs {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-xs);

  th,
  td {
    text-align: left;
    padding: var(--space-2);
    border-bottom: 1px solid var(--neutral-100);
    vertical-align: top;
  }

  th {
    font-weight: 500;
    color: var(--neutral-500);
  }

  code {
    font-family: var(--font-mono, monospace);
    color: var(--neutral-800);
  }

  .muted { color: var(--neutral-500); }
  .ts { color: var(--neutral-500); white-space: nowrap; }
  .job-error { margin-top: 4px; color: var(--danger-dark); word-break: break-all; }
}

/* Waiting jobs — the row itself is AgentRunRow; this is only what this list adds. */
.pt-job-list { list-style: none; margin: 0; padding: 0; }
.pt-job-list .job-actions { display: inline-flex; gap: 4px; flex-shrink: 0; cursor: default; }
.pt-job-list .session-id { font-family: var(--font-mono, monospace); }
.pt-job-list .warn { color: var(--warning-dark); }
.pt-job-list .job-error { font-size: var(--text-xs); color: var(--danger-dark); word-break: break-all; }

/* Chip multiselects, same as the organisation dialog's projects and events. */
.multibox {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.multibox-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.multi-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  font-size: var(--text-xs);
  cursor: pointer;
  user-select: none;

  input { margin: 0; }

  &.active {
    background: var(--primary-50);
    border-color: var(--primary-300);
    color: var(--primary-700);
  }

  /* Issue/release cannot change after creation, so the pair reads as settled rather than offered. */
  &.locked {
    cursor: default;
    opacity: 0.75;
  }
}

.multi-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.multibox-all {
  font-size: var(--text-xs);
  color: var(--neutral-700);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.cond-row {
  display: flex;
  gap: var(--space-2);
  align-items: center;

  .field { flex: 1; min-width: 0; }
}

/* The prompt is code-adjacent — it carries {{variables}} and paths, where a proportional font
 * makes a stray brace easy to miss. Same rule as the org dialog's template fields. */
.field-mono {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

/* Says why nothing is running. Sits above the list because it explains the list. */
.pt-notice {
  margin: 0 0 var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  font-size: var(--text-xs);
  color: var(--neutral-600);
  word-break: break-word;

  &.danger {
    background: var(--danger-light);
    border-color: transparent;
    color: var(--danger-dark);
  }
}

.mode-hint { white-space: pre-line; }
.danger-hint { color: var(--danger-dark); }

.preview-body {
  max-height: 50vh;
  overflow: auto;
  margin: 0;
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  padding: var(--space-3);
  font-size: var(--text-xs);
  white-space: pre-wrap;
  word-break: break-word;
}

/* Same breakpoint and same treatment as the org tab: on a phone the dialog is the screen, not a
 * card floating on it. Without this the two tabs would part ways at exactly the width where the
 * difference is most obvious. */
@media (max-width: 768px) {
  .modal-overlay {
    padding: 0;
  }

  .modal {
    width: 100%;
    max-width: 100%;
    max-height: 100vh;
    height: 100vh;
    border-radius: 0;
  }

  .trigger-row-actions .btn-action {
    padding: 4px 6px;
  }

  .trigger-row-actions .btn-action.icon-only {
    padding: 5px;
  }

  .field-row.two-col {
    flex-direction: column;
  }

  /* The waiting-work table stops being a table — five columns do not fit, and the row that needs
   * attention is the one that must stay readable. */
  .pt-jobs {
    display: block;

    thead { display: none; }

    tbody,
    tr,
    td { display: block; width: 100%; }

    tbody tr {
      background: var(--neutral-0);
      border: 1px solid var(--neutral-100);
      border-radius: var(--radius-md);
      padding: 10px 12px;
      margin-bottom: 8px;
    }

    tbody td {
      padding: 0 0 4px;
      border: none;
    }
  }
}
</style>
