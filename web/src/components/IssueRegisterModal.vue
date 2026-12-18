<template>
  <div :class="['ir-root', inline ? 'is-inline' : 'modal-overlay']" :style="{ zIndex }" @click.self="!inline && onCloseClick()">
    <div :class="['ir-shell', inline ? 'is-inline' : 'modal-content']" @click="closeAllMenus">
      <!-- Modal mode header (only when in register/edit modal mode) -->
      <div v-if="!inline" class="modal-header" v-drag-handle>
        <div class="modal-header-left">
          <input v-if="issue" v-model="form.code" class="issue-code-input" />
          <span class="header-label">{{
            issue
              ? t("views.issueRegisterModal.header.editIssue")
              : parentIssue
                ? t("views.issueRegisterModal.header.newSubIssue")
                : t("views.issueRegisterModal.header.newIssue")
          }}</span>
          <span v-if="parentIssue" class="header-parent" :title="`${parentIssue.code} ${parentIssue.title}`">{{ parentIssue.code }} {{ parentIssue.title }}</span>
        </div>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="onCloseClick()">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
        </button>
      </div>

      <form :class="['ir-form', inline ? 'inline-form' : 'modal-form']" @submit.prevent="handleSubmit" @dragover.prevent @dragenter="onDragEnter" @dragleave="onDragLeave" @drop.prevent="onDrop">
        <div :class="['ir-body', inline ? 'inline-body' : 'modal-form-body']">
          <div v-if="isDragging" class="drop-overlay">
            <svg fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="28" height="28" v-html="actionIcon('upload')"></svg>
            <span>{{ $t('views.issueRegister.dropFiles') }}</span>
          </div>

          <!-- The agent's warning, at the very top of the form (RLY-5-109): the button that raised it is
               in the header now, and a message below the title was out of sight of both. -->
          <p v-if="draftAvailable && draftError" class="ir-agent-error ir-agent-error-top" role="alert" data-test="agent-draft-error">{{ draftError }}</p>
          <!-- Above the title (RLY-5-111): the proposal is read against the fields it would replace,
               and the title is the first of them. -->
          <div v-if="draftAvailable && ((inline && !draftButtonInHost) || draftRunning || draftProposal || draftApplied)" class="ir-agent">
            <div v-if="(inline && !draftButtonInHost) || draftApplied" class="ir-agent-bar">
              <button v-if="inline && !draftButtonInHost" type="button" class="btn btn-sm btn-ghost" :disabled="draftRunning" :title="t('views.issueRegisterModal.agentDraft.hint')" data-test="agent-draft" @click="runDraft">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" :class="{ 'ir-agent-spin': draftRunning }" v-html="actionIcon(draftRunning ? 'refresh' : 'sparkles')"></svg>
                {{ draftRunning ? t('views.issueRegisterModal.agentDraft.running') : t('views.issueRegisterModal.agentDraft.button') }}
              </button>
              <span v-if="draftApplied && !draftProposal" class="ir-agent-note">
                {{ t('views.issueRegisterModal.agentDraft.applied') }}
                <button type="button" class="btn btn-xs btn-ghost" @click="undoDraft">{{ t('views.issueRegisterModal.agentDraft.undo') }}</button>
              </span>
            </div>
            <!-- The box opens the moment a run starts and says where it is (RLY-5-111): the wait is on a
                 model and can run to a minute, and a button that only greyed out said nothing. -->
            <div v-if="draftRunning || draftProposal" class="ir-agent-preview" :class="{ 'is-pending': draftRunning }" data-test="agent-draft-preview">
              <div class="ir-agent-preview-head">
                <span>{{ t('views.issueRegisterModal.agentDraft.previewTitle') }}</span>
                <span v-if="draftRunnerLabel" class="ir-agent-runner">{{ draftRunnerLabel }}</span>
              </div>
              <div v-if="draftRunning" class="ir-agent-status" role="status" data-test="agent-draft-status">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" class="ir-agent-spin" v-html="actionIcon('refresh')"></svg>
                <span>{{ draftStatusText }}</span>
              </div>
              <template v-else-if="draftProposal">
                <div class="ir-agent-preview-title">{{ draftProposal.title }}</div>
                <div class="markup-body ir-agent-preview-body" v-html="draftProposal.descriptionHtml"></div>
                <div class="ir-agent-actions">
                  <button type="button" class="btn btn-sm btn-primary" @click="applyDraft">{{ t('views.issueRegisterModal.agentDraft.apply') }}</button>
                  <button type="button" class="btn btn-sm btn-ghost" @click="discardDraft">{{ t('views.issueRegisterModal.agentDraft.discard') }}</button>
                </div>
              </template>
            </div>
          </div>
          <!-- 에이전트로 다듬기 sits right of the title it rewrites (IST-52). The inline form keeps its own
               copy above the editor. -->
          <div class="ir-title-row">
            <input v-model="form.title" type="text" required :placeholder="t('views.issueRegisterModal.titlePlaceholder')" class="title-input" />
            <button
              v-if="!inline && draftAvailable"
              type="button"
              class="btn btn-sm btn-ghost ir-agent-title-btn"
              :disabled="draftRunning"
              :title="t('views.issueRegisterModal.agentDraft.hint')"
              data-test="agent-draft"
              @click="runDraft"
            >
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" :class="{ 'ir-agent-spin': draftRunning }" v-html="actionIcon(draftRunning ? 'refresh' : 'sparkles')"></svg>
              {{ draftRunning ? t('views.issueRegisterModal.agentDraft.running') : t('views.issueRegisterModal.agentDraft.button') }}
            </button>
          </div>
          <!-- IST-15: the server moves leading [prefix] markers into tags; show that before saving. -->
          <p v-if="titlePrefixTags.length" class="m-0 mt-1 text-xs text-neutral-500" data-test="title-prefix-tags">
            {{ t("views.issueRegisterModal.titlePrefixTags", { tags: titlePrefixTags.join(", ") }) }}
          </p>

          <!-- 에이전트로 다듬기 (RLY-5-106): the project's runner rewrites the draft for its issue type.
               A proposal, not an edit — the form changes only on 적용, and 되돌리기 undoes that once. -->
          <div class="editor-grow">
            <RichEditor ref="editorRef" v-model="form.description" :placeholder="t('views.issueRegisterModal.descriptionPlaceholder')" :assignees="projectAssignees" />
          </div>

          <!-- Resolution note — progress/completion detail, kept out of the body so its format stays stable.
               Folded away until it has content or the status is a done-category one. -->
          <div class="ir-resolution">
            <button type="button" class="ir-res-toggle" @click="resolutionOpen = !resolutionOpen">
              <svg class="ir-res-chev" :class="{ 'is-collapsed': !resolutionOpen }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
              <span class="ir-res-label">{{ t('issue.resolutionNote') }}</span>
              <span v-if="!resolutionOpen && hasResolutionNote" class="ir-res-dot" aria-hidden="true"></span>
            </button>
            <RichEditor v-show="resolutionOpen" ref="resolutionEditorRef" v-model="form.resolutionNote" :placeholder="t('views.issueRegisterModal.resolutionPlaceholder')" :assignees="projectAssignees" />
          </div>

          <!-- attachments -->
          <AttachmentPicker
            ref="attachmentPickerRef"
            v-model:pending-files="pendingFiles"
            v-model:deleted-ids="deletedAttachmentIds"
            :attachments="props.issue?.attachments || []"
            :issue-id="props.issue?.id || ''"
            :max-file-mb="maxFileMb"
          />
          <div v-if="pendingError" class="fa-error">{{ pendingError }}</div>

          <div class="divider"></div>

          <div class="props">
            <div class="props-grid">
            <!-- project -->
            <div class="prop-row is-wide">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.project") }}</span>
              <div class="prop-value">
                <ProjectPicker v-model="form.projectId" :projects="issueStore.userProjects" :disabled="!!parentIssue" />
              </div>
            </div>

            <!-- status -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.status") }}</span>
              <div class="prop-value">
                <HeaderFilter :model-value="form.status" @update:model-value="(v) => onStatusSelect(v)" :open="openMenu === 'status'" @update:open="(v) => { openMenu = v ? 'status' : null; }" :options="statusHFOptions" :search-placeholder="t('views.headerFilter.searchPlaceholder')" :title="t('views.issueRegisterModal.label.status')">
                  <template #trigger="{ toggle: tg }">
                    <button type="button" class="pill pill-lg" :class="statusToneMap[form.status]" @click.stop="tg">
                      <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[form.status] || '' }" v-html="statusCatIcon(form.status)"></svg>
                      {{ statusLabelMap[form.status] }}
                      <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                  </template>
                  <template #item="{ opt }">
                    <span class="pill" :style="statusHexMap[opt.value] ? { background: statusHexMap[opt.value] + '18', color: statusHexMap[opt.value] } : {}">
                      <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="statusCatIcon(opt.value)"></svg>
                      {{ opt.label }}
                    </span>
                  </template>
                </HeaderFilter>
              </div>
            </div>

            <!-- resolution (해결상태) — how the issue ended, a separate axis from status.
                 Hidden when the org has configured no options (then the required-on-done rule is off too). -->
            <div v-if="showResolutionRow" class="prop-row">
              <span class="prop-label">
                {{ t("issue.resolution") }}
                <span v-if="resolutionRequired" class="prop-required" :title="t('views.issueRegisterModal.resolutionRequired')">*</span>
              </span>
              <div class="prop-value">
                <HeaderFilter :model-value="form.resolution" @update:model-value="(v) => onResolutionSelect(v)" :open="openMenu === 'resolution'" @update:open="(v) => { openMenu = v ? 'resolution' : null; }" :options="resolutionHFOptions" :searchable="false" :title="t('issue.resolution')">
                  <template #trigger="{ toggle: tg }">
                    <button type="button" class="pill pill-lg" :class="{ 'is-unset': !form.resolution, 'is-missing': resolutionRequired && !form.resolution }" :style="form.resolution && resolutionHexMap[form.resolution] ? { background: resolutionHexMap[form.resolution] + '18', color: resolutionHexMap[form.resolution] } : {}" @click.stop="tg">
                      {{ form.resolution ? resolutionLabelMap[form.resolution] : t('views.issueRegisterModal.resolutionUnset') }}
                      <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                  </template>
                  <template #item="{ opt }">
                    <span class="pill" :style="resolutionHexMap[opt.value] ? { background: resolutionHexMap[opt.value] + '18', color: resolutionHexMap[opt.value] } : {}">
                      {{ opt.label }}
                    </span>
                  </template>
                </HeaderFilter>
              </div>
            </div>

            <!-- priority -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.priority") }}</span>
              <div class="prop-value">
                <HeaderFilter :model-value="form.priority" @update:model-value="(v) => onPrioritySelect(v)" :open="openMenu === 'priority'" @update:open="(v) => { openMenu = v ? 'priority' : null; }" :options="priorityHFOptions" :searchable="false" :title="t('views.issueRegisterModal.label.priority')">
                  <template #trigger="{ toggle: tg }">
                    <button type="button" class="pill pill-lg" :class="priorityToneMap[form.priority]" @click.stop="tg">
                      <span class="prio-icon" v-html="priorityIcon(form.priority)"></span>{{ priorityLabelMap[form.priority] }}
                      <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                  </template>
                  <template #item="{ opt }">
                    <span class="pill prio-pill" :class="opt.tone"><span class="prio-icon" v-html="priorityIcon(opt.value)"></span>{{ opt.label }}</span>
                  </template>
                </HeaderFilter>
              </div>
            </div>

            <!-- type -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.type") }}</span>
              <div class="prop-value">
                <HeaderFilter :model-value="form.type" @update:model-value="(v) => onTypeSelect(v)" :open="openMenu === 'type'" @update:open="(v) => { openMenu = v ? 'type' : null; }" :options="typeHFOptions" :searchable="false" :title="t('views.issueRegisterModal.label.type')">
                  <template #trigger="{ toggle: tg }">
                    <button type="button" class="pill pill-lg" :style="typeHexMap[form.type] ? { background: typeHexMap[form.type] + '18', color: typeHexMap[form.type] } : {}" @click.stop="tg">
                      <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: typeHexMap[form.type] || '' }" v-html="typeIcon(form.type)"></svg>
                      {{ typeLabelMap[form.type] }}
                      <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                  </template>
                  <template #item="{ opt }">
                    <span class="pill" :style="typeHexMap[opt.value] ? { background: typeHexMap[opt.value] + '18', color: typeHexMap[opt.value] } : {}">
                      <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="typeIcon(opt.value)"></svg>
                      {{ opt.label }}
                    </span>
                  </template>
                </HeaderFilter>
              </div>
            </div>

            <!-- assignee -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.assignee") }}</span>
              <div class="prop-value">
                <AssigneeSelect v-model="form.assigneeIds" :placeholder="t('views.issueRegisterModal.placeholder.assignee')" multiple :assignees="projectAssignees" />
                <button v-if="!form.assigneeIds.length && issueStore.currentAssignee" type="button" class="btn-assign-me" @click="form.assigneeIds = [issueStore.currentAssignee!.id]">
                  {{ t("views.issueRegisterModal.actions.assignSelf") }}
                </button>
                <button v-else-if="form.assigneeIds.length && issueStore.currentAssignee && !form.assigneeIds.includes(issueStore.currentAssignee.id)" type="button" class="btn-assign-me" @click="form.assigneeIds = [...form.assigneeIds, issueStore.currentAssignee!.id]">
                  {{ t("views.issueRegisterModal.actions.addSelf") }}
                </button>
              </div>
            </div>

            <!-- assignee workload (IST-59): one compact card per selected assignee, indented to the value column -->
            <div v-if="form.assigneeIds.length" class="flex flex-col gap-1 pb-1 pl-[80px] text-xs" :aria-label="t('views.issueRegisterModal.workload.title')">
              <LoadingInline v-if="workloadLoading && form.assigneeIds.some((id) => !workload[id])" :label="t('views.issueRegisterModal.workload.loading')" />
              <span v-else-if="workloadError" class="text-neutral-500">{{ t("views.issueRegisterModal.workload.loadFailed") }}</span>
              <template v-for="uid in form.assigneeIds" :key="uid">
                <div v-if="workload[uid]" class="rounded-md border border-solid border-neutral-200 bg-neutral-25 overflow-hidden">
                  <div class="flex items-center gap-3 px-3 py-[6px] min-w-0">
                    <span v-if="form.assigneeIds.length > 1" class="flex items-center gap-[6px] min-w-0 max-w-[140px] shrink-0">
                      <UserAvatar :id="uid" :name="workloadAssignee(uid).name" :color="workloadAssignee(uid).color" :team-id="workloadAssignee(uid).teamId" :size="16" />
                      <span class="truncate font-medium text-neutral-800">{{ workloadAssignee(uid).name }}</span>
                    </span>
                    <span class="flex items-center flex-wrap gap-x-3 gap-y-[2px] flex-1 min-w-0">
                      <span v-for="m in workloadMetrics(workload[uid]!)" :key="m.key" class="inline-flex items-baseline gap-1 whitespace-nowrap">
                        <span class="text-neutral-500">{{ t(`views.issueRegisterModal.workload.${m.key}`) }}</span>
                        <span class="tabular-nums font-semibold" :class="m.tone">{{ m.value }}</span>
                      </span>
                    </span>
                    <button
                      v-if="workload[uid]!.inProgressItems.length"
                      type="button"
                      class="shrink-0 inline-flex items-center gap-1 border-0 bg-transparent p-0 [font:inherit] text-primary-600 cursor-pointer"
                      :aria-expanded="!!workloadOpen[uid]"
                      @click="workloadOpen[uid] = !workloadOpen[uid]"
                    >
                      {{ workloadOpen[uid] ? t("views.issueRegisterModal.workload.hideItems") : t("views.issueRegisterModal.workload.showItems") }}
                      <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon(workloadOpen[uid] ? 'chevron-up' : 'chevron-down')"></svg>
                    </button>
                  </div>
                  <ul v-if="workloadOpen[uid] && workload[uid]!.inProgressItems.length" class="m-0 px-3 py-[6px] list-none flex flex-col gap-1 border-0 border-t border-solid border-neutral-200 bg-neutral-0">
                    <li v-for="it in workload[uid]!.inProgressItems" :key="it.id" class="grid grid-cols-[auto_1fr_auto] items-center gap-3 min-w-0">
                      <span class="font-mono text-neutral-500">{{ it.code }}</span>
                      <span class="min-w-0 truncate text-neutral-700" :title="it.title">{{ it.title }}</span>
                      <span class="tabular-nums" :class="it.endDate ? 'text-neutral-600' : 'text-neutral-400'">{{ it.endDate || t("views.issueRegisterModal.workload.noEndDate") }}</span>
                    </li>
                  </ul>
                </div>
              </template>
            </div>

            <!-- reporter -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.reporter") }}</span>
              <div class="prop-value">
                <AssigneeSelect v-model="form.reporterId" :placeholder="t('views.issueRegisterModal.placeholder.reporter')" :assignees="projectAssignees" />
              </div>
            </div>

            <!-- participants -->
            <div class="prop-row is-wide">
              <span class="prop-label">{{ t("views.issueDetailModal.watchers") }}</span>
              <div class="prop-value">
                <AssigneeSelect v-model="form.watcherIds" :placeholder="t('views.issueDetailModal.watchers')" multiple :assignees="projectAssignees" />
                <button v-if="issueStore.currentAssignee && !form.watcherIds.includes(issueStore.currentAssignee.id)" type="button" class="btn-assign-me" @click="form.watcherIds = [...form.watcherIds, issueStore.currentAssignee!.id]">
                  {{ t("views.issueDetailModal.watch") }}
                </button>
                <button v-else-if="issueStore.currentAssignee && form.watcherIds.includes(issueStore.currentAssignee.id)" type="button" class="btn-assign-me" @click="form.watcherIds = form.watcherIds.filter((id: string) => id !== issueStore.currentAssignee!.id)">
                  {{ t("views.issueDetailModal.unwatch") }}
                </button>
              </div>
            </div>

            <!-- due date -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.period") }}</span>
              <div class="prop-dates">
                <DateField v-model="form.startDate" compact />
                <span class="date-sep">—</span>
                <DateField v-model="form.endDate" :min-date="form.startDate" compact />
              </div>
            </div>

            <!-- work time (IST-64): "1d 4h", 1d = 8h -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.workTime") }}</span>
              <div class="prop-value is-input">
                <input v-model="form.workTime" type="text" :placeholder="t('views.issueRegisterModal.placeholder.workTimeHint')" class="work-time-input" />
              </div>
            </div>

            <!-- release -->
            <div class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.release") }}</span>
              <div class="prop-value is-input">
                <button type="button" class="value-btn" @click.stop="toggle('release')">
                  <span v-if="selectedRelease">{{ selectedRelease.code }} — {{ selectedRelease.title }}</span>
                  <span v-else class="placeholder">{{ t("views.issueRegisterModal.placeholder.none") }}</span>
                  <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                </button>
                <div v-if="openMenu === 'release'" class="dropdown" @click.stop>
                  <button type="button" class="dropdown-item" :class="{ selected: !form.releaseId }" @click="form.releaseId = ''; openMenu = null;">
                    {{ t("views.issueRegisterModal.placeholder.none") }}
                  </button>
                  <button v-for="r in plannedReleases" :key="r.id" type="button" class="dropdown-item" :class="{ selected: form.releaseId === r.id }" @click="form.releaseId = r.id; openMenu = null;">
                    {{ r.code }} — {{ r.title }}
                  </button>
                </div>
              </div>
            </div>

            <!-- tags -->
            <div class="prop-row is-wide">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.tags") }}</span>
              <div class="tag-field">
                <div class="tag-input-row">
                  <input v-model="tagsInput" type="text" :placeholder="t('views.issueRegisterModal.placeholder.tagsHint')" class="tag-input" />
                  <svg class="tag-chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                </div>
                <div v-if="tagSuggestions.length" class="tag-suggest">
                  <button v-for="t in tagSuggestions" :key="t" type="button" class="tag-suggest-chip" @click="addTag(t)">{{ t }}</button>
                </div>
              </div>
            </div>

            <!-- created at (edit mode only) -->
            <div v-if="issue?.createdAt" class="prop-row">
              <span class="prop-label">{{ t("views.issueRegisterModal.label.createdAt") }}</span>
              <span class="prop-value-ro">{{ formatDateTime(issue.createdAt) }}</span>
            </div>
            </div>
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-text" @click="onCancelClick()">
            {{ t("common.cancel") }}
          </button>
          <button type="submit" class="btn btn-primary" :disabled="submitting">
            <!-- IST-99: the label stays put while saving; only the icon slot turns into the spinner. -->
            <BusySlot :state="submitting"><svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('save')"></svg></BusySlot>
            {{ issue ? t("common.save") : t("views.issueRegisterModal.actions.submitNew") }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useIssueStore } from "@/stores/issueStore";
import { useAuthStore } from "@/stores/authStore";
import type {
  Issue,
  IssueStatus,
  IssuePriority,
  IssueType,
  UserWorkload,
} from "@/types/issue";
import {
  statusLabelMap,
  statusHexMap,
  priorityLabelMap,
  typeLabelMap,
  statusToneMap,
  priorityToneMap,
  statusCatIcon,
  typeIcon,
  typeHexMap,
  priorityIcon,
  toIdList,
  getStatusCategory,
  resolutionLabelMap,
  resolutionHexMap,
} from "@/utils/issue";
import { actionIcon } from "@/utils/uiIcons";
import { formatWorkTime, parseWorkTime, DEFAULT_WORK_MINUTES, MAX_WORK_MINUTES } from "@/utils/workTime";
import { useWorkloadCheck, type WorkloadOutcome } from "@/composables/useWorkloadCheck";
import AttachmentPicker from "@/components/AttachmentPicker.vue";
import RichEditor from "@/components/RichEditor.vue";
import AssigneeSelect from "@/components/AssigneeSelect.vue";
import ProjectPicker from "@/components/ProjectPicker.vue";

import HeaderFilter from "@/components/HeaderFilter.vue";
import DateField from "@/components/DateField.vue";
import LoadingInline from "@/components/LoadingInline.vue";
import UserAvatar from "@/components/UserAvatar.vue";
import BusySlot from "@/components/BusySlot.vue";
import { useDialog } from "@/stores/dialogStore";
import { useModalDismiss } from "@/composables/useModalDismiss";
import { useIssueDraftAgent } from "@/composables/useIssueDraftAgent";

const dialog = useDialog();

const editorRef = ref<{ flushImages: () => Promise<string[]>; takeImageClaims: () => Record<string, string> } | null>(null);
const resolutionEditorRef = ref<{ flushImages: () => Promise<string[]>; takeImageClaims: () => Record<string, string> } | null>(null);

const { t } = useI18n();

const props = defineProps<{
  issue?: Issue | null;
  defaultProjectId?: string;
  defaultReleaseId?: string;
  inline?: boolean;
  parentIssue?: Issue | null;
  /**
   * The host draws 에이전트로 다듬기 in its own header (RLY-5-107), so this form does not draw a
   * second one. The proposal, the error and 되돌리기 stay here: they belong beside the fields.
   */
  draftButtonInHost?: boolean;
  /** Create mode only: initial title and plain-text description (quick chat's /write). */
  defaultTitle?: string;
  defaultDescription?: string;
  /** Create mode only: initial assignees (the new-issue page's `?assignee=me`). */
  defaultAssigneeIds?: string[];
}>();
const emit = defineEmits<{
  close: [];
  save: [
    payload: Omit<Issue, "id" | "code" | "createdAt" | "updatedAt">,
    id?: string
  ];
}>();

const issueStore = useIssueStore();
const authStore = useAuthStore();
const openMenu = ref<string | null>(null);

const toggle = (menu: string) => {
  openMenu.value = openMenu.value === menu ? null : menu;
};
const closeAllMenus = () => {
  openMenu.value = null;
};

function formatDateTime(ts?: string | null): string {
  if (!ts) return "";
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return ts;
    return d.toLocaleString();
  } catch {
    return ts;
  }
}

const form = ref({
  code: props.issue?.code ?? "",
  title: props.issue?.title ?? "",
  description: props.issue?.description ?? "",
  resolutionNote: props.issue?.resolutionNote ?? "",
  resolution: props.issue?.resolution ?? "",
  startDate: props.issue?.startDate ?? "",
  endDate: props.issue?.endDate ?? "",
  assigneeIds: (props.issue?.assigneeIds && props.issue.assigneeIds.length
    ? props.issue.assigneeIds
    : props.issue?.assigneeId
      ? [props.issue.assigneeId]
      : props.issue
        ? []
        : [...(props.defaultAssigneeIds ?? [])]) as string[],
  projectId:
    props.parentIssue?.projectId ??
    props.issue?.projectId ??
    props.defaultProjectId ??
    issueStore.userProjects[0]?.id ??
    "",
  type: (props.issue?.type ?? "task") as IssueType,
  priority: (props.issue?.priority ?? "medium") as IssuePriority,
  status: (props.issue?.status ?? "backlog") as IssueStatus,
  progress: props.issue?.progress ?? 0,
  estimatePoints: props.issue?.estimatePoints ?? 3,
  // New issues start at 1d; an existing issue saved before IST-64 has none and stays blank.
  workTime: props.issue ? formatWorkTime(props.issue.workMinutes) : formatWorkTime(DEFAULT_WORK_MINUTES),
  reporterId: props.issue?.reporterId ?? authStore.currentUser?.userId ?? "",
  // Prune unresolvable watchers: drop unknown ids, but only once assignees have loaded.
  // (The AssigneeSelect dropdown has no entry for them, so they can't be removed by hand — hence
  // this automatic cleanup when an edit is saved.)
  watcherIds: toIdList((props.issue as any)?.watcherIds).filter(
    (id) => !issueStore.assignees.length || !!issueStore.getAssigneeById(id)
  ),
  releaseId: props.issue?.releaseId ?? props.defaultReleaseId ?? "",
});

// Workload of the selected assignees (IST-59). Refetched 300ms after assignees or dates settle;
// the issue being edited is excluded so it does not count against its own assignees.
const workload = ref<Record<string, UserWorkload>>({});
const workloadLoading = ref(false);
const workloadError = ref(false);
const workloadOpen = ref<Record<string, boolean>>({});
let workloadTimer: ReturnType<typeof setTimeout> | null = null;
let workloadSeq = 0;
const workloadAssignee = (uid: string) => {
  const a = issueStore.assignees.find((x) => x.id === uid);
  return { name: a?.name || workload.value[uid]?.name || uid, color: a?.color, teamId: a?.teamId || "" };
};
// Summary chips for one assignee: zeros are dimmed so the non-zero counts stand out.
function workloadMetrics(w: UserWorkload) {
  const tone = (n: number, hot = "") => (n > 0 ? hot || "text-neutral-800" : "text-neutral-400");
  const list = [
    { key: "inProgress", value: w.inProgress, tone: tone(w.inProgress) },
    { key: "open", value: w.open, tone: tone(w.open) },
    { key: "overdue", value: w.overdue, tone: tone(w.overdue, "text-danger") },
    { key: "dueSoon", value: w.dueSoon, tone: tone(w.dueSoon, "text-warning-dark") },
  ];
  if (w.overlapping !== null) list.push({ key: "overlapping", value: w.overlapping, tone: tone(w.overlapping, "text-warning-dark") });
  return list;
}
async function loadAssigneeWorkload() {
  const seq = ++workloadSeq;
  const userIds = [...form.value.assigneeIds];
  if (!userIds.length) {
    workloadLoading.value = false;
    return;
  }
  workloadLoading.value = true;
  workloadError.value = false;
  try {
    const res = await issueStore.loadWorkload({
      userIds,
      from: form.value.startDate || undefined,
      to: form.value.endDate || undefined,
      excludeIssueId: props.issue?.id,
    });
    if (seq !== workloadSeq) return;
    workload.value = Object.fromEntries(res.users.map((u) => [u.userId, u]));
  } catch {
    if (seq === workloadSeq) workloadError.value = true;
  } finally {
    if (seq === workloadSeq) workloadLoading.value = false;
  }
}
watch(
  () => [form.value.assigneeIds.join(","), form.value.startDate, form.value.endDate],
  () => {
    if (workloadTimer) clearTimeout(workloadTimer);
    workloadTimer = setTimeout(loadAssigneeWorkload, 300);
  },
  { immediate: true }
);
onBeforeUnmount(() => {
  if (workloadTimer) clearTimeout(workloadTimer);
});

// Resolution note: strip tags to tell "has content" from an empty editor's <p></p>.
const hasResolutionNote = computed(() =>
  !!form.value.resolutionNote.replace(/<[^>]+>/g, "").trim()
);
// Open on load when there is already a note or the issue sits in a done-category status;
// once opened by hand it stays open (the watcher only expands, never collapses).
const resolutionOpen = ref(
  !!props.issue?.resolutionNote || getStatusCategory(props.issue?.status ?? "") === "done"
);
watch(
  () => form.value.status,
  (st) => { if (getStatusCategory(st) === "done") resolutionOpen.value = true; }
);

// Resolution (해결상태): required once the status is a done-category one, mirroring the server rule.
// "미지정" stays selectable so a resolution can be cleared while the issue is still open.
const resolutionHFOptions = computed(() => [
  { value: "", label: t("views.issueRegisterModal.resolutionUnset") },
  ...issueStore.resolutionOptions.map((r) => ({ value: r, label: resolutionLabelMap[r] || r })),
]);
// CRM projects are exempt — their crm_* statuses plus 처리방법/원인 already carry the outcome.
const isCrmForm = computed(
  () => issueStore.getProjectById(form.value.projectId)?.template === "crm"
);
const showResolutionRow = computed(
  () => !isCrmForm.value && issueStore.resolutionOptions.length > 0
);
const resolutionRequired = computed(
  () => showResolutionRow.value && getStatusCategory(form.value.status) === "done"
);
const onResolutionSelect = (v: string | string[]) => {
  if (typeof v === "string") form.value.resolution = v;
};

const priorityHFOptions = computed(() =>
  issueStore.priorityOptions.map((p) => ({
    value: p,
    label: priorityLabelMap[p] || p,
    tone: priorityToneMap[p],
  }))
);
const statusHFOptions = computed(() =>
  // The regular issue create/edit form — CRM-only statuses (crm_ prefix) are excluded, since CRM
  // tickets use CrmTicketFormModal.
  (issueStore.statusOptions as string[])
    .filter((s) => !s.startsWith("crm_"))
    .map((s) => ({
      value: s,
      label: statusLabelMap[s] || s,
    }))
);
const typeHFOptions = computed(() =>
  issueStore.typeOptions.map((ty) => ({
    value: ty,
    label: typeLabelMap[ty] || ty,
  }))
);
const onPrioritySelect = (v: string | string[]) => {
  if (typeof v === "string") form.value.priority = v as IssuePriority;
};
const onStatusSelect = (v: string | string[]) => {
  if (typeof v === "string") form.value.status = v as IssueStatus;
};
const onTypeSelect = (v: string | string[]) => {
  if (typeof v === "string") form.value.type = v as IssueType;
};

const tagsInput = ref(props.issue?.tags?.join(", ") ?? "");

// ── auto-save new issue draft to localStorage ──
// (edit mode is not saved: server data is the source of truth; attachments excluded: not serializable.)
// key is the same regardless of entry context (sidebar/issue list) — only branched by whether it is a sub-issue.
const DRAFT_KEY = !props.issue
  ? (props.parentIssue?.id ? `it-new-issue-draft:parent:${props.parentIssue.id}` : "it-new-issue-draft")
  : "";
if (DRAFT_KEY) {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved && typeof saved === "object") {
        if (saved.form && typeof saved.form === "object") {
          form.value = { ...form.value, ...saved.form };
        }
        if (typeof saved.tagsInput === "string") tagsInput.value = saved.tagsInput;
      }
    }
  } catch { /* ignore */ }
}

// The baseline has to be taken after the draft is restored, or "restored but otherwise untouched"
// would be misread as dirty.
const _initialFormJson = JSON.stringify(form.value);
const _initialTagsInput = tagsInput.value;
let _draftSaveTimer: number | null = null;
function _scheduleDraftSave() {
  if (!DRAFT_KEY) return;
  if (_draftSaveTimer !== null) window.clearTimeout(_draftSaveTimer);
  _draftSaveTimer = window.setTimeout(() => {
    try {
      const empty = !form.value.title && !form.value.description && !tagsInput.value &&
        form.value.assigneeIds.length === 0 && !form.value.startDate && !form.value.endDate;
      if (empty) {
        localStorage.removeItem(DRAFT_KEY);
      } else {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: form.value, tagsInput: tagsInput.value }));
      }
    } catch { /* ignore quota */ }
  }, 400);
}
function clearDraft() {
  if (!DRAFT_KEY) return;
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
}
if (DRAFT_KEY) {
  watch(form, _scheduleDraftSave, { deep: true });
  watch(tagsInput, _scheduleDraftSave);
}
// Prefill wins over a restored draft and is applied after the baseline, so the form counts as
// edited (leave guard) and the draft autosave picks it up.
if (!props.issue && props.defaultTitle) form.value.title = props.defaultTitle;
if (!props.issue && props.defaultDescription) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  form.value.description = props.defaultDescription
    .split(/\n/)
    .map((line) => `<p>${esc(line)}</p>`)
    .join("");
}

// ── tag combobox ──
const allTags = ref<string[]>([]);
onMounted(async () => {
  // In create mode, if the default project is empty — meta load timing, a global create, … — fall
  // back to the first accessible project. This prevents a save failing on a missing projectId
  // ("projectId is required").
  if (!props.issue && !form.value.projectId) {
    form.value.projectId = issueStore.userProjects[0]?.id || issueStore.projects[0]?.id || "";
  }
  // If a restored draft's projectId is no longer an accessible project — deleted, archived, or
  // restored after an org switch because the draft key isn't org-scoped — clear it and make the
  // user pick again. Left alone, the screen would look like a project is selected and the save
  // would fail only as a server 403.
  // Skip this while the list hasn't loaded yet (length 0), so we don't misjudge.
  if (!props.issue && form.value.projectId) {
    const accessible = issueStore.userProjects.length ? issueStore.userProjects : issueStore.projects;
    if (accessible.length && !accessible.some((p) => p.id === form.value.projectId)) {
      form.value.projectId = "";
      dialog.alert({ message: t("views.issueRegisterModal.errors.draftProjectMissing") });
    }
  }
  try {
    allTags.value = await issueStore.loadTags();
  } catch {
    /* ignore */
  }
});

// ESC/overlay/cancel/X close — as a non-inline modal it registers in modalStack and confirms when
// dirty. In inline mode (side panel or detail modal editing) the host owns ESC and dirty handling,
// so this only emits close.
// Closing while dirty during a new-issue draft (DRAFT_KEY present) raises a three-way prompt:
// keep editing / save draft / discard and leave.
const { requestClose, zIndex } = useModalDismiss({
  onClose: () => emit("close"),
  onDiscard: () => clearDraft(),
  isDirty: () => isDirtyNow(),
  enabled: () => !props.inline,
  extra: DRAFT_KEY
    ? {
        label: t("common.saveDraft"),
        onExtra: () => {
          try {
            localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: form.value, tagsInput: tagsInput.value }));
          } catch { /* ignore quota */ }
        },
      }
    : undefined,
});
const onCloseClick = () => {
  if (props.inline) emit("close");
  else void requestClose();
};
const onCancelClick = () => {
  if (props.inline) {
    clearDraft();
    emit("close");
  } else {
    void requestClose();
  }
};

// Mirrors splitTitlePrefixTags in api issueManagerService (IST-15): leading [prefix] markers only,
// and nothing when the title would be left empty.
const titlePrefixTags = computed(() => {
  let rest = form.value.title || "";
  const tags: string[] = [];
  let m: RegExpMatchArray | null;
  while ((m = rest.match(/^\s*\[([^[\]]*)\]/))) {
    const tag = (m[1] ?? "").trim();
    if (tag) tags.push(tag);
    rest = rest.slice(m[0].length);
  }
  if (!rest.trim()) return [];
  return [...new Set(tags)];
});

const parseTagsInput = () => tagsInput.value.split(",").map((s) => s.trim());
const currentTagSet = computed(() => new Set(parseTagsInput().filter(Boolean)));
const currentPartial = computed(() => {
  const parts = parseTagsInput();
  const last = parts[parts.length - 1] || "";
  return tagsInput.value.endsWith(",") ? "" : last.toLowerCase();
});
const tagSuggestions = computed(() => {
  const used = currentTagSet.value;
  const partial = currentPartial.value;
  // Hide only the already-selected tags; everything else stays listed, so the list survives typing
  // and selecting and you can keep picking.
  const list = allTags.value.filter((t) => !used.has(t) || t.toLowerCase() === partial);
  // With text being typed, matching tags are only sorted to the front — the list isn't narrowed.
  const ordered = partial
    ? [...list].sort(
        (a, b) =>
          (a.toLowerCase().includes(partial) ? 0 : 1) -
          (b.toLowerCase().includes(partial) ? 0 : 1)
      )
    : list;
  return ordered.slice(0, 30);
});
const addTag = (t: string) => {
  const parts = parseTagsInput();
  // remove the trailing partial ONLY if the user is currently typing it.
  // When editing an existing issue, tagsInput loads as "tagA, tagB" with no trailing comma — so if
  // the last part is already a known tag (present in allTags) it's a committed tag, not a partial
  // one, and must not be popped.
  const lastPart = parts[parts.length - 1];
  if (
    parts.length &&
    !tagsInput.value.endsWith(",") &&
    lastPart &&
    !allTags.value.includes(lastPart)
  ) {
    parts.pop();
  }
  const filtered = parts.filter(Boolean);
  if (!filtered.includes(t)) filtered.push(t);
  tagsInput.value = filtered.join(", ") + ", ";
};

// ── attachments (staged in the picker, applied on save) ──
const pendingFiles = ref<File[]>([]);
const {
  available: draftAvailable,
  running: draftRunning,
  phase: draftPhase,
  imagesDone: draftImagesDone,
  imagesTotal: draftImagesTotal,
  elapsed: draftElapsed,
  error: draftError,
  proposal: draftProposal,
  runnerLabel: draftRunnerLabel,
  applied: draftApplied,
  run: runDraft,
  apply: applyDraft,
  undo: undoDraft,
  discard: discardDraft,
} = useIssueDraftAgent(form, pendingFiles);
const draftStatusText = computed(() => {
  const k = "views.issueRegisterModal.agentDraft.phase";
  if (draftPhase.value === "images") return t(`${k}.images`, { done: draftImagesDone.value, total: draftImagesTotal.value });
  if (draftPhase.value === "asking") return t(`${k}.asking`, { seconds: draftElapsed.value });
  return t(`${k}.runner`);
});
const deletedAttachmentIds = ref<string[]>([]);
const attachmentPickerRef = ref<{ addFiles: (files: File[]) => boolean } | null>(null);
const pendingError = ref("");
const submitting = ref(false);

// ── drag-and-drop attachments ──
const isDragging = ref(false);
let dragCounter = 0;
const onDragEnter = (e: DragEvent) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  dragCounter++;
  isDragging.value = true;
};
const onDragLeave = () => {
  dragCounter--;
  if (dragCounter === 0) isDragging.value = false;
};
const onDrop = (e: DragEvent) => {
  dragCounter = 0;
  isDragging.value = false;
  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length) attachmentPickerRef.value?.addFiles(files);
};

const selectedProject = computed(() =>
  issueStore.projects.find((p) => p.id === form.value.projectId)
);
// Per-project upload size limit (MB/bytes), defaulting to 3MB when unset. The server does the
// authoritative check; this is an up-front block for the sake of UX.
const maxFileMb = computed(() => {
  const mb = selectedProject.value?.maxFileSizeMb;
  return mb && mb > 0 ? mb : 3;
});
const projectAssignees = computed(() => {
  const pid = form.value.projectId;
  if (!pid)
    return issueStore.isMasterUser
      ? issueStore.assignees.filter((a) => a.active !== false)
      : [];
  return issueStore.getAssigneesForProject(pid);
});
const plannedReleases = computed(() =>
  issueStore.teamReleases.filter(
    (r) => r.status === "planned" && r.projectId === form.value.projectId
  )
);
const selectedRelease = computed(() =>
  issueStore.teamReleases.find((r) => r.id === form.value.releaseId)
);

const { checkWorkload } = useWorkloadCheck();
const handleSubmit = async () => {
  // Mirrors the server rule so the failure surfaces before uploads and issue creation run.
  if (resolutionRequired.value && !form.value.resolution) {
    openMenu.value = "resolution";
    await dialog.alert({ message: t("views.issueRegisterModal.resolutionRequired") });
    return;
  }
  const workTimeText = form.value.workTime.trim();
  const workMinutes = workTimeText ? parseWorkTime(workTimeText) : null;
  if (workTimeText && (workMinutes === null || workMinutes > MAX_WORK_MINUTES)) {
    await dialog.alert({ message: t("views.issueRegisterModal.invalidWorkTime") });
    return;
  }
  const newImageKeys = [
    ...((await editorRef.value?.flushImages()) ?? []),
    ...((await resolutionEditorRef.value?.flushImages()) ?? []),
  ];
  const imageClaims = { ...editorRef.value?.takeImageClaims(), ...resolutionEditorRef.value?.takeImageClaims() };
  const tags = tagsInput.value
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const descText = form.value.description.replace(/<[^>]+>/g, " ");
  const mentionedIds = issueStore.teamAssignees
    .filter((a) => descText.includes("@" + a.name))
    .map((a) => a.id);
  const watcherIds = mentionedIds.length
    ? [...new Set([...form.value.watcherIds, ...mentionedIds])]
    : form.value.watcherIds;
  const payload = {
    title: form.value.title,
    description: form.value.description,
    resolutionNote: form.value.resolutionNote,
    resolution: form.value.resolution,
    editorImageKeys: [...(props.issue?.editorImageKeys ?? []), ...newImageKeys],
    ...(Object.keys(imageClaims).length ? { editorImageClaims: imageClaims } : {}),
    startDate: form.value.startDate,
    endDate: form.value.endDate,
    assigneeIds: form.value.assigneeIds,
    assigneeId: form.value.assigneeIds[0] || "",
    projectId: form.value.projectId,
    type: form.value.type,
    priority: form.value.priority,
    status: form.value.status,
    progress: form.value.progress,
    estimatePoints: form.value.estimatePoints,
    // Blank clears it on edit; omitted when there was nothing to clear (the server defaults new issues to 1d).
    workMinutes: workMinutes ?? (props.issue?.workMinutes != null ? null : undefined),
    reporterId: form.value.reporterId,
    watcherIds,
    releaseId: form.value.releaseId,
    tags,
    ...(props.issue && form.value.code !== props.issue.code
      ? { code: form.value.code }
      : {}),
  } as any;

  // IST-65: a change that can overfill someone's day — new issue, assignees, dates, work time,
  // priority or status — goes through the daily workload check before anything is written.
  const prev = props.issue;
  const sameIds = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x) => b.includes(x));
  const prevAssignees = prev ? (prev.assigneeIds?.length ? prev.assigneeIds : (prev.assigneeId ? [prev.assigneeId] : [])) : [];
  const affectsLoad = !prev
    || !sameIds(payload.assigneeIds, prevAssignees)
    || payload.startDate !== (prev.startDate || "")
    || payload.endDate !== (prev.endDate || "")
    || (payload.workMinutes !== undefined && payload.workMinutes !== prev.workMinutes)
    || payload.priority !== prev.priority
    || payload.status !== prev.status;
  let workloadOutcome: WorkloadOutcome | null = null;
  if (affectsLoad) {
    const moved = await checkWorkload({
      ...payload,
      id: prev?.id,
      code: prev?.code,
      workMinutes: payload.workMinutes ?? prev?.workMinutes ?? (prev ? 0 : DEFAULT_WORK_MINUTES),
    });
    if (moved === false) return;
    workloadOutcome = moved;
    if (moved?.dates) {
      payload.startDate = form.value.startDate = moved.dates.startDate;
      payload.endDate = form.value.endDate = moved.dates.endDate;
    }
  }

  submitting.value = true;
  try {
    if (props.issue) {
      // edit: update the issue first
      await issueStore.updateIssue(props.issue.id, payload);
      await workloadOutcome?.apply({ issueId: props.issue.id, code: props.issue.code, title: payload.title });
      // process files marked for deletion
      for (const id of deletedAttachmentIds.value) {
        await issueStore.deleteAttachment(props.issue.id, id, props.issue.projectId);
      }
      // upload new files
      if (pendingFiles.value.length) {
        try {
          await issueStore.uploadAttachments(
            props.issue.id,
            pendingFiles.value,
            props.issue.projectId
          );
        } catch {
          dialog.alert({ message: t("views.issueRegisterModal.errors.uploadFailedEdit") });
        }
      }
      emit("save", payload, props.issue.id);
    } else {
      // new issue (or sub-issue): upload files after creation
      if (props.parentIssue) payload.parentId = props.parentIssue.id;
      const created = await issueStore.addIssue(payload);
      if (created) await workloadOutcome?.apply({ issueId: created.id, code: created.code, title: created.title });
      if (pendingFiles.value.length && created) {
        try {
          await issueStore.uploadAttachments(
            created.id,
            pendingFiles.value,
            created.projectId
          );
        } catch {
          dialog.alert({ message: t("views.issueRegisterModal.errors.uploadFailedNew") });
        }
      }
      clearDraft();
      emit("close");
    }
  } catch (e: any) {
    pendingError.value =
      e.message || t("views.issueRegisterModal.errors.saveFailed");
  }
  submitting.value = false;
};

const isDirty = computed(
  () =>
    JSON.stringify(form.value) !== _initialFormJson ||
    tagsInput.value !== _initialTagsInput ||
    pendingFiles.value.length > 0 ||
    deletedAttachmentIds.value.length > 0
);

// a computed ref exposed via defineExpose may not unwrap consistently across async component wrappers,
// so a callable function is also exposed — parent calls isDirtyNow() to get an immediately evaluated boolean.
const isDirtyNow = () => isDirty.value;
const hasOpenMenuNow = () => openMenu.value !== null;
defineExpose({
  isDirty,
  isDirtyNow,
  closeAllMenus,
  hasOpenMenu: computed(() => openMenu.value !== null),
  hasOpenMenuNow,
  // For a host that draws the button in its own header (RLY-5-107). Functions rather than refs, for
  // the same reason `isDirtyNow` is one: an async component wrapper does not unwrap refs reliably.
  draftAvailableNow: () => draftAvailable.value,
  draftRunningNow: () => draftRunning.value,
  runDraft,
});
</script>

<style scoped lang="scss">
/* ── Layout wrappers ──
   Pass-through to render both inline and modal modes from a single tree.
   In inline mode, ir-root / ir-shell collapse to display: contents and
   the form sits directly inside the parent container. */
.ir-root.is-inline,
.ir-shell.is-inline {
  display: contents;
}

.inline-body {
  position: relative;
}

.modal-form {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

/* ── Inline Form ── */
.inline-form {
  padding: 0;
  position: relative;

  .ir-title-row {
    margin: 0 0 var(--space-3) 0;
  }

  .modal-footer {
    padding: var(--space-3) 0;
    position: sticky;
    bottom: calc(var(--space-5) * -1);
    background: var(--neutral-0);
    z-index: 100;
  }

  .editor-grow :deep(.editor-content) {
    min-height: 140px;
    max-height: none;
    overflow: visible;
  }
}

.inline-field {
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: none;
  outline: none;
  flex: 1;
  min-width: 0;
  transition: all 0.1s;

  &:hover {
    background: var(--neutral-25);
  }

  &:focus {
    border-color: var(--primary-400);
    background: var(--neutral-0);
    box-shadow: 0 0 0 2px var(--primary-50);
  }
}

.modal-form-body {
  flex: 1;
  padding: var(--space-5) var(--space-6);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  min-height: 0;
  padding-bottom: 0;
  position: relative;
}


.modal-content {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  width: 100%;
  max-width: 900px;
  height: 92vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-xl);
  border: 1px solid var(--neutral-100);
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-3) var(--space-3);
  border-bottom: 1px solid var(--neutral-50);
  position: sticky;
  top: 0;
  background: var(--neutral-0);
  z-index: 10;
}

.modal-header-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.issue-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  font-weight: 500;
}

.issue-code-input {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  font-weight: 500;
  border: 1px dashed transparent;
  border-radius: var(--radius-sm);
  padding: 2px 6px;
  background: none;
  outline: none;
  width: 90px;
  transition: all 0.15s;
  cursor: text;

  &:hover {
    border-color: var(--neutral-300);
    color: var(--neutral-500);
  }

  &:focus {
    border-color: var(--primary-400);
    border-style: solid;
    background: var(--neutral-0);
    box-shadow: 0 0 0 2px var(--primary-50);
    color: var(--neutral-800);
  }
}

.header-label {
  flex-shrink: 0;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
}

.header-parent {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  color: var(--primary-500);
  font-family: var(--font-mono);
  margin-top: 2px;
}


.modal-body {
  padding: var(--space-5) var(--space-6);
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  min-height: 0;
  padding-bottom: 0;
}

.prop-required {
  color: var(--danger-base);
  margin-left: 2px;
}

/* Unset resolution reads as a placeholder; when a done status makes it required, it turns danger. */
.pill.is-unset {
  background: var(--neutral-50);
  color: var(--neutral-500);
}

.pill.is-missing {
  background: var(--danger-light);
  color: var(--danger-dark);
}

.ir-resolution {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-bottom: var(--space-2);
}

.ir-res-toggle {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 4px;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;

  &:hover .ir-res-chev {
    color: var(--neutral-700);
  }
}

.ir-res-chev {
  color: var(--neutral-400);
  transition: transform .15s;
  flex-shrink: 0;

  &.is-collapsed {
    transform: rotate(-90deg);
  }
}

.ir-res-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

/* Marks a folded note that already has content, so it isn't missed. */
.ir-res-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--primary-500);
}

/* 에이전트로 다듬기 (RLY-5-106). */
.ir-agent {
  margin: 0 0 var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.ir-agent-bar { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
/* Same height as the title input beside it — `btn-sm` alone fixes it at 28px. */
.ir-agent-title-btn { flex-shrink: 0; align-self: stretch; height: auto; }
.ir-agent-title-btn svg { margin-right: 4px; vertical-align: -2px; }
.ir-agent-bar .btn svg { margin-right: 4px; vertical-align: -2px; }
.ir-agent-spin { animation: ir-agent-spin 0.9s linear infinite; transform-origin: 50% 50%; }
.ir-agent-status { display: flex; align-items: center; gap: var(--space-2); color: var(--primary-700); font-size: var(--text-sm); }
.ir-agent-preview.is-pending { border-style: dashed; }
@keyframes ir-agent-spin { to { transform: rotate(360deg); } }
.ir-agent-note { color: var(--neutral-500); font-size: var(--text-xs); display: inline-flex; align-items: center; gap: var(--space-1); }
.ir-agent-error-top { margin-bottom: var(--space-3) !important; }
.ir-agent-error {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--danger-light);
  color: var(--danger-dark);
  font-size: var(--text-xs);
}
.ir-agent-preview {
  border: 1px solid var(--primary-200);
  background: var(--primary-50);
  border-radius: var(--radius-md);
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.ir-agent-preview-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); font-size: var(--text-xs); font-weight: 600; color: var(--primary-700); }
.ir-agent-runner { font-weight: 400; color: var(--neutral-500); }
.ir-agent-preview-title { font-size: var(--text-md); font-weight: 600; color: var(--neutral-950); }
.ir-agent-preview-body { max-height: 320px; overflow: auto; background: var(--neutral-0); border-radius: var(--radius-sm); padding: var(--space-2) var(--space-3); }
.ir-agent-actions { display: flex; gap: var(--space-2); }

.editor-grow {
  display: flex;
  flex-direction: column;
  padding-bottom: var(--space-1);

  :deep(.editor-wrap) {
    display: flex;
    flex-direction: column;
  }

  :deep(.editor-content) {
    min-height: 220px;
    max-height: none;
    overflow: visible;
  }
}

/* ── Title ── */
.ir-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-5);
}

.title-input {
  flex: 1;
  min-width: 0;
  width: 100%;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
  color: var(--neutral-950);
  letter-spacing: -0.01em;
  line-height: 1.3;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  outline: none;
  padding: 8px 12px;
  transition: border-color 0.1s, box-shadow 0.1s;

  &::placeholder { color: var(--neutral-300); }
  &:hover { border-color: var(--neutral-300); }
  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
  }
}

/* ── Props ── */
.props {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: var(--space-2) var(--space-3);
  background: var(--neutral-25, var(--neutral-50));
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  container-type: inline-size;
}

/* Wide containers (create modal, expanded edit) lay the props out in two columns (IST-67).
   Keyed on the box's own width, not the viewport, so the narrow side panel stays single-column.
   DOM order keeps status and resolution adjacent, so they share a line; is-wide rows take the full
   width and `dense` back-fills the half slot a wide row would otherwise leave empty. Children that
   are not prop rows (e.g. the assignee workload cards) always take the full width. */
@container (min-width: 640px) {
  .props-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-auto-flow: row dense;
    column-gap: var(--space-6);
  }

  .props-grid > .is-wide,
  .props-grid > :not(.prop-row) {
    grid-column: 1 / -1;
  }
}

.prop-row {
  display: flex;
  align-items: center;
  padding: 4px 0;
  min-height: 38px;
}

.prop-label {
  width: 80px;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  flex-shrink: 0;
  font-weight: 500;
}

.prop-value {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;

  /* is-input: prop-value that explicitly has input appearance (white background + border) */
  &.is-input {
    padding: 4px 8px;
    min-height: 32px;
    background: var(--neutral-0);
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    transition: border-color 0.1s, box-shadow 0.1s;

    &:focus-within {
      border-color: var(--primary-400);
      box-shadow: 0 0 0 2px var(--primary-50);
    }
  }
}

.prop-value-ro {
  flex: 1;
  min-width: 0;
  font-size: var(--text-sm);
  color: var(--neutral-600);
}

.btn-assign-me {
  border: 1px dashed var(--neutral-300);
  background: transparent;
  color: var(--primary-600);
  font: inherit;
  font-size: var(--text-xs);
  padding: 2px 10px;
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: all 0.1s;

  &:hover {
    border-color: var(--primary-400);
    background: var(--primary-50);
    border-style: solid;
  }
}

/* ── Value Button (release) ── */
.value-btn {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  text-align: left;
  width: 100%;
  cursor: pointer;
}

.placeholder {
  color: var(--neutral-400);
}

.chevron {
  opacity: 0.4;
  margin-left: auto;
  flex-shrink: 0;
}

/* ── Pill (status, priority, type) ── */
.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  border: none;
  &:hover { filter: brightness(0.95); }
}

/* ── Dropdown ── */
.dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 9999;
  min-width: 200px;
  max-height: 240px;
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 4px;
  animation: fadeIn 0.12s;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.dropdown-item {
  small {
    margin-left: auto;
    font-size: var(--text-xs);
    color: var(--neutral-500);
  }
}

.prio-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 14px;
  flex-shrink: 0;
}

.prio-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

/* ── Dates ── */
.prop-dates {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;

  /* Size each date box to a YYYY-MM-DD value so the period fits a half column next to work time. */
  :deep(.dp__main) {
    flex: 0 1 132px;
    min-width: 0;
  }
}

.date-sep {
  color: var(--neutral-300);
  font-size: var(--text-sm);
}

/* ── Progress ── */

/* ── Tags ── */
.tag-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  transition: border-color 0.1s, box-shadow 0.1s;

  &:focus-within {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
  }
}

.tag-suggest {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px 0;
  max-height: 64px;
  overflow-y: auto;
}

.tag-suggest-chip {
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 2px 8px;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-600);
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: all 0.1s;
  white-space: nowrap;

  &:hover {
    background: var(--primary-50);
    color: var(--primary-600);
    border-color: var(--primary-200);
  }
}

.tag-input-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tag-chevron {
  flex-shrink: 0;
  opacity: 0.4;
  color: var(--neutral-700);
}

/* The .is-input box already supplies the 32px row height; the global 32px input height would stack on top of it. */
.work-time-input {
  height: auto;
}

.tag-input,
.work-time-input {
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  padding: 0;
  border: none;
  background: none;
  outline: none;
  flex: 1;
  min-width: 0;
  width: 100%;

  /* hide datalist trigger arrow (Chromium/Safari) */
  &::-webkit-calendar-picker-indicator { display: none; }
  &::-webkit-list-button { display: none; }

  &::placeholder {
    color: var(--neutral-400);
  }
}

/* ── Divider + Desc ── */
.divider {
  height: 1px;
  background: var(--neutral-100);
  margin: var(--space-4) 0;
}

.desc-input {
  width: 100%;
  border: none;
  outline: none;
  background: none;
  resize: vertical;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  line-height: 1.7;
  min-height: 60px;
  padding: 0;

  &::placeholder {
    color: var(--neutral-300);
  }
}

/* ── Footer ── */
.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  bottom: calc(var(--space-4) * -1);
  flex-shrink: 0;
}

.fa-error {
  margin: 0 var(--space-2);
  font-size: var(--text-xs);
  color: var(--danger-base);
  margin-top: var(--space-1);
}

@media (max-width: 768px) {
  .modal-overlay {
    padding: 0;
  }

  .modal-content {
    max-width: 100%;
    height: 100vh;
    height: 100dvh;
    border-radius: 0;
  }
}
</style>
